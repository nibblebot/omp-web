/**
 * A tool call the model is still writing crosses the wire as names and, for bash, a bounded,
 * throttled head of the command as appends; nothing else of any call's arguments does.
 */
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import type { AssistantMessage, ToolCall } from "@oh-my-pi/pi-ai";
import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session-events";
import { STREAMING_COMMAND_CAP, STREAMING_COMMAND_INTERVAL_MS } from "#lib/wire/protocol";
import type { SessionEntry } from "../session-entry";
import { streamingPrimeFrames, toWireEvent, trackStreamingAssistant } from "../client-delivery";

const START = 1_000_000;

function message(calls: ToolCall[]): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text: "Running it." }, ...calls],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "toolUse",
		timestamp: 0,
	};
}

const call = (id: string, name: string, args: Record<string, unknown>): ToolCall => ({
	type: "toolCall",
	id,
	name,
	arguments: args,
});

function sub(
	type: "toolcall_start" | "toolcall_delta" | "toolcall_end",
	toolCall: ToolCall,
): AgentSessionEvent {
	const partial = message([toolCall]);
	return {
		type: "message_update",
		message: partial,
		assistantMessageEvent:
			type === "toolcall_start"
				? { type, contentIndex: 1, partial }
				: type === "toolcall_delta"
					? { type, contentIndex: 1, delta: "x", partial }
					: { type, contentIndex: 1, toolCall, partial },
	};
}

const frame = (handle: string, event: AgentSessionEvent) => {
	const wire = toWireEvent(handle, event);
	return wire === null ? null : (wire as { assistantMessageEvent: unknown }).assistantMessageEvent;
};

beforeEach(() => setSystemTime(new Date(START)));
afterEach(() => setSystemTime());

