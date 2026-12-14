/**
 * Messages to a web session's main agent, and the agent mesh omp instances bound to one folder
 * meet in. The SDK's IrcBus, its mesh and the task executor find agents only in
 * AgentRegistry.global(), so a message from a subagent or another instance reaches the boot
 * session's Main only when Main is registered there. With task.crossInstance on, the boot session
 * joins its directory's mesh, as the CLI's interactive session does, leaves it when the row turns
 * off or the session is disposed, and advertises the transcript it runs on: the resumed one after
 * `--resume`, the new one after a session change.
 *
 * The in-process session is a real one built by omp-session's createSession; the resume case runs
 * omp-session itself. The other instance is a child process (mesh-peer.testkit.ts): the SDK keeps
 * one mesh per process and the daemon's room keys its members by pid. The per-user omp daemon the
 * mesh runs through lives in a private OMP_DAEMON_DIR. Every model role resolves to a local fake
 * model (keyless, ignoring credentials in the environment), which a message waking Main reaches.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { Server } from "bun";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as sdk from "@oh-my-pi/pi-coding-agent";
import { CHAT_MODEL_ROLE_IDS } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import {
	closeDaemonClient,
	daemonClient,
	probeDaemon,
} from "@oh-my-pi/pi-coding-agent/daemon/client";
import { AgentProtocolHandler } from "@oh-my-pi/pi-coding-agent/internal-urls/agent-protocol";
import { parseInternalUrl } from "@oh-my-pi/pi-coding-agent/internal-urls/parse";
import { agentMesh } from "@oh-my-pi/pi-coding-agent/irc/mesh";
import type { MeshPeer } from "@oh-my-pi/pi-coding-agent/irc/mesh-protocol";
import { executeSend } from "@oh-my-pi/pi-coding-agent/irc/messaging";
import { AgentRegistry, MAIN_AGENT_ID } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { cfgTaskCrossInstance } from "@oh-my-pi/pi-coding-agent/task/settings";
import { getAgentDir, isPidAlive, setAgentDir } from "@oh-my-pi/pi-utils";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { OMP_SESSION_PREFIX, type StdoutContractLine } from "#lib/wire/protocol";
import { createCollabSession } from "../collab-session";
import { initSdkTuiGlobals } from "../sdk-tui-globals";
import type { SessionEntry } from "../session-entry";
import { openBrowserSocket } from "./browser-socket-client.testkit";

const TIMEOUT_MS = 60_000;
const repoRoot = resolve(import.meta.dir, "..", "..", "..");
const previous = {
	daemonDir: process.env.OMP_DAEMON_DIR,
	daemonTcp: process.env.OMP_DAEMON_TCP,
	agentDir: getAgentDir(),
	agentDirEnv: process.env.PI_CODING_AGENT_DIR,
	notifications: process.env.PI_NOTIFICATIONS,
};

let entry: SessionEntry | undefined;
let project = "";
let peer: Peer | undefined;
let fakeModel: Server<undefined> | undefined;
/** Every event the session emitted, as its subscribers (the web's event relay) receive them. */
const events: { type: string; message?: unknown }[] = [];
/** The body of every request the fake model answered. */
const modelRequests: string[] = [];
const modelRequestWaiters: Array<{ text: string; resolve: () => void }> = [];

/** Resolves once a model request carrying `text` has been answered. */
function modelRequestWith(text: string): Promise<void> {
	if (modelRequests.some((body) => body.includes(text))) return Promise.resolve();
	const { promise, resolve } = Promise.withResolvers<void>();
	modelRequestWaiters.push({ text, resolve });
	return promise;
}

