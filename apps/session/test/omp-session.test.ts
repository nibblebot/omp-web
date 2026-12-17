/**
 * omp-session Phase 1 server tests: config surface, stdout contract line, bearer
 * auth (R14), readiness gate (R8), idle auto-exit (R11), command idempotency, and
 * the removed-mux-command fallthrough. Spawns apps/session/index.ts as a subprocess on
 * an ephemeral port (OMP_SESSION_PORT=0) with a hermetic tmp cwd; connects over
 * loopback and, wherever the host owns an interface the session is reachable on,
 * from that off-loopback address too (the token gate decides from the socket
 * peer address, so only a real peer address exercises its off-loopback half)
 * using the agent-driving transport (one `GET /ws` WebSocket: frames down,
 * in-band commands up with ack/nack). No external network, no real model
 * calls; the readiness gate is deferred via the OMP_SESSION_TEST_READY_DELAY_MS
 * test hook instead of racing provider discovery.
 */

import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Subprocess } from "bun";
import {
	COMMAND_DEDUP_ANSWER_CAP,
	OMP_PROTO,
	OMP_SESSION_EXIT_RESUME_FAILED,
	OMP_SESSION_EXIT_SESSION_LOCKED,
	OMP_SESSION_PREFIX,
	DELTA_SEQ_START,
	type StdoutContractLine,
} from "#lib/wire/protocol";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { acquireFileLock } from "#lib/platform/file-lock";
import { MAX_COMMAND_BYTES } from "#lib/wire/command-limits";
import {
	openBrowserSocket,
	openRawBrowserSocket,
	type BrowserSocketClient,
	type WireFrame,
} from "./browser-socket-client.testkit";

const repoRoot = path.resolve(import.meta.dir, "..", "..", "..");

function sleep(ms: number): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>();
	setTimeout(resolve, ms);
	return promise;
}

/** Poll `probe` on a 50ms interval until it returns non-null; throw on timeout. */
async function waitFor<T>(probe: () => T | null, timeoutMs: number, label: string): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = probe();
		if (value !== null) return value;
		if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label} (${timeoutMs}ms)`);
		await sleep(50);
	}
}

type Frame = WireFrame;

/** The `sessionName` a `state` frame carries (undefined when absent/not a string). */
function stateSessionName(frame: Frame): string | undefined {
	if (frame.type !== "state") return undefined;
	const { state } = frame;
	if (typeof state !== "object" || state === null || !("sessionName" in state)) return undefined;
	return typeof state.sessionName === "string" ? state.sessionName : undefined;
}

/** The first frame of a given type, waiting for it to arrive. */
function waitForFrame(
	frames: Frame[],
	type: string,
	timeoutMs: number,
	label: string,
): Promise<Frame> {
	return waitFor(() => frames.find((f) => f.type === type) ?? null, timeoutMs, label);
}

function parseContractLine(line: string): StdoutContractLine | null {
	if (!line.startsWith(OMP_SESSION_PREFIX)) return null;
	try {
		return JSON.parse(line.slice(OMP_SESSION_PREFIX.length)) as StdoutContractLine;
	} catch {
		return null;
	}
}

/** Read the server's stdout up to the first newline; resolves with that line. */
async function readFirstStdoutLine(
	stdout: ReadableStream<Uint8Array>,
	timeoutMs: number,
): Promise<string> {
	const reader = stdout.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const remaining = deadline - Date.now();
		if (remaining <= 0) throw new Error("timed out waiting for the first stdout line");
		const result = await Promise.race([
			reader.read().then((r) => ({ ...r, timedOut: false as const })),
			sleep(remaining).then(() => ({ value: undefined, done: true, timedOut: true as const })),
		]);
		if (result.timedOut) throw new Error("timed out waiting for the first stdout line");
		if (result.done) throw new Error("server exited before printing the OMP_SESSION| line");
		buffer += decoder.decode(result.value, { stream: true });
		const nl = buffer.indexOf("\n");
		if (nl >= 0) return buffer.slice(0, nl);
	}
}

interface SessionProc {
	child: Subprocess<"ignore", "pipe", "pipe">;
	tmp: string;
	port: number;
	/** The first stdout line (the OMP_SESSION| listening line). */
	firstLine: string;
	stderrTail: () => string;
	cleanup: () => Promise<void>;
}

/**
 * Spawn apps/session/index.ts on an ephemeral port with a hermetic tmp cwd; `agentDir` is a
 * prepared agent dir (its `extensions/` load like a user's), a fresh one by default.
 */
async function spawnSession(
	opts: { args?: string[]; env?: Record<string, string>; agentDir?: string } = {},
): Promise<SessionProc> {
	const tmp = await mkdtemp(path.join(os.tmpdir(), "omp-session-test-"));
	const agentDir = opts.agentDir ?? tempDir("omp-session-agent-");
	const child = Bun.spawn(["bun", "apps/session/index.ts", ...(opts.args ?? [])], {
		cwd: repoRoot,
		env: {
			...process.env,
			// The SDK resolves plugins from HOME (~/.omp/plugins), not the agent dir:
			// a plugin the operator installed would load into the session under test
			// (and append its own entries to the journal).
			HOME: tempDir("omp-session-home-"),
			OMP_SESSION_PORT: "0",
			OMP_SESSION_CWD: tmp,
			PI_NO_TITLE: "1",
			PI_CODING_AGENT_DIR: agentDir,
			...opts.env,
		},
		stdout: "pipe",
		stderr: "pipe",
	});
	// Drain stderr so the pipe never backpressures; keep the tail for diagnostics.
	let stderrTail = "";
	const stderrReader = child.stderr.getReader();
	const stderrDecoder = new TextDecoder();
	const pumpStderr = async (): Promise<void> => {
		const result = await stderrReader.read();
		if (result.done) return;
		stderrTail = (stderrTail + stderrDecoder.decode(result.value)).slice(-8000);
		return pumpStderr();
	};
	void pumpStderr().catch(() => {});

	const line = await readFirstStdoutLine(child.stdout as ReadableStream<Uint8Array>, 45_000).catch(
		(err) => {
			child.kill();
			throw err;
		},
	);
	const parsed = parseContractLine(line);
	if (!parsed || parsed.event !== "listening") {
		child.kill();
		throw new Error(`unexpected first stdout line: ${line}`);
	}
	const cleanup = async (): Promise<void> => {
		if (child.exitCode === null) {
			child.kill(); // SIGTERM → the server's graceful shutdown handler runs.
			await Promise.race([child.exited, sleep(15_000)]);
		}
		await rm(tmp, { recursive: true, force: true }).catch(() => {});
	};
	return { child, tmp, port: parsed.port, firstLine: line, stderrTail: () => stderrTail, cleanup };
}

/**
 * Spawn a session expected to refuse at boot (before bind, so it never prints
 * its listening line) and collect its exit code and full output.
 */
async function spawnRefusedSession(
	opts: { args?: string[]; env?: Record<string, string> } = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	const tmp = await mkdtemp(path.join(os.tmpdir(), "omp-session-test-"));
	try {
		const child = Bun.spawn(["bun", "apps/session/index.ts", ...(opts.args ?? [])], {
			cwd: repoRoot,
			env: {
				...process.env,
				OMP_SESSION_PORT: "0",
				OMP_SESSION_CWD: tmp,
				PI_NO_TITLE: "1",
				PI_CODING_AGENT_DIR: tempDir("omp-session-agent-"),
				...opts.env,
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		]);
		return { exitCode, stdout, stderr };
	} finally {
		await rm(tmp, { recursive: true, force: true }).catch(() => {});
	}
}

/** The machine's non-internal IPv4 addresses: candidate off-loopback peer addresses. */
function nonLoopbackIpv4s(): string[] {
	const out: string[] = [];
	for (const addrs of Object.values(os.networkInterfaces())) {
		for (const addr of addrs ?? []) {
			if (addr.family === "IPv4" && !addr.internal) out.push(addr.address);
		}
	}
	return out;
}

/**
 * Origins on `port` that reach the session from off-loopback: one per interface
 * this host can actually source a connection from, probed with `token` (the
 * session these gates run against is bound off-loopback with it) so a down or
 * unroutable interface is not mistaken for a usable peer address. Empty on a
 * loopback-only host, which cannot produce an off-loopback peer at all: the R14
 * gate reads the SOCKET peer address, so a loopback-bound client always
 * resolves as 127.0.0.1. The gate tests below therefore always assert their
 * loopback half (the session's own default peer) and add the off-loopback half
 * for every interface this returns.
 */
async function offLoopbackOrigins(port: number, token: string): Promise<string[]> {
	const origins: string[] = [];
	for (const ip of nonLoopbackIpv4s()) {
		const origin = `http://${ip}:${port}`;
		const reachable = await fetch(`${origin}/`, {
			headers: { authorization: `Bearer ${token}` },
			signal: AbortSignal.timeout(3_000),
		})
			.then(async (res) => {
				await res.body?.cancel().catch(() => {});
				return true;
			})
			.catch(() => false);
		if (reachable) origins.push(origin);
	}
	return origins;
}

const running: SessionProc[] = [];

afterAll(async () => {
	await Promise.all(running.map((p) => p.cleanup()));
});

// Reap tempDir dirs AFTER the session cleanup above: removing agent dirs while
// a spawned session is still alive races its writes (rmSync can miss files the
// session creates mid-walk), leaving leaked dirs.
afterAll(cleanupTempDirs);

/**
 * Register a raw spawn (not spawned via spawnSession) so afterAll reaps the
 * child and its tmp cwd even when the test fails mid-flight.
 */
function trackRawSpawn(child: Subprocess<"ignore", "pipe", "pipe">, tmp: string): void {
	running.push({
		child,
		tmp,
		port: 0,
		firstLine: "",
		stderrTail: () => "",
		cleanup: async () => {
			if (child.exitCode === null) {
				child.kill();
				await Promise.race([child.exited, sleep(15_000)]);
			}
			await rm(tmp, { recursive: true, force: true }).catch(() => {});
		},
	});
}

test("SIGTERM runs the graceful shutdown path (exit 0, not 143)", async () => {
	// Regression: pi-utils' installProcessHandlers adds SIGINT/SIGTERM/SIGHUP
	// handlers that exit 130/143/129, preempting omp-session's shutdown().
	const proc = await spawnSession();
	running.push(proc);
	proc.child.kill("SIGTERM");
	const code = await Promise.race([
		proc.child.exited,
		sleep(20_000).then(() => "timeout" as const),
	]);
	expect(code).toBe(0);
}, 30_000);

