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
 * The pending cards of a settled assistant message that will run, each with the call's final
 * arguments: those the message made as tool calls when it ended asking for tools. A message that
 * stopped any other way (aborted, errored, length) runs none of its calls.
 */
export function runnableCalls(
	pending: readonly ToolItem[],
	message: { stopReason?: string; content: readonly CallBlock[] },
): ToolItem[] {
	if (message.stopReason !== "toolUse") return [];
	const runnable: ToolItem[] = [];
	for (const card of pending) {
		const block = message.content.find((b) => b.type === "toolCall" && b.id === card.toolCallId);
		if (block !== undefined) runnable.push({ ...card, args: block.arguments ?? card.args });
	}
	return runnable;
}
