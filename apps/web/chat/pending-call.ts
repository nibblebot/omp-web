import type { ToolItem } from "../state";

/** A tool call block of an assistant message, as far as the pending card reads it. */
interface CallBlock {
	type: string;
	id?: string;
	name?: string;
	arguments?: unknown;
}

/**
 * A bash call whose arguments the model is still writing, as a transcript card: running, with the
 * command head so far. It becomes the real card in place when the call starts
 * (`tool_execution_start`), so the card is one object from the first token to the result.
 */
export function pendingBashItem(id: number, toolCallId: string, command: string): ToolItem {
	return {
		kind: "tool",
		id,
		toolCallId,
		name: "bash",
		args: { command },
		status: "running",
		output: "",
		pending: true,
	};
}

/** The command of a call block's arguments, "" when it has none yet. */
export function commandOf(args: unknown): string {
	const command =
		typeof args === "object" && args !== null ? (args as { command?: unknown }).command : undefined;
	return typeof command === "string" ? command : "";
}

/** The bash calls of an assistant message's content, with the content index each sits at. */
export function bashCallBlocks(
	content: readonly CallBlock[],
): Array<{ contentIndex: number; toolCallId: string; command: string }> {
	const calls: Array<{ contentIndex: number; toolCallId: string; command: string }> = [];
	content.forEach((block, contentIndex) => {
		if (block.type === "toolCall" && block.name === "bash" && typeof block.id === "string")
			calls.push({ contentIndex, toolCallId: block.id, command: commandOf(block.arguments) });
	});
	return calls;
}

/**
 * The pending cards a settled assistant message hands to the transcript, each with the call's final
 * arguments: its leading bash calls, up to the first call of any other tool. Every call of the message
 * runs whatever its stop reason (an aborted or errored message still starts and ends each call it kept),
 * but the transcript lists a message's calls in call order, so a bash call after another tool's call
 * draws no card here: its card is pushed when the call starts, after the earlier calls' cards.
 */
export function runnableCalls(
	pending: readonly ToolItem[],
	message: { content: readonly CallBlock[] },
): ToolItem[] {
	const runnable: ToolItem[] = [];
	for (const block of message.content) {
		if (block.type !== "toolCall") continue;
		if (block.name !== "bash") break;
		const card = pending.find((c) => c.toolCallId === block.id);
		if (card !== undefined) runnable.push({ ...card, args: block.arguments ?? card.args });
	}
	return runnable;
}