test("off-loopback bind without a token is a startup hard error", async () => {
	const tmp = await mkdtemp(path.join(os.tmpdir(), "omp-session-test-"));
	const child = Bun.spawn(["bun", "apps/session/index.ts", "--host", "0.0.0.0", "--cwd", tmp], {
		cwd: repoRoot,
		env: {
			...process.env,
			OMP_SESSION_PORT: "0",
			PI_NO_TITLE: "1",
			PI_CODING_AGENT_DIR: tempDir("omp-session-agent-"),
		},
		stdout: "pipe",
		stderr: "pipe",
	});
	trackRawSpawn(child, tmp);
	const code = await Promise.race([child.exited, sleep(15_000).then(() => "timeout" as const)]);
	expect(code).not.toBe(0);
	const err = await new Response(child.stderr).text();
	expect(err).toContain("token");
}, 30_000);

test("127.* with non-numeric parts is not loopback: bind without a token is a startup hard error", async () => {
	// Regression: isLoopbackHost used to accept any 4-part host whose FIRST
	// octet was 127, so "127.a.b.c" (resolving off-loopback) skipped the token
	// gate. It must hit the same hard error as 0.0.0.0; stderr names the token.
	const tmp = await mkdtemp(path.join(os.tmpdir(), "omp-session-test-"));
	const child = Bun.spawn(["bun", "apps/session/index.ts", "--host", "127.a.b.c", "--cwd", tmp], {
		cwd: repoRoot,
		env: {
			...process.env,
			OMP_SESSION_PORT: "0",
			PI_NO_TITLE: "1",
			PI_CODING_AGENT_DIR: tempDir("omp-session-agent-"),
		},
		stdout: "pipe",
		stderr: "pipe",
	});
	trackRawSpawn(child, tmp);
	const code = await Promise.race([child.exited, sleep(15_000).then(() => "timeout" as const)]);
	expect(code).not.toBe(0);
	const err = await new Response(child.stderr).text();
	expect(err).toContain("token");
}, 30_000);

test("token gate: off-loopback peers need the token; loopback stays exempt", async () => {
	const proc = await spawnSession({ args: ["--host", "0.0.0.0", "--token", "sekret"] });
	running.push(proc);
	const { child, tmp, port, cleanup } = proc;
	const loopbackBase = `http://127.0.0.1:${port}`;
	const offLoopback = (await offLoopbackOrigins(port, "sekret"))[0];

	// Loopback is exempt on every route (the session's own default peer): the
	// socket primes with no credential, commands are acked, and the doc route
	// answers its plain-text 404 instead of the gate's 401.
	const loopback = await openBrowserSocket(loopbackBase);
	await waitForFrame(loopback.frames, "attached", 10_000, "loopback attached frame");
	const loopbackCmd = await loopback.command({
		type: "call",
		id: "c-l1",
		method: "getSettings",
		args: [],
	});
	expect(loopbackCmd).toEqual({ ok: true });
	const loopbackRoot = await fetch(`${loopbackBase}/`);
	expect(loopbackRoot.status).toBe(404);
	expect(loopbackRoot.headers.get("content-type")).toContain("text/plain");
	expect(await loopbackRoot.text()).toContain("this is a session process (no web UI)");

	// Off-loopback peers need the token. The gate reads the socket peer address,
	// so this half runs over the interfaces this host can source a connection
	// from (offLoopbackOrigins); the loopback half above runs everywhere, and
	// client-auth.test.ts covers every refusal for a non-loopback peer
	// without needing one.
	if (offLoopback !== undefined) {
		const base = offLoopback;

		// Missing or wrong credential: the dial is upgraded and closed at once
		// 4401 (a browser cannot read a 401), with no frame sent.
		// Wrong-CASE token too: the scheme is case-insensitive, the token value
		// is not (regression: the whole header used to be lowercased, so
		// "Bearer SEKRET" slipped past a "sekret" token).
		for (const credentials of [
			{},
			{ token: "nope" },
			{ token: "SEKRET" },
			{ headers: { authorization: "Bearer nope" } },
			{ headers: { authorization: "Bearer SEKRET" } },
		]) {
			const refused = await openBrowserSocket(base, credentials);
			const closed = await refused.closed;
			expect(closed.code).toBe(4401);
			expect(closed.kind).toBe("unauthorized");
			expect(refused.frames).toEqual([]);
		}
		// A wrong credential never learns the proto verdict either.
		const wrongAndStale = await openBrowserSocket(base, { token: "nope", proto: OMP_PROTO - 1 });
		expect((await wrongAndStale.closed).code).toBe(4401);

		// The `token` query param (all a browser can send) authenticates: the
		// socket primes hello_ok with the session identity and acks commands.
		const queryStream = await openBrowserSocket(base, { token: "sekret" });
		const queryHello = await waitForFrame(queryStream.frames, "hello_ok", 10_000, "query hello_ok");
		expect(queryHello.proto).toBe(OMP_PROTO);
		expect(queryHello.cwd).toBe(tmp);
		expect(queryHello.pid).toBe(child.pid);
		expect(queryHello.name).toBe(path.basename(tmp));
		expect(typeof queryHello.version).toBe("string");
		expect(
			await queryStream.command({ type: "call", id: "c-q1", method: "getSettings", args: [] }),
		).toEqual({ ok: true });

		// The Authorization header stays accepted for non-browser clients, with a
		// case-insensitive scheme and the exact token.
		const headerStream = await openBrowserSocket(base, {
			headers: { authorization: "bearer sekret" },
		});
		await waitForFrame(headerStream.frames, "hello_ok", 10_000, "header hello_ok");
		expect(
			await headerStream.command({ type: "call", id: "c-h1", method: "getSettings", args: [] }),
		).toEqual({ ok: true });

		// The non-wire routes stay gated off-loopback, and the session serves no
		// HTML: an authenticated "/" is the plain-text 404 pointing at the fleet,
		// and so are the removed SSE/POST routes.
		const unauthRoot = await fetch(`${base}/`);
		expect(unauthRoot.status).toBe(401);
		expect((await fetch(`${base}/events`)).status).toBe(401);
		const authedRoot = await fetch(`${base}/`, { headers: { authorization: "Bearer sekret" } });
		expect(authedRoot.status).toBe(404);
		expect(authedRoot.headers.get("content-type")).toContain("text/plain");
		expect(await authedRoot.text()).toContain("this is a session process (no web UI)");
		expect(
			(await fetch(`${base}/events`, { headers: { authorization: "Bearer sekret" } })).status,
		).toBe(404);

		queryStream.close();
		headerStream.close();
	}

	loopback.close();
	await cleanup();
}, 30_000);

test("OMP_SESSION| listening line is the first stdout line and parses as StdoutContractLine", async () => {
	const proc = await spawnSession({});
	running.push(proc);
	const parsed = parseContractLine(proc.firstLine);
	if (!parsed) throw new Error(`first stdout line is not an OMP_SESSION| line: ${proc.firstLine}`);
	if (parsed.event !== "listening") throw new Error(`expected listening line, got ${parsed.event}`);
	expect(parsed.bind).toBe("127.0.0.1");
	expect(parsed.port).toBe(proc.port);
	await proc.cleanup();
}, 30_000);

test("loopback /ws opens with hello_ok as the FIRST frame, carrying the session identity", async () => {
	const proc = await spawnSession({});
	running.push(proc);
	const { child, tmp, port, cleanup } = proc;
	const socket = await openBrowserSocket(`http://127.0.0.1:${port}`);
	const hello = await waitForFrame(socket.frames, "hello_ok", 10_000, "hello_ok");
	expect(hello.proto).toBe(OMP_PROTO);
	expect(hello.cwd).toBe(tmp);
	expect(hello.pid).toBe(child.pid);
	expect(hello.name).toBe(path.basename(tmp));
	expect(typeof hello.version).toBe("string");
	// hello_ok precedes the attach priming on every socket open, and the
	// priming is sequenced 1..k below the delta era.
	expect(socket.frames[0].type).toBe("hello_ok");
	const attached = await waitForFrame(socket.frames, "attached", 10_000, "attached frame");
	expect(attached.scope).toBe("s1");
	// `ready` is priming when the gate already cleared, else a live delta: wait for it, then
	// every frame below the delta era is priming and numbered 1..k with no gap.
	await waitForFrame(socket.frames, "ready", 20_000, "ready frame");
	expect(socket.seqs.every((seq) => seq !== null)).toBe(true);
	const primingSeqs = socket.seqs.filter((seq) => seq! < DELTA_SEQ_START);
	expect(primingSeqs.length).toBeGreaterThanOrEqual(2);
	expect(primingSeqs).toEqual(primingSeqs.map((_, i) => i + 1));
	expect(socket.frames[1].type).toBe("attached");

	// A message that is no `{"cmd":...}` object breaks the contract: close 4400.
	socket.sendRaw("{not json");
	const closed = await socket.closed;
	expect(closed.code).toBe(4400);
	expect(closed.kind).toBe("protocol_violation");
	await cleanup();
}, 30_000);

test("a dial with a missing or different proto closes 4426 before any frame", async () => {
	const proc = await spawnSession({});
	running.push(proc);
	const base = `http://127.0.0.1:${proc.port}`;
	for (const proto of [OMP_PROTO - 1, null]) {
		const socket = await openBrowserSocket(base, { proto });
		const closed = await socket.closed;
		expect(closed.code).toBe(4426);
		expect(closed.kind).toBe("proto_mismatch");
		expect(socket.frames).toEqual([]);
	}
	await proc.cleanup();
}, 30_000);

test("a non-upgrade request to /ws is a 400; the old /events and /command routes are unknown routes", async () => {
	const proc = await spawnSession({});
	running.push(proc);
	const base = `http://127.0.0.1:${proc.port}`;
	expect((await fetch(`${base}/ws?proto=${OMP_PROTO}`)).status).toBe(400);
	const events = await fetch(`${base}/events`);
	expect(events.status).toBe(404);
	expect(await events.text()).toContain("this is a session process (no web UI)");
	const command = await fetch(`${base}/command`, {
		method: "POST",
		body: JSON.stringify({ type: "call", id: "gone", method: "getSettings", args: [] }),
	});
	expect(command.status).toBe(404);
	await proc.cleanup();
}, 30_000);

test("idle auto-exit: --idle-timeout 1s exits the process via shutdown", async () => {
	const proc = await spawnSession({
		args: ["--idle-timeout", "1s"],
		env: { OMP_SESSION_TEST_IDLE_CHECK_MS: "250" },
	});
	running.push(proc);
	expect(proc.port).toBeGreaterThan(0);
	// No sockets: the first check past the 1s idle timeout finds it idle and
	// shutdown() exits 0 (250ms check tick via the test env hook, not the 15s default).
	const code = await Promise.race([
		proc.child.exited,
		sleep(10_000).then(() => "timeout" as const),
	]);
	expect(code).toBe(0);
	await proc.cleanup();
}, 30_000);