/** An OpenAI-compatible chat completion that streams one short reply to every request. */
function startFakeModel(): Server<undefined> {
	return Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(req) {
			const url = new URL(req.url);
			if (req.method === "GET" && url.pathname.endsWith("/models"))
				return Response.json({ object: "list", data: [{ id: "echo", object: "model" }] });
			if (req.method !== "POST" || !url.pathname.endsWith("/chat/completions"))
				return new Response("not found", { status: 404 });
			const body = await req.text();
			modelRequests.push(body);
			for (const waiter of modelRequestWaiters.splice(0)) {
				if (body.includes(waiter.text)) waiter.resolve();
				else modelRequestWaiters.push(waiter);
			}
			const base = { id: "fake", object: "chat.completion.chunk", created: 0, model: "echo" };
			const chunks = [
				{
					...base,
					choices: [
						{ index: 0, delta: { role: "assistant", content: "Noted." }, finish_reason: null },
					],
				},
				{ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
				{
					...base,
					choices: [],
					usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
				},
			];
			const stream = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
			return new Response(stream, { headers: { "content-type": "text/event-stream" } });
		},
	});
}

/** An agent dir whose every model role is the fake model: no role reaches a provider the environment has keys for. */
function fakeAgentDir(extraConfig = ""): string {
	const dir = tempDir("omp-mesh-agent-");
	writeFileSync(
		join(dir, "models.yml"),
		[
			"providers:",
			"  fake:",
			`    baseUrl: ${fakeModel!.url.origin}/v1`,
			"    api: openai-completions",
			"    auth: none",
			"    models:",
			"      - id: echo",
			"        input: [text]",
			"        contextWindow: 200000",
			"        maxTokens: 8000",
			"",
		].join("\n"),
	);
	const roles = [...CHAT_MODEL_ROLE_IDS, "judge"].map((role) => `  ${role}: fake/echo`);
	writeFileSync(join(dir, "config.yml"), ["modelRoles:", ...roles, extraConfig].join("\n"));
	return dir;
}

/** Reads a child's stdout one line at a time. */
function lineReader(stdout: ReadableStream<Uint8Array>): () => Promise<string> {
	const reader = stdout.getReader();
	const decoder = new TextDecoder();
	let buffered = "";
	return async () => {
		for (;;) {
			const newline = buffered.indexOf("\n");
			if (newline >= 0) {
				const line = buffered.slice(0, newline);
				buffered = buffered.slice(newline + 1);
				return line;
			}
			const { value, done } = await reader.read();
			if (done) throw new Error("the child process exited");
			buffered += decoder.decode(value, { stream: true });
		}
	};
}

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
	const nextLine = lineReader(child.stdout);
	const ask = async (command: string): Promise<unknown> => {
		child.stdin.write(`${command}\n`);
		child.stdin.flush();
		return JSON.parse(await nextLine());
	};
	const { pid } = JSON.parse(await nextLine()) as { pid: number };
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
	const deadline = Date.now() + 30_000;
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
	// A mesh tries to join once: if the daemon it spawns takes longer than the client's 10 s start
	// window (a loaded machine), it stays empty. Start the daemon here, retrying, so every mesh
	// joins a running one.
	for (let attempt = 1; ; attempt++) {
		try {
			await daemonClient();
			break;
		} catch (error) {
			if (attempt === 3) throw error;
		}
	}
	fakeModel = startFakeModel();
	// A real session reads the agent dir (auth storage, model catalog, session files); keep it off the real one.
	// Cross-instance messaging starts off (the SDK default is on), so the mesh test can turn it on.
	const agentDir = fakeAgentDir("task:\n  crossInstance: false\n");
	setAgentDir(agentDir);
	initSdkTuiGlobals();
	project = tempDir("omp-mesh-project-");
	const settings = await sdk.Settings.loadIsolated({ agentDir, cwd: project });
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
			sessionLocks: { change: (_target, run) => run() },
			config: { idleTimeoutMs: 0 } as never,
			agentDir,
			authStorage: {} as never,
			modelRegistry: {} as never,
			settings,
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
	await fakeModel?.stop(true);
	if (previous.daemonDir === undefined) delete process.env.OMP_DAEMON_DIR;
	else process.env.OMP_DAEMON_DIR = previous.daemonDir;
	if (previous.daemonTcp !== undefined) process.env.OMP_DAEMON_TCP = previous.daemonTcp;
	setAgentDir(previous.agentDir);
	if (previous.agentDirEnv === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previous.agentDirEnv;
	// initSdkTuiGlobals turns notifications off process-wide.
	if (previous.notifications === undefined) delete process.env.PI_NOTIFICATIONS;
	else process.env.PI_NOTIFICATIONS = previous.notifications;
	cleanupTempDirs();
}, TIMEOUT_MS);

