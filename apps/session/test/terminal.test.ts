import { afterAll, expect, test } from "bun:test";
import type { SessionScopedFrame } from "#lib/wire/protocol";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { createTerminalHost, terminalDims, type TerminalHostDeps } from "../terminal";

afterAll(cleanupTempDirs);

const SHELL = "/bin/sh";

interface HarnessDeps extends TerminalHostDeps {
	frames: SessionScopedFrame[];
	receivers: boolean;
	backlog: number;
}

function harness(overrides: Partial<TerminalHostDeps> = {}): { deps: HarnessDeps } {
	const frames: SessionScopedFrame[] = [];
	const deps: HarnessDeps = {
		cwd: tempDir("omp-terminal-"),
		frames,
		receivers: true,
		backlog: 0,
		broadcast: (frame: SessionScopedFrame) => {
			frames.push(frame);
		},
		hasReceivers: () => deps.receivers,
		backlogBytes: () => deps.backlog,
		...overrides,
	};
	return { deps };
}

function decodeOutput(frames: SessionScopedFrame[]): string {
	const decoder = new TextDecoder();
	let text = "";
	for (const frame of frames) {
		if (frame.type !== "terminal_output") continue;
		text += decoder.decode(Buffer.from(frame.data, "base64"), { stream: true });
	}
	return text + decoder.decode();
}

async function waitFor<T>(probe: () => T | null, timeoutMs: number, label: string): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = probe();
		if (value !== null) return value;
		if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
		await Bun.sleep(10);
	}
}

test("terminalDims clamps and defaults", () => {
	expect(terminalDims(undefined, undefined)).toEqual({ cols: 80, rows: 24 });
	expect(terminalDims(120, 40)).toEqual({ cols: 120, rows: 40 });
	expect(terminalDims(1, 0)).toEqual({ cols: 2, rows: 1 });
	expect(terminalDims(999999, 999999)).toEqual({ cols: 1000, rows: 500 });
});

test("open runs a shell in the cwd, streams output, resizes, and reports exit", async () => {
	const { deps } = harness();
	const host = createTerminalHost(deps, { shell: SHELL, flushIntervalMs: 5 });
	const snapshot = host.open({ cols: 80, rows: 24 });
	expect(snapshot.alive).toBe(true);
	expect(snapshot.cols).toBe(80);
	expect(snapshot.rows).toBe(24);
	expect(host.alive).toBe(true);

	expect(host.write("pwd; printf 'marker-%s\\n' ok\n")).toBe(true);
	const output = await waitFor(
		() => (decodeOutput(deps.frames).includes("marker-ok") ? decodeOutput(deps.frames) : null),
		5000,
		"shell output",
	);
	expect(output).toContain(deps.cwd);
	expect(output).toContain("marker-ok");

	host.resize({ cols: 100, rows: 30 });
	const resized = host.snapshot();
	expect(resized.cols).toBe(100);
	expect(resized.rows).toBe(30);

	expect(host.write("exit 7\n")).toBe(true);
	const exitFrame = await waitFor(
		() => deps.frames.find((frame) => frame.type === "terminal_exit") ?? null,
		5000,
		"terminal exit",
	);
	expect(exitFrame).toEqual({ type: "terminal_exit", exitCode: 7 });
	expect(host.alive).toBe(false);
	expect(host.snapshot().alive).toBe(false);
	expect(host.snapshot().exitCode).toBe(7);
	expect(host.write("ignored")).toBe(false);

	host.dispose();
});

test("snapshot keeps the scrollback tail and offset, and re-open starts a fresh shell", async () => {
	const { deps } = harness();
	const host = createTerminalHost(deps, {
		shell: SHELL,
		flushIntervalMs: 5,
		ringBytes: 64,
	});
	host.open({ cols: 80, rows: 24 });
	// Octal escapes print 123456789 without spelling it in the echoed command.
	host.write("printf '\\061\\062\\063\\064\\065\\066\\067\\070\\071\\n'\n");
	await waitFor(
		() => (decodeOutput(deps.frames).includes("123456789") ? true : null),
		5000,
		"long output",
	);
	const snapshot = host.snapshot();
	const ring = Buffer.from(snapshot.data, "base64");
	expect(ring.toString("utf8")).toContain("123456789");
	expect(ring.length).toBeLessThanOrEqual(64);
	expect(ring.length).toBeGreaterThan(0);
	expect(snapshot.offset).toBeGreaterThanOrEqual(9);
	const next = host.open({ cols: 90, rows: 25 });
	expect(next.alive).toBe(true);
	expect(next.cols).toBe(90);
	expect(next.rows).toBe(25);
	// A second open while alive returns the same shell, never spawns another.
	expect(next.data).toBe(snapshot.data);
	expect(next.offset).toBe(snapshot.offset);
	host.write("exit\n");
	await waitFor(
		() => deps.frames.find((frame) => frame.type === "terminal_exit") ?? null,
		5000,
		"shell exit",
	);
	// Opening after the exit starts a fresh shell with a cleared scrollback.
	const fresh = host.open({ cols: 70, rows: 20 });
	expect(fresh.alive).toBe(true);
	expect(fresh.cols).toBe(70);
	expect(fresh.rows).toBe(20);
	expect(fresh.data).toBe("");
	expect(fresh.offset).toBeGreaterThanOrEqual(snapshot.offset);
	host.dispose();
});

