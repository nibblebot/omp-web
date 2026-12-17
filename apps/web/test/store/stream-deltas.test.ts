import { afterEach, describe, expect, test } from "bun:test";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { WireSessionEvent } from "#lib/wire/protocol";
import { setState, state, type ChatItem } from "../../state";
import { createHistoryBuilder } from "../../chat/history-items";
import { applyEvent, setLiveThinkingOpen } from "../../store/chat";

const assistantStart = {
	type: "message_start",
	message: { role: "assistant", content: [] },
} as unknown as WireSessionEvent;

function delta(
	contentIndex: number,
	text: string,
	kind: "text" | "thinking" = "text",
): WireSessionEvent {
	return {
		type: "message_update",
		assistantMessageEvent: { type: `${kind}_delta`, contentIndex, delta: text },
	};
}

/** The live render maps every slot, so a hole in the array throws there. */
function expectDenseLiveBlocks(length: number): void {
	expect(state.live.blocks.length).toBe(length);
	for (let i = 0; i < length; i++) expect(state.live.blocks[i]).toBeDefined();
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

afterEach(() => {
	setState("live", { active: false, blocks: [] });
	setState("items", []);
	setState("settingsModel", null as never);
});

describe("streamed deltas (slim message_update frames)", () => {
	test("appends accumulate per content block and keep the block object", async () => {
		// Pacing off so the reveal writes each delta in one flush.
		setState("settingsModel", {
			tabs: [
				{ id: "display", groups: [{ items: [{ path: "display.smoothStreaming", value: false }] }] },
			],
		} as never);
		applyEvent(assistantStart);
		applyEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_start", contentIndex: 0 },
		});
		applyEvent(delta(0, "Hello"));
		await tick();
		const block = state.live.blocks[0];
		expect(block?.text).toBe("Hello");

		applyEvent(delta(0, ", wor"));
		applyEvent(delta(0, "ld"));
		applyEvent(delta(1, "thinking", "thinking"));
		await tick();

		// Same object: a replacement would remount the StreamingBlock in <For>.
		expect(state.live.blocks[0]).toBe(block);
		expect(state.live.blocks[0]?.text).toBe("Hello, world");
		expect(state.live.blocks[1]).toMatchObject({ kind: "thinking", text: "thinking" });
	});

	test("a mid-message restart replaces the thinking drawn so far instead of repeating its start", async () => {
		setState("settingsModel", {
			tabs: [
				{ id: "display", groups: [{ items: [{ path: "display.smoothStreaming", value: false }] }] },
			],
		} as never);
		const restart = (message?: unknown): WireSessionEvent =>
			({
				type: "message_update",
				assistantMessageEvent: { type: "start", ...(message ? { message } : {}) },
			}) as WireSessionEvent;
		applyEvent(assistantStart);
		applyEvent(delta(0, "Reading the ", "thinking"));
		await tick();
		applyEvent(delta(0, "spl", "thinking"));
		// The restart lands while a delta of the dropped attempt is still buffered.
		applyEvent(restart());
		applyEvent(delta(0, "Reading the code", "thinking"));
		await tick();
		expectDenseLiveBlocks(1);
		expect(state.live.blocks[0]).toMatchObject({ kind: "thinking", text: "Reading the code" });

		// A restart that carries its partial starts from that content.
		applyEvent(restart({ role: "assistant", content: [{ type: "thinking", thinking: "Read" }] }));
		applyEvent(delta(0, "ing", "thinking"));
		await tick();
		expect(state.live.blocks[0]).toMatchObject({ kind: "thinking", text: "Reading" });
	});

	test("a priming message_start drops deltas it already holds", async () => {
		setState("settingsModel", {
			tabs: [
				{ id: "display", groups: [{ items: [{ path: "display.smoothStreaming", value: false }] }] },
			],
		} as never);
		applyEvent(assistantStart);
		applyEvent(delta(0, "Reading", "thinking"));
		// A re-prime lands before the buffered delta flushed; its content already holds it.
		applyEvent({
			type: "message_start",
			message: { role: "assistant", content: [{ type: "thinking", thinking: "Reading" }] },
		} as unknown as WireSessionEvent);
		applyEvent(delta(0, " on", "thinking"));
		await tick();
		expect(state.live.blocks[0]).toMatchObject({ kind: "thinking", text: "Reading on" });
	});

	test("message_end commits the full message and ends the live turn", async () => {
		applyEvent(assistantStart);
		applyEvent(delta(0, "partial"));
		applyEvent({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "partial text, settled" }],
			} as unknown as AgentMessage,
		});
		await tick();
		expect(state.live.active).toBe(false);
		const last = state.items.at(-1);
		expect(last).toMatchObject({
			kind: "assistant",
			blocks: [{ kind: "text", text: "partial text, settled" }],
		});
	});

	test("a timed thinking_end stamps the live block in place", async () => {
		setState("settingsModel", {
			tabs: [
				{ id: "display", groups: [{ items: [{ path: "display.smoothStreaming", value: false }] }] },
			],
		} as never);
		applyEvent(assistantStart);
		applyEvent({
			type: "message_update",
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
		});
		applyEvent(delta(0, "hm", "thinking"));
		await tick();
		const block = state.live.blocks[0];
		expect(block).toMatchObject({ kind: "thinking", text: "hm" });

		applyEvent({
			type: "message_update",
			assistantMessageEvent: { type: "thinking_end", contentIndex: 0, duration: 4200 },
		});
		// Same object: the header updates without remounting the streaming block.
		expect(state.live.blocks[0]).toBe(block);
		expect(state.live.blocks[0]).toMatchObject({ kind: "thinking", duration: 4200 });
	});

	test("a thinking_end without a measured time leaves the live block untimed", async () => {
		applyEvent(assistantStart);
		applyEvent({
			type: "message_update",
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
		});
		applyEvent({
			type: "message_update",
			assistantMessageEvent: { type: "thinking_end", contentIndex: 0 },
		});
		expect(state.live.blocks[0]).toMatchObject({ kind: "thinking" });
		expect(state.live.blocks[0]?.duration).toBeUndefined();
	});

	test("message_end commits the settled thinking duration", async () => {
		applyEvent(assistantStart);
		applyEvent({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "thinking", thinking: "hm", duration: 3100 }],
			} as unknown as AgentMessage,
		});
		const last = state.items.at(-1);
		expect(last).toMatchObject({
			kind: "assistant",
			blocks: [{ kind: "thinking", text: "hm", duration: 3100 }],
		});
	});

	test("message_end keeps the open choice the user made on a streaming thinking block", async () => {
		setState("settingsModel", {
			tabs: [
				{ id: "display", groups: [{ items: [{ path: "display.smoothStreaming", value: false }] }] },
			],
		} as never);
		applyEvent(assistantStart);
		applyEvent(delta(0, "Weighing the options", "thinking"));
		applyEvent(delta(1, "Second thought", "thinking"));
		await tick();
		// Index 0 opened by hand, index 1 never touched; a call slot sits at index 2.
		setLiveThinkingOpen(0, true);
		expect(state.live.blocks[0]?.open).toBe(true);
		expect(state.live.blocks[1]?.open).toBeUndefined();
		applyEvent({
			type: "message_end",
			message: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "Weighing the options", duration: 900 },
					{ type: "thinking", thinking: "Second thought", duration: 400 },
					{ type: "text", text: "Done." },
				],
			} as unknown as AgentMessage,
		});
		const blocks = (state.items.at(-1) as Extract<ChatItem, { kind: "assistant" }>).blocks;
		expect(blocks[0]).toMatchObject({ kind: "thinking", open: true });
		expect(blocks[1]?.open).toBeUndefined();
		expect(blocks[2]).toEqual({ kind: "text", text: "Done." });
	});

	test("a choice made on one message's thinking does not reach the next message", async () => {
		applyEvent(assistantStart);
		applyEvent(delta(0, "first", "thinking"));
		await tick();
		setLiveThinkingOpen(0, true);
		applyEvent(assistantStart);
		applyEvent({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "thinking", thinking: "second" }],
			} as unknown as AgentMessage,
		});
		expect(state.items.at(-1)).toMatchObject({ blocks: [{ kind: "thinking", text: "second" }] });
		expect(
			(state.items.at(-1) as Extract<ChatItem, { kind: "assistant" }>).blocks[0]?.open,
		).toBeUndefined();
	});

	test("a late joiner primed mid-reply keeps the partial blocks and appends later deltas", async () => {
		setState("settingsModel", {
			tabs: [
				{ id: "display", groups: [{ items: [{ path: "display.smoothStreaming", value: false }] }] },
			],
		} as never);
		applyEvent({
			type: "message_start",
			message: {
				role: "assistant",
				content: [
					{ type: "text", text: "Hello" },
					{ type: "thinking", thinking: "hm" },
				],
			},
		} as unknown as WireSessionEvent);
		await tick();
		expect(state.live.blocks[0]).toMatchObject({ kind: "text", text: "Hello" });
		expect(state.live.blocks[1]).toMatchObject({ kind: "thinking", text: "hm" });

		applyEvent(delta(0, ", world"));
		await tick();
		expect(state.live.blocks[0]?.text).toBe("Hello, world");
	});

	test("a tool call between text blocks leaves no hole in the live blocks", async () => {
		setState("settingsModel", {
			tabs: [
				{ id: "display", groups: [{ items: [{ path: "display.smoothStreaming", value: false }] }] },
			],
		} as never);
		// A late joiner primed past a tool call: the call has no block of its own.
		applyEvent({
			type: "message_start",
			message: {
				role: "assistant",
				content: [
					{ type: "text", text: "before" },
					{ type: "toolCall", id: "call-1", name: "read", arguments: {} },
					{ type: "text", text: "after" },
				],
			},
		} as unknown as WireSessionEvent);
		await tick();
		expectDenseLiveBlocks(3);
		expect(state.live.blocks[2]).toMatchObject({ kind: "text", text: "after" });

		// A delta for an index past the end skips the call's slot the same way.
		setState("live", { active: true, blocks: [] });
		applyEvent(delta(2, "later text"));
		await tick();
		expectDenseLiveBlocks(3);
		expect(state.live.blocks[2]).toMatchObject({ kind: "text", text: "later text" });
	});

	test("an unknown sub-event type is ignored and leaves the live blocks untouched", async () => {
		setState("settingsModel", {
			tabs: [
				{ id: "display", groups: [{ items: [{ path: "display.smoothStreaming", value: false }] }] },
			],
		} as never);
		applyEvent({
			type: "message_start",
			message: { role: "assistant", content: [{ type: "text", text: "Hi" }] },
		} as unknown as WireSessionEvent);
		await tick();
		const before = state.live.blocks[0];
		applyEvent({
			type: "message_update",
			assistantMessageEvent: { type: "future_sub_event", contentIndex: 0 },
		} as unknown as WireSessionEvent);
		await tick();
		expect(state.live.blocks[0]).toBe(before);
		expect(state.live.blocks[0]?.text).toBe("Hi");
	});
});