describe("messages to the web session's main agent", () => {
	test(
		"a subagent's message reaches Main, is announced as an agent message and wakes it",
		async () => {
			// Every turn of this session runs on the local fake model.
			expect(entry!.session.model?.provider).toBe("fake");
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
					details: expect.objectContaining({
						from: "Explorer",
						message: "found the config loader",
					}),
				}),
			);
			// The idle Main wakes for it: the turn carries the message to the fake model.
			await modelRequestWith("found the config loader");
			await entry!.session.waitForIdle();
		},
		TIMEOUT_MS,
	);
});

describe("the agent mesh of the session's folder", () => {
	test(
		"follows task.crossInstance: joined while on, with peers listed and messages delivered, left when off",
		async () => {
			const settings = entry!.session.settings;
			// Off (as the agent dir configures it): this process is in no mesh.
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
			await modelRequestWith("hello from the terminal");
			await entry!.session.waitForIdle();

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

	test(
		"an omp-session advertises its resumed transcript, then the one a session change starts",
		async () => {
			const cwd = tempDir("omp-mesh-resume-");
			const resumed = join(cwd, "resumed.jsonl");
			const timestamp = new Date().toISOString();
			writeFileSync(
				resumed,
				[
					{ type: "session", version: 3, id: "resumed", timestamp, cwd },
					{
						type: "message",
						id: "m0",
						parentId: null,
						timestamp,
						message: { role: "user", content: [{ type: "text", text: "earlier work" }] },
					},
				]
					.map((line) => `${JSON.stringify(line)}\n`)
					.join(""),
			);
			const child = Bun.spawn([process.execPath, "apps/session/index.ts", "--resume", resumed], {
				cwd: repoRoot,
				env: {
					...process.env,
					OMP_SESSION_PORT: "0",
					OMP_SESSION_CWD: cwd,
					PI_NO_TITLE: "1",
					PI_CODING_AGENT_DIR: fakeAgentDir("task:\n  crossInstance: true\n"),
				},
				stdout: "pipe",
				stderr: "inherit",
			});
			const other = await startPeer(cwd);
			try {
				const listening = JSON.parse(
					(await lineReader(child.stdout)()).slice(OMP_SESSION_PREFIX.length),
				) as StdoutContractLine;
				if (listening.event !== "listening")
					throw new Error(`unexpected contract line: ${listening.event}`);
				// The session boots fresh and switches to the resumed transcript; peers read that one.
				await eventually(
					() => other.peers(),
					(peers) =>
						peers.some((listed) => listed.pid === child.pid && listed.sessionFile === resumed),
					"the peer to list the session with its resumed transcript",
				);

				const socket = await openBrowserSocket(`http://127.0.0.1:${listening.port}`);
				try {
					expect(
						await socket.command({ type: "call", id: "mesh-new", method: "newSession", args: [] }),
					).toEqual({ ok: true });
					await eventually(
						() =>
							socket.frames.some(
								(frame) => frame.type === "call_result" && frame.id === "mesh-new",
							),
						(answered) => answered,
						"the newSession answer",
					);
					// The resync before the answer carries the new transcript in its state frame.
					const state = socket.frames.findLast((frame) => frame.type === "state")?.state as {
						sessionFile?: string;
					};
					expect(state.sessionFile).toBeString();
					expect(state.sessionFile).not.toBe(resumed);
					await eventually(
						() => other.peers(),
						(peers) =>
							peers.some(
								(listed) => listed.pid === child.pid && listed.sessionFile === state.sessionFile,
							),
						"the peer to list the session with its new transcript",
					);
				} finally {
					socket.close();
				}
			} finally {
				child.kill();
				await child.exited;
				await other.stop();
			}
		},
		2 * TIMEOUT_MS,
	);
});