describe("toolcall sub-events", () => {
	test("a start names its call, for any tool", () => {
		expect(frame("t1", sub("toolcall_start", call("c1", "read", { path: "a.ts" })))).toEqual({
			type: "toolcall_start",
			contentIndex: 1,
			id: "c1",
			name: "read",
		});
	});

	test("another tool's arguments never ride the wire", () => {
		const write = call("c2", "write", { path: "a.ts", content: "x".repeat(50_000) });
		frame("t2", sub("toolcall_start", write));
		setSystemTime(new Date(START + 1000));
		expect(frame("t2", sub("toolcall_delta", write))).toEqual({
			type: "toolcall_delta",
			contentIndex: 1,
		});
		expect(frame("t2", sub("toolcall_end", write))).toEqual({
			type: "toolcall_end",
			contentIndex: 1,
		});
	});

	test("a bash command arrives as appends, throttled, and the end flushes the rest", () => {
		const h = "t3";
		frame(h, sub("toolcall_start", call("c3", "bash", {})));
		// The first delta goes at once.
		expect(frame(h, sub("toolcall_delta", call("c3", "bash", { command: "echo " })))).toEqual({
			type: "toolcall_delta",
			contentIndex: 1,
			command: "echo ",
			append: true,
		});
		// Inside the interval: dropped (no frame at all).
		setSystemTime(new Date(START + STREAMING_COMMAND_INTERVAL_MS - 1));
		expect(
			toWireEvent(h, sub("toolcall_delta", call("c3", "bash", { command: "echo hel" }))),
		).toBeNull();
		setSystemTime(new Date(START + STREAMING_COMMAND_INTERVAL_MS));
		// The append is against what was last sent, not the last token.
		expect(frame(h, sub("toolcall_delta", call("c3", "bash", { command: "echo hello" })))).toEqual({
			type: "toolcall_delta",
			contentIndex: 1,
			command: "hello",
			append: true,
		});
		setSystemTime(new Date(START + STREAMING_COMMAND_INTERVAL_MS + 5));
		expect(
			toWireEvent(h, sub("toolcall_delta", call("c3", "bash", { command: "echo hello world" }))),
		).toBeNull();
		expect(
			frame(h, sub("toolcall_end", call("c3", "bash", { command: "echo hello world" }))),
		).toEqual({
			type: "toolcall_end",
			contentIndex: 1,
			command: " world",
			append: true,
		});
	});

	test("an ask call streams its html head, capped and appended, like a bash command", () => {
		const h = "t3a";
		frame(h, sub("toolcall_start", call("a3", "ask", {})));
		expect(frame(h, sub("toolcall_delta", call("a3", "ask", { html: "<form><p>Sto" })))).toEqual({
			type: "toolcall_delta",
			contentIndex: 1,
			html: "<form><p>Sto",
			append: true,
		});
		setSystemTime(new Date(START + STREAMING_COMMAND_INTERVAL_MS));
		expect(
			frame(h, sub("toolcall_delta", call("a3", "ask", { html: "<form><p>Store</p></form>" }))),
		).toEqual({
			type: "toolcall_delta",
			contentIndex: 1,
			html: "re</p></form>",
			append: true,
		});
		// Only the capped head rides; the rest never ships.
		const long = `<form>${"x".repeat(STREAMING_COMMAND_CAP * 2)}`;
		frame(h, sub("toolcall_start", call("a4", "ask", {})));
		const first = frame(h, sub("toolcall_delta", call("a4", "ask", { html: long }))) as {
			html: string;
		};
		expect(first.html).toHaveLength(STREAMING_COMMAND_CAP);
	});

	test("a command that did not only grow goes out as a snapshot", () => {
		const h = "t4";
		frame(h, sub("toolcall_start", call("c4", "bash", {})));
		frame(h, sub("toolcall_delta", call("c4", "bash", { command: "echo a" })));
		setSystemTime(new Date(START + 1000));
		expect(frame(h, sub("toolcall_delta", call("c4", "bash", { command: "echo ok" })))).toEqual({
			type: "toolcall_delta",
			contentIndex: 1,
			command: "echo ok",
		});
	});

	test("a cut escape's literal backslash stays off a delta, so the next frame is an append", () => {
		const h = "t4b";
		frame(h, sub("toolcall_start", call("c4b", "bash", {})));
		expect(frame(h, sub("toolcall_delta", call("c4b", "bash", { command: "echo a\\" })))).toEqual({
			type: "toolcall_delta",
			contentIndex: 1,
			command: "echo a",
			append: true,
		});
		setSystemTime(new Date(START + 1000));
		// The escape completed: a real newline replaces the backslash.
		expect(frame(h, sub("toolcall_delta", call("c4b", "bash", { command: "echo a\nb" })))).toEqual({
			type: "toolcall_delta",
			contentIndex: 1,
			command: "\nb",
			append: true,
		});
	});

	test("the end sends the head unchanged, a trailing backslash included", () => {
		const h = "t4c";
		frame(h, sub("toolcall_start", call("c4c", "bash", {})));
		frame(h, sub("toolcall_delta", call("c4c", "bash", { command: "echo a" })));
		expect(frame(h, sub("toolcall_end", call("c4c", "bash", { command: "echo a\\" })))).toEqual({
			type: "toolcall_end",
			contentIndex: 1,
			command: "\\",
			append: true,
		});
	});

	test("only the head of a long command goes out, once", () => {
		const h = "t5";
		const long = "x".repeat(STREAMING_COMMAND_CAP * 3);
		frame(h, sub("toolcall_start", call("c5", "bash", {})));
		const first = frame(h, sub("toolcall_delta", call("c5", "bash", { command: long }))) as {
			command: string;
		};
		expect(first.command).toHaveLength(STREAMING_COMMAND_CAP);
		setSystemTime(new Date(START + 1000));
		expect(frame(h, sub("toolcall_end", call("c5", "bash", { command: long })))).toEqual({
			type: "toolcall_end",
			contentIndex: 1,
		});
	});

	test("an end with an unchanged head is a bare marker", () => {
		const h = "t6";
		const done = call("c6", "bash", { command: "ls" });
		frame(h, sub("toolcall_start", call("c6", "bash", {})));
		frame(h, sub("toolcall_delta", done));
		expect(frame(h, sub("toolcall_end", done))).toEqual({ type: "toolcall_end", contentIndex: 1 });
	});
});