test("an open socket suppresses idle auto-exit; closing it lets the session exit", async () => {
	const proc = await spawnSession({
		args: ["--idle-timeout", "1s"],
		env: { OMP_SESSION_TEST_IDLE_CHECK_MS: "250" },
	});
	running.push(proc);
	const { child, port, cleanup } = proc;
	const socket = await openBrowserSocket(`http://127.0.0.1:${port}`);
	await waitForFrame(socket.frames, "attached", 10_000, "attached frame");
	// Span several 250ms idle-check ticks (the env hook) with the socket
	// open: an open socket counts as a client, so the process must stay
	// alive past ticks that would otherwise exit it (1s idle timeout).
	await sleep(1500);
	expect(child.exitCode).toBeNull();
	socket.close();
	// The socket closed → nothing suppresses idle: the next tick (≤250ms)
	// finds it idle and shutdown() exits 0.
	const code = await Promise.race([child.exited, sleep(10_000).then(() => "timeout" as const)]);
	expect(code).toBe(0);
	await cleanup();
}, 30_000);

test("an extension status kept with no client neither shows as a pending request nor holds idle exit", async () => {
	const agentDir = tempDir("omp-session-agent-");
	await mkdir(path.join(agentDir, "extensions"));
	await writeFile(
		path.join(agentDir, "extensions", "status-probe.ts"),
		'export default (pi) => pi.on("session_start", (_event, ctx) => ctx.ui.setStatus("probe", "Indexing"));\n',
	);
	const proc = await spawnSession({
		args: ["--idle-timeout", "1s"],
		env: { OMP_SESSION_TEST_IDLE_CHECK_MS: "250" },
		agentDir,
	});
	running.push(proc);
	const { child, port, cleanup } = proc;
	// Set at session start, before anyone attached: the first client is primed with it, and the
	// session reports no request waiting on the user.
	const socket = await openBrowserSocket(`http://127.0.0.1:${port}`);
	await waitForFrame(socket.frames, "collab_status", 10_000, "priming through collab_status");
	expect(socket.frames).toContainEqual(
		expect.objectContaining({
			type: "ui_request",
			method: "browser_ui",
			params: expect.objectContaining({ id: "status:probe" }),
		}),
	);
	const state = await waitForFrame(socket.frames, "state", 10_000, "state");
	expect(state).toMatchObject({ state: { pendingUiRequestIds: [] } });
	socket.close();
	// The status outlives the client; the session still exits on the next idle tick (≤250ms past 1s).
	const code = await Promise.race([child.exited, sleep(10_000).then(() => "timeout" as const)]);
	expect(code).toBe(0);
	await cleanup();
}, 30_000);

test("prompt-family calls fail with not_ready until the readiness gate clears", async () => {
	// The delay must outlast the stream open + prompt + not_ready round-trip
	// (sub-second on any machine), then clear so the test sees the gate open.
	// 2000ms keeps that ordering with margin; 5000 only padded the suite.
	const proc = await spawnSession({ env: { OMP_SESSION_TEST_READY_DELAY_MS: "2000" } });
	running.push(proc);
	const { port, cleanup } = proc;
	const base = `http://127.0.0.1:${port}`;
	const socket = await openBrowserSocket(base);
	// The open auto-attaches; the priming arrives with the constant guard
	// token (Phase 6: de-muxed, so the client hides the sessions sidebar).
	const attached = await waitForFrame(socket.frames, "attached", 10_000, "attached frame");
	expect(attached.scope).toBe("s1");
	// The gate is still closed: prompt is rejected with not_ready, not a model error.
	const resp = await socket.command({
		type: "call",
		id: "c1",
		method: "prompt",
		args: ["hello"],
	});
	expect(resp).toEqual({ ok: true });
	const notReady = await waitFor(
		() => socket.frames.find((f) => f.type === "call_result" && f.id === "c1") ?? null,
		10_000,
		"not_ready call_result",
	);
	expect(notReady.ok).toBe(false);
	expect(notReady.error).toBe("not_ready");
	// The gate clears: ready is broadcast and state snapshots carry readyAt.
	await waitForFrame(socket.frames, "ready", 20_000, "ready frame");
	await waitFor(
		() => {
			const frame = socket.frames.find((f) => {
				if (f.type !== "state") return false;
				const st = f.state;
				return typeof st === "object" && st !== null && "readyAt" in st && st.readyAt !== undefined;
			});
			return frame ?? null;
		},
		10_000,
		"state with readyAt",
	);
	socket.close();
	await cleanup();
}, 30_000);

test("removed mux commands fall through to the unknown-command error; read-only call probes still answer", async () => {
	const proc = await spawnSession({});
	running.push(proc);
	const { port, cleanup } = proc;
	const base = `http://127.0.0.1:${port}`;
	const socket = await openBrowserSocket(base);
	// The attached frame carries the constant guard token.
	const attached = await waitForFrame(socket.frames, "attached", 10_000, "attached frame");
	expect(attached.scope).toBe("s1");

	// The four removed mux commands (plus attach/detach, which only exist at
	// the fleet edge) fall through to the generic unknown-command error; a
	// benign read-only call probe still answers with call_result.
	await socket.command({ type: "create_session", cwd: "/tmp", id: "m1" });
	await socket.command({ type: "attach", workspaceId: "s1", id: "m2" });
	await socket.command({ type: "detach", id: "m3" });
	await socket.command({ type: "close_session", sessionId: "s1", id: "m4" });
	await socket.command({ type: "list_live_sessions", id: "m5" });
	await socket.command({ type: "call", id: "m6", method: "getSettings", args: [] });
	const unknown = await waitFor<Frame[]>(
		() => {
			const errors = socket.frames.filter(
				(f) => f.type === "error" && String(f.error).includes("Unknown command:"),
			);
			return errors.length >= 5 ? errors : null;
		},
		10_000,
		"five unknown-command errors",
	);
	for (const type of [
		"create_session",
		"attach",
		"detach",
		"close_session",
		"list_live_sessions",
	]) {
		expect(unknown.some((f) => String(f.error).includes(`"${type}"`))).toBe(true);
	}
	const probe = await waitForFrame(
		socket.frames,
		"call_result",
		10_000,
		"call_result for the probe",
	);
	expect(probe.id).toBe("m6");
	expect(probe.ok).toBe(true);

	// live_sessions is never emitted (the frame is gone from the protocol).
	// Real delay: the subprocess is the only authority on what it broadcasts;
	// fake timers cannot drive another process's event loop.
	await sleep(1000);
	expect(socket.frames.some((f) => f.type === "live_sessions")).toBe(false);

	// Fleet-edge commands are rejected on a bare omp-session.
	await socket.command({ type: "spawn", cwd: "/tmp", id: "m7" });
	await socket.command({ type: "stop", workspaceId: "d1", id: "m8" });
	await waitFor(
		() =>
			socket.frames.filter((f) => f.type === "error" && f.error === "fleet-only command").length >=
			2
				? true
				: null,
		10_000,
		"fleet-only errors",
	);
	socket.close();
	await cleanup();
}, 30_000);

test("a command id re-sent on the same socket is acked again and replays the recorded answer", async () => {
	const proc = await spawnSession({});
	running.push(proc);
	const { port, cleanup } = proc;
	const base = `http://127.0.0.1:${port}`;
	const socket = await openBrowserSocket(base);
	await waitForFrame(socket.frames, "attached", 10_000, "attached frame");
	// The same command id sent twice: both ack, the method dispatches ONCE, and
	// the duplicate receives the answer the original produced. The duplicate is
	// the client recovering a lost answer (call_result is a non-ringed unicast),
	// so a dedup that re-accepted silently would leave that recovery re-send
	// unanswered forever.
	const payload = { type: "call", id: "dup-cmd", method: "setSessionName", args: ["dup-name"] };
	const first = await socket.command(payload);
	const second = await socket.command(payload);
	expect(first).toEqual({ ok: true });
	expect(second).toEqual({ ok: true });
	await waitFor(
		() =>
			socket.frames.filter((f) => f.type === "call_result" && f.id === "dup-cmd").length >= 2
				? true
				: null,
		10_000,
		"replayed call_result for dup-cmd",
	);
	// Real delay: the dedup window and answer delivery live in the subprocess;
	// only observing real time proves the duplicate was NOT re-dispatched.
	await sleep(1200);
	const answers = socket.frames.filter((f) => f.type === "call_result" && f.id === "dup-cmd");
	expect(answers).toHaveLength(2);
	expect(answers[1]).toEqual(answers[0]); // the replay is the recorded answer
	// The post-mutation state resync is the dispatch's own fingerprint: exactly
	// one broadcast carried the new name, so the duplicate replayed an answer
	// instead of executing the call again.
	const resyncs = socket.frames.filter((f) => stateSessionName(f) === "dup-name");
	expect(resyncs).toHaveLength(1);

	// A FAILED dispatch replays its real error the same way: the recovery must
	// report the session's failure, never a fabricated success.
	const bad = { type: "call", id: "dup-err", method: "no-such-method", args: [] };
	await socket.command(bad);
	await socket.command(bad);
	await waitFor(
		() =>
			socket.frames.filter((f) => f.type === "call_result" && f.id === "dup-err").length >= 2
				? true
				: null,
		10_000,
		"replayed error call_result for dup-err",
	);
	const errors = socket.frames.filter((f) => f.type === "call_result" && f.id === "dup-err");
	expect(errors).toHaveLength(2);
	expect(errors[0].ok).toBe(false);
	expect(String(errors[0].error)).toContain("Unknown method");
	expect(errors[1]).toEqual(errors[0]);
	socket.close();
	await cleanup();
}, 30_000);