test("chunked output frames carry contiguous byte offsets with no gaps", async () => {
	const { deps } = harness();
	const host = createTerminalHost(deps, {
		shell: SHELL,
		flushIntervalMs: 5,
		flushChunkBytes: 8,
	});
	host.open({ cols: 80, rows: 24 });
	const marker = "ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ";
	host.write(`printf '${marker}'\n`);
	await waitFor(
		() => {
			const frames = deps.frames.filter(
				(frame): frame is Extract<SessionScopedFrame, { type: "terminal_output" }> =>
					frame.type === "terminal_output",
			);
			if (frames.length < 2) return null;
			const bytes = frames.reduce(
				(sum, frame) => sum + Buffer.from(frame.data, "base64").length,
				0,
			);
			return bytes === host.snapshot().offset && decodeOutput(frames).includes(marker)
				? frames
				: null;
		},
		5000,
		"all chunks flushed",
	);
	const frames = deps.frames.filter(
		(frame): frame is Extract<SessionScopedFrame, { type: "terminal_output" }> =>
			frame.type === "terminal_output",
	);
	let next = 0;
	for (const frame of frames) {
		expect(frame.offset).toBe(next);
		const bytes = Buffer.from(frame.data, "base64");
		expect(bytes.length).toBeGreaterThan(0);
		next += bytes.length;
	}
	expect(next).toBe(host.snapshot().offset);
	expect(decodeOutput(frames)).toContain(marker);
	host.dispose();
});

test("overflowing pending output drops bytes so the next frame's offset reveals the gap", async () => {
	const { deps } = harness();
	deps.backlog = 10_000_000;
	const host = createTerminalHost(deps, {
		shell: SHELL,
		flushIntervalMs: 5,
		maxPendingBytes: 16,
		maxBacklogBytes: 100,
		backlogRetryMs: 5,
	});
	host.open({ cols: 80, rows: 24 });
	host.write("printf '%0500d' 0\n");
	await waitFor(
		() => (host.snapshot().offset > 300 ? true : null),
		5000,
		"shell to write the flood",
	);
	expect(deps.frames.some((frame) => frame.type === "terminal_output")).toBe(false);
	deps.backlog = 0;
	// The first frame after the drop starts past byte 0: whatever is pending
	// continues after the dropped region (or an empty marker names its end),
	// so the browser sees the offset jump and re-attaches.
	const gap = await waitFor(
		() =>
			deps.frames.find(
				(frame): frame is Extract<SessionScopedFrame, { type: "terminal_output" }> =>
					frame.type === "terminal_output" && frame.offset > 0,
			) ?? null,
		5000,
		"gap-revealing frame",
	);
	expect(gap.offset).toBeGreaterThan(0);
	host.dispose();
});

test("no receivers means no live frames but the snapshot still has the ring", async () => {
	const { deps } = harness();
	deps.receivers = false;
	const host = createTerminalHost(deps, { shell: SHELL, flushIntervalMs: 5 });
	host.open({ cols: 80, rows: 24 });
	host.write("printf 'quiet-marker'\n");
	await waitFor(
		() =>
			Buffer.from(host.snapshot().data, "base64").toString("utf8").includes("quiet-marker")
				? true
				: null,
		5000,
		"quiet output",
	);
	expect(deps.frames).toEqual([]);
	deps.receivers = true;
	host.write("printf '-live'\n");
	await waitFor(
		() => (decodeOutput(deps.frames).includes("-live") ? true : null),
		5000,
		"live output after attach",
	);
	host.dispose();
});

test("close kills the shell and clears the live state", async () => {
	const { deps } = harness();
	const host = createTerminalHost(deps, { shell: SHELL, flushIntervalMs: 5 });
	host.open({ cols: 80, rows: 24 });
	expect(host.alive).toBe(true);
	const snap = host.close();
	expect(snap.alive).toBe(false);
	expect(snap.exitCode).toBeNull();
	expect(host.alive).toBe(false);
	host.dispose();
});
