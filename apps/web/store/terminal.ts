/**
 * Browser side of the optional terminal feature. The store slice holds the
 * pane's status; PTY byte frames and exits stream to the mounted terminal
 * pane through this module's listener sets, so `state.ts` can route frames
 * without importing any feature UI or the ghostty-web renderer.
 */

/** Pane lifecycle as the browser sees it. */
export type TerminalStatus = "idle" | "attaching" | "starting" | "running" | "exited" | "error";

/** Store slice (`state.terminal`). */
export interface TerminalState {
	status: TerminalStatus;
	exitCode: number | null;
	error: string | null;
}

export function createTerminalState(): TerminalState {
	return { status: "idle", exitCode: null, error: null };
}

/** One live output chunk: base64 bytes starting at `offset` in the PTY stream. */
export interface TerminalOutputChunk {
	data: string;
	offset: number;
}

type OutputListener = (chunk: TerminalOutputChunk) => void;
type ExitListener = (exitCode: number) => void;

const outputListeners = new Set<OutputListener>();
const exitListeners = new Set<ExitListener>();

/** Listen for `terminal_output` frames; returns the unsubscribe. */
export function subscribeTerminalOutput(listener: OutputListener): () => void {
	outputListeners.add(listener);
	return () => {
		outputListeners.delete(listener);
	};
}

/** Listen for `terminal_exit` frames; returns the unsubscribe. */
export function subscribeTerminalExit(listener: ExitListener): () => void {
	exitListeners.add(listener);
	return () => {
		exitListeners.delete(listener);
	};
}

/**
 * Validate a `terminal_output` frame's payload; null for a malformed frame.
 * `offset` is a non-negative integer and `data` a base64 string.
 */
export function terminalOutputOf(value: {
	data?: unknown;
	offset?: unknown;
}): TerminalOutputChunk | null {
	const { data, offset } = value;
	if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) return null;
	if (typeof data !== "string") return null;
	return { data, offset };
}

/** Deliver one validated output chunk to every mounted terminal pane. */
export function notifyTerminalOutput(chunk: TerminalOutputChunk): void {
	for (const listener of outputListeners) listener(chunk);
}

/** Deliver one exit to every mounted terminal pane. */
export function notifyTerminalExit(exitCode: number): void {
	for (const listener of exitListeners) listener(exitCode);
}

/** Decode a base64 payload (snapshot data or a live output frame) into raw bytes. */
export function decodeTerminalData(base64: string): Uint8Array {
	if (base64 === "") return new Uint8Array(0);
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}
