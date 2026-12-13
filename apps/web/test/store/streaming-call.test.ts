/**
 * A bash call the model is still writing draws a pending card under the live text, fed by the wire's
 * command appends; the card moves into the transcript when the message ends and the call's start fills
 * that same object in, so one card carries from the first token to the result.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { unwrap } from "solid-js/store";
import type { WireSessionEvent } from "#lib/wire/protocol";
import { loadHistory, setState, state, type ToolItem } from "../../state";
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

	test("an aborted message still starts and ends its call, so its card carries on too", () => {
		ev({ type: "message_start", message: { role: "assistant", content: [] } });
		sub({ type: "toolcall_start", contentIndex: 0, id: "c1", name: "bash" });
		sub({ type: "toolcall_end", contentIndex: 0, command: "sleep 9", append: true });
		settle("aborted", [{ id: "c1", command: "sleep 9" }]);
		const moved = unwrap(state.items)[1] as ToolItem;
		// The SDK emits the call's start and an aborted result for every call the message kept.
		ev({
			type: "tool_execution_start",
			toolCallId: "c1",
			toolName: "bash",
			args: { command: "sleep 9" },
		});
		ev({
			type: "tool_execution_end",
			toolCallId: "c1",
			toolName: "bash",
			isError: true,
			result: { content: [{ type: "text", text: "Aborted" }] },
		});
		expect(toolItems()).toHaveLength(1);
		expect(unwrap(state.items)[1]).toBe(moved);
		expect(moved.pending).toBeUndefined();
		expect(moved.status).not.toBe("running");
	});

	test("a call the message did not keep (cut off by an abort) leaves with the live message", () => {
		ev({ type: "message_start", message: { role: "assistant", content: [] } });
		sub({ type: "toolcall_start", contentIndex: 0, id: "c1", name: "bash" });
		settle("aborted", []);
		expect(toolItems()).toHaveLength(0);
		expect(state.liveCalls).toHaveLength(0);
	});

	test("calls run under any stop reason", () => {
		ev({ type: "message_start", message: { role: "assistant", content: [] } });
		sub({ type: "toolcall_start", contentIndex: 0, id: "c1", name: "bash" });
		settle("stop", [{ id: "c1", command: "ls" }]);
		expect(toolItems()).toHaveLength(1);
		expect(toolItems()[0].pending).toBe(true);
	});

	test("a bash call after another tool's call is listed in call order, live and on reload", () => {
		const content = [
			{ type: "toolCall", id: "r1", name: "read", arguments: { path: "a" } },
			{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } },
		];
		const message = { role: "assistant", content, stopReason: "toolUse" };
		ev({ type: "message_start", message: { role: "assistant", content: [] } });
		sub({ type: "toolcall_start", contentIndex: 0, id: "r1", name: "read" });
		sub({ type: "toolcall_start", contentIndex: 1, id: "c1", name: "bash" });
		ev({ type: "message_end", message });
		// The bash card follows the read call's card, so it is not handed over early.
		expect(toolItems()).toHaveLength(0);
		for (const [id, name, args] of [
			["r1", "read", { path: "a" }],
			["c1", "bash", { command: "ls" }],
		] as const)
			ev({ type: "tool_execution_start", toolCallId: id, toolName: name, args });
		const live = state.items.map((item) => (item.kind === "tool" ? item.toolCallId : item.kind));
		loadHistory([
			message,
			{ role: "toolResult", toolCallId: "r1", toolName: "read", content: [], isError: false },
			{ role: "toolResult", toolCallId: "c1", toolName: "bash", content: [], isError: false },
		] as never);
		const reloaded = state.items.map((item) =>
			item.kind === "tool" ? item.toolCallId : item.kind,
		);
		expect(live).toEqual(["assistant", "r1", "c1"]);
		expect(reloaded).toEqual(live);
	});

	test("a leading bash call keeps its place before a later tool's call", () => {
		const content = [
			{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } },
			{ type: "toolCall", id: "r1", name: "read", arguments: { path: "a" } },
		];
		ev({ type: "message_start", message: { role: "assistant", content: [] } });
		sub({ type: "toolcall_start", contentIndex: 0, id: "c1", name: "bash" });
		ev({ type: "message_end", message: { role: "assistant", content, stopReason: "toolUse" } });
		ev({
			type: "tool_execution_start",
			toolCallId: "c1",
			toolName: "bash",
			args: { command: "ls" },
		});
		ev({ type: "tool_execution_start", toolCallId: "r1", toolName: "read", args: { path: "a" } });
		expect(state.items.map((item) => (item.kind === "tool" ? item.toolCallId : item.kind))).toEqual(
			["assistant", "c1", "r1"],
		);
	});

	test("a history load drops the cards of the message being written", () => {
		ev({ type: "message_start", message: { role: "assistant", content: [] } });
		sub({ type: "toolcall_start", contentIndex: 0, id: "c1", name: "bash" });
		expect(state.liveCalls).toHaveLength(1);
		loadHistory([]);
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

	test("an ask call draws a pending card from its streamed html head", () => {
		ev({ type: "message_start", message: { role: "assistant", content: [] } });
		sub({ type: "toolcall_start", contentIndex: 0, id: "a1", name: "ask" });
		expect(state.liveCalls).toHaveLength(1);
		expect(state.liveCalls[0]).toMatchObject({
			toolCallId: "a1",
			name: "ask",
			pending: true,
			args: { html: "" },
		});
		sub({ type: "toolcall_delta", contentIndex: 0, html: "<form><p>Store", append: true });
		sub({ type: "toolcall_delta", contentIndex: 0, html: "</p></form>", append: true });
		expect((state.liveCalls[0]?.args as { html?: string }).html).toBe("<form><p>Store</p></form>");
		ev({
			type: "message_end",
			message: {
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "a1",
						name: "ask",
						arguments: { html: "<form><p>Store</p></form>" },
					},
				],
				stopReason: "toolUse",
			},
		});
		// The card moves into the transcript with the call's full arguments, before it starts.
		expect(toolItems()).toHaveLength(1);
		expect(toolItems()[0]).toMatchObject({
			toolCallId: "a1",
			pending: true,
			args: { html: "<form><p>Store</p></form>" },
		});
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
