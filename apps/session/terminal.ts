/**
 * The session terminal's backend: one shell on a PTY owned by the session
 * process, in its bound cwd. Running it here means the shell inherits the
 * workspace files the session sees and, for a provider clone, runs inside the
 * clone's sandbox (bwrap, kubernetes pod, host clone), so it matches the
 * workspace exactly.
 *
 * Output is a byte stream numbered monotonically (`offset`). The host keeps a
 * bounded scrollback ring for attach snapshots and a bounded pending queue for
 * live `terminal_output` frames. Flushing is paced against the browser
 * transport's queued bytes; when the pending queue overflows (a stalled
 * consumer or a flood), older pending bytes are dropped and the stream offset
 * jumps, which the browser detects and answers by re-attaching for a fresh
 * snapshot. A PTY cannot be paused, so this gap-and-resync is the flow control.
 */

import { existsSync } from "node:fs";
import type { SessionScopedFrame, TerminalSnapshot } from "#lib/wire/protocol";

/** Raw bytes of scrollback tail a snapshot re-sends on attach (base64 fits one wire frame). */
export const TERMINAL_SNAPSHOT_BYTES = 256 * 1024;
/** Pending output kept while flushing is held back or chunked; past this, bytes are dropped. */
const TERMINAL_MAX_PENDING_BYTES = 1024 * 1024;
/** Raw bytes per `terminal_output` frame. */
const TERMINAL_FLUSH_CHUNK_BYTES = 64 * 1024;
/** Coalescing window for PTY output. */
const TERMINAL_FLUSH_INTERVAL_MS = 16;
/** Hold flushing while this many bytes are queued for browser consumers. */
const TERMINAL_MAX_BACKLOG_BYTES = 1024 * 1024;
/** Retry delay while the transport backlog is above the ceiling. */
const TERMINAL_BACKLOG_RETRY_MS = 25;
/** Dimensions the PTY is clamped to. */
const TERMINAL_MIN_COLS = 2;
const TERMINAL_MAX_COLS = 1000;
const TERMINAL_MIN_ROWS = 1;
const TERMINAL_MAX_ROWS = 500;
/** Default dimensions before the browser fits the pane. */
const TERMINAL_DEFAULT_COLS = 80;
const TERMINAL_DEFAULT_ROWS = 24;

export interface TerminalDims {
	cols: number;
	rows: number;
}

/** Parse `[cols, rows]` from a method call, clamped; invalid or absent values use the defaults. */
export function terminalDims(colsRaw: unknown, rowsRaw: unknown): TerminalDims {
	const clamp = (value: unknown, min: number, max: number, fallback: number): number =>
		typeof value === "number" && Number.isFinite(value)
			? Math.min(max, Math.max(min, Math.floor(value)))
			: fallback;
	return {
		cols: clamp(colsRaw, TERMINAL_MIN_COLS, TERMINAL_MAX_COLS, TERMINAL_DEFAULT_COLS),
		rows: clamp(rowsRaw, TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS, TERMINAL_DEFAULT_ROWS),
	};
}

export interface TerminalHostDeps {
	/** Working directory of the shell (the session's bound project root). */
	cwd: string;
	/** Broadcast a session-scoped frame to the session's attached clients. */
	broadcast: (frame: SessionScopedFrame) => void;
	/** True while any browser consumer is attached (direct socket or pair stream). */
	hasReceivers: () => boolean;
	/** Bytes currently queued for browser consumers (transport backpressure gauge). */
	backlogBytes: () => number;
}

export interface TerminalHostOptions {
	ringBytes?: number;
	maxPendingBytes?: number;
	flushChunkBytes?: number;
	flushIntervalMs?: number;
	maxBacklogBytes?: number;
	backlogRetryMs?: number;
	/** Shell executable override (tests); default is `$SHELL`, then bash, then sh. */
	shell?: string;
}

/** The shell to run: `$SHELL` when it names an executable, else bash, else sh. */
export function resolveShell(override?: string): string {
	const candidates = [override, process.env.SHELL, "/bin/bash", "/bin/sh"];
	for (const candidate of candidates) {
		if (candidate && existsSync(candidate)) return candidate;
	}
	return "/bin/sh";
}

export interface TerminalHost {
	/** Start a shell when none is alive; otherwise return the live terminal's snapshot. */
	open(dims: TerminalDims): TerminalSnapshot;
	/** Current snapshot without starting anything. */
	snapshot(): TerminalSnapshot;
	/** Write user input to the PTY; false when no shell is alive. */
	write(data: string): boolean;
	/** Resize the PTY (and remember the dimensions for the next shell). */
	resize(dims: TerminalDims): TerminalDims;
	/** Kill the shell (if any) and forget it; returns the dead snapshot. */
	close(): TerminalSnapshot;
	/** Tear down without broadcasting (session shutdown). */
	dispose(): void;
	/** True while a shell process is running. */
	readonly alive: boolean;
}

