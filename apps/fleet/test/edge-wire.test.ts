/**
 * Fleet edge wire-contract tests: the browser socket (/ws) edge and
 * the /ctl routes against the real server mount (startFleet). Every session
 * session is a fake that dials the callback pair (startCallbackSession); the
 * fleet never dials a session. Order-dependent shared fixtures (browserA,
 * respawn counter, spawn capture, the second session for aggregated-daemons)
 * stay together here.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { FileSessionStorage } from "@oh-my-pi/pi-coding-agent/session/session-storage";
import { __resetDirsFromEnvForTests, __saveDirsForTests, setAgentDir } from "@oh-my-pi/pi-utils";
import { tempDir } from "#lib/testkit/temp-dir.testkit";
import { OMP_PROTO } from "#lib/wire/protocol";
import { MAX_COMMAND_BYTES } from "#lib/wire/command-limits";
import { CALLBACK_CONTROL_STREAM_ID, type CallbackEnvelope } from "#lib/wire/callback-protocol";
import { signalProcessGroup } from "../host-provider";
import { shouldDropFrame, toRosterEntry } from "../edge";
import type { RegistryEntry } from "../registry";
import { Registry } from "../registry";
import { startFleet, type FleetServer } from "../server";
import { enrollSessionCredential } from "../session-credential";
import type { StartOptions } from "../workspace-lifecycle";
import { type CallbackSession, startCallbackSession } from "./callback-session.testkit";
import {
	FAKE_CWD,
	FAKE_STATE,
	FAKE_TOKEN,
	allBrowsers,
	asRoster,
	BrowserSocket,
	cleanupTempDirs,
	daemonInfo,
	openBrowser,
	stopSpawnedRows,
	sleep,
	waitFor,
} from "./edge.testkit";
import { hermeticStatsConfig } from "./server.testkit";

afterAll(cleanupTempDirs);

// The edge lists a row's sessions (list_workspace_sessions, a picked spawn_resume) from the
// process agent dir, creating the cwd's session bucket, so the suite runs against a temp agent
// dir, never the user's ~/.omp/agent.
let restoreDirs: () => void = () => {};
beforeAll(() => {
	restoreDirs = __saveDirsForTests();
	setAgentDir(tempDir("omp-web-edge-agent-"));
});
afterAll(() => restoreDirs());

/** Second session's cwd, a different projectDir for cross-session merge tests. */
const OTHER_CWD = join(tempDir("omp-web-edge-other-cwd-"), "other-proj");

function controlType(payload: unknown): string | undefined {
	return typeof payload === "object" &&
		payload !== null &&
		"type" in payload &&
		typeof payload.type === "string"
		? payload.type
		: undefined;
}

function hasId(payload: unknown, id: string): boolean {
	return typeof payload === "object" && payload !== null && "id" in payload && payload.id === id;
}

/** Control envelopes of one type the fleet sent down to a session. */
function controlsOf(session: CallbackSession, type: string): CallbackEnvelope[] {
	return session
		.received()
		.filter((env) => env.kind === "control" && controlType(env.payload) === type);
}

/** Commands a session received for one browser command id. */
function commandsWithId(session: CallbackSession, id: string): CallbackEnvelope[] {
	return session.received().filter((env) => env.kind === "command" && hasId(env.payload, id));
}

