/**
 * Messages to a web session's main agent, and the agent mesh omp instances bound to one folder
 * meet in. The SDK's IrcBus, its mesh and the task executor find agents only in
 * AgentRegistry.global(), so a message from a subagent or another instance reaches the boot
 * session's Main only when Main is registered there. With task.crossInstance on, the boot session
 * joins its directory's mesh, as the CLI's interactive session does, and leaves it when the row
 * turns off or the session is disposed.
 *
 * The session is a real one built by omp-session's createSession. The other instance is a child
 * process (mesh-peer.testkit.ts): the SDK keeps one mesh per process and the daemon's room keys its
 * members by pid. The per-user omp daemon the mesh runs through lives in a private OMP_DAEMON_DIR.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import * as sdk from "@oh-my-pi/pi-coding-agent";
import { closeDaemonClient, probeDaemon } from "@oh-my-pi/pi-coding-agent/daemon/client";
import { AgentProtocolHandler } from "@oh-my-pi/pi-coding-agent/internal-urls/agent-protocol";
import { parseInternalUrl } from "@oh-my-pi/pi-coding-agent/internal-urls/parse";
import { agentMesh } from "@oh-my-pi/pi-coding-agent/irc/mesh";
import type { MeshPeer } from "@oh-my-pi/pi-coding-agent/irc/mesh-protocol";
import { executeSend } from "@oh-my-pi/pi-coding-agent/irc/messaging";
import { AgentRegistry, MAIN_AGENT_ID } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { cfgTaskCrossInstance } from "@oh-my-pi/pi-coding-agent/task/settings";
import { getAgentDir, isPidAlive, setAgentDir } from "@oh-my-pi/pi-utils";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { createCollabSession } from "../collab-session";
import { initSdkTuiGlobals } from "../sdk-tui-globals";
import type { SessionEntry } from "../session-entry";

const TIMEOUT_MS = 60_000;
const previous = {
	daemonDir: process.env.OMP_DAEMON_DIR,
	daemonTcp: process.env.OMP_DAEMON_TCP,
	agentDir: getAgentDir(),
	agentDirEnv: process.env.PI_CODING_AGENT_DIR,
};

let entry: SessionEntry | undefined;
let project = "";
let peer: Peer | undefined;
/** Every event the session emitted, as its subscribers (the web's event relay) receive them. */
const events: { type: string; message?: unknown }[] = [];

/** The other instance: a child process that speaks one JSON line per command. */
interface Peer {
	pid: number;
	peers(): Promise<MeshPeer[]>;
	send(pid: number, body: string): Promise<{ outcome: string; error?: string }>;
	stop(): Promise<void>;
}

async function startPeer(projectDir: string): Promise<Peer> {
	const child = Bun.spawn(
		[process.execPath, join(import.meta.dir, "mesh-peer.testkit.ts"), projectDir],
		// Bun.spawn's default env is the one the process started with, not the private OMP_DAEMON_DIR set since.
		{ stdin: "pipe", stdout: "pipe", stderr: "inherit", env: { ...process.env } },
	);
	const reader = child.stdout.getReader();
	const decoder = new TextDecoder();
	let buffered = "";
	const nextLine = async (): Promise<unknown> => {
		for (;;) {
			const newline = buffered.indexOf("\n");
			if (newline >= 0) {
				const line = buffered.slice(0, newline);
				buffered = buffered.slice(newline + 1);
				return JSON.parse(line);
			}
			const { value, done } = await reader.read();
			if (done) throw new Error("mesh peer exited");
			buffered += decoder.decode(value, { stream: true });
		}
	};
	const ask = async (command: string): Promise<unknown> => {
		child.stdin.write(`${command}\n`);
		child.stdin.flush();
		return nextLine();
	};
	const { pid } = (await nextLine()) as { pid: number };
	return {
		pid,
		peers: async () => (await ask("peers")) as MeshPeer[],
		send: async (to, body) => (await ask(`send ${to} ${body}`)) as { outcome: string },
		stop: async () => {
			child.stdin.end();
			await child.exited;
		},
	};
}

/**
 * Polls `read` until `done` holds; fails with the last value read. Rosters change in the daemon and
 * the peer process, which expose no event this process can await, so this waits on the real clock.
 */
async function eventually<T>(
	read: () => T | Promise<T>,
	done: (value: T) => boolean,
	what: string,
): Promise<T> {
	const deadline = Date.now() + 20_000;
	for (;;) {
		const value = await read();
		if (done(value)) return value;
		if (Date.now() > deadline)
			throw new Error(`timed out waiting for ${what}; last: ${JSON.stringify(value)}`);
		await Bun.sleep(50);
	}
}

/** The `irc:incoming` records the session announced (`irc_message`): what the web draws as agent message cards (`agentMessageOf`). */
function ircMessages(): unknown[] {
	return events.filter((event) => event.type === "irc_message").map((event) => event.message);
}

/** Close this process's daemon link, then shut the private daemon down and wait for it to exit. */
async function stopDaemon(): Promise<void> {
	await closeDaemonClient();
	const probe = await probeDaemon();
	if (!probe) return;
	const { pid } = probe.welcome.daemon;
	try {
		await probe.request({ op: "shutdown" });
	} finally {
		probe.close();
	}
	// The daemon is another process: only its pid tells when it has exited.
	const deadline = Date.now() + 10_000;
	while (isPidAlive(pid) && Date.now() < deadline) await Bun.sleep(25);
}