export function createTerminalHost(
	deps: TerminalHostDeps,
	options: TerminalHostOptions = {},
): TerminalHost {
	const ringBytes = options.ringBytes ?? TERMINAL_SNAPSHOT_BYTES;
	const maxPendingBytes = options.maxPendingBytes ?? TERMINAL_MAX_PENDING_BYTES;
	const flushChunkBytes = options.flushChunkBytes ?? TERMINAL_FLUSH_CHUNK_BYTES;
	const flushIntervalMs = options.flushIntervalMs ?? TERMINAL_FLUSH_INTERVAL_MS;
	const maxBacklogBytes = options.maxBacklogBytes ?? TERMINAL_MAX_BACKLOG_BYTES;
	const backlogRetryMs = options.backlogRetryMs ?? TERMINAL_BACKLOG_RETRY_MS;

	let term: Bun.Terminal | null = null;
	let proc: Bun.Subprocess<"ignore", "ignore", "ignore"> | null = null;
	let dims: TerminalDims = { cols: TERMINAL_DEFAULT_COLS, rows: TERMINAL_DEFAULT_ROWS };
	/** Bumped per shell so a previous shell's exit never touches the current one. */
	let generation = 0;
	let exitCode: number | null = null;
	let disposed = false;

	// Scrollback tail kept for attach snapshots.
	const ring: Uint8Array[] = [];
	let ringTotal = 0;

	// Output not yet flushed to the wire.
	const pending: Uint8Array[] = [];
	let pendingBytes = 0;
	/** Byte offset of the next byte the PTY will produce (the stream's end). */
	let totalBytes = 0;
	/** Send an empty frame at `totalBytes` when nothing else follows, so a client sees the gap. */
	let gapMarker = false;
	let exitBroadcast = false;
	let flushTimer: ReturnType<typeof setTimeout> | null = null;

	const alive = (): boolean => proc !== null && exitCode === null;

	const encodeBase64 = (bytes: Uint8Array): string =>
		bytes.length === 0 ? "" : Buffer.from(bytes).toString("base64");

	const concat = (chunks: Uint8Array[], size: number): Uint8Array => {
		const out = new Uint8Array(size);
		let at = 0;
		for (const chunk of chunks) {
			out.set(chunk, at);
			at += chunk.length;
		}
		return out;
	};

	const pushRing = (data: Uint8Array): void => {
		if (data.length === 0) return;
		ring.push(data);
		ringTotal += data.length;
		while (ringTotal > ringBytes && ring.length > 0) {
			const head = ring[0]!;
			const excess = ringTotal - ringBytes;
			if (head.length <= excess) {
				ring.shift();
				ringTotal -= head.length;
			} else {
				ring[0] = head.subarray(excess);
				ringTotal -= excess;
			}
		}
	};

	const pushPending = (data: Uint8Array): void => {
		pending.push(data);
		pendingBytes += data.length;
		if (pendingBytes <= maxPendingBytes) return;
		// Overflow: drop everything queued. The next frame's offset is past what
		// the client has seen, so it re-attaches; with nothing pending, a marker
		// frame announces the gap.
		pending.length = 0;
		pendingBytes = 0;
		gapMarker = true;
	};

	const scheduleFlush = (delay = flushIntervalMs): void => {
		if (disposed || flushTimer !== null) return;
		flushTimer = setTimeout(() => {
			flushTimer = null;
			flush();
		}, delay);
		flushTimer.unref?.();
	};

	const broadcast = (frame: SessionScopedFrame): void => {
		try {
			deps.broadcast(frame);
		} catch {
			// Delivery failures never break the PTY host.
		}
	};

	const flush = (): void => {
		if (disposed) return;
		if (!deps.hasReceivers()) {
			// Nobody is attached: the ring keeps the snapshot; do not queue live frames.
			pending.length = 0;
			pendingBytes = 0;
			gapMarker = false;
			return;
		}
		if (pendingBytes > 0 || gapMarker || (exitCode !== null && !exitBroadcast)) {
			if (deps.backlogBytes() > maxBacklogBytes) {
				scheduleFlush(backlogRetryMs);
				return;
			}
		}
		// A non-empty pending frame after a drop already starts past what the
		// client saw, so its offset reveals the gap; only an empty queue needs
		// the explicit marker frame.
		if (pendingBytes > 0) gapMarker = false;
		else if (gapMarker) {
			gapMarker = false;
			broadcast({ type: "terminal_output", data: "", offset: totalBytes });
		}
		while (pendingBytes > 0) {
			// Take a bounded slice: a few chunks up to the per-frame byte cap.
			const chunks: Uint8Array[] = [];
			let size = 0;
			while (pending.length > 0) {
				const head = pending[0]!;
				const room = flushChunkBytes - size;
				if (room <= 0) break;
				if (head.length <= room) {
					pending.shift();
					chunks.push(head);
					size += head.length;
				} else {
					pending[0] = head.subarray(room);
					chunks.push(head.subarray(0, room));
					size += room;
					break;
				}
			}
			if (size === 0) break;
			// The taken chunk starts where the pending queue started, before the
			// slice is removed: totalBytes counts every byte read from the PTY.
			const offset = totalBytes - pendingBytes;
			pendingBytes -= size;
			const data = concat(chunks, size);
			broadcast({ type: "terminal_output", data: encodeBase64(data), offset });
			if (deps.backlogBytes() > maxBacklogBytes) break;
		}
		if (pendingBytes > 0) {
			scheduleFlush(flushIntervalMs);
			return;
		}
		if (exitCode !== null && !exitBroadcast) {
			exitBroadcast = true;
			broadcast({ type: "terminal_exit", exitCode });
		}
	};

	const onData = (data: Uint8Array): void => {
		if (disposed) return;
		const copy = data.slice();
		pushRing(copy);
		totalBytes += copy.length;
		// With no receivers the ring is enough: a later attach gets a snapshot at
		// the current offset. Do not accumulate unread live bytes.
		if (!deps.hasReceivers()) return;
		pushPending(copy);
		scheduleFlush();
	};

	const onExit = (code: number, mine: number): void => {
		if (generation !== mine) return;
		exitCode = code;
		const deadTerm = term;
		term = null;
		proc = null;
		try {
			deadTerm?.close();
		} catch {
			// Already closed.
		}
		if (disposed) return;
		if (pendingBytes > 0 || gapMarker) scheduleFlush(0);
		else if (deps.hasReceivers() && !exitBroadcast) {
			exitBroadcast = true;
			broadcast({ type: "terminal_exit", exitCode: code });
		}
	};

	const start = (): void => {
		const mine = ++generation;
		exitCode = null;
		exitBroadcast = false;
		gapMarker = false;
		ring.length = 0;
		ringTotal = 0;
		pending.length = 0;
		pendingBytes = 0;
		const shell = resolveShell(options.shell);
		const nextTerm = new Bun.Terminal({
			cols: dims.cols,
			rows: dims.rows,
			name: "xterm-256color",
			data: (_terminal, data) => onData(data),
		});
		const env: Record<string, string> = {};
		for (const [key, value] of Object.entries(process.env)) {
			if (value !== undefined) env[key] = value;
		}
		env.TERM = "xterm-256color";
		env.COLORTERM = "truecolor";
		// Bun.Terminal wires the child's stdio to the PTY but leaves it in this
		// process's session, so an interactive shell cannot take the PTY as its
		// controlling terminal (job control fails: "no job control in this
		// shell"). `setsid -c` starts a new session and makes the PTY slave the
		// controlling terminal before exec, when the host provides setsid.
		const setsid = Bun.which("setsid");
		const argv = setsid !== null ? [setsid, "-c", shell] : [shell];
		const nextProc = Bun.spawn(argv, {
			cwd: deps.cwd,
			env,
			terminal: nextTerm,
		}) as Bun.Subprocess<"ignore", "ignore", "ignore">;
		term = nextTerm;
		proc = nextProc;
		void nextProc.exited.then(
			(code) => onExit(code, mine),
			() => onExit(1, mine),
		);
	};

	const snapshot = (): TerminalSnapshot => ({
		alive: alive(),
		exitCode,
		cols: dims.cols,
		rows: dims.rows,
		data: encodeBase64(concat(ring, ringTotal)),
		offset: totalBytes,
	});

	const killCurrent = (): void => {
		generation++;
		const dying = proc;
		const dyingTerm = term;
		proc = null;
		term = null;
		if (dying !== null) {
			try {
				dying.kill("SIGHUP");
			} catch {
				// Already gone.
			}
		}
		try {
			dyingTerm?.close();
		} catch {
			// Already closed.
		}
	};

	return {
		open(nextDims: TerminalDims): TerminalSnapshot {
			if (disposed) return snapshot();
			dims = nextDims;
			if (!alive()) start();
			else term?.resize(dims.cols, dims.rows);
			return snapshot();
		},
		snapshot,
		write(data: string): boolean {
			if (!alive() || term === null) return false;
			term.write(data);
			return true;
		},
		resize(nextDims: TerminalDims): TerminalDims {
			dims = nextDims;
			if (alive() && term !== null) term.resize(dims.cols, dims.rows);
			return { ...dims };
		},
		close(): TerminalSnapshot {
			killCurrent();
			exitCode = null;
			exitBroadcast = false;
			gapMarker = false;
			pending.length = 0;
			pendingBytes = 0;
			if (flushTimer !== null) {
				clearTimeout(flushTimer);
				flushTimer = null;
			}
			return snapshot();
		},
		dispose(): void {
			if (disposed) return;
			disposed = true;
			if (flushTimer !== null) {
				clearTimeout(flushTimer);
				flushTimer = null;
			}
			killCurrent();
			pending.length = 0;
			pendingBytes = 0;
		},
		get alive() {
			return alive();
		},
	};
}