test("command dedup survives a reconnect: the same id re-sent on a new socket is acked and replayed, never re-dispatched", async () => {
	const proc = await spawnSession({});
	running.push(proc);
	const { port, cleanup } = proc;
	const base = `http://127.0.0.1:${port}`;
	const clientId = crypto.randomUUID();
	const first = await openBrowserSocket(base, { clientId });
	await waitForFrame(first.frames, "attached", 10_000, "attached frame");
	// The client sent a command, the socket dropped before it saw the answer:
	// the page re-sends the SAME id after reconnecting, inside the dedup window.
	const payload = {
		type: "call",
		id: "reconnect-cmd",
		method: "setSessionName",
		args: ["re-name"],
	};
	expect(await first.command(payload)).toEqual({ ok: true });
	const original = await waitFor(
		() => first.frames.find((f) => f.type === "call_result" && f.id === "reconnect-cmd") ?? null,
		10_000,
		"original call_result",
	);
	// The dispatch's post-mutation resync follows its answer; let it land on
	// this socket so none of it can reach the next one mid-test.
	await waitFor(
		() => (first.frames.some((f) => stateSessionName(f) === "re-name") ? true : null),
		10_000,
		"post-mutation state resync",
	);
	first.close();
	await first.closed;

	const second = await openBrowserSocket(base, { clientId });
	await waitForFrame(second.frames, "attached", 10_000, "attached frame on the second socket");
	expect(second.frames.some((f) => f.type === "call_result" && f.id === "reconnect-cmd")).toBe(
		false,
	);
	expect(await second.command(payload)).toEqual({ ok: true });
	const replay = await waitFor(
		() => second.frames.find((f) => f.type === "call_result" && f.id === "reconnect-cmd") ?? null,
		10_000,
		"replayed call_result on the second socket",
	);
	expect(replay).toEqual(original);
	// Real delay: only observing real time proves nothing re-dispatched. The
	// fresh priming's state carries the name once; a re-dispatch would
	// broadcast a second `state` delta carrying it.
	await sleep(1200);
	expect(
		second.frames.filter(
			(f, i) => stateSessionName(f) === "re-name" && second.seqs[i]! >= DELTA_SEQ_START,
		),
	).toHaveLength(0);
	expect(
		second.frames.filter((f) => f.type === "call_result" && f.id === "reconnect-cmd"),
	).toHaveLength(1);
	second.close();
	await cleanup();
}, 30_000);

test("the socket rejects non-command messages and never dispatches inherited names", async () => {
	const proc = await spawnSession({});
	running.push(proc);
	const { port, cleanup } = proc;
	const base = `http://127.0.0.1:${port}`;
	const socket = await openBrowserSocket(base);
	await waitForFrame(socket.frames, "attached", 10_000, "attached frame");
	// A message that is no `{"cmd":<object with a string id>}` is a protocol
	// violation: close 4400. A bare `null` used to pass JSON.parse and crash on
	// `cmd.id`; `{}`-like bodies reached the switch.
	for (const body of [
		"null",
		"42",
		'"text"',
		"[]",
		'{"type":"call"}',
		'{"cmd":null}',
		'{"cmd":{"type":"call"}}',
		'{"cmd":{"type":"call","id":""}}',
	]) {
		const probe = await openBrowserSocket(base);
		probe.sendRaw(body);
		const closed = await probe.closed;
		expect(closed.code).toBe(4400);
		expect(closed.kind).toBe("protocol_violation");
	}
	// A binary message is a protocol violation too.
	const binary = await openBrowserSocket(base);
	binary.sendBinary(new TextEncoder().encode('{"cmd":{"type":"call","id":"b1"}}'));
	expect((await binary.closed).code).toBe(4400);

	// A command that carries an id but no valid shape is nacked 400 with that id
	// and leaves the socket open.
	const malformed = await socket.command({ id: "x" });
	expect(malformed.ok).toBe(false);
	if (!malformed.ok) expect(malformed.status).toBe(400);
	// An oversize command is nacked 413, not a socket close.
	const oversize = await socket.command({
		type: "call",
		id: "oversize",
		method: "getSettings",
		args: ["x".repeat(MAX_COMMAND_BYTES + 1024)],
	});
	expect(oversize.ok).toBe(false);
	if (!oversize.ok) expect(oversize.status).toBe(413);
	// `constructor` is an inherited property of every object. Pre-fix the
	// METHODS lookup found Object itself and answered ok with the session.
	const inherited = { type: "call", id: "proto-name", method: "constructor", args: [] };
	expect(await socket.command(inherited)).toEqual({ ok: true });
	await waitFor(
		() =>
			socket.frames.some((f) => f.type === "call_result" && f.id === "proto-name") ? true : null,
		10_000,
		"call_result for proto-name",
	);
	const answer = socket.frames.find((f) => f.type === "call_result" && f.id === "proto-name");
	expect(answer?.ok).toBe(false);
	expect(String(answer?.error)).toContain("Unknown method");
	socket.close();
	await cleanup();
}, 30_000);

test("a >4 MiB transcript primes as chunked history; the stream stays attached (no backpressure kill)", async () => {
	// Fixture: a resumed session whose serialized transcript exceeds the 4 MiB
	// client backpressure cap (real transcripts cross it via base64 image data
	// URLs inside messages; a huge text payload exercises the same wire size).
	// Pre-fix, the single history frame tripped the per-consumer send cap and terminated
	// the socket right after `attached`, so the session could never attach.
	const bigDir = await mkdtemp(path.join(os.tmpdir(), "omp-session-test-big-"));
	try {
		const chunk = "x".repeat(900 * 1024);
		const fixture = path.join(bigDir, "big.jsonl");
		const entries = [
			JSON.stringify({
				type: "session",
				version: 3,
				id: "big",
				timestamp: new Date().toISOString(),
				cwd: bigDir,
			}),
		];
		for (let i = 0; i < 6; i++) {
			entries.push(
				JSON.stringify({
					type: "message",
					id: `m${i}`,
					parentId: i === 0 ? null : `m${i - 1}`,
					timestamp: new Date().toISOString(),
					message: { role: "user", content: [{ type: "text", text: `${i}:${chunk}` }] },
				}),
			);
		}
		await writeFile(fixture, entries.join("\n") + "\n");

		// The session's project dir is spawn-bound and the transcript records its
		// own cwd in the session header: 18.2.6 refuses a resume whose recorded
		// cwd differs from the session's, so the session exits 78 instead of
		// booting fresh. The fixture's dir becomes the session cwd.
		const proc = await spawnSession({
			args: ["--resume", fixture],
			env: { OMP_SESSION_CWD: bigDir },
		});
		running.push(proc);
		const { port, cleanup } = proc;
		const base = `http://127.0.0.1:${port}`;
		const socket = await openBrowserSocket(base);
		const hello = await waitForFrame(socket.frames, "hello_ok", 10_000, "hello_ok");
		expect(hello.proto).toBe(OMP_PROTO);
		expect(socket.frames[0].type).toBe("hello_ok");
		await waitForFrame(socket.frames, "attached", 10_000, "attached frame");

		// The whole history arrives across multiple chunks, the last tagged
		// final: true. A terminated stream would have delivered nothing after
		// `attached` (the pre-fix behavior), so arrival alone proves survival.
		const historyFrames = await waitFor<Frame[]>(
			() => {
				const hs = socket.frames.filter((f) => f.type === "history");
				return hs.length >= 2 && hs.at(-1)?.final === true ? hs : null;
			},
			20_000,
			"chunked history (>= 2 frames ending in final: true)",
		);
		// The fixture is genuinely over the cap, and every chunk is well under
		// it (a pre-fix single frame never fit the stream at all).
		const totalBytes = historyFrames.reduce((n, f) => n + JSON.stringify(f).length, 0);
		expect(totalBytes).toBeGreaterThan(4 * 1024 * 1024);
		for (const h of historyFrames) {
			expect(JSON.stringify(h).length).toBeLessThan(1024 * 1024);
			expect(Array.isArray(h.messages)).toBe(true);
		}
		expect(historyFrames.slice(0, -1).every((h) => h.final === false)).toBe(true);
		expect(historyFrames.at(-1)?.final).toBe(true);

		// Reassembling per the client contract (accumulate non-final chunks,
		// load on final) yields the complete transcript in order.
		const all = historyFrames.flatMap((h) => h.messages as unknown[]);
		expect(all).toHaveLength(6);
		const first = (all[0] as { content?: Array<{ type?: string; text?: unknown }> }).content?.[0];
		expect(first?.type).toBe("text");
		expect(typeof first?.text).toBe("string");
		expect(String(first?.text).startsWith("0:")).toBe(true);
		const last = (all[5] as { content?: Array<{ type?: string; text?: unknown }> }).content?.[0];
		expect(typeof last?.text).toBe("string");
		expect(String(last?.text).startsWith("5:")).toBe(true);

		// Priming continued past history (state follows it and reflects the
		// resumed transcript), and the stream is STILL attached: a command
		// answer arrives on the same stream, which a terminated
		// (drop-and-resume) stream would never deliver.
		const state = await waitForFrame(socket.frames, "state", 10_000, "state");
		expect((state.state as { messageCount?: number }).messageCount).toBe(6);
		expect(socket.frames.findIndex((f) => f.type === "state")).toBeGreaterThan(
			socket.frames.findIndex((f) => f.type === "history"),
		);
		await socket.command({ type: "call", id: "big-liveness", method: "getSettings", args: [] });
		await waitForFrame(socket.frames, "call_result", 10_000, "call_result after priming");
		socket.close();
		await cleanup();
	} finally {
		await rm(bigDir, { recursive: true, force: true }).catch(() => {});
	}
}, 60_000);

test("--resume of a transcript recorded under another cwd exits 78 and names both cwds, never booting fresh", async () => {
	// 18.2.6 refuses a switch whose recorded cwd differs from the session's
	// project dir (SESSION_CWD_CHANGE_REJECTED → switchSession false). The
	// session's own project dir is spawn-bound, so this is unfixable from the
	// resume flag alone: the message has to say which two cwds disagree, and
	// the session has to refuse rather than start an empty session in its place.
	const foreignDir = await mkdtemp(path.join(os.tmpdir(), "omp-session-test-foreign-"));
	try {
		const fixture = path.join(foreignDir, "foreign.jsonl");
		await writeFile(
			fixture,
			[
				JSON.stringify({
					type: "session",
					version: 3,
					id: "foreign",
					timestamp: new Date().toISOString(),
					cwd: foreignDir,
				}),
				JSON.stringify({
					type: "message",
					id: "m0",
					parentId: null,
					timestamp: new Date().toISOString(),
					message: { role: "user", content: [{ type: "text", text: "hi" }] },
				}),
			].join("\n") + "\n",
		);
		// spawnRefusedSession's project dir is its own hermetic tmp, so the
		// resume is cross-cwd by construction. The refusal follows bind (the
		// switch needs the SDK session), so the listening line has printed.
		const refused = await spawnRefusedSession({ args: ["--resume", fixture] });
		expect(refused.exitCode).toBe(OMP_SESSION_EXIT_RESUME_FAILED);
		expect(refused.stderr).toContain(`--resume ${fixture}: session switch returned false`);
		expect(refused.stderr).toContain(`the session was recorded under ${foreignDir}`);
		expect(refused.stderr).toMatch(/this session runs \/tmp\/omp-session-test-[^)]+/);
		expect(refused.stderr).toContain("refusing to start fresh");
	} finally {
		await rm(foreignDir, { recursive: true, force: true });
	}
}, 30_000);