beforeAll(async () => {
	process.env.OMP_DAEMON_DIR = tempDir("omp-mesh-daemon-");
	delete process.env.OMP_DAEMON_TCP;
	// A real session reads the agent dir (auth storage, model catalog, session files); keep it off the real one.
	const agentDir = tempDir("omp-mesh-agent-");
	setAgentDir(agentDir);
	initSdkTuiGlobals();
	project = tempDir("omp-mesh-project-");
	const realCreate = sdk.createAgentSession;
	const create = spyOn(sdk, "createAgentSession").mockImplementation(((
		options: Parameters<typeof sdk.createAgentSession>[0],
	) =>
		realCreate({
			...options,
			authStorage: undefined,
			modelRegistry: undefined,
			disableExtensionDiscovery: true,
			enableLsp: false,
		})) as typeof sdk.createAgentSession);
	try {
		const collab = createCollabSession({
			config: { idleTimeoutMs: 0 } as never,
			agentDir,
			authStorage: {} as never,
			modelRegistry: {} as never,
			settings: sdk.Settings.isolated(),
			broker: {
				broadcastState: async () => {},
				broadcastAvailableCommands: async () => {},
			} as never,
		});
		entry = await collab.createSession(project);
	} finally {
		create.mockRestore();
	}
	entry.session.subscribe((event) => {
		events.push(event as (typeof events)[number]);
	});
}, TIMEOUT_MS);

afterAll(async () => {
	await peer?.stop();
	await entry?.session.dispose();
	await stopDaemon();
	if (previous.daemonDir === undefined) delete process.env.OMP_DAEMON_DIR;
	else process.env.OMP_DAEMON_DIR = previous.daemonDir;
	if (previous.daemonTcp !== undefined) process.env.OMP_DAEMON_TCP = previous.daemonTcp;
	setAgentDir(previous.agentDir);
	if (previous.agentDirEnv === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previous.agentDirEnv;
	cleanupTempDirs();
}, TIMEOUT_MS);

describe("messages to the web session's main agent", () => {
	test("a subagent's message reaches Main and is announced as an agent message", async () => {
		// What a subagent's `write agent://Main` runs: delivery through IrcBus.global(), which
		// failed with `Unknown agent "Main"` while the session kept Main in a private registry.
		const result = await executeSend(
			{ registry: AgentRegistry.global(), senderId: "Explorer" },
			{ to: MAIN_AGENT_ID, message: "found the config loader" },
		);
		expect(result.isError).toBeFalsy();
		expect(ircMessages()).toContainEqual(
			expect.objectContaining({
				role: "custom",
				customType: "irc:incoming",
				display: true,
				details: expect.objectContaining({ from: "Explorer", message: "found the config loader" }),
			}),
		);
	});
});

describe("the agent mesh of the session's folder", () => {
	test(
		"follows task.crossInstance: joined while on, with peers listed and messages delivered, left when off",
		async () => {
			const settings = entry!.session.settings;
			// Off (the SDK default): this process is in no mesh.
			expect(cfgTaskCrossInstance.get(settings)).toBe(false);
			expect(agentMesh()).toBeUndefined();
			peer = await startPeer(project);
			const other = peer;

			cfgTaskCrossInstance.set(settings, true);
			await eventually(
				() =>
					agentMesh()
						?.peers()
						.map((listed) => listed.pid) ?? [],
				(pids) => pids.includes(other.pid),
				"this session to list the peer",
			);
			// The peer sees this instance with Main's transcript, which it reads agent outputs from.
			await eventually(
				() => other.peers(),
				(peers) =>
					peers.some(
						(listed) =>
							listed.pid === process.pid && listed.sessionFile === entry!.session.sessionFile,
					),
				"the peer to list this session with its transcript",
			);
			// What the model reads at agent://peers.
			const listing = await new AgentProtocolHandler().resolve(parseInternalUrl("agent://peers"), {
				settings,
			});
			expect(String(listing.content)).toContain(`agent://${other.pid}`);

			// A message from the peer's main agent lands in this session as an agent message from its pid.
			const receipt = await other.send(process.pid, "hello from the terminal");
			expect(receipt).toMatchObject({ to: String(process.pid) });
			expect(receipt.outcome).not.toBe("failed");
			expect(ircMessages()).toContainEqual(
				expect.objectContaining({
					customType: "irc:incoming",
					display: true,
					details: expect.objectContaining({
						from: String(other.pid),
						message: "hello from the terminal",
					}),
				}),
			);

			cfgTaskCrossInstance.set(settings, false);
			await eventually(
				() => agentMesh(),
				(mesh) => mesh === undefined,
				"this session to leave",
			);
			await eventually(
				() => other.peers(),
				(peers) => !peers.some((listed) => listed.pid === process.pid),
				"the peer to drop this session",
			);
		},
		TIMEOUT_MS,
	);

	test(
		"disposing the session leaves the mesh",
		async () => {
			const other = peer!;
			cfgTaskCrossInstance.set(entry!.session.settings, true);
			await eventually(
				() => other.peers(),
				(peers) => peers.some((listed) => listed.pid === process.pid),
				"the peer to list this session again",
			);
			await entry!.session.dispose();
			entry = undefined;
			expect(agentMesh()).toBeUndefined();
			await eventually(
				() => other.peers(),
				(peers) => !peers.some((listed) => listed.pid === process.pid),
				"the peer to drop the disposed session",
			);
		},
		TIMEOUT_MS,
	);
});
