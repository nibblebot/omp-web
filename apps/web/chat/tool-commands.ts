import type { ToolItem } from "../state";

/**
 * One tool command a bash run dispatched (the SDK's `ToolCommandRenderDispatch`): a discoverable
 * tool run as a shell command inside `bash` (`github run_watch …`, `lsp diagnostics …`). The
 * dispatch carries the args and result details the wrapped tool's own card renders, so the bash
 * card can draw it as a nested card without a second transcript item.
 */
export interface ToolCommandDispatch {
	tool: string;
	mode: "help" | "execute";
	/** Exit status of this invocation, independent of the outer shell's. */
	exitCode: number;
	args?: Record<string, unknown>;
	inner?: unknown;
}

/** What a bash run did through the embedded shell's filesystem, least to most consequential (the SDK's `BashAccess`). */
export type BashAccess = "read" | "write" | "execute";

/** Text of a nested read or grep dispatch's display content the card shows; the session bounds it before the wire too. */
const NESTED_OUTPUT_CAP = 16 * 1024;

function record(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function clip(text: string): string {
	return text.length > NESTED_OUTPUT_CAP ? `${text.slice(0, NESTED_OUTPUT_CAP - 1)}\u2026` : text;
}

/** The `toolCommands` dispatches of a bash result's details, in invocation order. */
export function toolCommandDispatches(details: unknown): ToolCommandDispatch[] {
	return dispatchList(record(details)?.toolCommands);
}

/** The `changes` dispatches of a bash or eval result's details: an `edit` (diff) or `write` (content) per changed file. */
export function toolCommandChanges(details: unknown): ToolCommandDispatch[] {
	return dispatchList(record(details)?.changes);
}

function dispatchList(value: unknown): ToolCommandDispatch[] {
	if (!Array.isArray(value)) return [];
	const dispatches: ToolCommandDispatch[] = [];
	for (const raw of value) {
		const entry = record(raw);
		if (entry === undefined || typeof entry.tool !== "string" || entry.tool === "") continue;
		dispatches.push({
			tool: entry.tool,
			mode: entry.mode === "help" ? "help" : "execute",
			exitCode: typeof entry.exitCode === "number" ? entry.exitCode : 0,
			...(record(entry.args) !== undefined
				? { args: record(entry.args) as Record<string, unknown> }
				: {}),
			...(entry.inner !== undefined ? { inner: entry.inner } : {}),
		});
	}
	return dispatches;
}

/** Changed files past the SDK's `changes` caps, which got no card (`details.changesOmitted`). */
export function changesOmittedCount(details: unknown): number | undefined {
	const count = record(details)?.changesOmitted;
	return typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? count : undefined;
}

/** `+3 more files changed`, as the bash foot and the card's header show it. */
export function formatChangesOmitted(count: number): string {
	return `+${count} more file${count === 1 ? "" : "s"} changed`;
}

/** `details.access` of a bash result, when the run touched the filesystem or ran a program. */
export function bashAccessOf(details: unknown): BashAccess | undefined {
	const access = record(details)?.access;
	return access === "read" || access === "write" || access === "execute" ? access : undefined;
}

/**
 * What a nested dispatch's card shows as its output. The dispatch carries the wrapped tool's
 * details, not its printed text; a read or grep dispatch's display content is the same text the
 * terminal card draws, so the nested card renders it instead of an empty body.
 */
export function dispatchOutput(dispatch: ToolCommandDispatch): string {
	const inner = record(dispatch.inner);
	if (inner === undefined) return "";
	if (dispatch.tool === "read") {
		const display = record(inner.displayContent);
		if (typeof display?.text === "string") return clip(display.text);
		return "";
	}
	if (typeof inner.displayContent === "string") return clip(inner.displayContent);
	return "";
}

/**
 * The synthetic tool item a nested dispatch card renders: the wrapped tool's args and details on a
 * settled card of this call's status. It is never pushed into the transcript; the bash item that
 * owns it stays the only item, and the nested cards live inside its body.
 */
export function dispatchItem(
	parent: ToolItem,
	dispatch: ToolCommandDispatch,
	index: number,
	kind: "command" | "change",
): ToolItem {
	return {
		kind: "tool",
		id: parent.id,
		toolCallId: `${parent.toolCallId}:${kind}:${index}`,
		name: dispatch.tool,
		args: dispatch.args ?? null,
		status: dispatch.exitCode === 0 ? "done" : "error",
		output: dispatchOutput(dispatch),
		details: dispatch.inner,
	};
}