test("--resume of a transcript whose recorded directory was deleted exits 78, never continuing in the session's cwd", async () => {
	// The SDK's own CLI resumes such a session in the launch directory with a
	// warning. A browser-driven resume names a session, so it restores that
	// session or refuses: the recorded cwd stays the header's, differs from the
	// session's project dir, and the switch is rejected.
	const workDir = await mkdtemp(path.join(os.tmpdir(), "omp-session-test-gone-"));
	try {
		const goneDir = path.join(workDir, "deleted-project");
		const fixture = path.join(workDir, "gone.jsonl");
		await writeFile(
			fixture,
			[
				JSON.stringify({
					type: "session",
					version: 3,
					id: "gone",
					timestamp: new Date().toISOString(),
					cwd: goneDir,
				}),
				JSON.stringify({
					type: "message",
					id: "m0",
					parentId: null,
					timestamp: new Date().toISOString(),
					message: { role: "user", content: [{ type: "text", text: "hi" }] },
				}),
			].join("\n") + "\n",
		);
		const refused = await spawnRefusedSession({ args: ["--resume", fixture] });
		expect(refused.exitCode).toBe(OMP_SESSION_EXIT_RESUME_FAILED);
		expect(refused.stderr).toContain(`--resume ${fixture}: session switch returned false`);
		expect(refused.stderr).toContain(`the session was recorded under ${goneDir}`);
		expect(refused.stderr).toContain("refusing to start fresh");
	} finally {
		await rm(workDir, { recursive: true, force: true });
	}
}, 30_000);

test("small transcripts keep the single-frame history shape (no `final` field)", async () => {
	const proc = await spawnSession({});
	running.push(proc);
	const { port, cleanup } = proc;
	const socket = await openBrowserSocket(`http://127.0.0.1:${port}`);
	const history = await waitForFrame(socket.frames, "history", 10_000, "history frame");
	expect(history.messages).toEqual([]);
	expect("final" in history).toBe(false);
	socket.close();
	await cleanup();
}, 30_000);

test("backpressure drop is a typed close: a socket buffering past the cap closes 4503; the session stays alive for resume", async () => {
	// A socket whose peer stops reading must not read as a dormant close: the
	// session closes it with the typed 4503 slow_consumer (the retired SSE path had to
	// mark the drop with an in-band stream_reset frame, because a chunked body
	// cannot carry a close reason). The cap is CLIENT_BACKPRESSURE_BYTES of
	// buffered amount; the test overflows it with several >4 MiB answer
	// frames (formatSessionAsText serializes the whole resumed transcript as
	// ONE frame) toward a raw TCP peer that has stopped reading, and proves
	// the typed close arrives after the buffered data and the session serves a
	// fresh socket right after.
	const bigDir = await mkdtemp(path.join(os.tmpdir(), "omp-session-test-bpres-"));
	try {
		const chunk = "x".repeat(900 * 1024);
		const fixture = path.join(bigDir, "big.jsonl");
		const entries = [
			JSON.stringify({
				type: "session",
				version: 3,
				id: "big",
				timestamp: new Date().toISOString(),
				cwd: bigDir,
			}),
		];
		for (let i = 0; i < 6; i++) {
			entries.push(
				JSON.stringify({
					type: "message",
					id: `m${i}`,
					parentId: i === 0 ? null : `m${i - 1}`,
					timestamp: new Date().toISOString(),
					message: { role: "user", content: [{ type: "text", text: `${i}:${chunk}` }] },
				}),
			);
		}
		await writeFile(fixture, entries.join("\n") + "\n");

		// Same cwd alignment as the chunked-history fixture above: the resumed
		// transcript must record the session's project dir or it loads empty.
		const proc = await spawnSession({
			args: ["--resume", fixture],
			env: { OMP_SESSION_CWD: bigDir },
		});
		running.push(proc);
		const { port, cleanup } = proc;
		const base = `http://127.0.0.1:${port}`;
		// A peer that primes, then stops reading, then asks for answers the session
		// cannot get out: its send buffer grows past the cap.
		const stalled = await openRawBrowserSocket(port);
		await waitFor(
			() => (stalled.types.has("history") && stalled.types.has("state") ? true : null),
			20_000,
			"priming read before the stall",
		);
		stalled.pause();
		// Each answer serializes the whole 5.4 MB transcript in one frame; the
		// session checks the socket's buffered amount before every send, so the
		// sends that find it over the cap close the socket instead of queueing.
		for (let i = 0; i < 6; i++) {
			stalled.sendCommand({ type: "call", id: `bp-${i}`, method: "formatSessionAsText", args: [] });
		}
		// Real delay: the buffering happens in the subprocess's kernel/userland buffers.
		await sleep(1500);
		// What the peer then reads ends with the typed close, not a bare EOF: the
		// drop is a 4503 slow_consumer (drop-and-resume), distinct from a dormant close.
		const closed = await stalled.drainToClose();
		expect(closed.code).toBe(4503);
		expect(closed.kind).toBe("slow_consumer");
		expect(closed.reason).toContain("backpressure");
		stalled.destroy();
		// The session is ALIVE: a fresh socket attaches and answers commands.
		const resumed = await openBrowserSocket(base);
		const hello2 = await waitForFrame(resumed.frames, "hello_ok", 10_000, "hello_ok after drop");
		expect(hello2.proto).toBe(OMP_PROTO);
		expect(
			await resumed.command({ type: "call", id: "bp-live", method: "getSettings", args: [] }),
		).toEqual({
			ok: true,
		});
		await waitForFrame(resumed.frames, "call_result", 10_000, "call_result after resume");
		resumed.close();
		await cleanup();
	} finally {
		await rm(bigDir, { recursive: true, force: true }).catch(() => {});
	}
}, 60_000);

test("a deduped id survives a burst past COMMAND_DEDUP_ANSWER_CAP: the replay is re-accepted, never re-executed", async () => {
	const proc = await spawnSession({});
	running.push(proc);
	const { port, cleanup } = proc;
	const base = `http://127.0.0.1:${port}`;
	const socket = await openBrowserSocket(base);
	await waitForFrame(socket.frames, "attached", 10_000, "attached frame");
	// A browser recovering a lost answer re-sends the same id every 5s for the
	// whole dedup window, so id memory has to outlive a window of other
	// commands: answers are capped tightly (they can be large), ids are not.
	const payload = { type: "call", id: "cap-a", method: "setSessionName", args: ["cap-name"] };
	await socket.command(payload);
	await waitForFrame(socket.frames, "call_result", 10_000, "initial call_result");
	// Distinct ids past the answer cap, oldest-first: pre-fix these evicted
	// cap-a itself, and the replay below dispatched the call a SECOND time.
	for (let i = 0; i < COMMAND_DEDUP_ANSWER_CAP + 6; i++) {
		const res = await socket.command({
			type: "call",
			id: `cap-fill-${i}`,
			method: "getSettings",
			args: [],
		});
		expect(res).toEqual({ ok: true });
	}
	// The replay (the client's recovery attempt) must NOT re-dispatch, which
	// only the dispatch fingerprint can show: the post-mutation resync.
	await socket.command(payload);
	await sleep(1200); // real time: the subprocess owns the dedup maps
	expect(socket.frames.filter((f) => stateSessionName(f) === "cap-name")).toHaveLength(1);
	expect(socket.frames.filter((f) => f.type === "call_result" && f.id === "cap-a")).toHaveLength(1);
	socket.close();
	await cleanup();
}, 30_000);

test("resume with a delta-era `after` replays no snapshot-era deltas (finding #2)", async () => {
	// The finding: primeConsumer always sent the full priming, and then, for
	// an `after` >= DELTA_SEQ_START, replayed ring.after(last). The
	// replayed window includes deltas whose effects are ALREADY inside the
	// just-primed fresh history/state, so a resume overlapping a completed turn
	// double-applies every message/tool item (duplicated chat items, stranded
	// tool cards). Fix: replay only deltas with seq > max(last, snapshotSeq-1),
	// where snapshotSeq is the delta high-water mark captured BEFORE the
	// priming snapshot is built.
	//
	// This exercises the overlap end-to-end at the socket level: a ringed delta
	// whose effect the fresh priming provably carries must NOT come back down
	// the re-primed stream. The event-delta variant needs a live model turn
	// (integration tests cannot drive one), so the ringed `state` delta from a
	// settings mutation stands in; it is ringed and snapshot-carried exactly
	// like the message/tool event deltas, so the replay-window math is
	// identical.
	const proc = await spawnSession({});
	running.push(proc);
	const { port, cleanup } = proc;
	const base = `http://127.0.0.1:${port}`;
	const socket = await openBrowserSocket(base);
	await waitForFrame(socket.frames, "ready", 20_000, "ready frame");

	// Deterministic ringed delta: setSessionName broadcasts a state delta
	// (seq >= DELTA_SEQ_START), and every later prime's state snapshot
	// carries its effect (sessionName "ringed delta"). No model needed.
	await socket.command({
		type: "call",
		id: "sn1",
		method: "setSessionName",
		args: ["ringed delta"],
	});
	const deltaIdx = await waitFor(
		() => {
			const idx = socket.seqs.findIndex(
				(id, i) =>
					id !== null &&
					id >= DELTA_SEQ_START &&
					socket.frames[i]?.type === "state" &&
					stateSessionName(socket.frames[i]) === "ringed delta",
			);
			return idx >= 0 ? idx : null;
		},
		10_000,
		"setSessionName state delta",
	);
	const deltaSeq = socket.seqs[deltaIdx];
	expect(deltaSeq).toBeGreaterThanOrEqual(DELTA_SEQ_START);

	// Drop and reconnect with `after` INSIDE the delta window (one behind the
	// ringed delta): pre-fix, ring.after(deltaSeq-1) replayed it.
	socket.close();
	await socket.closed;
	const resumed = await openBrowserSocket(base, { after: deltaSeq! - 1 });
	await waitForFrame(resumed.frames, "ready", 10_000, "resumed ready");
	// The overlap, proven: the fresh priming itself carries the delta's effect,
	// so re-delivering the delta would be a redundant double-apply.
	const resumedState = await waitForFrame(resumed.frames, "state", 10_000, "resumed state");
	expect(stateSessionName(resumedState)).toBe("ringed delta");
	// The re-primed socket must contain no delta-era frame: the snapshot-era
	// delta was not replayed and the idle session emitted no new deltas during
	// the prime. The replay (pre-fix) is sent synchronously right after
	// the last priming frame, so a short real wait observes the subprocess's
	// delivery; fake timers cannot drive another process (same convention as
	// the dedup and removed-mux tests above).
	await sleep(1500);
	expect(resumed.seqs.every((seq) => seq! < DELTA_SEQ_START)).toBe(true);
	resumed.close();
	await cleanup();
}, 30_000);