/** Run git in `cwd`, throwing on failure; a fixed identity keeps commits hermetic. */
async function git(cwd: string, args: string[]): Promise<void> {
	const proc = Bun.spawn(
		[
			"git",
			"-c",
			"user.email=test@example.com",
			"-c",
			"user.name=Test",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{ cwd, stdout: "pipe", stderr: "pipe" },
	);
	const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
	if (code !== 0) throw new Error(`git ${args.join(" ")} failed (${code}): ${stderr}`);
}

/** Wait for the unicast add_project_result answering command `id`. */
async function awaitAddProjectResult(browser: BrowserSocket, id: string) {
	const frame = await browser.waitForFrame(
		(f) => f.type === "add_project_result" && f.id === id,
		`add_project_result ${id}`,
	);
	if (frame.type !== "add_project_result") throw new Error("expected add_project_result");
	return frame;
}

describe("fleet edge", () => {
	let tmp: string;
	let statePath: string;
	let configPath: string;
	let browseDir: string;
	let server: FleetServer;
	let remoteEntry: RegistryEntry;
	let remoteSession: CallbackSession;
	let spawnedEntry: RegistryEntry;
	let browserA: BrowserSocket;
	let browserB: BrowserSocket;
	let streamA = "";
	let streamB = "";
	let respawns = 0;
	/** lifecycle.spawnHost invocations captured by the wrapper (spawn passthrough test). */
	let spawnInits: Array<{ cwd: string; template?: string }> = [];
	/** The entry the wrapper's last spawn returned. */
	let spawnedByEdge: RegistryEntry | null = null;
	// Aggregated daemons panel tests (second session + its registered id).
	let sessionsBId = "";
	let daemonsBrowser: BrowserSocket;
	/** Every callback session this suite started, keyed by workspaceId. */
	const sessionsById = new Map<string, CallbackSession>();

	const fleetUrl = () => `http://127.0.0.1:${server.port}`;

	/** Mint a session's pair credential and dial it. */
	async function connectSession(
		workspaceId: string,
		generation: number,
		token: string,
	): Promise<CallbackSession> {
		sessionsById.get(workspaceId)?.stop();
		const session = startCallbackSession({
			url: fleetUrl(),
			workspaceId,
			generation,
			token,
		});
		sessionsById.set(workspaceId, session);
		await session.waitConnected(10_000);
		return session;
	}

	/** Pair a host-launched child: the test plays the child's callback dial. */
	async function pairSpawned(workspaceId: string): Promise<void> {
		const { generation, credential } = enrollSessionCredential(
			server.transport,
			server.registry,
			workspaceId,
		);
		await connectSession(workspaceId, generation, credential);
	}

	function dropSession(workspaceId: string): void {
		sessionsById.get(workspaceId)?.stop();
		sessionsById.delete(workspaceId);
	}

	/** Register an asleep row and mint its pair credential; nothing dials it yet. */
	function enrollRow(name: string): { workspaceId: string; generation: number; token: string } {
		const entry = server.registry.create({
			name,
			cwd: FAKE_CWD,
			project: basename(FAKE_CWD),
			template: "local",
			status: "asleep",
		});
		const { generation, credential } = enrollSessionCredential(
			server.transport,
			server.registry,
			entry.workspaceId,
		);
		return { workspaceId: entry.workspaceId, generation, token: credential };
	}

	/** Wait for the fleet to open a new browser stream on this session. */
	async function awaitNewStream(session: CallbackSession, seen: number): Promise<string> {
		return waitFor(
			() => {
				const opens = controlsOf(session, "stream_open");
				return opens.length > seen ? opens[opens.length - 1].streamId : null;
			},
			5000,
			"stream_open on the callback pair",
		);
	}

	/** Prime a browser stream the way a session does after stream_open (hello_ok, attached, then priming). */
	function primeStream(session: CallbackSession, streamId: string): void {
		session.send(streamId, "frame", { type: "hello_ok", proto: OMP_PROTO });
		session.send(streamId, "frame", { type: "attached", scope: "s1" });
		session.send(streamId, "frame", { type: "history", entries: [] });
		session.send(streamId, "frame", { type: "state", state: FAKE_STATE });
		session.send(streamId, "frame", { type: "available_commands", commands: [] });
		session.send(streamId, "frame", { type: "ready" });
	}

	/** Attach a browser to a session, prime its pipe, and wait for the attached frame. Returns the stream id. */
	async function attachBrowser(
		browser: BrowserSocket,
		session: CallbackSession,
		workspaceId: string,
	): Promise<string> {
		const seen = controlsOf(session, "stream_open").length;
		await browser.send({ type: "attach", workspaceId });
		const streamId = await awaitNewStream(session, seen);
		primeStream(session, streamId);
		await browser.waitForFrame(
			(f) => f.type === "attached" && f.scope === workspaceId,
			`attached ${workspaceId}`,
		);
		return streamId;
	}

	/** Attach through a respawn: wait for the pair the respawn creates, then prime its stream and wait for attached. */
	async function primeAttach(browser: BrowserSocket, workspaceId: string): Promise<string> {
		const session = await waitFor(
			() => sessionsById.get(workspaceId) ?? null,
			5000,
			`pair for ${workspaceId}`,
		);
		const streamId = await awaitNewStream(session, 0);
		primeStream(session, streamId);
		await browser.waitForFrame(
			(f) => f.type === "attached" && f.scope === workspaceId,
			`attached ${workspaceId}`,
		);
		return streamId;
	}

	// Hermetic against the dev-runner override: loadConfig lets
	// OMP_FLEET_LOCAL_TEMPLATE replace the `local` template, and a shell that
	// ran `bun run dev` carries it. Deleted for the suite's lifetime.
	const savedLocalTemplate = process.env.OMP_FLEET_LOCAL_TEMPLATE;
	delete process.env.OMP_FLEET_LOCAL_TEMPLATE;
	beforeAll(async () => {
		tmp = tempDir("omp-web-edge-");
		statePath = join(tmp, "state.json");
		configPath = join(tmp, "config.json");
		// Browse fixture for GET /ctl/fs/browse: one plain child, one with a
		// .git entry, one dot-dir (skipped in listings).
		browseDir = join(tmp, "browse");
		mkdirSync(join(browseDir, "child"), { recursive: true });
		mkdirSync(join(browseDir, "repo", ".git"), { recursive: true });
		mkdirSync(join(browseDir, ".hidden"), { recursive: true });
		// Spawned entries run in FAKE_CWD and OTHER_CWD, so both must exist.
		mkdirSync(FAKE_CWD, { recursive: true });
		mkdirSync(OTHER_CWD, { recursive: true });
		// The local template is a sleep loop: spawned children never dial on
		// their own, the test pairs them through the callback pair.
		writeFileSync(
			configPath,
			JSON.stringify({
				templates: {
					local: { command: ": {fleet}; while kill -0 $PPID 2>/dev/null; do sleep 0.05; done" },
				},
				defaultTemplate: "local",
			}),
		);
		// Seed a spawned-but-asleep entry so attach exercises the wake path.
		const registry = new Registry(statePath);
		await registry.load();
		spawnedEntry = registry.create({
			name: "spawned",
			cwd: FAKE_CWD,
			project: "fake-proj",
			template: "local",
			status: "asleep",
		});
		// A second one for the spawn_resume + attach serialization test.
		registry.create({
			name: "spawned2",
			cwd: FAKE_CWD,
			project: "fake-proj",
			template: "local",
			status: "asleep",
		});
		registry.flush();
		server = await startFleet({
			port: 0,
			statePath,
			configPath,
			statsConfig: hermeticStatsConfig(statePath),
		});
		// Count lifecycle.start calls and pair the woken child, as its dial would.
		const origRespawn = server.lifecycle.start.bind(server.lifecycle);
		server.lifecycle.start = async (workspaceId: string, opts?: StartOptions) => {
			respawns++;
			await origRespawn(workspaceId, opts);
			await pairSpawned(workspaceId);
		};
		// Capture lifecycle.spawnHost inits for the spawn passthrough test, and
		// pair each spawned child as its dial would.
		const origSpawn = server.lifecycle.spawnHost.bind(server.lifecycle);
		server.lifecycle.spawnHost = async (init: {
			cwd: string;
			template?: string;
			name?: string;
		}) => {
			spawnInits.push({ cwd: init.cwd, template: init.template });
			spawnedByEdge = await origSpawn(init);
			await pairSpawned(spawnedByEdge.workspaceId);
			return spawnedByEdge;
		};
	});

	afterAll(async () => {
		for (const browser of allBrowsers) browser.close();
		for (const session of sessionsById.values()) session.stop();
		try {
			if (server !== undefined) await stopSpawnedRows(server);
		} finally {
			if (server !== undefined) await server.close();
		}
		if (savedLocalTemplate !== undefined) process.env.OMP_FLEET_LOCAL_TEMPLATE = savedLocalTemplate;
	});

	test("GET /ctl/templates returns the config template names", async () => {
		const res = await fetch(`${fleetUrl()}/ctl/templates`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as unknown;
		expect(body).toEqual(["local"]);
	});

	test("GET /ctl/fs/browse lists subdirectories per the picker contract", async () => {
		const res = await fetch(`${fleetUrl()}/ctl/fs/browse?path=${encodeURIComponent(browseDir)}`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			path: string;
			parent: string | null;
			dirs: Array<{ name: string; path: string; hasGit: boolean }>;
			truncated: boolean;
		};
		expect(body.path).toBe(realpathSync(browseDir));
		expect(body.parent).toBe(realpathSync(tmp));
		expect(body.truncated).toBe(false);
		// Dot-dir skipped; name-sorted; .git dir flags hasGit.
		expect(body.dirs).toEqual([
			{ name: "child", path: join(realpathSync(browseDir), "child"), hasGit: false },
			{ name: "repo", path: join(realpathSync(browseDir), "repo"), hasGit: true },
		]);
	});

	test("GET /ctl/fs/browse 400s for a missing or non-directory path", async () => {
		const missing = await fetch(
			`${fleetUrl()}/ctl/fs/browse?path=${encodeURIComponent(join(tmp, "gone"))}`,
		);
		expect(missing.status).toBe(400);
		const missingBody = (await missing.json()) as { error?: string };
		expect(missingBody.error).toContain("no such directory");
		const file = await fetch(`${fleetUrl()}/ctl/fs/browse?path=${encodeURIComponent(configPath)}`);
		expect(file.status).toBe(400);
		const fileBody = (await file.json()) as { error?: string };
		expect(fileBody.error).toContain("not a directory");
	});

	test("GET /ctl/sessions/{id}/stderr 404s for unknown sessions", async () => {
		const res = await fetch(`${fleetUrl()}/ctl/sessions/d999/stderr`);
		expect(res.status).toBe(404);
	});

	test("a spawned row reaches ready once its callback pair dials", async () => {
		// Spawn is the production path that installs the pair watch; the
		// beforeAll override dials the child as its callback would.
		const entry = await server.lifecycle.spawnHost({
			cwd: FAKE_CWD,
			name: "added",
			template: "local",
		});
		remoteEntry = server.registry.get(entry.workspaceId)!;
		remoteSession = sessionsById.get(entry.workspaceId)!;
		await waitFor(
			() => (server.registry.get(remoteEntry.workspaceId)?.status === "ready" ? "ready" : null),
			5000,
			"session ready",
		);
	});

	test("roster is unicast on open and broadcast on registry change, without tokens", async () => {
		const browser = await openBrowser(server.port);
		const roster = asRoster(
			await browser.waitForFrame((f) => f.type === "roster", "initial roster"),
		);
		const ids = roster.entries.map((d) => d.workspaceId);
		expect(ids).toContain(remoteEntry.workspaceId);
		expect(ids).toContain(spawnedEntry.workspaceId);
		expect(JSON.stringify(roster)).not.toContain(FAKE_TOKEN);
		for (const d of roster.entries) {
			expect(d).not.toHaveProperty("token");
			expect(d).not.toHaveProperty("endpoint");
			expect(d).not.toHaveProperty("registeredAt");
			expect(d).not.toHaveProperty("template");
			// Alive sessions carry an uptime; asleep ones must not (no pid,
			// no uptime growing since a dead process's readyAt).
			if (d.status === "asleep") {
				expect(d.uptime).toBeUndefined();
				expect(d.pid).toBeUndefined();
				expect(d.readyAt).toBeUndefined();
			} else {
				expect(typeof d.uptime).toBe("number");
			}
		}
		// A registry mutation broadcasts a roster_delta to every edge stream.
		server.registry.update(remoteEntry.workspaceId, { branch: "env-test-branch" });
		const second = await browser.waitForFrame(
			(f) => f.type === "roster_delta" && JSON.stringify(f).includes("env-test-branch"),
			"roster broadcast",
		);
		if (second.type !== "roster_delta") throw new Error("expected roster_delta frame");
		const changed = second.upserted.find((d) => d.workspaceId === remoteEntry.workspaceId);
		expect(changed?.branch).toBe("env-test-branch");
		expect(JSON.stringify(second)).not.toContain(FAKE_TOKEN);
	});

	test("registered_projects primes on open and broadcasts on project registration, without tokens", async () => {
		const browser = await openBrowser(server.port);
		const priming = await browser.waitForFrame(
			(f) => f.type === "registered_projects",
			"registered_projects priming",
		);
		if (priming.type !== "registered_projects") throw new Error("expected registered_projects");
		expect(priming.projects).toEqual([]);
		// The frame carries the resolved fleet config path (the test fleet
		// boots with a real config file, so it is the path).
		expect(priming.configPath).toBe(configPath);

		// Register a real git repo: the open browser gets a live broadcast.
		const repoDir = join(tmp, "registered-repo");
		mkdirSync(repoDir, { recursive: true });
		const proc = Bun.spawn(["git", "init", "-q"], { cwd: repoDir, stdout: "pipe", stderr: "pipe" });
		expect(await proc.exited).toBe(0);
		const { project } = server.registry.addProject(repoDir);
		try {
			const frame = await browser.waitForFrame(
				(f) =>
					f.type === "registered_projects" &&
					f.projects.some((p) => p.projectId === project.projectId),
				"registered_projects broadcast",
			);
			if (frame.type !== "registered_projects") throw new Error("expected registered_projects");
			expect(frame.projects).toHaveLength(1);
			expect(frame.configPath).toBe(configPath);
			expect(frame.projects[0]).toMatchObject({
				projectId: project.projectId,
				path: project.path,
				name: "registered-repo",
			});
			expect(typeof frame.projects[0].addedAt).toBe("number");
			expect(JSON.stringify(frame)).not.toContain(FAKE_TOKEN);
		} finally {
			server.registry.removeProject(project.projectId);
		}
	});

	test("an anonymous socket (no client id) nacks every command 400 and stays open", async () => {
		const anon = new BrowserSocket(server.port, undefined, { anonymous: true });
		allBrowsers.push(anon);
		await anon.open();
		await anon.waitForFrame((f) => f.type === "roster", "roster");
		const id = crypto.randomUUID();
		await expect(anon.send({ type: "sync_projects", id })).rejects.toMatchObject({
			id,
			status: 400,
		});
		expect(anon.nacks).toEqual([{ id, status: 400, error: expect.any(String) }]);
		expect(anon.acks).toEqual([]);
		expect(anon.closeInfo).toBeNull();
	});

	test("add_project registers the main checkout for a linked-worktree path; a second add answers existing", async () => {
		const mainDir = join(tmp, "edge-add-linked-main");
		const linkedDir = join(tmp, "edge-add-linked-wt");
		mkdirSync(mainDir, { recursive: true });
		await git(mainDir, ["init", "-q", "-b", "main"]);
		await git(mainDir, ["commit", "-q", "--allow-empty", "-m", "init"]);
		await git(mainDir, ["worktree", "add", "-q", "-b", "linked", linkedDir]);
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		let projectId: string | undefined;
		try {
			await browser.send({ type: "add_project", id: "ap1", path: linkedDir });
			const first = await awaitAddProjectResult(browser, "ap1");
			expect(first.ok).toBe(true);
			expect(first.existing).toBe(false);
			projectId = first.projectId;
			if (projectId === undefined) throw new Error("add_project_result carried no projectId");
			// The linked worktree resolves to its MAIN checkout: that realpath is
			// the registered project, never the worktree path.
			const mainPath = realpathSync(mainDir);
			const matching = server.registry.projects().filter((p) => p.path === mainPath);
			expect(matching).toHaveLength(1);
			expect(matching[0]?.projectId).toBe(projectId);
			expect(server.registry.projects().some((p) => p.path === realpathSync(linkedDir))).toBe(
				false,
			);
			// The same path again changes nothing and answers the same projectId.
			await browser.send({ type: "add_project", id: "ap2", path: linkedDir });
			const second = await awaitAddProjectResult(browser, "ap2");
			expect(second.ok).toBe(true);
			expect(second.existing).toBe(true);
			expect(second.projectId).toBe(projectId);
			expect(server.registry.projects().filter((p) => p.path === mainPath)).toHaveLength(1);
			// Let the sync pass register the main and linked rows before cleanup.
			await waitFor(
				() =>
					server.registry.list().filter((e) => e.projectId === projectId).length >= 2
						? "synced"
						: null,
				5000,
				"sync registered the project's rows",
			);
		} finally {
			browser.close();
			if (projectId !== undefined) {
				try {
					server.registry.removeProject(projectId);
				} catch {
					// Already clean.
				}
			}
		}
	});

	test("list_workspace_sessions answers a workspace_sessions frame (asleep session included)", async () => {
		// The asleep spawned entry lists from disk, so no live process is
		// needed; seed one session file in its (temp) session dir and pin the
		// edge to that dir for the duration of the test.
		const agentDir = tempDir("omp-web-edge-ls-agent-");
		const savedEnv = {
			PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
			OMP_PROFILE: process.env.OMP_PROFILE,
			PI_PROFILE: process.env.PI_PROFILE,
		};
		// listWorkspaceSessions resolves the agent dir from the SDK's process-level
		// state (the edge has no per-call seam), so point it at the temp dir for
		// this test only and restore it exactly afterwards.
		setAgentDir(agentDir);
		try {
			const sessionDir = SessionManager.getDefaultSessionDir(
				FAKE_CWD,
				agentDir,
				new FileSessionStorage(),
			);
			const seeded = join(sessionDir, "seeded.jsonl");
			writeFileSync(
				seeded,
				`${JSON.stringify({ type: "session", id: "edge-ls", cwd: FAKE_CWD })}\n`,
			);
			const browser = await openBrowser(server.port);
			await browser.waitForFrame((f) => f.type === "roster", "roster");
			await browser.send({
				type: "list_workspace_sessions",
				id: "ls1",
				workspaceId: spawnedEntry.workspaceId,
			});
			const frame = await browser.waitForFrame(
				(f) => f.type === "workspace_sessions" && f.sessions.length === 1,
				"workspace_sessions frame",
			);
			if (frame.type !== "workspace_sessions") throw new Error("expected workspace_sessions");
			expect(frame.workspaceId).toBe(spawnedEntry.workspaceId);
			expect(frame.limit).toBe(10);
			const [session] = frame.sessions;
			expect(session).toBeDefined();
			// The exact SessionListEntry shape listWorkspaceSessions builds.
			expect(Object.keys(session!).sort()).toEqual([
				"cwd",
				"firstMessage",
				"id",
				"messageCount",
				"modifiedAt",
				"name",
				"path",
				"status",
			]);
			expect(session!.path).toBe(seeded);
			expect(session!.id).toBe("edge-ls");
			expect(session!.cwd).toBe(FAKE_CWD);
			expect(session!.messageCount).toBe(0);
			expect(session!.modifiedAt).toBeGreaterThan(0);
			expect(typeof session!.name).toBe("string");
			expect(session!.name).not.toBe("");
			browser.close();
		} finally {
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			__resetDirsFromEnvForTests();
		}
	});

	test("list_workspace_sessions honors an optional limit (default 10, clamped 1..200)", async () => {
		const agentDir = tempDir("omp-web-edge-ls-limit-agent-");
		const savedEnv = {
			PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
			OMP_PROFILE: process.env.OMP_PROFILE,
			PI_PROFILE: process.env.PI_PROFILE,
		};
		setAgentDir(agentDir);
		try {
			const sessionDir = SessionManager.getDefaultSessionDir(
				FAKE_CWD,
				agentDir,
				new FileSessionStorage(),
			);
			for (let i = 0; i < 12; i++) {
				writeFileSync(
					join(sessionDir, `s${i}.jsonl`),
					`${JSON.stringify({ type: "session", id: `edge-lim-${i}`, cwd: FAKE_CWD })}\n`,
				);
			}
			// id: [requested limit, effective limit echoed, rows returned]
			const cases: [number | undefined, number, number][] = [
				[undefined, 10, 10],
				[3, 3, 3],
				[200, 200, 12],
				[9999, 200, 12],
				[0, 1, 1],
				[-5, 1, 1],
			];
			for (const [requested, effective, rows] of cases) {
				// A fresh socket per ask keeps each answer unambiguous.
				const asker = await openBrowser(server.port);
				await asker.waitForFrame((f) => f.type === "roster", "roster");
				await asker.send({
					type: "list_workspace_sessions",
					id: `lim-${requested}`,
					workspaceId: spawnedEntry.workspaceId,
					...(requested !== undefined && { limit: requested }),
				});
				const frame = await asker.waitForFrame(
					(f) => f.type === "workspace_sessions",
					"workspace_sessions frame",
				);
				if (frame.type !== "workspace_sessions") throw new Error("expected workspace_sessions");
				expect(frame.limit).toBe(effective);
				expect(frame.sessions).toHaveLength(rows);
				asker.close();
			}
			const browser = await openBrowser(server.port);
			await browser.waitForFrame((f) => f.type === "roster", "roster");
			// A non-integer limit is refused, not coerced.
			await browser.send({
				type: "list_workspace_sessions",
				id: "lim-bad",
				workspaceId: spawnedEntry.workspaceId,
				limit: 1.5,
			} as never);
			const bad = await browser.waitForFrame((f) => f.type === "error", "error frame");
			if (bad.type !== "error") throw new Error("expected error");
			expect(bad.error).toContain("limit must be an integer");
			browser.close();
		} finally {
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			__resetDirsFromEnvForTests();
		}
	});

	test("list_workspace_sessions rejects an unknown session", async () => {
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		await browser.send({ type: "list_workspace_sessions", id: "ls2", workspaceId: "d-ghost" });
		const frame = await browser.waitForFrame((f) => f.type === "error", "error frame");
		if (frame.type !== "error") throw new Error("expected error");
		expect(frame.error).toContain("unknown session");
	});

	test("spawn_resume with a session file outside the worktree is refused", async () => {
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		// A path that can never appear in the worktree's session listing.
		await browser.send({
			type: "spawn_resume",
			id: "sr1",
			workspaceId: spawnedEntry.workspaceId,
			sessionFile: "/etc/passwd",
		});
		const frame = await browser.waitForFrame((f) => f.type === "error", "error frame");
		if (frame.type !== "error") throw new Error("expected error");
		expect(frame.error).toContain("not in this worktree");
		// Refused: the session stays asleep.
		expect(server.registry.get(spawnedEntry.workspaceId)?.status).toBe("asleep");
	});

	test("spawn_resume retries a clone whose callback never established (status error, stage failed)", async () => {
		// The roster's Retry button sends spawn_resume; the pair watcher leaves the
		// row at status "error", which the asleep-only gate used to refuse.
		const clone = server.registry.create({
			name: "retry-clone",
			cwd: join(tmp, "retry-clone-workspace"),
			project: "fake-proj",
			template: "local",
			status: "asleep",
			workspace: {
				kind: "clone",
				projectId: "p-none",
				profileId: "no-such-profile",
				desiredState: "running",
			},
		});
		server.registry.update(clone.workspaceId, {
			lifecycleStage: "failed",
			lifecycleError: "sandbox stopped before the callback pair established",
		});
		server.registry.setStatus(clone.workspaceId, "error", "stop and start to retry");
		const browser = await openBrowser(server.port);
		try {
			await browser.waitForFrame((f) => f.type === "roster", "roster");
			await browser.send({ type: "spawn_resume", id: "sr-retry", workspaceId: clone.workspaceId });
			const frame = await browser.waitForFrame((f) => f.type === "error", "error frame");
			if (frame.type !== "error") throw new Error("expected error");
			// Past the status gate: the wake reached the lifecycle service.
			expect(frame.error).not.toContain("is not asleep");
			expect(frame.error).toContain("no resolvable provider profile");
		} finally {
			browser.close();
			server.registry.remove(clone.workspaceId);
		}
	});

	test("spawn with a bad path answers a spawned frame carrying the error", async () => {
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		await browser.send({ type: "spawn", id: "sp-bad-path", cwd: join(tmp, "does-not-exist") });
		const frame = await browser.waitForFrame(
			(f) => f.type === "spawned" && f.id === "sp-bad-path",
			"spawned error",
		);
		if (frame.type !== "spawned") throw new Error("expected spawned");
		expect(frame.workspaceId).toBeUndefined();
		expect(frame.error).toContain("not a directory");
		// The refusal rides the spawn's own answer, never a second generic error frame.
		expect(browser.frames.some((f) => f.type === "error")).toBe(false);
	});

	test("spawn with a picked session file adds a second row on the cwd resuming it; an unlisted or already open pick is refused with no row", async () => {
		const agentDir = tempDir("omp-web-edge-spawn-pick-agent-");
		const savedEnv = {
			PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
			OMP_PROFILE: process.env.OMP_PROFILE,
			PI_PROFILE: process.env.PI_PROFILE,
		};
		// listWorkspaceSessions resolves the agent dir from the SDK's process-level state.
		setAgentDir(agentDir);
		const sibling = server.registry.create({
			name: "spawn-pick-sibling",
			cwd: FAKE_CWD,
			project: "fake-proj",
			template: "local",
			status: "asleep",
		});
		let created: string | undefined;
		try {
			const sessionDir = SessionManager.getDefaultSessionDir(
				FAKE_CWD,
				agentDir,
				new FileSessionStorage(),
			);
			const picked = join(sessionDir, "spawn-picked.jsonl");
			writeFileSync(
				picked,
				`${JSON.stringify({ type: "session", id: "spawn-picked", cwd: FAKE_CWD })}\n`,
			);
			const browser = await openBrowser(server.port);
			const bystander = await openBrowser(server.port);
			await browser.waitForFrame((f) => f.type === "roster", "roster");
			await bystander.waitForFrame((f) => f.type === "roster", "bystander roster");
			const before = server.registry.list().length;

			// A file outside the cwd's session listing: refused, no row.
			await browser.send({
				type: "spawn",
				id: "sp-unlisted",
				cwd: FAKE_CWD,
				sessionFile: "/etc/passwd",
			});
			const unlisted = await browser.waitForFrame(
				(f) => f.type === "spawned" && f.id === "sp-unlisted",
				"unlisted spawned",
			);
			expect(unlisted).toEqual({
				type: "spawned",
				id: "sp-unlisted",
				error: "session file not in this worktree: /etc/passwd",
			});
			expect(server.registry.list()).toHaveLength(before);

			// A listed file: a new row on the same cwd, resuming that file.
			const inits = spawnInits.length;
			await browser.send({ type: "spawn", id: "sp-picked", cwd: FAKE_CWD, sessionFile: picked });
			const answer = await browser.waitForFrame(
				(f) => f.type === "spawned" && f.id === "sp-picked",
				"picked spawned",
			);
			if (answer.type !== "spawned") throw new Error("expected spawned");
			expect(answer.error).toBeUndefined();
			created = answer.workspaceId;
			if (created === undefined) throw new Error("spawned carries no workspaceId");
			expect(spawnInits.length).toBe(inits + 1);
			expect(server.registry.list()).toHaveLength(before + 1);
			const row = server.registry.get(created);
			expect(row?.cwd).toBe(realpathSync(FAKE_CWD));
			expect(row?.lastSessionFile).toBe(picked);
			expect(row?.lastSessionPersisted).toBe(true);
			expect(row?.status).not.toBe("asleep");

			// The same pick again: already open in the live row, refused, no row.
			await browser.send({ type: "spawn", id: "sp-open", cwd: FAKE_CWD, sessionFile: picked });
			const open = await browser.waitForFrame(
				(f) => f.type === "spawned" && f.id === "sp-open",
				"already open spawned",
			);
			expect(open).toEqual({
				type: "spawned",
				id: "sp-open",
				error: `session already open in ${created}: ${picked}`,
			});
			expect(server.registry.list()).toHaveLength(before + 1);

			// Resuming it in an asleep sibling row of the cwd is refused the same way.
			await browser.send({
				type: "spawn_resume",
				id: "sr-open",
				workspaceId: sibling.workspaceId,
				sessionFile: picked,
			});
			const refused = await browser.waitForFrame(
				(f) => f.type === "error" && f.error.includes("already open"),
				"already open spawn_resume error",
			);
			if (refused.type !== "error") throw new Error("expected error");
			expect(refused.error).toBe(`session already open in ${created}: ${picked}`);
			expect(server.registry.get(sibling.workspaceId)?.status).toBe("asleep");

			// spawned is unicast: a second browser never sees it.
			expect(bystander.frames.some((f) => f.type === "spawned")).toBe(false);
			browser.close();
			bystander.close();
		} finally {
			server.registry.remove(sibling.workspaceId);
			if (created !== undefined) {
				dropSession(created);
				await server.lifecycle.stop(created);
				server.registry.remove(created);
			}
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			__resetDirsFromEnvForTests();
		}
	});

	test("spawn passes the request to lifecycle.spawnHost and ignores unknown fields", async () => {
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		const before = spawnInits.length;
		spawnedByEdge = null; // the wait below must observe the NEW spawn
		await browser.send({ type: "spawn", cwd: FAKE_CWD, unknownField: ["x"] });
		// the real host runtime runs underneath: wait until the child pairs ready.
		await waitFor(
			() =>
				spawnedByEdge && server.registry.get(spawnedByEdge.workspaceId)?.status === "ready"
					? "ready"
					: null,
			4000,
			"spawn ready",
		);
		expect(spawnInits.length).toBe(before + 1);
		const init = spawnInits[spawnInits.length - 1];
		expect(init).toEqual({ cwd: FAKE_CWD, template: undefined });
	});

	test("commands outside the browser allowlist are rejected with the edge error frame", async () => {
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		// The mux-era commands and detach were removed from the protocol. A
		// stale client sending them, or any other non-allowlisted type, must
		// get the edge rejection instead of a session forward. The removed type
		// names are assembled so the identifiers never appear in this file.
		const removedMuxTypes = ["create_", "close_", "list_live_"].map((prefix) =>
			prefix === "list_live_" ? `${prefix}sessions` : `${prefix}session`,
		);
		for (const type of [...removedMuxTypes, "detach", "bogus_command"]) {
			await browser.send({ type });
			const frame = await browser.waitForFrame(
				(f) => f.type === "error" && f.error === "fleet edge: use spawn/stop/roster",
				`rejection error for ${type}`,
			);
			expect(frame.type).toBe("error");
		}
	});

	test("attach primes over the callback pair with the scope stamp applied, and forwards calls verbatim", async () => {
		browserA = await openBrowser(server.port);
		await browserA.waitForFrame((f) => f.type === "roster", "roster");
		streamA = await attachBrowser(browserA, remoteSession, remoteEntry.workspaceId);
		// Priming is forwarded with the edge's scope stamp (the roster workspace id).
		await browserA.waitForFrame(
			(f) => f.type === "history" && f.scope === remoteEntry.workspaceId,
			"history",
		);
		await browserA.waitForFrame(
			(f) => f.type === "state" && f.scope === remoteEntry.workspaceId,
			"state",
		);
		await browserA.waitForFrame(
			(f) => f.type === "available_commands" && f.scope === remoteEntry.workspaceId,
			"available_commands",
		);
		await browserA.waitForFrame((f) => f.type === "ready", "ready");
		// The proto-gated hello_ok is FORWARDED so the browser's own proto
		// check runs on the edge stream too.
		const hello = await browserA.waitForFrame((f) => f.type === "hello_ok", "hello_ok");
		expect((hello as { proto?: unknown }).proto).toBe(OMP_PROTO);
		// Every forwarded session-scoped frame carries the scope stamp.
		for (const f of browserA.frames) {
			if ("scope" in f) expect(f.scope).toBe(remoteEntry.workspaceId);
		}

		// The call reaches the session once, on this browser's stream, verbatim.
		await browserA.send({ type: "call", id: "c1", method: "prompt", args: ["hello"] });
		await waitFor(
			() => (commandsWithId(remoteSession, "c1").length > 0 ? "c1" : null),
			5000,
			"call c1 at session",
		);
		const forwarded = commandsWithId(remoteSession, "c1");
		expect(forwarded).toHaveLength(1);
		expect(forwarded[0].streamId).toBe(streamA);
		expect(forwarded[0].payload).toEqual({
			type: "call",
			id: "c1",
			method: "prompt",
			args: ["hello"],
		});
		remoteSession.send(streamA, "frame", { type: "call_result", id: "c1", ok: true });
		const result = await browserA.waitForFrame(
			(f) => f.type === "call_result" && f.id === "c1",
			"call_result c1",
		);
		if (result.type !== "call_result") throw new Error("expected call_result");
		expect(result.ok).toBe(true);
		await sleep(200);
		expect(browserA.frames.filter((f) => f.type === "call_result" && f.id === "c1")).toHaveLength(
			1,
		);
		// A live skills_changed push reaches the browser stamped with the workspace id.
		remoteSession.send(streamA, "frame", {
			type: "skills_changed",
			state: { skills: [], warnings: [] },
		});
		const skills = await browserA.waitForFrame(
			(f) => f.type === "skills_changed",
			"skills_changed",
		);
		expect("scope" in skills ? skills.scope : undefined).toBe(remoteEntry.workspaceId);
	});

	test("a second browser gets an independent pipe, and answers reach only the browser that forwarded the command", async () => {
		browserB = await openBrowser(server.port);
		await browserB.waitForFrame((f) => f.type === "roster", "roster");
		streamB = await attachBrowser(browserB, remoteSession, remoteEntry.workspaceId);
		expect(streamB).not.toBe(streamA);
		await browserB.waitForFrame(
			(f) => f.type === "history" && f.scope === remoteEntry.workspaceId,
			"history B",
		);

		await browserA.send({ type: "call", id: "a2", method: "getQueuedMessages" });
		await browserB.send({ type: "call", id: "b2", method: "getQueuedMessages" });
		await waitFor(
			() =>
				commandsWithId(remoteSession, "a2").length > 0 &&
				commandsWithId(remoteSession, "b2").length > 0
					? "both"
					: null,
			5000,
			"a2 and b2 at session",
		);
		// The session broadcasts its answer to every stream it has open, the way
		// a real session does; the fleet must still deliver a2's answer only to A.
		const answerA2 = { type: "call_result", id: "a2", ok: true };
		remoteSession.send(streamA, "frame", answerA2);
		remoteSession.send(streamB, "frame", answerA2);
		remoteSession.send(streamB, "frame", { type: "call_result", id: "b2", ok: true });
		await browserA.waitForFrame((f) => f.type === "call_result" && f.id === "a2", "a2 result");
		await browserB.waitForFrame((f) => f.type === "call_result" && f.id === "b2", "b2 result");
		await sleep(200);
		expect(browserA.frames.filter((f) => f.type === "call_result" && f.id === "a2")).toHaveLength(
			1,
		);
		expect(browserB.frames.some((f) => f.type === "call_result" && f.id === "a2")).toBe(false);
	});

	test("a browser close parks its pipe for a resume and leaves the other browser's pipe working", async () => {
		// The drop keeps the session channel (the client's ring keeps feeding from
		// it, a returning socket may adopt it); the other browser is unaffected.
		browserA.close();
		await sleep(300);
		expect(controlsOf(remoteSession, "stream_close").some((e) => e.streamId === streamA)).toBe(
			false,
		);
		expect(
			browserA.frames.some((f) => f.type === "error" && f.error === "session connection lost"),
		).toBe(false);
		// The other browser still forwards and receives over its own stream.
		await browserB.send({ type: "call", id: "b3", method: "getQueuedMessages" });
		await waitFor(
			() => (commandsWithId(remoteSession, "b3").length > 0 ? "b3" : null),
			5000,
			"b3 at session",
		);
		remoteSession.send(streamB, "frame", { type: "call_result", id: "b3", ok: true });
		await browserB.waitForFrame((f) => f.type === "call_result" && f.id === "b3", "b3 result");
		expect(controlsOf(remoteSession, "stream_close").some((e) => e.streamId === streamB)).toBe(
			false,
		);
	});

	test("an unattached call fails fast with an id-keyed call_result, not a bare error frame", async () => {
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		// No attach: the session-less forward must answer the call BY ID so the
		// client's pending call() promise settles instead of hanging 30s.
		await browser.send({ type: "call", id: "c-unattached", method: "prompt", args: ["hi"] });
		const result = await browser.waitForFrame(
			(f) => f.type === "call_result" && f.id === "c-unattached",
			"call_result c-unattached",
		);
		if (result.type !== "call_result") throw new Error("expected call_result");
		expect(result.ok).toBe(false);
		expect(result.error).toContain("not attached");
		// No global error frame rides along for this call.
		expect(
			browser.frames.some((f) => f.type === "error" && String(f.error).includes("not attached")),
		).toBe(false);
	});

	test("a replayed call whose first forward reached the session never answers 'not attached' once the pair drops (REV-14)", async () => {
		// The first POST was written to the session, which may have applied it.
		// The pair then drops before the answer, and the browser re-POSTs the
		// same id. "not attached" would read as "not applied"; the outcome is
		// unknown and the answer must say so.
		const row = enrollRow("late-replay");
		const id = row.workspaceId;
		// A long redial backoff keeps the pair down while the replay is sent.
		const session = startCallbackSession({
			url: fleetUrl(),
			workspaceId: id,
			generation: row.generation,
			token: row.token,
			redialMinMs: 3000,
			redialMaxMs: 3000,
		});
		sessionsById.set(id, session);
		await session.waitConnected(10_000);
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		await attachBrowser(browser, session, id);

		const call = { type: "call", id: "late-stage-1", method: "gitStage", args: [{ paths: ["a"] }] };
		await browser.send(call);
		await waitFor(
			() => (commandsWithId(session, "late-stage-1").length > 0 ? "sent" : null),
			5000,
			"late-stage-1 at the session",
		);
		// The pair drops before the session's answer reaches the fleet.
		session.dropLegs();
		await waitFor(
			() => (server.transport.pairStatus(id).paired ? null : "down"),
			5000,
			"pair down",
		);
		await browser.send(call);
		const result = await browser.waitForFrame(
			(f) => f.type === "call_result" && f.id === "late-stage-1",
			"call_result late-stage-1",
		);
		if (result.type !== "call_result") throw new Error("expected call_result");
		expect(result.ok).toBe(false);
		expect(result.error).not.toContain("not attached");
		expect(result.error).toContain("may have been applied");
		// The replay never re-dispatched: the session saw the command exactly once.
		expect(commandsWithId(session, "late-stage-1")).toHaveLength(1);
	});

	test("clientId rebind closes the previous live stream and broadcasts the roster exactly once", async () => {
		const sharedId = crypto.randomUUID();
		const oldBrowser = new BrowserSocket(server.port, sharedId);
		allBrowsers.push(oldBrowser);
		await oldBrowser.open();
		await oldBrowser.waitForFrame((f) => f.type === "roster", "roster");
		const oldStream = await attachBrowser(oldBrowser, remoteSession, remoteEntry.workspaceId);

		// Rebind: a SECOND /ws dial with the SAME clientId while the old
		// socket is still live.
		const newBrowser = new BrowserSocket(server.port, sharedId);
		allBrowsers.push(newBrowser);
		await newBrowser.open();
		await newBrowser.waitForFrame((f) => f.type === "roster", "roster");

		// The old socket is replaced (closed 1000) and its pipe closes.
		expect((await oldBrowser.end(5000)).code).toBe(1000);
		await waitFor(
			() =>
				controlsOf(remoteSession, "stream_close").some((e) => e.streamId === oldStream)
					? "closed"
					: null,
			5000,
			"old pipe closed after rebind",
		);

		// A broadcast after the rebind reaches the new stream EXACTLY once. A
		// registry mutation broadcasts a roster_delta (the full roster rides
		// priming only), so count exactly those.
		const oldFramesAtEnd = oldBrowser.frames.length;
		const seenBefore = newBrowser.frames.length;
		server.registry.update(remoteEntry.workspaceId, {});
		await waitFor(
			() => newBrowser.frames.slice(seenBefore).find((f) => f.type === "roster_delta") ?? null,
			5000,
			"roster broadcast after rebind",
		);
		await sleep(200);
		const dups = newBrowser.frames.slice(seenBefore).filter((f) => f.type === "roster_delta");
		expect(dups).toHaveLength(1);
		// The old stream is dead: it received nothing after its teardown.
		expect(oldBrowser.frames.length).toBe(oldFramesAtEnd);
		oldBrowser.close();
		newBrowser.close();
	});

	test("attach to an asleep spawned session respawns it, waits for the pair, then pipes", async () => {
		// Its own asleep entry: spawnedEntry carries a refused pick from the
		// test above, and a refused pick blocks any attach that would wake it.
		const fresh = server.registry.create({
			name: "spawned-fresh",
			cwd: FAKE_CWD,
			project: "fake-proj",
			template: "local",
			status: "asleep",
		});
		const browserC = await openBrowser(server.port);
		await browserC.waitForFrame((f) => f.type === "roster", "roster");
		const respawnsBefore = respawns;
		const session = sessionsById.get(fresh.workspaceId);
		// Nothing has paired this entry yet: the session is created by the respawn.
		expect(session).toBeUndefined();
		await browserC.send({ type: "attach", workspaceId: fresh.workspaceId });
		await primeAttach(browserC, fresh.workspaceId);
		expect(respawns).toBe(respawnsBefore + 1);
		expect(server.registry.get(fresh.workspaceId)?.status).toBe("ready");
		const paired = sessionsById.get(fresh.workspaceId);
		if (!paired) throw new Error("spawned session did not pair");
		await awaitNewStream(paired, 0);
		await browserC.waitForFrame(
			(f) => f.type === "history" && f.scope === fresh.workspaceId,
			"history C",
		);
		browserC.close();
	});

	test("spawn_resume then attach wakes an asleep spawned session exactly once", async () => {
		const entry = server.registry.list().find((e) => e.name === "spawned2");
		if (!entry) throw new Error("spawned2 missing");
		expect(entry.status).toBe("asleep");
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		const respawnsBefore = respawns;
		// The roster UI sends these back-to-back; the edge must serialize them.
		await browser.send({ type: "spawn_resume", workspaceId: entry.workspaceId });
		await browser.send({ type: "attach", workspaceId: entry.workspaceId });
		await primeAttach(browser, entry.workspaceId);
		expect(respawns).toBe(respawnsBefore + 1);
		expect(server.registry.get(entry.workspaceId)?.status).toBe("ready");
	});

	test("a second no-pick spawn_resume while the first wake is connecting is idempotent: no error, one start", async () => {
		// A reload's deep-link restore sends spawn_resume + attach, and the row's
		// wake click sends a second spawn_resume before the roster shows the
		// status change. The second must join the wake, not toast "not asleep".
		const entry = server.registry.create({
			name: "spawned-double-wake",
			cwd: FAKE_CWD,
			project: "fake-proj",
			template: "local",
			status: "asleep",
		});
		const origStart = server.lifecycle.start;
		let starts = 0;
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		server.lifecycle.start = async (workspaceId: string, opts?: StartOptions) => {
			starts++;
			// The lifecycle publishes "connecting" while the host boots.
			server.registry.setStatus(workspaceId, "connecting");
			await gate;
			await origStart.call(server.lifecycle, workspaceId, opts);
		};
		const browser = await openBrowser(server.port);
		try {
			await browser.waitForFrame((f) => f.type === "roster", "roster");
			await browser.send({ type: "spawn_resume", id: "dw1", workspaceId: entry.workspaceId });
			await waitFor(
				() => (server.registry.get(entry.workspaceId)?.status === "connecting" ? true : null),
				5000,
				"first wake connecting",
			);
			await browser.send({ type: "spawn_resume", id: "dw2", workspaceId: entry.workspaceId });
			await sleep(200);
			expect(browser.frames.filter((f) => f.type === "error")).toEqual([]);
			release();
			await waitFor(
				() => (server.registry.get(entry.workspaceId)?.status === "ready" ? true : null),
				5000,
				"woken ready",
			);
			await sleep(100);
			expect(browser.frames.filter((f) => f.type === "error")).toEqual([]);
			expect(starts).toBe(1);
		} finally {
			release();
			server.lifecycle.start = origStart;
			dropSession(entry.workspaceId);
			browser.close();
		}
	});

	test("a picked spawn_resume on a connecting row still errors and starts nothing", async () => {
		// A running (or booting) session cannot honor a different pick.
		const entry = server.registry.create({
			name: "spawned-connecting-picked",
			cwd: FAKE_CWD,
			project: "fake-proj",
			template: "local",
			status: "connecting",
		});
		const respawnsBefore = respawns;
		const browser = await openBrowser(server.port);
		try {
			await browser.waitForFrame((f) => f.type === "roster", "roster");
			await browser.send({
				type: "spawn_resume",
				id: "pc1",
				workspaceId: entry.workspaceId,
				sessionFile: "/etc/passwd",
			});
			const frame = await browser.waitForFrame((f) => f.type === "error", "error frame");
			if (frame.type !== "error") throw new Error("expected error");
			expect(frame.error).toBe(`session ${entry.workspaceId} is not asleep (status connecting)`);
			expect(respawns).toBe(respawnsBefore);
		} finally {
			server.registry.remove(entry.workspaceId);
			browser.close();
		}
	});

	test("a picked spawn_resume that lost to a running wake does not poison a later wake attach", async () => {
		// The pick errors "not asleep (status connecting)" because the row is
		// running: there is no pending pick for a later attach to protect. Once
		// the session sleeps again, a plain attach must wake it, not fail with
		// that stale status text.
		const entry = server.registry.create({
			name: "spawned-stale-refusal",
			cwd: FAKE_CWD,
			project: "fake-proj",
			template: "local",
			status: "asleep",
		});
		const origStart = server.lifecycle.start;
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let starts = 0;
		server.lifecycle.start = async (workspaceId: string, opts?: StartOptions) => {
			starts++;
			server.registry.setStatus(workspaceId, "connecting");
			await gate;
			await origStart.call(server.lifecycle, workspaceId, opts);
		};
		const browser = await openBrowser(server.port);
		try {
			await browser.waitForFrame((f) => f.type === "roster", "roster");
			// The first wake is an attach (not tracked as a pending spawn_resume),
			// so the pick below is judged against the connecting row at once.
			await browser.send({ type: "attach", id: "at-first", workspaceId: entry.workspaceId });
			await waitFor(
				() => (server.registry.get(entry.workspaceId)?.status === "connecting" ? true : null),
				5000,
				"first wake connecting",
			);
			await browser.send({
				type: "spawn_resume",
				id: "sr2",
				workspaceId: entry.workspaceId,
				sessionFile: "/etc/passwd",
			});
			const frame = await browser.waitForFrame((f) => f.type === "error", "error frame");
			if (frame.type !== "error") throw new Error("expected error");
			expect(frame.error).toBe(`session ${entry.workspaceId} is not asleep (status connecting)`);
			release();
			// "ready" is published by the lifecycle before the test plays the child's
			// dial, so it does not mean the wake finished. The first attach's wake
			// resolves on the pair, and its pipe opens right after: that stream_open
			// proves the wake is done. Stopping earlier leaves the wake in flight
			// (waiting out its pair timeout), and the later attach would join it.
			const first = await waitFor(
				() =>
					server.transport.pairStatus(entry.workspaceId).paired
						? (sessionsById.get(entry.workspaceId) ?? null)
						: null,
				5000,
				"first wake paired",
			);
			await awaitNewStream(first, 0);
			// The session goes back to sleep the way a user does it: the stop frame
			// runs lifecycle.stop, which kills the host and closes the pair. Merely
			// dropping the test's socket and flipping the status would race the
			// edge noticing the close: the waker still sees the stale pair as
			// paired, returns without a start, and the attach never wakes anything.
			await browser.send({ type: "stop", id: "sr-stop", workspaceId: entry.workspaceId });
			await waitFor(
				() =>
					server.registry.get(entry.workspaceId)?.status === "asleep" &&
					!server.transport.pairStatus(entry.workspaceId).paired
						? true
						: null,
				5000,
				"stopped: asleep with the pair down",
			);
			dropSession(entry.workspaceId);
			await browser.send({ type: "attach", id: "at-stale", workspaceId: entry.workspaceId });
			try {
				await waitFor(
					() => {
						const failed = browser.frames.find(
							(f) => f.type === "attach_result" && f.id === "at-stale" && !f.ok,
						);
						if (failed) throw new Error(`attach refused: ${JSON.stringify(failed)}`);
						return sessionsById.has(entry.workspaceId) ? true : null;
					},
					5000,
					"attach to wake the stopped session",
				);
			} catch (err) {
				const frames = browser.frames.map((f) =>
					JSON.stringify({
						type: f.type,
						id: "id" in f ? f.id : undefined,
						error: "error" in f ? f.error : undefined,
					}),
				);
				throw new Error(
					`${(err as Error).message}; status=${server.registry.get(entry.workspaceId)?.status} starts=${starts} paired=${server.transport.pairStatus(entry.workspaceId).paired} frames=[${frames.join(", ")}]`,
				);
			}
			// The wake started the host a second time, on the plain attach.
			expect(starts).toBe(2);
		} finally {
			release();
			server.lifecycle.start = origStart;
			dropSession(entry.workspaceId);
			browser.close();
		}
	});

	test("a later attach supersedes an earlier attach whose wake is still in flight: the browser ends on the later session", async () => {
		// Click an asleep row, then a ready row before the first wake finishes.
		// The first attach's wake completes last; it must not open its pipe on
		// the same browser stream, or the browser would end on the wrong session.
		const asleep = server.registry.create({
			name: "spawned-superseded",
			cwd: FAKE_CWD,
			project: "fake-proj",
			template: "local",
			status: "asleep",
		});
		const origStart = server.lifecycle.start;
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		server.lifecycle.start = async (workspaceId: string, opts?: StartOptions) => {
			server.registry.setStatus(workspaceId, "connecting");
			await gate;
			await origStart.call(server.lifecycle, workspaceId, opts);
		};
		const browser = await openBrowser(server.port);
		try {
			await browser.waitForFrame((f) => f.type === "roster", "roster");
			await browser.send({ type: "attach", id: "sup-a", workspaceId: asleep.workspaceId });
			await waitFor(
				() => (server.registry.get(asleep.workspaceId)?.status === "connecting" ? true : null),
				5000,
				"first wake connecting",
			);
			// The user's last choice: an already paired row, attached at once.
			const seen = controlsOf(remoteSession, "stream_open").length;
			await browser.send({ type: "attach", id: "sup-b", workspaceId: remoteEntry.workspaceId });
			const streamId = await awaitNewStream(remoteSession, seen);
			primeStream(remoteSession, streamId);
			await browser.waitForFrame(
				(f) => f.type === "attached" && f.scope === remoteEntry.workspaceId,
				`attached ${remoteEntry.workspaceId}`,
			);
			// Now the first wake completes.
			release();
			const result = await waitFor(
				() => browser.frames.find((f) => f.type === "attach_result" && f.id === "sup-a") ?? null,
				5000,
				"attach_result sup-a",
			).catch((err: Error) => {
				const frames = browser.frames.map((f) =>
					JSON.stringify({
						type: f.type,
						id: "id" in f ? f.id : undefined,
						workspaceId: "workspaceId" in f ? f.workspaceId : undefined,
						scope: "scope" in f ? f.scope : undefined,
						ok: "ok" in f ? f.ok : undefined,
						error: "error" in f ? f.error : undefined,
					}),
				);
				throw new Error(`${err.message}; frames=[${frames.join(", ")}]`);
			});
			if (result.type !== "attach_result") throw new Error("expected attach_result");
			expect({ ok: result.ok, error: result.error }).toEqual({
				ok: false,
				error: "attach superseded",
			});
			// The superseded wake still completes, but never binds a pipe to the browser.
			await waitFor(
				() => (sessionsById.has(asleep.workspaceId) ? true : null),
				5000,
				"superseded wake paired",
			);
			await sleep(200);
			const woken = sessionsById.get(asleep.workspaceId)!;
			expect(controlsOf(woken, "stream_open")).toHaveLength(0);
			const attached = browser.frames
				.filter((f) => f.type === "attached")
				.map((f) => (f.type === "attached" ? f.scope : undefined));
			expect(attached).toEqual([remoteEntry.workspaceId]);
			// The browser's pipe is still B's: a call reaches B's session.
			await browser.send({ type: "call", id: "sup-call", method: "getQueuedMessages" });
			await waitFor(
				() => (commandsWithId(remoteSession, "sup-call").length > 0 ? true : null),
				5000,
				"call sup-call at the later session",
			);
		} finally {
			release();
			server.lifecycle.start = origStart;
			dropSession(asleep.workspaceId);
			browser.close();
		}
	});

	test("spawn_resume with a picked session then attach resumes the PICKED session once", async () => {
		// The roster UI fires spawn_resume {sessionFile} and attach back-to-back.
		// spawn_resume validates the pick against the worktree listing (async disk
		// read) before waking; an attach that wakes first would respawn on
		// lastSessionFile and silently drop the pick.
		const agentDir = tempDir("omp-web-edge-agentdir-");
		const savedEnv = {
			PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
			OMP_PROFILE: process.env.OMP_PROFILE,
			PI_PROFILE: process.env.PI_PROFILE,
		};
		// listWorkspaceSessions resolves the agent dir from the SDK's process-level
		// state (the edge has no per-call seam), so point it at the temp dir for
		// this test only and restore it exactly afterwards.
		setAgentDir(agentDir);
		const origRespawn = server.lifecycle.start;
		const resumeFiles: Array<string | undefined> = [];
		server.lifecycle.start = async (workspaceId: string, opts?: StartOptions) => {
			resumeFiles.push(opts?.resume);
			await origRespawn.call(server.lifecycle, workspaceId, opts);
		};
		try {
			const sessionDir = SessionManager.getDefaultSessionDir(
				FAKE_CWD,
				agentDir,
				new FileSessionStorage(),
			);
			const picked = join(sessionDir, "picked.jsonl");
			writeFileSync(
				picked,
				`${JSON.stringify({ type: "session", id: "picked", cwd: FAKE_CWD })}\n`,
			);
			const entry = server.registry.create({
				name: "spawned-picked",
				cwd: FAKE_CWD,
				project: "fake-proj",
				template: "local",
				status: "asleep",
				lastSessionFile: join(sessionDir, "last.jsonl"),
			});
			const browser = await openBrowser(server.port);
			await browser.waitForFrame((f) => f.type === "roster", "roster");
			await browser.send({
				type: "spawn_resume",
				workspaceId: entry.workspaceId,
				sessionFile: picked,
			});
			await browser.send({ type: "attach", workspaceId: entry.workspaceId });
			await primeAttach(browser, entry.workspaceId);
			// Exactly one respawn, and on the PICKED file rather than lastSessionFile.
			expect(resumeFiles).toEqual([picked]);
			expect(server.registry.get(entry.workspaceId)?.status).toBe("ready");
			dropSession(entry.workspaceId);
		} finally {
			server.lifecycle.start = origRespawn;
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			__resetDirsFromEnvForTests();
		}
	});

	test("resuming the OLDEST of 12 sessions resumes that session; a refused pick fails the attach", async () => {
		// The picker lists up to 200 sessions but spawn_resume used to validate
		// against the 10 newest: an older pick was refused, then the attach woke
		// the session on lastSessionFile (a different session).
		const agentDir = tempDir("omp-web-edge-agentdir-");
		const savedEnv = {
			PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
			OMP_PROFILE: process.env.OMP_PROFILE,
			PI_PROFILE: process.env.PI_PROFILE,
		};
		setAgentDir(agentDir);
		const origRespawn = server.lifecycle.start;
		const resumeFiles: Array<string | undefined> = [];
		server.lifecycle.start = async (workspaceId: string, opts?: StartOptions) => {
			resumeFiles.push(opts?.resume);
			await origRespawn.call(server.lifecycle, workspaceId, opts);
		};
		try {
			const sessionDir = SessionManager.getDefaultSessionDir(
				FAKE_CWD,
				agentDir,
				new FileSessionStorage(),
			);
			const now = Date.now();
			const files: string[] = [];
			for (let i = 0; i < 12; i++) {
				const file = join(sessionDir, `old-${i}.jsonl`);
				writeFileSync(
					file,
					`${JSON.stringify({ type: "session", id: `old-${i}`, cwd: FAKE_CWD })}\n`,
				);
				// old-0 is the oldest, old-11 the newest: old-0 is outside the 10 newest.
				const when = new Date(now - (12 - i) * 60_000);
				utimesSync(file, when, when);
				files.push(file);
			}
			const entry = server.registry.create({
				name: "spawned-oldest",
				cwd: FAKE_CWD,
				project: "fake-proj",
				template: "local",
				status: "asleep",
				lastSessionFile: files[11],
			});
			const browser = await openBrowser(server.port);
			await browser.waitForFrame((f) => f.type === "roster", "roster");
			// A refused pick fails the attach that follows; it must not wake lastSessionFile.
			await browser.send({
				type: "spawn_resume",
				workspaceId: entry.workspaceId,
				sessionFile: "/etc/passwd",
			});
			await browser.send({ type: "attach", id: "at-refused", workspaceId: entry.workspaceId });
			const failed = await browser.waitForFrame(
				(f) => f.type === "attach_result" && f.id === "at-refused",
				"refused attach result",
			);
			expect(failed).toMatchObject({ ok: false });
			expect(JSON.stringify(failed)).toContain("not in this worktree");
			expect(resumeFiles).toEqual([]);
			expect(server.registry.get(entry.workspaceId)?.status).toBe("asleep");
			// A second attach after the refused pick must fail the same way: it
			// must not wake the session on lastSessionFile.
			await browser.send({
				type: "attach",
				id: "at-refused-again",
				workspaceId: entry.workspaceId,
			});
			const again = await browser.waitForFrame(
				(f) => f.type === "attach_result" && f.id === "at-refused-again",
				"second refused attach result",
			);
			expect(again).toMatchObject({ ok: false });
			expect(JSON.stringify(again)).toContain("not in this worktree");
			expect(resumeFiles).toEqual([]);
			expect(server.registry.get(entry.workspaceId)?.status).toBe("asleep");
			// The oldest session is a valid pick: it resumes exactly that file.
			await browser.send({
				type: "spawn_resume",
				workspaceId: entry.workspaceId,
				sessionFile: files[0],
			});
			await browser.send({ type: "attach", id: "at-oldest", workspaceId: entry.workspaceId });
			await primeAttach(browser, entry.workspaceId);
			expect(resumeFiles).toEqual([files[0]]);
			dropSession(entry.workspaceId);
		} finally {
			server.lifecycle.start = origRespawn;
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			__resetDirsFromEnvForTests();
		}
	});

	test("GET /ctl/sessions/{id}/stderr returns text for every known row", async () => {
		for (const workspaceId of [spawnedEntry.workspaceId, remoteEntry.workspaceId]) {
			const res = await fetch(`${fleetUrl()}/ctl/sessions/${workspaceId}/stderr`);
			expect(res.status).toBe(200);
			const body = (await res.json()) as { text?: unknown };
			expect(typeof body.text).toBe("string");
		}
	});

	test("tokens never appear in any roster frame", async () => {
		const rosters = allBrowsers.flatMap((b) => b.frames.filter((f) => f.type === "roster"));
		expect(rosters.length).toBeGreaterThan(0);
		for (const frame of rosters) {
			expect(JSON.stringify(frame)).not.toContain(FAKE_TOKEN);
			const { entries } = asRoster(frame);
			for (const d of entries) {
				expect(d).not.toHaveProperty("token");
				expect(d).not.toHaveProperty("endpoint");
			}
		}
	});

	test("static dist serving falls back to the placeholder page", async () => {
		const root = await fetch(`${fleetUrl()}/`);
		expect(root.status).toBe(200);
		expect(root.headers.get("content-type") ?? "").toContain("text/html");
		const probe = await fetch(`${fleetUrl()}/__omp_web_placeholder_probe__`);
		expect(probe.status).toBe(200);
		expect(await probe.text()).toContain("omp-web");
	});

	test("GET /ctl/debug reports each session's callback pair state without tokens or endpoints", async () => {
		const pending = enrollRow("debug-unpaired");
		const res = await fetch(`${fleetUrl()}/ctl/debug`);
		expect(res.status).toBe(200);
		const text = await res.text();
		const body = JSON.parse(text) as {
			sessions: Array<{
				workspaceId: string;
				pair?: { enrolled: boolean; paired: boolean; authorizedGeneration: number | null };
			}>;
		};
		const paired = body.sessions.find((s) => s.workspaceId === remoteEntry.workspaceId);
		expect(paired?.pair).toMatchObject({ enrolled: true, paired: true });
		expect(typeof paired?.pair?.authorizedGeneration).toBe("number");
		const unpaired = body.sessions.find((s) => s.workspaceId === pending.workspaceId);
		expect(unpaired?.pair).toMatchObject({ enrolled: true, paired: false });
		expect(text).not.toContain(pending.token);
		expect(text).not.toContain(FAKE_TOKEN);
		for (const session of body.sessions) {
			expect(session).not.toHaveProperty("token");
			expect(session).not.toHaveProperty("endpoint");
		}
	});

	test("aggregated daemons: merged frames are broadcast on update and on browser open", async () => {
		// A second spawned session with a different cwd; the spawn override pairs it.
		const spawnedB = await server.lifecycle.spawnHost({
			cwd: OTHER_CWD,
			name: "daemons-b",
			template: "local",
		});
		sessionsBId = spawnedB.workspaceId;
		const sessionB = sessionsById.get(sessionsBId)!;
		await waitFor(
			() => (server.registry.get(sessionsBId)?.status === "ready" ? "ready" : null),
			5000,
			"second session ready",
		);
		// A browser open BEFORE the rosters arrive observes the update broadcast.
		const funnel = await openBrowser(server.port);
		await funnel.waitForFrame((f) => f.type === "roster", "roster");
		// The first session (cwd FAKE_CWD) reports its own roster; the second
		// (cwd OTHER_CWD) reports its own PLUS a cross-cwd entry for FAKE_CWD.
		remoteSession.send(CALLBACK_CONTROL_STREAM_ID, "frame", {
			type: "daemons",
			daemons: [
				daemonInfo("hub-a", FAKE_CWD, { pid: 1111 }),
				daemonInfo("shared", FAKE_CWD, { pid: 1112 }),
			],
		});
		sessionB.send(CALLBACK_CONTROL_STREAM_ID, "frame", {
			type: "daemons",
			daemons: [
				daemonInfo("hub-b", OTHER_CWD, { pid: 2221 }),
				daemonInfo("shared", FAKE_CWD, { pid: 2222 }),
				daemonInfo("only-b", OTHER_CWD, { pid: 2223 }),
			],
		});
		const updated = await funnel.waitForFrame(
			(f) => f.type === "daemons" && f.daemons.some((d) => d.name === "only-b"),
			"merged daemons frame on update",
		);
		if (updated.type !== "daemons") throw new Error("expected daemons");
		// Cross-session merge on the wire: both sessions' entries land in ONE frame.
		expect(updated.daemons.map((d) => d.name).sort()).toEqual([
			"hub-a",
			"hub-b",
			"only-b",
			"shared",
		]);
		funnel.close();
		// A browser opened afterwards is primed with the merged cache.
		daemonsBrowser = await openBrowser(server.port);
		const primed = await daemonsBrowser.waitForFrame(
			(f) => f.type === "daemons" && f.daemons.some((d) => d.name === "hub-b"),
			"merged daemons on open",
		);
		if (primed.type !== "daemons") throw new Error("expected daemons");
		expect(primed.daemons.map((d) => d.name).sort()).toEqual([
			"hub-a",
			"hub-b",
			"only-b",
			"shared",
		]);
	});

	test("aggregated daemons: per-session frames are stripped from proxy pipes", async () => {
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		await attachBrowser(browser, remoteSession, remoteEntry.workspaceId);
		// The first session refreshes its broker roster with a new entry; its pipe
		// carries it too, but the browser must only see the merged broadcast.
		remoteSession.send(CALLBACK_CONTROL_STREAM_ID, "frame", {
			type: "daemons",
			daemons: [
				daemonInfo("hub-a", FAKE_CWD, { pid: 1111 }),
				daemonInfo("shared", FAKE_CWD, { pid: 1112 }),
				daemonInfo("hub-c", FAKE_CWD, { pid: 1113 }),
			],
		});
		const frame = await browser.waitForFrame(
			(f) => f.type === "daemons" && f.daemons.some((d) => d.name === "hub-c"),
			"merged frame with hub-c",
		);
		if (frame.type !== "daemons") throw new Error("expected daemons");
		const names = new Set(frame.daemons.map((d) => d.name));
		expect(names.has("hub-c")).toBe(true);
		expect(names.has("hub-b")).toBe(true);
		// No raw per-session frame leaked: every daemons frame this browser saw
		// carries the second session's entry (a forwarded first-session-only frame would not).
		for (const f of browser.frames) {
			if (f.type !== "daemons") continue;
			expect(f.daemons.some((d) => d.name === "hub-b")).toBe(true);
		}
		browser.close();
	});

	test("aggregated daemons: an unchanged roster is not re-broadcast to browsers", async () => {
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "daemons", "primed daemons frame");
		const baseline = browser.frames.filter((f) => f.type === "daemons").length;
		const withX = [
			daemonInfo("hub-a", FAKE_CWD, { pid: 1111 }),
			daemonInfo("shared", FAKE_CWD, { pid: 1112 }),
			daemonInfo("hub-c", FAKE_CWD, { pid: 1113 }),
			daemonInfo("hub-x", FAKE_CWD, { pid: 1114 }),
		];
		remoteSession.send(CALLBACK_CONTROL_STREAM_ID, "frame", { type: "daemons", daemons: withX });
		await browser.waitForFrame(
			(f) => f.type === "daemons" && f.daemons.some((d) => d.name === "hub-x"),
			"roster with hub-x",
		);
		// An identical re-delivery (the control tap and any browser pipe both carry it), then a real change.
		remoteSession.send(CALLBACK_CONTROL_STREAM_ID, "frame", { type: "daemons", daemons: withX });
		remoteSession.send(CALLBACK_CONTROL_STREAM_ID, "frame", {
			type: "daemons",
			daemons: [...withX, daemonInfo("hub-y", FAKE_CWD, { pid: 1115 })],
		});
		await browser.waitForFrame(
			(f) => f.type === "daemons" && f.daemons.some((d) => d.name === "hub-y"),
			"roster with hub-y",
		);
		expect(browser.frames.filter((f) => f.type === "daemons").length - baseline).toBe(2);
		browser.close();
	});

	test("aggregated daemons: registry removal evicts the second session from the cache", async () => {
		// Integration, not the pure merge: a registry removal must evict the
		// session's cached roster AND broadcast the shrunken merged frame (the
		// pure eviction semantics live in daemons-aggregator.test.ts, which
		// cannot reach the registry -> edge wiring asserted here).
		// Dropping the row straight from the registry (not through the lifecycle)
		// orphans its host child, which afterAll's row sweep can no longer see: end it here.
		const childPid = server.registry.get(sessionsBId)?.pid;
		expect(server.registry.remove(sessionsBId)).toBe(true);
		try {
			const frame = await daemonsBrowser.waitForFrame(
				(f) => f.type === "daemons" && !f.daemons.some((d) => d.name === "hub-b"),
				"evicted merged frame",
			);
			if (frame.type !== "daemons") throw new Error("expected daemons");
			const names = new Set(frame.daemons.map((d) => d.name));
			expect(names.has("hub-a")).toBe(true);
			expect(names.has("hub-c")).toBe(true);
			expect(names.has("hub-b")).toBe(false);
			expect(names.has("only-b")).toBe(false);
			dropSession(sessionsBId);
		} finally {
			if (childPid !== undefined) signalProcessGroup(childPid, "SIGKILL");
		}
	});

	test("remove evicts a session and broadcasts a roster_delta that removes it", async () => {
		// A fresh entry so the shared remoteEntry fixture stays intact for earlier tests.
		const removableId = enrollRow("removable").workspaceId;
		const browser = await openBrowser(server.port);
		await browser.waitForFrame(
			(f) => f.type === "roster" && f.entries.some((d) => d.workspaceId === removableId),
			"roster with removable",
		);
		await browser.send({ type: "remove", workspaceId: removableId });
		const delta = await browser.waitForFrame(
			(f) => f.type === "roster_delta" && f.removed.includes(removableId),
			"roster delta removing removable",
		);
		if (delta.type !== "roster_delta") throw new Error("expected roster_delta frame");
		expect(delta.removed).toContain(removableId);
		expect(server.registry.get(removableId)).toBeUndefined();
	});

	test("remove of an unknown session answers an error frame", async () => {
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		await browser.send({ type: "remove", workspaceId: "d999" });
		const frame = await browser.waitForFrame(
			(f) =>
				f.type === "error" && typeof f.error === "string" && f.error.includes("unknown session"),
			"remove unknown error",
		);
		if (frame.type !== "error") throw new Error("expected error");
		expect(frame.error).toContain("unknown session");
	});

	test("stop of an attached spawned session closes its pipe, broadcasts asleep with no pid/uptime, and reports no connection loss", async () => {
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		spawnedByEdge = null; // the wait below must observe the NEW spawn
		await browser.send({ type: "spawn", cwd: FAKE_CWD });
		const spawned = await waitFor(
			() => {
				const e = spawnedByEdge;
				return e && server.registry.get(e.workspaceId)?.status === "ready" ? e : null;
			},
			4000,
			"stop-test spawn ready",
		);
		const id = spawned.workspaceId;
		const session = sessionsById.get(id);
		if (!session) throw new Error("spawned session did not pair");
		const streamId = await attachBrowser(browser, session, id);

		await browser.send({ type: "stop", workspaceId: id });
		const delta = await browser.waitForFrame(
			(f) =>
				f.type === "roster_delta" &&
				f.upserted.some((d) => d.workspaceId === id && d.status === "asleep"),
			"asleep roster delta",
		);
		if (delta.type !== "roster_delta") throw new Error("expected roster_delta frame");
		const entry = delta.upserted.find((d) => d.workspaceId === id)!;
		expect(entry.status).toBe("asleep");
		expect(entry.pid).toBeUndefined();
		expect(entry.uptime).toBeUndefined();
		expect(entry.readyAt).toBeUndefined();
		// The registry truth matches the broadcast: no stale liveness facts.
		const reg = server.registry.get(id)!;
		expect(reg.status).toBe("asleep");
		expect(reg.pid).toBeUndefined();
		expect(reg.readyAt).toBeUndefined();
		// The browser's pipe is closed on the session at stop time, with no
		// phantom "session connection lost" on the browser.
		await waitFor(
			() =>
				controlsOf(session, "stream_close").some((e) => e.streamId === streamId) ? "closed" : null,
			5000,
			"stream_close on stop",
		);
		await sleep(100);
		expect(
			browser.frames.some((f) => f.type === "error" && f.error === "session connection lost"),
		).toBe(false);
		dropSession(id);
		browser.close();
	});

	test("stop surfaces the lifecycle's failure as an error frame (the asleep flip itself is the lifecycle's, covered in host-lifecycle.test.ts)", async () => {
		const stopMe2 = server.registry.create({
			name: "stop-me-2",
			cwd: FAKE_CWD,
			project: "fake-proj",
			template: "local",
			status: "ready",
			pid: 4321,
			readyAt: Date.now() - 30_000,
		});
		const origStop = server.lifecycle.stop.bind(server.lifecycle);
		server.lifecycle.stop = async () => {
			throw new Error("stop boom");
		};
		try {
			const browser = await openBrowser(server.port);
			await browser.waitForFrame((f) => f.type === "roster", "roster");
			await browser.send({ type: "stop", workspaceId: stopMe2.workspaceId });
			const error = await browser.waitForFrame(
				(f) => f.type === "error" && String(f.error).includes("stop boom"),
				"stop error frame",
			);
			expect(error.type).toBe("error");
			browser.close();
		} finally {
			server.lifecycle.stop = origStop;
		}
	});

	test("allowlist accepts add_project and remove_project (their own validation errors, not the allowlist rejection)", async () => {
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		// Neither command may be rejected as an unknown browser command.
		await browser.send({ type: "add_project" });
		const addErr = await browser.waitForFrame(
			(f) => f.type === "error" && f.error === "add_project: missing path",
			"add_project missing path",
		);
		expect(addErr.type).toBe("error");
		await browser.send({ type: "remove_project" });
		const rmErr = await browser.waitForFrame(
			(f) => f.type === "error" && f.error === "remove_project: missing projectId",
			"remove_project missing projectId",
		);
		expect(rmErr.type).toBe("error");
		expect(
			browser.frames.filter(
				(f) => f.type === "error" && f.error === "fleet edge: use spawn/stop/roster",
			),
		).toHaveLength(0);
	});

	test("add_project registers a project (broadcast, asleep default row) and a non-git path answers ok:false", async () => {
		const repoDir = join(tmp, "edge-add-project-repo");
		mkdirSync(repoDir, { recursive: true });
		const proc = Bun.spawn(["git", "init", "-q"], { cwd: repoDir, stdout: "pipe", stderr: "pipe" });
		expect(await proc.exited).toBe(0);
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		await browser.send({ type: "add_project", id: "ap-main", path: repoDir });
		const added = await awaitAddProjectResult(browser, "ap-main");
		expect(added.ok).toBe(true);
		expect(added.existing).toBe(false);
		const frame = await browser.waitForFrame(
			(f) =>
				f.type === "registered_projects" &&
				f.projects.some((p) => p.path === realpathSync(repoDir)),
			"registered_projects broadcast",
		);
		if (frame.type !== "registered_projects") throw new Error("expected registered_projects");
		const project = frame.projects.find((p) => p.path === realpathSync(repoDir))!;
		expect(project).toMatchObject({ path: realpathSync(repoDir), name: "edge-add-project-repo" });
		expect(project.projectId).toMatch(/^p\d+$/);
		expect(added.projectId).toBe(project.projectId);
		// The default workspace is auto-registered: a roster broadcast shows the
		// asleep main-checkout entry, tagged with the project id and with NO
		// worktreeOf (main checkouts are the repo itself, never a linked worktree).
		const rosterFrame = await browser.waitForFrame(
			(f) =>
				f.type === "roster_delta" &&
				f.upserted.some(
					(d) =>
						d.projectId === project.projectId &&
						d.cwd === realpathSync(repoDir) &&
						d.status === "asleep",
				),
			"roster delta with default workspace",
		);
		if (rosterFrame.type !== "roster_delta") throw new Error("expected roster_delta frame");
		const main = rosterFrame.upserted.find((d) => d.projectId === project.projectId);
		expect(main).toBeDefined();
		expect(main!.cwd).toBe(realpathSync(repoDir));
		expect(main!.status).toBe("asleep");
		expect(main!.worktreeOf).toBeUndefined();
		expect(main!.lastSessionFile).toBeUndefined();
		// A plain directory registers as a non-git project: the registered_projects
		// frame carries `git: false`, and its default row is created.
		const plainDir = join(tmp, "edge-add-project-plain");
		mkdirSync(plainDir, { recursive: true });
		await browser.send({ type: "add_project", id: "ap-plain", path: plainDir });
		const plain = await awaitAddProjectResult(browser, "ap-plain");
		expect(plain.ok).toBe(true);
		try {
			const plainProject = server.registry.projects().find((p) => p.projectId === plain.projectId);
			expect(plainProject).toMatchObject({ path: realpathSync(plainDir), git: false });
			expect(server.registry.list().filter((e) => e.cwd === realpathSync(plainDir))).toHaveLength(
				1,
			);
			// A path that is not a directory answers ok:false with the reason and
			// registers nothing.
			const missingDir = join(tmp, "edge-add-project-missing");
			await browser.send({ type: "add_project", id: "ap-missing", path: missingDir });
			const failed = await awaitAddProjectResult(browser, "ap-missing");
			expect(failed.ok).toBe(false);
			expect(failed.error).toContain("not a directory");
			expect(failed.projectId).toBeUndefined();
			expect(
				server.registry.projects().filter((p) => p.path === realpathSync(repoDir)),
			).toHaveLength(1);
			expect(server.registry.projects().some((p) => p.path === missingDir)).toBe(false);
			// Branch listing is git-only: a plain project answers with the refusal.
			await browser.send({
				type: "list_project_branches",
				id: "br-plain",
				projectId: plain.projectId!,
			});
			const refusal = await browser.waitForFrame(
				(f) => f.type === "error" && f.error === "project is not a git repository",
				"non-git branch listing refusal",
			);
			expect(refusal.type).toBe("error");
		} finally {
			for (const projectId of [plain.projectId!, project.projectId]) {
				try {
					server.registry.removeProject(projectId);
				} catch {
					// Already clean.
				}
			}
			browser.close();
		}
	});

	test("remove_project refuses with a clone workspace and stops nothing", async () => {
		const repoDir = join(tmp, "edge-rm-clone-repo");
		mkdirSync(repoDir, { recursive: true });
		await git(repoDir, ["init", "-q"]);
		const { project } = server.registry.addProject(repoDir);
		const live = server.registry.create({
			name: "rm-live",
			cwd: realpathSync(repoDir),
			project: project.name,
			template: "local",
			status: "ready",
			projectId: project.projectId,
		});
		const clone = server.registry.create({
			name: "rm-clone",
			cwd: join(tmp, "rm-clone-workspace"),
			project: project.name,
			template: "local",
			status: "asleep",
			projectId: project.projectId,
			workspace: { kind: "clone", projectId: project.projectId, desiredState: "stopped" },
		});
		const pruned: string[] = [];
		const origPrune = server.lifecycle.delete.bind(server.lifecycle);
		server.lifecycle.delete = async (workspaceId: string) => {
			pruned.push(workspaceId);
			return await origPrune(workspaceId);
		};
		const browser = await openBrowser(server.port);
		try {
			await browser.waitForFrame((f) => f.type === "roster", "roster");
			await browser.send({ type: "remove_project", id: "rp1", projectId: project.projectId });
			const err = await browser.waitForFrame(
				(f) =>
					f.type === "error" &&
					typeof f.error === "string" &&
					f.error.includes(`project ${project.projectId} has clone workspaces:`),
				"remove_project clone refusal",
			);
			if (err.type !== "error") throw new Error("expected error");
			expect(err.error).toContain(clone.workspaceId);
			// Refused before anything was stopped or dropped.
			expect(pruned).toEqual([]);
			expect(server.registry.get(live.workspaceId)?.status).toBe("ready");
			expect(server.registry.get(clone.workspaceId)).toBeDefined();
			expect(server.registry.projects().some((p) => p.projectId === project.projectId)).toBe(true);
		} finally {
			server.lifecycle.delete = origPrune;
			browser.close();
			server.registry.remove(live.workspaceId);
			server.registry.remove(clone.workspaceId);
			try {
				server.registry.removeProject(project.projectId);
			} catch {
				// Already removed.
			}
		}
	});

	test("remove_project with an unknown projectId answers the shared 404 message", async () => {
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		await browser.send({ type: "remove_project", id: "rp-unknown", projectId: "no-such-project" });
		const err = await browser.waitForFrame(
			(f) => f.type === "error" && f.error === "unknown project id: no-such-project",
			"remove_project unknown id",
		);
		expect(err.type).toBe("error");
	});

	test("remove_project drops the project's non-clone rows and broadcasts registered_projects without it", async () => {
		const repoDir = join(tmp, "edge-rm-project-repo");
		mkdirSync(repoDir, { recursive: true });
		await git(repoDir, ["init", "-q"]);
		const { project } = server.registry.addProject(repoDir);
		const row = server.registry.create({
			name: "rm-row",
			cwd: realpathSync(repoDir),
			project: project.name,
			template: "local",
			status: "asleep",
			projectId: project.projectId,
		});
		const browser = await openBrowser(server.port);
		try {
			await browser.waitForFrame((f) => f.type === "roster", "roster");
			await browser.send({ type: "remove_project", id: "rp2", projectId: project.projectId });
			await browser.waitForFrame(
				(f) =>
					f.type === "registered_projects" &&
					!f.projects.some((p) => p.projectId === project.projectId),
				"registered_projects after remove",
			);
			expect(server.registry.projects().some((p) => p.projectId === project.projectId)).toBe(false);
			expect(server.registry.get(row.workspaceId)).toBeUndefined();
		} finally {
			browser.close();
			server.registry.remove(row.workspaceId);
			try {
				server.registry.removeProject(project.projectId);
			} catch {
				// Already removed.
			}
		}
	});

	test("an oversize command is nacked 413 and the socket stays open and usable", async () => {
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		const id = crypto.randomUUID();
		// One message whose command JSON is just past MAX_COMMAND_BYTES: the
		// server reads it (the payload cap sits above the command cap) and nacks.
		const oversize = JSON.stringify({
			cmd: { type: "bogus_command", id, pad: "x".repeat(MAX_COMMAND_BYTES) },
		});
		await expect(browser.sendRaw(oversize, id)).rejects.toMatchObject({ id, status: 413 });
		expect(browser.nacks).toHaveLength(1);
		expect(browser.closeInfo).toBeNull();
		// The same socket still takes a normal command: acked, and the edge's
		// own rejection frame answers it (nothing of the oversize one ran).
		const before = browser.frames.length;
		await browser.send({ type: "bogus_command" });
		await browser.waitForFrame(
			(f) => f.type === "error" && f.error === "fleet edge: use spawn/stop/roster",
			"error frame for the follow-up command",
		);
		expect(browser.frames.slice(before).filter((f) => f.type === "error")).toHaveLength(1);
		expect(browser.closeInfo).toBeNull();
	});

	test("a message that is not one JSON command object with a string id closes the socket 4400", async () => {
		const validJson = JSON.stringify({ cmd: { type: "bogus_command", id: "x" } });
		const variants: Array<[string, string | Uint8Array<ArrayBuffer>]> = [
			["non-JSON text", "this is not json"],
			["binary message", new TextEncoder().encode(validJson)],
			["no cmd", JSON.stringify({ nope: 1 })],
			["cmd that is not an object", JSON.stringify({ cmd: "bogus_command" })],
			["cmd without an id", JSON.stringify({ cmd: { type: "bogus_command" } })],
			["cmd with a non-string id", JSON.stringify({ cmd: { type: "bogus_command", id: 7 } })],
		];
		for (const [label, payload] of variants) {
			const browser = await openBrowser(server.port);
			await browser.waitForFrame((f) => f.type === "roster", `roster (${label})`);
			await browser.sendRaw(payload);
			const close = await browser.end();
			expect(close.code, label).toBe(4400);
			expect(close.reason, label).toStartWith("protocol_violation:");
			expect(browser.acks, label).toEqual([]);
		}
	});

	test("the proto gate: a missing or different proto closes 4426 before any frame is delivered", async () => {
		for (const proto of [OMP_PROTO - 1, OMP_PROTO + 1, null]) {
			const browser = new BrowserSocket(server.port, undefined, { proto });
			allBrowsers.push(browser);
			await browser.open();
			const close = await browser.end();
			expect(close.code, `proto ${proto}`).toBe(4426);
			expect(close.reason, `proto ${proto}`).toStartWith("proto_mismatch:");
			expect(browser.messages, `proto ${proto}`).toEqual([]);
		}
	});

	test("a session hello_ok with a different proto ends the attach with the proto mismatch error frame", async () => {
		const row = enrollRow("proto-mismatch");
		const session = await connectSession(row.workspaceId, row.generation, row.token);
		const browser = await openBrowser(server.port);
		await browser.waitForFrame((f) => f.type === "roster", "roster");
		const seen = controlsOf(session, "stream_open").length;
		await browser.send({ type: "attach", workspaceId: row.workspaceId });
		const streamId = await awaitNewStream(session, seen);
		session.send(streamId, "frame", { type: "hello_ok", proto: OMP_PROTO - 1 });
		const error = await browser.waitForFrame(
			(f) => f.type === "error" && f.error.startsWith("proto mismatch"),
			"proto mismatch error",
		);
		expect(error).toMatchObject({
			error: `proto mismatch: session speaks OMP_PROTO ${OMP_PROTO - 1}, expected ${OMP_PROTO}`,
		});
		// The mismatched hello_ok never reaches the browser and the stream is
		// terminal: the socket itself stays open for the next attach.
		expect(browser.frames.some((f) => f.type === "hello_ok")).toBe(false);
		expect(browser.closeInfo).toBeNull();
		const id = crypto.randomUUID();
		await browser.send({ type: "call", id, method: "getQueuedMessages" });
		const result = await browser.waitForFrame(
			(f) => f.type === "call_result" && f.id === id,
			"call_result after the terminal stream",
		);
		if (result.type !== "call_result") throw new Error("expected call_result");
		expect(result.error).toContain("not attached");
	});

	test("answers reach only the originating client, and a re-sent id after a reconnect is acked again with its replayed answer landing on the new socket only", async () => {
		const row = enrollRow("answer-routing");
		const session = await connectSession(row.workspaceId, row.generation, row.token);
		const a = await openBrowser(server.port);
		const b = await openBrowser(server.port);
		await a.waitForFrame((f) => f.type === "roster", "roster A");
		await b.waitForFrame((f) => f.type === "roster", "roster B");
		const streamA = await attachBrowser(a, session, row.workspaceId);
		const streamB = await attachBrowser(b, session, row.workspaceId);

		const call = { type: "call", id: "route-1", method: "getQueuedMessages" };
		await a.send(call);
		await waitFor(
			() => (commandsWithId(session, "route-1").length > 0 ? "sent" : null),
			5000,
			"route-1 at the session",
		);
		expect(commandsWithId(session, "route-1").map((env) => env.streamId)).toEqual([streamA]);

		// A's tab drops before the answer. The session (which broadcasts to every
		// stream it has open) answers B's pipe: B must not see A's answer.
		a.close();
		await a.end();
		// The drop parks A's session channel (a returning socket may resume it);
		// it is not closed here.
		await sleep(150);
		expect(controlsOf(session, "stream_close").some((e) => e.streamId === streamA)).toBe(false);
		session.send(streamB, "frame", { type: "call_result", id: "route-1", ok: true });

		// A redials as the same client with its resume point, re-attaches, and
		// re-sends the same command id: acked again (the dedup memory survived
		// the disconnect) and forwarded on the NEW stream.
		const a2 = new BrowserSocket(server.port, a.clientId, { after: a.lastSeq });
		allBrowsers.push(a2);
		await a2.open();
		await a2.waitForFrame((f) => f.type === "registered_projects", "priming on the new socket");
		const streamA2 = await attachBrowser(a2, session, row.workspaceId);
		expect(streamA2).not.toBe(streamA);
		// A plain attach (no `resume`) closes the channel the drop left parked.
		await waitFor(
			() =>
				controlsOf(session, "stream_close").some((e) => e.streamId === streamA) ? "closed" : null,
			5000,
			"A's old pipe closed by the re-attach",
		);
		await a2.send(call);
		expect(a2.acks).toContain("route-1");
		await waitFor(
			() => (commandsWithId(session, "route-1").length > 1 ? "resent" : null),
			5000,
			"route-1 re-sent at the session",
		);
		expect(commandsWithId(session, "route-1").map((env) => env.streamId)).toEqual([
			streamA,
			streamA2,
		]);

		// The session's dedup replays the answer on every open stream. Order on
		// B's own pipe proves B never got it: B's later sentinel arrives after.
		session.send(streamA2, "frame", { type: "call_result", id: "route-1", ok: true });
		session.send(streamB, "frame", { type: "call_result", id: "route-1", ok: true });
		await b.send({ type: "call", id: "route-b", method: "getQueuedMessages" });
		await waitFor(
			() => (commandsWithId(session, "route-b").length > 0 ? "sent" : null),
			5000,
			"route-b at the session",
		);
		session.send(streamB, "frame", { type: "call_result", id: "route-b", ok: true });
		await b.waitForFrame((f) => f.type === "call_result" && f.id === "route-b", "route-b result");
		await a2.waitForFrame((f) => f.type === "call_result" && f.id === "route-1", "route-1 result");

		const answersTo = (browser: BrowserSocket) =>
			browser.frames.filter((f) => f.type === "call_result" && f.id === "route-1");
		expect(answersTo(a2)).toHaveLength(1);
		expect(answersTo(b)).toHaveLength(0);
		expect(answersTo(a)).toHaveLength(0);
		a2.close();
		b.close();
	});
});

describe("edge pure helpers", () => {
	test("toRosterEntry strips token/endpoint and computes uptime + pid", () => {
		const now = Date.now();
		const entry: RegistryEntry = {
			workspaceId: "d1",
			name: "n",
			cwd: "/x",
			project: "x",
			status: "ready",
			template: "local",
			registeredAt: now - 200_000,
			pid: 1234,
			readyAt: now - 50_000,
			branch: "feature/x",
			git: { added: 2, modified: 3, deleted: 1, untracked: 4 },
		};
		const roster = toRosterEntry(entry);
		expect(roster.workspaceId).toBe("d1");
		expect(roster.pid).toBe(1234);
		expect(roster.uptime).toBeGreaterThanOrEqual(49);
		expect(roster.uptime).toBeLessThanOrEqual(51);
		expect(roster).not.toHaveProperty("token");
		expect(roster).not.toHaveProperty("endpoint");
		expect(roster).not.toHaveProperty("registeredAt");
		expect(roster).not.toHaveProperty("template");
		// Optional git-state fields serialize when present...
		expect(roster.branch).toBe("feature/x");
		expect(roster.git).toEqual({ added: 2, modified: 3, deleted: 1, untracked: 4 });
		// ...and old entries (pre-git-state, or a stale probe that cleared
		// them) serialize without the keys at all.
		const bare = toRosterEntry({ ...entry, branch: undefined, git: undefined });
		expect(bare).not.toHaveProperty("branch");
		expect(bare).not.toHaveProperty("git");
		// An asleep session has no live process: the roster must not carry a
		// pid or an uptime growing since registeredAt for a dead session.
		const asleep = toRosterEntry({ ...entry, readyAt: undefined, status: "asleep" });
		expect(asleep.uptime).toBeUndefined();
		expect(asleep.pid).toBeUndefined();
		expect(asleep.readyAt).toBeUndefined();
		// ... and the registry entry's stale liveness facts are skipped even
		// when still set (a pure-function guard alongside setStatus's clear).
		const asleepStale = toRosterEntry({ ...entry, status: "asleep" });
		expect(asleepStale.uptime).toBeUndefined();
		expect(asleepStale.pid).toBeUndefined();
		expect(asleepStale.readyAt).toBeUndefined();
		// Never-ready but alive entries still fall back to registeredAt.
		const neverReady = toRosterEntry({ ...entry, readyAt: undefined, status: "connecting" });
		expect(neverReady.uptime).toBeGreaterThanOrEqual(199);
		expect(neverReady.uptime).toBeLessThanOrEqual(201);
	});

	test("toRosterEntry serializes sessionTitle when present, omits when absent", () => {
		const entry: RegistryEntry = {
			workspaceId: "d4",
			name: "n",
			cwd: "/srv/repos/acme-wt-feature",
			project: "acme",
			status: "ready",
			sessionTitle: "Fix the fleet sidebar",
			registeredAt: Date.now(),
		};
		expect(toRosterEntry(entry).sessionTitle).toBe("Fix the fleet sidebar");
		// A cleared title (probe found nothing) must serialize without the key.
		const cleared = toRosterEntry({ ...entry, sessionTitle: undefined });
		expect(cleared).not.toHaveProperty("sessionTitle");
	});

	test("toRosterEntry serializes sessionEmpty only when true", () => {
		const base: RegistryEntry = {
			workspaceId: "d4b",
			name: "n",
			cwd: "/srv/repos/acme-wt-feature",
			project: "acme",
			status: "ready",
			registeredAt: Date.now(),
		};
		const empty = toRosterEntry({ ...base, sessionEmpty: true });
		expect(empty.sessionEmpty).toBe(true);
		// Untitled+not-empty and absent both serialize without the key.
		expect(toRosterEntry({ ...base, sessionEmpty: false })).not.toHaveProperty("sessionEmpty");
		expect(toRosterEntry(base)).not.toHaveProperty("sessionEmpty");
	});

	test("toRosterEntry never emits managed, workspace, or ownership fields", () => {
		const base: RegistryEntry = {
			workspaceId: "d9",
			name: "n",
			cwd: "/some/root/repo/feature",
			project: "x",
			status: "asleep",
			registeredAt: Date.now(),
		};
		const workspace = {
			kind: "worktree" as const,
			projectId: "p1",
			desiredState: "stopped" as const,
		};
		const entry = toRosterEntry({ ...base, workspace });
		expect(entry).not.toHaveProperty("managed");
		expect(entry).not.toHaveProperty("workspace");
		expect(
			toRosterEntry({ ...base, workspace: { ...workspace, kind: "clone" } }),
		).not.toHaveProperty("managed");
	});

	test("shouldDropFrame guards the cap boundary", () => {
		const cap = 4 * 1024 * 1024;
		expect(shouldDropFrame(0, cap)).toBe(false);
		expect(shouldDropFrame(cap, cap)).toBe(false);
		expect(shouldDropFrame(cap + 1, cap)).toBe(true);
		expect(shouldDropFrame(1024, 1024)).toBe(false);
		expect(shouldDropFrame(1025, 1024)).toBe(true);
	});
});

describe("pair-loss grace", () => {
	const PAIR_LOSS_GRACE_MS = 400;
	const tmp = tempDir("omp-web-pair-grace-");
	const statePath = join(tmp, "state.json");
	const configPath = join(tmp, "config.json");
	const sessions: CallbackSession[] = [];
	let server: FleetServer;

	const fleetUrl = () => `http://127.0.0.1:${server.port}`;

	/** Did the fleet log a reconnecting transition for this session? */
	const reconnectingLogged = (workspaceId: string): boolean =>
		server.eventLog
			.list()
			.some((e) => e.workspaceId === workspaceId && e.message === "reconnecting");

	/**
	 * Spawn a row (the production path that installs the pair watch), then play
	 * the child's callback dial with a fixed redial delay and wait for ready.
	 */
	async function pairRow(
		name: string,
		redialMs: number,
	): Promise<{ workspaceId: string; session: CallbackSession }> {
		const entry = await server.lifecycle.spawnHost({
			cwd: FAKE_CWD,
			name,
			template: "local",
		});
		const { generation, credential } = enrollSessionCredential(
			server.transport,
			server.registry,
			entry.workspaceId,
		);
		const session = startCallbackSession({
			url: fleetUrl(),
			workspaceId: entry.workspaceId,
			generation,
			token: credential,
			redialMinMs: redialMs,
			redialMaxMs: redialMs,
		});
		sessions.push(session);
		await session.waitConnected(10_000);
		await waitFor(
			() => (server.registry.get(entry.workspaceId)?.status === "ready" ? true : null),
			5000,
			`${name} ready`,
		);
		return { workspaceId: entry.workspaceId, session };
	}

	// Same dev-runner hermeticity as the suite above: a shell that ran
	// `bun run dev` carries OMP_FLEET_LOCAL_TEMPLATE, which would replace the
	// sleep-loop `local` template with a real session launch.
	let savedLocalTemplate: string | undefined;
	beforeAll(async () => {
		savedLocalTemplate = process.env.OMP_FLEET_LOCAL_TEMPLATE;
		delete process.env.OMP_FLEET_LOCAL_TEMPLATE;
		mkdirSync(FAKE_CWD, { recursive: true });
		writeFileSync(
			configPath,
			JSON.stringify({
				templates: {
					local: { command: ": {fleet}; while kill -0 $PPID 2>/dev/null; do sleep 0.05; done" },
				},
				defaultTemplate: "local",
			}),
		);
		server = await startFleet({
			port: 0,
			statePath,
			configPath,
			statsConfig: hermeticStatsConfig(statePath),
			pairLossGraceMs: PAIR_LOSS_GRACE_MS,
		});
	});

	afterAll(async () => {
		for (const session of sessions) session.stop();
		try {
			await stopSpawnedRows(server);
		} finally {
			await server.close();
		}
		if (savedLocalTemplate !== undefined) process.env.OMP_FLEET_LOCAL_TEMPLATE = savedLocalTemplate;
	});

	test("a pair drop that re-pairs inside the grace never shows reconnecting", async () => {
		const { workspaceId, session } = await pairRow("grace-blip", 25);
		session.dropLegs();
		await waitFor(
			() => (server.transport.pairStatus(workspaceId).paired ? null : true),
			2000,
			"pair down",
		);
		await waitFor(
			() => (server.transport.pairStatus(workspaceId).paired ? true : null),
			5000,
			"pair back",
		);
		await sleep(PAIR_LOSS_GRACE_MS * 3);
		expect(server.registry.get(workspaceId)?.status).toBe("ready");
		expect(reconnectingLogged(workspaceId)).toBe(false);
	});

	test("a pair drop that outlasts the grace shows reconnecting", async () => {
		const { workspaceId, session } = await pairRow("grace-outage", 60_000);
		session.dropLegs();
		await waitFor(
			() => (server.registry.get(workspaceId)?.status === "reconnecting" ? true : null),
			PAIR_LOSS_GRACE_MS + 3000,
			"reconnecting after grace",
		);
		expect(server.transport.pairStatus(workspaceId).paired).toBe(false);
		expect(reconnectingLogged(workspaceId)).toBe(true);
	});
});
