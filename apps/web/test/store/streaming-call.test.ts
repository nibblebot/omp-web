/**
 * A bash call the model is still writing draws a pending card under the live text, fed by the wire's
 * command appends; the card moves into the transcript when the message ends and the call's start fills
 * that same object in, so one card carries from the first token to the result.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { unwrap } from "solid-js/store";
import type { WireSessionEvent } from "#lib/wire/protocol";
import { setState, state, type ToolItem } from "../../state";
import { applyEvent } from "../../store/chat";

function ev(event: unknown): void {
	applyEvent(event as WireSessionEvent);
}

const sub = (assistantMessageEvent: unknown) =>
	ev({ type: "message_update", assistantMessageEvent });
const toolItems = (): ToolItem[] =>
	state.items.filter((item): item is ToolItem => item.kind === "tool");
const commandOfLive = (i = 0): unknown =>
	(state.liveCalls[i]?.args as { command?: string })?.command;

function settle(stopReason: string, calls: Array<{ id: string; command: string }>): void {
	ev({
		type: "message_end",
		message: {
			role: "assistant",
			content: calls.map((c) => ({
				type: "toolCall",
				id: c.id,
				name: "bash",
				arguments: { command: c.command },
			})),
			stopReason,
		},
	});
}

afterEach(() => {
	setState({ items: [], live: { active: false, blocks: [] }, liveCalls: [] });
});

describe("a bash call being written", () => {
	test("draws a pending card at toolcall_start and grows it with the command appends", () => {
		ev({ type: "message_start", message: { role: "assistant", content: [] } });
		sub({ type: "toolcall_start", contentIndex: 0, id: "c1", name: "bash" });
		expect(state.liveCalls).toHaveLength(1);
		expect(state.liveCalls[0]).toMatchObject({ toolCallId: "c1", name: "bash", pending: true });
		sub({ type: "toolcall_delta", contentIndex: 0, command: "echo ", append: true });
		sub({ type: "toolcall_delta", contentIndex: 0, command: "hi", append: true });
		expect(commandOfLive()).toBe("echo hi");
		// A snapshot replaces the head.
		sub({ type: "toolcall_delta", contentIndex: 0, command: "echo ok" });
		expect(commandOfLive()).toBe("echo ok");
		// Nothing of it is in the transcript yet.
		expect(toolItems()).toHaveLength(0);
	});

	test("another tool's call draws nothing until it starts", () => {
		ev({ type: "message_start", message: { role: "assistant", content: [] } });
		sub({ type: "toolcall_start", contentIndex: 0, id: "r1", name: "read" });
		expect(state.liveCalls).toHaveLength(0);
	});

	test("the same card carries from the pending card through the start to the result", () => {
		ev({ type: "message_start", message: { role: "assistant", content: [] } });
		sub({ type: "toolcall_start", contentIndex: 0, id: "c1", name: "bash" });
		sub({ type: "toolcall_end", contentIndex: 0, command: "ls", append: true });
		settle("toolUse", [{ id: "c1", command: "ls -la" }]);
		// The message's card first, then the call's, with the call's final arguments.
		expect(state.items.map((item) => item.kind)).toEqual(["assistant", "tool"]);
		expect(state.liveCalls).toHaveLength(0);
		const moved = unwrap(state.items)[1] as ToolItem;
		expect(moved).toMatchObject({ pending: true, args: { command: "ls -la" } });
		ev({
			type: "tool_execution_start",
			toolCallId: "c1",
			toolName: "bash",
			args: { command: "ls -la" },
		});
		// Filled in, not replaced: no second card, the same object, no longer pending.
		expect(toolItems()).toHaveLength(1);
		expect(unwrap(state.items)[1]).toBe(moved);
		expect(moved.pending).toBeUndefined();
		expect(moved.status).toBe("running");
		ev({
			type: "tool_execution_end",
			toolCallId: "c1",
			toolName: "bash",
			isError: false,
			result: { content: [{ type: "text", text: "out" }] },
		});
		expect(unwrap(state.items)[1]).toBe(moved);
		expect(moved).toMatchObject({ status: "done", output: "out" });
	});

	test("a message that ran none of its calls drops the cards", () => {
		ev({ type: "message_start", message: { role: "assistant", content: [] } });
		sub({ type: "toolcall_start", contentIndex: 0, id: "c1", name: "bash" });
		settle("aborted", [{ id: "c1", command: "sleep 9" }]);
		expect(toolItems()).toHaveLength(0);
		expect(state.liveCalls).toHaveLength(0);
	});

	test("a written call that never starts leaves at the next message", () => {
		ev({ type: "message_start", message: { role: "assistant", content: [] } });
		sub({ type: "toolcall_start", contentIndex: 0, id: "c1", name: "bash" });
		settle("toolUse", [{ id: "c1", command: "ls" }]);
		expect(toolItems()).toHaveLength(1);
		ev({ type: "message_start", message: { role: "assistant", content: [] } });
		expect(toolItems()).toHaveLength(0);
	});

	test("a late joiner's primed message seeds the cards, and the next append lines up", () => {
		ev({
			type: "message_start",
			message: {
				role: "assistant",
				content: [
					{ type: "text", text: "Running it." },
					{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "echo one" } },
				],
			},
		});
		expect(state.liveCalls).toHaveLength(1);
		expect(commandOfLive()).toBe("echo one");
		sub({ type: "toolcall_delta", contentIndex: 1, command: " two", append: true });
		expect(commandOfLive()).toBe("echo one two");
	});

	test("a call started before its message ended draws one card", () => {
		ev({ type: "message_start", message: { role: "assistant", content: [] } });
		sub({ type: "toolcall_start", contentIndex: 0, id: "c1", name: "bash" });
		ev({
			type: "tool_execution_start",
			toolCallId: "c1",
			toolName: "bash",
			args: { command: "ls" },
		});
		expect(state.liveCalls).toHaveLength(0);
		expect(toolItems()).toHaveLength(1);
		expect(toolItems()[0].pending).toBeUndefined();
	});
});