test("resume with `after` while deltas keep arriving: every ringed delta lands once per seq and the page converges on the last state", async () => {
	// A second page keeps mutating (each setSessionName is a ringed `state`
	// delta plus its answer) while the resumer re-primes with `after` inside
	// the delta window. Whether a delta falls inside the priming snapshot, is
	// delivered live mid-prime, or rides the ring replay (which re-sends mid-prime
	// live deltas under the SAME seq so the client drops the repeat), the page
	// must neither lose one nor see two different frames under one seq, and
	// must end on the last state.
	const proc = await spawnSession({});
	running.push(proc);
	const { port, cleanup } = proc;
	const base = `http://127.0.0.1:${port}`;
	const mutator = await openBrowserSocket(base);
	const watcher = await openBrowserSocket(base);
	await waitForFrame(watcher.frames, "ready", 20_000, "watcher ready");
	await watcher.command({ type: "call", id: "seed", method: "setSessionName", args: ["seed"] });
	const seedSeq = await waitFor(
		() => {
			const i = watcher.frames.findIndex((f) => stateSessionName(f) === "seed");
			return i >= 0 ? watcher.seqs[i]! : null;
		},
		10_000,
		"seed state delta",
	);
	expect(seedSeq).toBeGreaterThanOrEqual(DELTA_SEQ_START);
	watcher.close();
	await watcher.closed;

	const names = Array.from({ length: 40 }, (_, i) => `flood-${i}`);
	const flood = (async () => {
		for (const [i, name] of names.entries()) {
			await mutator.command({
				type: "call",
				id: `flood-${i}`,
				method: "setSessionName",
				args: [name],
			});
		}
	})();
	const resumed = await openBrowserSocket(base, { after: seedSeq });
	await flood;
	const last = names.at(-1)!;
	await waitFor(
		() => (resumed.frames.some((f) => stateSessionName(f) === last) ? true : null),
		15_000,
		"the last flooded state on the resumed page",
	);
	// Real delay: late duplicates (live + replay) and any stragglers settle.
	await sleep(1000);

	// One frame per seq: a repeat under a seq is the same message (the client's seq dedup drops it).
	const bySeq = new Map<number, string>();
	for (const [i, frame] of resumed.frames.entries()) {
		const text = JSON.stringify(frame);
		const seen = bySeq.get(resumed.seqs[i]!);
		if (seen !== undefined) expect(text).toBe(seen);
		bySeq.set(resumed.seqs[i]!, text);
	}
	// Deduplicated by seq, the page's last state frame is the last mutation.
	const states = [...bySeq.entries()]
		.sort(([a], [b]) => a - b)
		.map(([, text]) => JSON.parse(text) as Frame)
		.filter((frame) => frame.type === "state");
	expect(stateSessionName(states.at(-1)!)).toBe(last);
	// No flooded name after the priming snapshot is missing: the flooded names
	// that arrived as deltas come in order and run contiguously to the last
	// (the first is the first one the priming snapshot did not already carry).
	const deltaNames = [...bySeq.entries()]
		.filter(([seq]) => seq >= DELTA_SEQ_START)
		.sort(([a], [b]) => a - b)
		.map(([, text]) => stateSessionName(JSON.parse(text) as Frame))
		.filter((name): name is string => name !== undefined && names.includes(name));
	const indexes = [...new Set(deltaNames)].map((name) => names.indexOf(name));
	expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
	if (indexes.length > 0) {
		expect(indexes).toEqual(Array.from({ length: indexes.length }, (_, k) => indexes[0]! + k));
		expect(indexes.at(-1)).toBe(names.length - 1);
	}
	resumed.close();
	mutator.close();
	await cleanup();
}, 60_000);

test("a settled ui_request is never a stale dialog: resumers see end-after-request or nothing (finding #16)", async () => {
	// The finding: ui_request is a ringed delta, but the ring copy was never
	// invalidated when the request settled; a client whose snapshot predates
	// the request would replay a stale dialog whose ui_response silently
	// no-ops. Fix: broadcast a ringed ui_request_end when the request settles,
	// so every live tab dismisses and a replay delivers request → end.
	// The web dialog path is only reached through SDK tool turns, so the
	// OMP_SESSION_TEST_UI_REQUEST test hook creates one deterministically.
	const proc = await spawnSession({ env: { OMP_SESSION_TEST_UI_REQUEST: "1" } });
	running.push(proc);
	const { port, cleanup } = proc;
	const base = `http://127.0.0.1:${port}`;
	const socket = await openBrowserSocket(base);
	await waitForFrame(socket.frames, "ready", 20_000, "ready frame");
	socket.close();

	// The resumer opens fresh; once its FIRST frame lands its delta snapshot
	// is captured (primeConsumer's first statement) and the paced prime is in
	// flight. A request broadcast now has seq >= the snapshot mark, so the
	// resumer receives it either live (post-prime) or via the ring replay,
	// and pre-fix would receive it WITHOUT any end.
	const resumed = await openBrowserSocket(base);
	await waitFor(
		() => (resumed.frames.length > 0 ? resumed.frames[0] : null),
		10_000,
		"resumer first frame",
	);
	await resumed.command({ type: "test_ui_request", id: "tui0" });
	const request = await waitForFrame(resumed.frames, "ui_request", 10_000, "ui_request on resumer");
	expect(typeof (request as { id?: unknown }).id).toBe("string");
	const requestId = (request as { id?: unknown }).id as string;

	// Answer it: the pending settles and a ringed ui_request_end broadcasts.
	await resumed.command({ type: "ui_response", id: requestId, result: true });
	const ended = await waitForFrame(
		resumed.frames,
		"ui_request_end",
		10_000,
		"ui_request_end on resumer",
	);
	expect((ended as { id?: unknown }).id).toBe(requestId);
	// The end follows the request: the dialog is dismissed, never left hanging.
	expect(resumed.frames.indexOf(ended)).toBeGreaterThan(resumed.frames.indexOf(request));

	// A FRESH prime never shows the settled dialog at all ("does not
	// reappear"): priming re-derives current state and the snapshot mark
	// bounds replay, so neither frame comes back down a new stream.
	resumed.close();
	const later = await openBrowserSocket(base);
	await waitForFrame(later.frames, "ready", 10_000, "later ready");
	expect(later.frames.some((f) => f.type === "ui_request" || f.type === "ui_request_end")).toBe(
		false,
	);
	later.close();
	await cleanup();
}, 30_000);

// ---------------------------------------------------------------------------
// Session-file locking: a second session on the same --resume file fails loudly
// (exit 1) while the holder is alive, and a crash-left stale lock is broken so
// the same file starts again. The fixture lives OUTSIDE the sessions' tmp cwds
// so session cleanup never deletes it mid-test.
// ---------------------------------------------------------------------------

/** Build a minimal valid resumed session file; returns its dir and absolute path. */
async function writeResumeFixture(): Promise<{ dir: string; fixture: string }> {
	const dir = await mkdtemp(path.join(os.tmpdir(), "omp-session-lock-fixture-"));
	const fixture = path.join(dir, "session.jsonl");
	const entries = [
		JSON.stringify({
			type: "session",
			version: 3,
			id: "lock-fixture",
			timestamp: new Date().toISOString(),
			cwd: dir,
		}),
		JSON.stringify({
			type: "message",
			id: "m0",
			parentId: null,
			timestamp: new Date().toISOString(),
			message: { role: "user", content: [{ type: "text", text: "lock fixture" }] },
		}),
	];
	await writeFile(fixture, entries.join("\n") + "\n");
	return { dir, fixture };
}

/** Wait for a spawned session to exit; asserts the exact exit code (137 = SIGKILL). */
async function expectExitCode(
	child: Subprocess<"ignore", "pipe", "pipe">,
	code: number,
): Promise<void> {
	const actual = await Promise.race([child.exited, sleep(15_000).then(() => "timeout" as const)]);
	expect(actual).toBe(code);
}

