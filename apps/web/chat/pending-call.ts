import type { ToolItem } from "../state";

/** A tool call block of an assistant message, as far as the pending card reads it. */
interface CallBlock {
	type: string;
	id?: string;
	name?: string;
	arguments?: unknown;
}

/** The argument a tool call streams while the model writes it, and the cut head's wire field. */
export type StreamedField = "command" | "html";

/** Tools whose arguments the wire streams: bash's command and ask's html, the two cards drawn while written. */
const STREAMED_ARGUMENT: Readonly<Record<string, StreamedField>> = {
	bash: "command",
	ask: "html",
};

/**
 * A call whose arguments the model is still writing, as a transcript card: running, with
 * the argument head so far (`command` for bash, `html` for ask). It becomes the real card
 * in place when the call starts (`tool_execution_start`), so the card is one object from
 * the first token to the result.
 */
export function pendingCallItem(
	id: number,
	toolCallId: string,
	name: string,
	field: StreamedField,
	head: string,
): ToolItem {
	return {
		kind: "tool",
		id,
		toolCallId,
		name,
		args: { [field]: head },
		status: "running",
		output: "",
		pending: true,
	};
}

/** One string argument of a call block's arguments, "" when it has none yet. */
export function argumentOf(args: unknown, field: StreamedField): string {
	const value =
		typeof args === "object" && args !== null
			? (args as Record<string, unknown>)[field]
			: undefined;
	return typeof value === "string" ? value : "";
}

/** The command of a bash call block's arguments, "" when it has none yet. */
export function commandOf(args: unknown): string {
	return argumentOf(args, "command");
}

/** The streamed calls of an assistant message's content, with the content index each sits at. */
export function streamedCallBlocks(content: readonly CallBlock[]): Array<{
	contentIndex: number;
	toolCallId: string;
	name: string;
	field: StreamedField;
	head: string;
}> {
	const calls: Array<{
		contentIndex: number;
		toolCallId: string;
		name: string;
		field: StreamedField;
		head: string;
	}> = [];
	content.forEach((block, contentIndex) => {
		if (block.type !== "toolCall" || typeof block.id !== "string") return;
		const field = block.name === undefined ? undefined : STREAMED_ARGUMENT[block.name];
		if (field === undefined) return;
		calls.push({
			contentIndex,
			toolCallId: block.id,
			name: block.name!,
			field,
			head: argumentOf(block.arguments, field),
		});
	});
	return calls;
}

/**
 * The pending cards a settled assistant message hands to the transcript, each with the call's final
 * arguments: its leading streamed calls (bash, ask), up to the first call of any other tool. Every
 * call of the message runs whatever its stop reason (an aborted or errored message still starts and
 * ends each call it kept), but the transcript lists a message's calls in call order, so a streamed
 * call after another tool's call draws no card here: its card is pushed when the call starts, after
 * the earlier calls' cards.
 */
export function runnableCalls(
	pending: readonly ToolItem[],
	message: { content: readonly CallBlock[] },
): ToolItem[] {
	const runnable: ToolItem[] = [];
	for (const block of message.content) {
		if (block.type !== "toolCall") continue;
		if (block.name === undefined || STREAMED_ARGUMENT[block.name] === undefined) break;
		const card = pending.find((c) => c.toolCallId === block.id);
		if (card !== undefined) runnable.push({ ...card, args: block.arguments ?? card.args });
	}
	return runnable;
}