describe("late joiners", () => {
	test("are primed with the command head the stream has sent, so the next append lines up", () => {
		const entry = { handle: "t7" } as SessionEntry;
		const early = sub("toolcall_start", call("c7", "bash", {}));
		trackStreamingAssistant(entry, early);
		toWireEvent(entry.handle, early);
		const delta = sub("toolcall_delta", call("c7", "bash", { command: "echo one" }));
		trackStreamingAssistant(entry, delta);
		toWireEvent(entry.handle, delta);
		// A throttled-away token: the SDK's partial is ahead of what was sent.
		setSystemTime(new Date(START + 1));
		const ahead = sub("toolcall_delta", call("c7", "bash", { command: "echo one two" }));
		trackStreamingAssistant(entry, ahead);
		expect(toWireEvent(entry.handle, ahead)).toBeNull();
		const [primed] = streamingPrimeFrames(entry);
		const content = (primed.event as { message: AssistantMessage }).message.content;
		expect(content[1]).toMatchObject({ id: "c7", arguments: { command: "echo one" } });
	});

	test("the frame after a prime is an append to the head the prime carried", () => {
		const entry = { handle: "t9" } as SessionEntry;
		const start = sub("toolcall_start", call("c9", "bash", {}));
		trackStreamingAssistant(entry, start);
		toWireEvent(entry.handle, start);
		const first = sub("toolcall_delta", call("c9", "bash", { command: "echo one" }));
		trackStreamingAssistant(entry, first);
		toWireEvent(entry.handle, first);
		setSystemTime(new Date(START + 1));
		const ahead = sub("toolcall_delta", call("c9", "bash", { command: "echo one two" }));
		trackStreamingAssistant(entry, ahead);
		toWireEvent(entry.handle, ahead);
		const [primed] = streamingPrimeFrames(entry);
		const carried = (primed.event as { message: AssistantMessage }).message.content[1] as ToolCall;
		expect((carried.arguments as { command: string }).command).toBe("echo one");
		setSystemTime(new Date(START + STREAMING_COMMAND_INTERVAL_MS + 10));
		const next = sub("toolcall_delta", call("c9", "bash", { command: "echo one two three" }));
		trackStreamingAssistant(entry, next);
		expect(frame(entry.handle, next)).toEqual({
			type: "toolcall_delta",
			contentIndex: 1,
			command: " two three",
			append: true,
		});
	});

	test("an ask call is primed with its html head, and the next append lines up", () => {
		const entry = { handle: "t7a" } as SessionEntry;
		const start = sub("toolcall_start", call("a7", "ask", {}));
		trackStreamingAssistant(entry, start);
		toWireEvent(entry.handle, start);
		const delta = sub("toolcall_delta", call("a7", "ask", { html: "<form><p>Store" }));
		trackStreamingAssistant(entry, delta);
		toWireEvent(entry.handle, delta);
		const [primed] = streamingPrimeFrames(entry);
		const content = (primed.event as { message: AssistantMessage }).message.content;
		expect(content[1]).toMatchObject({ id: "a7", arguments: { html: "<form><p>Store" } });
		setSystemTime(new Date(START + STREAMING_COMMAND_INTERVAL_MS + 10));
		const next = sub("toolcall_delta", call("a7", "ask", { html: "<form><p>Store</p></form>" }));
		trackStreamingAssistant(entry, next);
		expect(frame(entry.handle, next)).toEqual({
			type: "toolcall_delta",
			contentIndex: 1,
			html: "</p></form>",
			append: true,
		});
	});

	test("agent_end forgets in-flight commands", () => {
		const entry = { handle: "t10" } as SessionEntry;
		const start = sub("toolcall_start", call("c10", "bash", {}));
		trackStreamingAssistant(entry, start);
		toWireEvent(entry.handle, start);
		const delta = sub("toolcall_delta", call("c10", "bash", { command: "echo one" }));
		trackStreamingAssistant(entry, delta);
		toWireEvent(entry.handle, delta);
		const end = { type: "agent_end", messages: [] } as unknown as AgentSessionEvent;
		toWireEvent(entry.handle, end);
		// No tracked call: the SDK's own partial primes (nothing to line up with), and a stray delta is bare.
		const [primed] = streamingPrimeFrames(entry);
		expect(
			((primed.event as { message: AssistantMessage }).message.content[1] as ToolCall).arguments,
		).toEqual({ command: "echo one" });
		setSystemTime(new Date(START + 1000));
		expect(
			frame(entry.handle, sub("toolcall_delta", call("c10", "bash", { command: "echo one two" }))),
		).toEqual({ type: "toolcall_delta", contentIndex: 1 });
	});

	test("message_end forgets in-flight commands", () => {
		const entry = { handle: "t8" } as SessionEntry;
		const start = sub("toolcall_start", call("c8", "bash", {}));
		trackStreamingAssistant(entry, start);
		toWireEvent(entry.handle, start);
		toWireEvent(entry.handle, {
			type: "message_end",
			message: message([call("c8", "bash", { command: "ls" })]),
		} as AgentSessionEvent);
		trackStreamingAssistant(entry, sub("toolcall_delta", call("c8", "bash", { command: "ls" })));
		expect(streamingPrimeFrames(entry)).toHaveLength(1);
		const [primed] = streamingPrimeFrames(entry);
		expect((primed.event as { message: AssistantMessage }).message.content[1]).toMatchObject({
			arguments: { command: "ls" },
		});
	});
});