describe("narration thinking blocks (ThinkingContent.narration)", () => {
	const content = [
		{ type: "thinking", thinking: "plan the edit", thinkingSignature: "sig-a" },
		{
			type: "thinking",
			thinking: "Checking the callers now.",
			thinkingSignature: "sig-b",
			narration: true,
		},
		{ type: "text", text: "Done." },
	];

	test("a live message renders narration as answer text at message_end and keeps reasoning thinking", async () => {
		applyEvent(assistantStart);
		applyEvent(delta(1, "Checking the callers now.", "thinking"));
		await tick();
		// No flag on the slim stream: it streams as thinking until the full message lands.
		expect(state.live.blocks[1]?.kind).toBe("thinking");
		applyEvent({
			type: "message_end",
			message: { role: "assistant", content } as unknown as AgentMessage,
		});
		expect(state.items.at(-1)).toMatchObject({
			kind: "assistant",
			blocks: [
				{ kind: "thinking", text: "plan the edit" },
				{ kind: "text", text: "Checking the callers now." },
				{ kind: "text", text: "Done." },
			],
		});
	});

	test("history frames build the same blocks", () => {
		const { items } = createHistoryBuilder().append([
			{ role: "assistant", content } as unknown as AgentMessage,
		]);
		expect(items[0]).toMatchObject({
			kind: "assistant",
			blocks: [
				{ kind: "thinking", text: "plan the edit" },
				{ kind: "text", text: "Checking the callers now." },
				{ kind: "text", text: "Done." },
			],
		});
	});

	test("a late joiner primed past a finished narration block seeds it as text", async () => {
		applyEvent({
			type: "message_start",
			message: { role: "assistant", content: content.slice(0, 2) },
		} as unknown as WireSessionEvent);
		expect(state.live.blocks.map((b) => b?.kind)).toEqual(["thinking", "text"]);
	});
});