test("a second omp-session on the same --resume file refuses before bind with the locked-session exit", async () => {
	const { dir, fixture } = await writeResumeFixture();
	try {
		const a = await spawnSession({ args: ["--resume", fixture], env: { OMP_SESSION_CWD: dir } });
		running.push(a);
		const base = `http://127.0.0.1:${a.port}`;
		const socket = await openBrowserSocket(base);
		await waitForFrame(socket.frames, "hello_ok", 10_000, "hello_ok");
		await waitForFrame(socket.frames, "ready", 10_000, "ready");
		socket.close();
		// The live holder owns the lock file, stamped with its pid.
		expect(existsSync(`${fixture}.lock`)).toBe(true);
		expect((JSON.parse(readFileSync(`${fixture}.lock`, "utf8")) as { pid: number }).pid).toBe(
			a.child.pid,
		);

		// Session B on the same absolute --resume fails at the lock BEFORE
		// bind: no listening line (a spawner never resolves an endpoint for
		// it), the deterministic lock exit code, and the documented message.
		const b = await spawnRefusedSession({ args: ["--resume", fixture] });
		expect(b.exitCode).toBe(OMP_SESSION_EXIT_SESSION_LOCKED);
		expect(b.stdout).not.toContain(OMP_SESSION_PREFIX);
		expect(b.stderr).toContain(`session file ${fixture} is locked by another omp-session`);
		expect(b.stderr).toMatch(/pid \d+/);

		// Graceful shutdown releases the lock.
		await a.cleanup();
		expect(existsSync(`${fixture}.lock`)).toBe(false);
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}, 60_000);

test("--resume of a missing absolute file exits 78 before bind and never creates it", async () => {
	const { dir } = await writeResumeFixture();
	const missing = path.join(dir, "gone.jsonl");
	try {
		const refused = await spawnRefusedSession({ args: ["--resume", missing] });
		expect(refused.exitCode).toBe(OMP_SESSION_EXIT_RESUME_FAILED);
		expect(refused.stdout).not.toContain(OMP_SESSION_PREFIX);
		expect(refused.stderr).toContain(`omp-session: --resume ${missing}: session file not found`);
		expect(existsSync(`${missing}.lock`)).toBe(false);
		expect(existsSync(missing)).toBe(false);
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}, 60_000);

test("--resume-unwritten adopts a missing absolute file as the not-yet-written session at that path", async () => {
	const { dir } = await writeResumeFixture();
	const unwritten = path.join(dir, "unwritten.jsonl");
	try {
		const proc = await spawnSession({
			args: ["--resume", unwritten, "--resume-unwritten"],
			env: { OMP_SESSION_CWD: dir },
		});
		running.push(proc);
		const socket = await openBrowserSocket(`http://127.0.0.1:${proc.port}`);
		try {
			const hello = await waitForFrame(socket.frames, "hello_ok", 10_000, "hello_ok");
			expect(hello.sessionFile).toBe(unwritten);
		} finally {
			socket.close();
		}
		await proc.cleanup();
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}, 60_000);

test("OMP_SESSION_RESUME (a clone wake) of a missing absolute file exits 78 before bind, never booting fresh", async () => {
	const { dir } = await writeResumeFixture();
	const missing = path.join(dir, "gone.jsonl");
	try {
		const refused = await spawnRefusedSession({ env: { OMP_SESSION_RESUME: missing } });
		expect(refused.exitCode).toBe(OMP_SESSION_EXIT_RESUME_FAILED);
		expect(refused.stdout).not.toContain(OMP_SESSION_PREFIX);
		expect(refused.stderr).toContain(`omp-session: --resume ${missing}: session file not found`);
		expect(existsSync(`${missing}.lock`)).toBe(false);
		expect(existsSync(missing)).toBe(false);
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}, 60_000);

test("OMP_SESSION_RESUME with OMP_SESSION_RESUME_UNWRITTEN=1 adopts a missing file as the not-yet-written session", async () => {
	const { dir } = await writeResumeFixture();
	const unwritten = path.join(dir, "unwritten-env.jsonl");
	try {
		const proc = await spawnSession({
			env: {
				OMP_SESSION_CWD: dir,
				OMP_SESSION_RESUME: unwritten,
				OMP_SESSION_RESUME_UNWRITTEN: "1",
			},
		});
		running.push(proc);
		const socket = await openBrowserSocket(`http://127.0.0.1:${proc.port}`);
		try {
			const hello = await waitForFrame(socket.frames, "hello_ok", 10_000, "hello_ok");
			expect(hello.sessionFile).toBe(unwritten);
		} finally {
			socket.close();
		}
		await proc.cleanup();
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}, 60_000);

test("a crashed omp-session's stale lock is broken: the same --resume starts again", async () => {
	const { dir, fixture } = await writeResumeFixture();
	try {
		const a = await spawnSession({ args: ["--resume", fixture], env: { OMP_SESSION_CWD: dir } });
		running.push(a);
		const base = `http://127.0.0.1:${a.port}`;
		const socket = await openBrowserSocket(base);
		await waitForFrame(socket.frames, "hello_ok", 10_000, "hello_ok");
		await waitForFrame(socket.frames, "ready", 10_000, "ready");
		socket.close();

		// Crash: SIGKILL skips shutdown, so the lock file survives with a dead
		// pid (awaiting exited reaps the child, so kill(pid, 0) sees ESRCH).
		a.child.kill("SIGKILL");
		await expectExitCode(a.child, 137);
		expect(existsSync(`${fixture}.lock`)).toBe(true);

		// The stale lock must be broken: B boots on the same file.
		const b = await spawnSession({ args: ["--resume", fixture], env: { OMP_SESSION_CWD: dir } });
		running.push(b);
		const bBase = `http://127.0.0.1:${b.port}`;
		const bEvents = await openBrowserSocket(bBase);
		await waitForFrame(bEvents.frames, "hello_ok", 10_000, "hello_ok");
		await waitForFrame(bEvents.frames, "ready", 10_000, "ready");
		bEvents.close();
		expect((JSON.parse(readFileSync(`${fixture}.lock`, "utf8")) as { pid: number }).pid).toBe(
			b.child.pid,
		);
		await b.cleanup();
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}, 60_000);

test("SDK persistence relocation updates live state and locks its new journal", async () => {
	const dir = tempDir("omp-session-relocation-");
	const originalSessionId = crypto.randomUUID();
	const fixture = path.join(dir, "session.jsonl");
	const fixtureContent =
		[
			JSON.stringify({
				type: "session",
				version: 3,
				id: originalSessionId,
				cwd: dir,
				timestamp: new Date().toISOString(),
			}),
			JSON.stringify({
				type: "message",
				id: "m0",
				parentId: null,
				timestamp: new Date().toISOString(),
				message: { role: "user", content: [{ type: "text", text: "relocation fixture" }] },
			}),
		].join("\n") + "\n";
	await writeFile(fixture, fixtureContent);
	const proc = await spawnSession({
		args: ["--resume", fixture],
		env: { OMP_SESSION_CWD: dir },
	});
	running.push(proc);
	const base = `http://127.0.0.1:${proc.port}`;
	const socket = await openBrowserSocket(base);
	try {
		await waitForFrame(socket.frames, "ready", 15_000, "ready");
		const hello = await waitForFrame(socket.frames, "hello_ok", 10_000, "hello");
		const original = hello.sessionFile;
		if (typeof original !== "string") throw new Error("missing session file");
		expect(original).toBe(fixture);
		// Resume leaves the durable history as it was; the SDK only appends its activation
		// boundary (agent-session.ts switchSession, session/exit-diagnostics.ts), which no transcript renders.
		const resumed = readFileSync(original, "utf8");
		expect(resumed.startsWith(fixtureContent)).toBe(true);
		const appended = resumed
			.slice(fixtureContent.length)
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as Frame);
		expect(appended).toEqual([
			expect.objectContaining({ type: "custom", customType: "session_activation" }),
		]);
		// A fresh session's title changes are memory-only until the SDK's lazy
		// journal gate is crossed. Resume a durable journal instead; without a
		// title slot, its first rename must perform a guarded full rewrite.
		// Replace that journal with another identity before the rewrite, which
		// must preserve the replacement and move our durable history to a sibling.
		const replacement = `${JSON.stringify({
			type: "session",
			version: 3,
			id: "foreign-session",
			cwd: dir,
			timestamp: new Date().toISOString(),
		})}\n`;
		await writeFile(original, replacement);
		socket.frames.length = 0;
		socket.seqs.length = 0;
		await socket.command({
			type: "call",
			id: "persist-after",
			method: "setSessionName",
			args: ["after relocation"],
		});
		const after = await waitFor(
			() =>
				socket.frames.find(
					(frame) => frame.type === "call_result" && frame.id === "persist-after",
				) ?? null,
			10_000,
			"durable relocated title",
		);
		expect(after.ok).toBe(true);
		const moved = await waitFor(
			() =>
				socket.frames.find((frame) => {
					const state = frame.state;
					return (
						frame.type === "state" &&
						state !== null &&
						typeof state === "object" &&
						"sessionFile" in state &&
						typeof state.sessionFile === "string" &&
						state.sessionFile !== original
					);
				}) ?? null,
			10_000,
			"relocated state",
		);
		const state = moved.state;
		if (
			!state ||
			typeof state !== "object" ||
			!("sessionFile" in state) ||
			typeof state.sessionFile !== "string" ||
			!("sessionId" in state) ||
			typeof state.sessionId !== "string"
		) {
			throw new Error("missing relocated session identity");
		}
		const sessionFile = state.sessionFile;
		const lock = JSON.parse(readFileSync(`${sessionFile}.lock`, "utf8")) as { pid: number };
		expect(lock.pid).toBe(proc.child.pid);
		const journal = readFileSync(sessionFile, "utf8");
		const header = journal
			.split("\n")
			.map((line) => (line ? (JSON.parse(line) as Frame) : null))
			.find((entry) => entry?.type === "session");
		expect(header?.id).toBe(state.sessionId);
		expect(header?.id).not.toBe(originalSessionId);
		expect(header?.parentSession).toBe(originalSessionId);
		expect(journal).toContain('"text":"relocation fixture"');
		expect(journal).toContain('"title":"after relocation"');
		expect(state).toMatchObject({ sessionName: "after relocation" });
		expect(readFileSync(original, "utf8")).toBe(replacement);
		expect(
			socket.frames.some((frame) => {
				const event = frame.event;
				return (
					frame.type === "event" &&
					event !== null &&
					typeof event === "object" &&
					"type" in event &&
					event.type === "notice" &&
					"message" in event &&
					typeof event.message === "string" &&
					event.message.includes("Session moved")
				);
			}),
		).toBe(true);
		// The relocation callback must protect the new path just as boot does:
		// another real session cannot resume it while this process owns it.
		const contender = await spawnRefusedSession({
			args: ["--resume", sessionFile],
			env: { OMP_SESSION_CWD: dir },
		});
		expect(contender.exitCode).toBe(OMP_SESSION_EXIT_SESSION_LOCKED);
		expect(contender.stderr).toContain(
			`session file ${sessionFile} is locked by another omp-session`,
		);
		expect(contender.stderr).toContain(`pid ${proc.child.pid}`);
		await proc.cleanup();
		expect(existsSync(`${sessionFile}.lock`)).toBe(false);
	} finally {
		socket.close();
		await proc.cleanup();
	}
}, 60_000);

// ---------------------------------------------------------------------------
// Runtime session changes: the lock follows the live session file, so several
// session processes can share one session dir without two of them writing one
// transcript, and a file a process left is free for the next one.
// ---------------------------------------------------------------------------

/** Write a one-message session journal recorded under `cwd`; returns its path. */
async function writeSessionJournal(cwd: string, name: string): Promise<string> {
	const file = path.join(cwd, name);
	const at = new Date().toISOString();
	await writeFile(
		file,
		[
			JSON.stringify({ type: "session", version: 3, id: crypto.randomUUID(), timestamp: at, cwd }),
			JSON.stringify({
				type: "message",
				id: "m0",
				parentId: null,
				timestamp: at,
				message: { role: "user", content: [{ type: "text", text: name }] },
			}),
		].join("\n") + "\n",
	);
	return file;
}

/** The pid stamped into `file`'s session lock, or null when no lock file exists. */
function lockHolderPid(file: string): number | null {
	if (!existsSync(`${file}.lock`)) return null;
	const lock: unknown = JSON.parse(readFileSync(`${file}.lock`, "utf8"));
	if (typeof lock !== "object" || lock === null || !("pid" in lock) || typeof lock.pid !== "number")
		throw new Error(`malformed session lock at ${file}.lock`);
	return lock.pid;
}

/** The session file a fresh attach reports as live. */
async function liveSessionFile(port: number): Promise<unknown> {
	const socket = await openBrowserSocket(`http://127.0.0.1:${port}`);
	try {
		return (await waitForFrame(socket.frames, "hello_ok", 10_000, "hello_ok")).sessionFile;
	} finally {
		socket.close();
	}
}

/** Send one call and wait for its call_result. */
async function callSession(
	socket: BrowserSocketClient,
	id: string,
	method: string,
	args: unknown[],
): Promise<Frame> {
	await socket.command({ type: "call", id, method, args });
	return waitFor(
		() => socket.frames.find((frame) => frame.type === "call_result" && frame.id === id) ?? null,
		15_000,
		`${method} result`,
	);
}

test("a switch onto a session file another live process holds is refused and the session stays on its own file", async () => {
	const dir = tempDir("omp-session-switch-locked-");
	const own = await writeSessionJournal(dir, "own.jsonl");
	const other = await writeSessionJournal(dir, "other.jsonl");
	const proc = await spawnSession({ args: ["--resume", own], env: { OMP_SESSION_CWD: dir } });
	running.push(proc);
	// This test process is the other live holder of `other`.
	const otherLock = acquireFileLock(`${other}.lock`, "another session process");
	const socket = await openBrowserSocket(`http://127.0.0.1:${proc.port}`);
	try {
		await waitForFrame(socket.frames, "ready", 15_000, "ready");
		const refused = await callSession(socket, "switch-locked", "switchSession", [other]);
		expect(refused.ok).toBe(false);
		expect(refused.error).toContain("already open in another session process");
		expect(refused.error).toContain(`pid ${process.pid}`);
		expect(await liveSessionFile(proc.port)).toBe(own);
		expect(lockHolderPid(own)).toBe(proc.child.pid);
		expect(lockHolderPid(other)).toBe(process.pid);

		// Once the other holder lets go, the same switch goes through.
		otherLock.release();
		const switched = await callSession(socket, "switch-free", "switchSession", [other]);
		expect(switched.ok).toBe(true);
		expect(await liveSessionFile(proc.port)).toBe(other);
	} finally {
		otherLock.release();
		socket.close();
		await proc.cleanup();
	}
}, 60_000);

test("the session lock follows switchSession and newSession: the file left behind is free", async () => {
	const dir = tempDir("omp-session-lock-follows-");
	const first = await writeSessionJournal(dir, "first.jsonl");
	const second = await writeSessionJournal(dir, "second.jsonl");
	const proc = await spawnSession({ args: ["--resume", first], env: { OMP_SESSION_CWD: dir } });
	running.push(proc);
	const socket = await openBrowserSocket(`http://127.0.0.1:${proc.port}`);
	try {
		await waitForFrame(socket.frames, "ready", 15_000, "ready");
		expect(lockHolderPid(first)).toBe(proc.child.pid);

		const switched = await callSession(socket, "switch", "switchSession", [second]);
		expect(switched.ok).toBe(true);
		expect(await liveSessionFile(proc.port)).toBe(second);
		expect(lockHolderPid(second)).toBe(proc.child.pid);
		expect(lockHolderPid(first)).toBeNull();

		const created = await callSession(socket, "new", "newSession", []);
		expect(created.ok).toBe(true);
		const fresh = await liveSessionFile(proc.port);
		if (typeof fresh !== "string") throw new Error("newSession left no live session file");
		expect(fresh).not.toBe(second);
		expect(lockHolderPid(fresh)).toBe(proc.child.pid);
		expect(lockHolderPid(second)).toBeNull();

		// The file this process left resumes in another session process.
		const next = await spawnSession({ args: ["--resume", first], env: { OMP_SESSION_CWD: dir } });
		running.push(next);
		expect(lockHolderPid(first)).toBe(next.child.pid);
		await next.cleanup();

		await proc.cleanup();
		expect(lockHolderPid(fresh)).toBeNull();
	} finally {
		socket.close();
		await proc.cleanup();
	}
}, 90_000);

/** A session journal whose branch ends on unsaved edits to model preset `fast`. */
async function writeEditedPresetJournal(cwd: string, name: string): Promise<string> {
	const file = await writeSessionJournal(cwd, name);
	await appendFile(
		file,
		`${JSON.stringify({
			type: "model_preset",
			id: "p0",
			parentId: "m0",
			timestamp: new Date().toISOString(),
			preset: "fast",
			roles: { smol: "a/other" },
		})}\n`,
	);
	return file;
}

/** Positions in `frames` of the last history frame, the unsaved model preset warning and `call_result` `id`. */
function presetWarningOrder(frames: Frame[], id?: string) {
	const isWarning = (frame: Frame): boolean => {
		const event = frame.type === "event" ? frame.event : undefined;
		return (
			typeof event === "object" &&
			event !== null &&
			"type" in event &&
			event.type === "notice" &&
			"message" in event &&
			typeof event.message === "string" &&
			event.message.includes('unsaved edits to model preset "fast"')
		);
	};
	return {
		history: frames.findLastIndex((frame) => frame.type === "history"),
		warnings: frames.flatMap((frame, index) => (isWarning(frame) ? [index] : [])),
		result: frames.findIndex((frame) => frame.type === "call_result" && frame.id === id),
	};
}

test("an unsaved model preset warning follows the history it describes, so a browser's history load keeps it", async () => {
	const dir = tempDir("omp-session-preset-warning-");
	const agentDir = tempDir("omp-session-agent-");
	await writeFile(
		path.join(agentDir, "config.yml"),
		"modelPresets:\n  fast:\n    modelRoles:\n      smol: a/small\n",
	);
	const first = await writeEditedPresetJournal(dir, "first.jsonl");
	const second = await writeEditedPresetJournal(dir, "second.jsonl");
	const proc = await spawnSession({
		args: ["--resume", first],
		env: { OMP_SESSION_CWD: dir },
		agentDir,
	});
	running.push(proc);
	const socket = await openBrowserSocket(`http://127.0.0.1:${proc.port}`);
	try {
		await waitForFrame(socket.frames, "ready", 15_000, "ready");
		// Boot --resume: the first priming sends the transcript, then the held warning.
		const boot = await waitFor(
			() => {
				const order = presetWarningOrder(socket.frames);
				return order.warnings.length > 0 ? order : null;
			},
			10_000,
			"the boot warning",
		);
		expect(boot.warnings).toHaveLength(1);
		expect(boot.warnings[0]).toBeGreaterThan(boot.history);

		// A resume in the running session: the call's history resync, then the warning, then the answer.
		const sent = socket.frames.length;
		const switched = await callSession(socket, "switch-edited", "switchSession", [second]);
		expect(switched.ok).toBe(true);
		const resume = presetWarningOrder(socket.frames.slice(sent), "switch-edited");
		expect(resume.history).toBeGreaterThanOrEqual(0);
		expect(resume.warnings).toHaveLength(1);
		expect(resume.warnings[0]).toBeGreaterThan(resume.history);
		expect(resume.result).toBeGreaterThan(resume.warnings[0]!);
	} finally {
		socket.close();
		await proc.cleanup();
	}
}, 60_000);

test("a loopback dial from a foreign browser page closes 4403; loopback and header-less dials are accepted", async () => {
	// Loopback is exempt from the token, and a WebSocket dial is not CORS-gated,
	// so a page the user visits could otherwise drive the session through
	// ws://127.0.0.1:<port>/ws (CSWSH / DNS rebinding). A browser marks such a
	// dial with a foreign Origin, Host or Sec-Fetch-Site; a CLI sends none.
	const proc = await spawnSession({});
	running.push(proc);
	const base = `http://127.0.0.1:${proc.port}`;
	const refusedDials: Array<Record<string, string>> = [
		{ origin: "https://evil.example" },
		{ origin: "null" },
		{ "sec-fetch-site": "cross-site" },
		{ host: "evil.example" },
	];
	for (const headers of refusedDials) {
		const refused = await openBrowserSocket(base, { headers });
		const closed = await refused.closed;
		expect(closed.code).toBe(4403);
		expect(closed.kind).toBe("forbidden");
		expect(refused.frames).toEqual([]);
	}
	const acceptedDials: Array<Record<string, string> | undefined> = [
		undefined,
		{ origin: `http://127.0.0.1:${proc.port}` },
		{ origin: "http://localhost:5173" },
		{ "sec-fetch-site": "same-origin" },
	];
	for (const headers of acceptedDials) {
		const accepted = await openBrowserSocket(base, { headers });
		await waitForFrame(accepted.frames, "hello_ok", 10_000, "hello_ok for an accepted dial");
		accepted.close();
	}
	await proc.cleanup();
}, 30_000);

test("an answer goes only to the socket whose command produced it", async () => {
	const proc = await spawnSession({});
	running.push(proc);
	const base = `http://127.0.0.1:${proc.port}`;
	const a = await openBrowserSocket(base);
	const b = await openBrowserSocket(base);
	await waitForFrame(a.frames, "attached", 10_000, "attached on A");
	await waitForFrame(b.frames, "attached", 10_000, "attached on B");
	expect(await a.command({ type: "call", id: "only-a", method: "getSettings", args: [] })).toEqual({
		ok: true,
	});
	await waitFor(
		() => (a.frames.some((f) => f.type === "call_result" && f.id === "only-a") ? true : null),
		10_000,
		"call_result on A",
	);
	// A session-wide answer (fleet-only error) is an answer too: it stays with its asker.
	expect(await b.command({ type: "spawn", cwd: "/tmp", id: "only-b" })).toEqual({ ok: true });
	await waitFor(
		() =>
			b.frames.some((f) => f.type === "error" && f.error === "fleet-only command") ? true : null,
		10_000,
		"fleet-only error on B",
	);
	// Real delay: the subprocess owns delivery; observing silence needs real time.
	await sleep(1000);
	expect(b.frames.some((f) => f.type === "call_result")).toBe(false);
	expect(a.frames.some((f) => f.type === "error" && f.error === "fleet-only command")).toBe(false);

	// A duplicate id re-sent on a NEW socket replays the recorded answer to that socket only.
	const c = await openBrowserSocket(base);
	await waitForFrame(c.frames, "attached", 10_000, "attached on C");
	expect(await c.command({ type: "call", id: "only-a", method: "getSettings", args: [] })).toEqual({
		ok: true,
	});
	await waitFor(
		() => (c.frames.some((f) => f.type === "call_result" && f.id === "only-a") ? true : null),
		10_000,
		"replayed call_result on C",
	);
	await sleep(500);
	expect(a.frames.filter((f) => f.type === "call_result" && f.id === "only-a")).toHaveLength(1);
	expect(b.frames.some((f) => f.type === "call_result")).toBe(false);
	a.close();
	b.close();
	c.close();
	await proc.cleanup();
}, 30_000);
