/**
 * Tool calls cross the wire slimmed: a running tool's update carries only the
 * appended output, the tool-result message events and the messages repeated
 * by turn_end/agent_end are not sent. These tests drive the session's real
 * producer (`toWireEvent`, the ring, late-join priming) into the web's real
 * `applyEvent` and check what the transcript shows.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { AssistantMessage, ToolResultMessage, UserMessage } from "@oh-my-pi/pi-ai";
import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session-events";
import { parseServerMessage } from "#lib/wire/browser-socket";
import type { WireSessionEvent } from "#lib/wire/protocol";
import { isRecord } from "#lib/wire/type-guards";
import type { SessionEntry } from "../../../session/session-entry";
import {
	broadcastHistory,
	broadcastTo,
	messageWithoutShellTrace,
	ringAfter,
	snapshotDeltaSeq,
	streamingPrimeFrames,
	toWireEvent,
} from "../../../session/client-delivery";
import { loadHistory, setState, state } from "../../state";
import { applyEvent } from "../../store/chat";

/** Let the store's coalesced flush run (it drains on a microtask where there is no rAF). */
async function tick(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
}

let nextHandle = 0;
/** A fresh session handle per test: the producer keeps per-handle tool state. */
function freshEntry(): SessionEntry {
	return { handle: `tool-wire-${nextHandle++}` } as SessionEntry;
}

const CALL = "call_1";

function assistantWithCall(): AssistantMessage {
	return {
		role: "assistant",
		content: [
			{ type: "text", text: "running it" },
			{ type: "toolCall", id: CALL, name: "bash", arguments: { command: "make" } },
		],
		stopReason: "toolUse",
	} as unknown as AssistantMessage;
}

const userMessage: UserMessage = { role: "user", content: "build", timestamp: 1 };

function toolResultMessage(text: string): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: CALL,
		toolName: "bash",
		content: [{ type: "text", text }],
		isError: false,
		timestamp: 2,
	};
}

const start = {
	type: "tool_execution_start",
	toolCallId: CALL,
	toolName: "bash",
	args: { command: "make" },
} as unknown as AgentSessionEvent;

/** The SDK repeats the call's args and the whole accumulated output in every update. */
function update(text: string, extra: Record<string, unknown> = {}): AgentSessionEvent {
	return {
		type: "tool_execution_update",
		toolCallId: CALL,
		toolName: "bash",
		args: { command: "make" },
		partialResult: { content: [{ type: "text", text }], details: {}, ...extra },
	} as unknown as AgentSessionEvent;
}

function end(text: string): AgentSessionEvent {
	return {
		type: "tool_execution_end",
		toolCallId: CALL,
		toolName: "bash",
		result: { content: [{ type: "text", text }], details: {} },
	} as unknown as AgentSessionEvent;
}

/** One browser: what the session sends for `event`, JSON round-tripped like the wire, applied by the web. */
function deliver(entry: SessionEntry, event: AgentSessionEvent): WireSessionEvent | null {
	const wire = toWireEvent(entry.handle, event);
	if (wire === null) return null;
	broadcastTo(entry.handle, { type: "event", event: wire });
	applyEvent(JSON.parse(JSON.stringify(wire)) as WireSessionEvent);
	return wire;
}

function cardOutput(): string | undefined {
	const card = state.items.find((item) => item.kind === "tool");
	return card?.kind === "tool" ? card.output : undefined;
}

/** A browser that attached mid-tool: history holds the call as a running card with no output. */
function attachMidTool(): void {
	loadHistory([userMessage, assistantWithCall()]);
}

afterEach(() => {
	setState("items", []);
	setState("streaming", false);
});

describe("running tool output on the wire", () => {
	test("the card shows each partial the SDK reported, whether it grew, repeated, or rolled over", async () => {
		const entry = freshEntry();
		attachMidTool();
		deliver(entry, start);

		deliver(entry, update("line 1\n"));
		await tick();
		expect(cardOutput()).toBe("line 1\n");

		deliver(entry, update("line 1\nline 2\n"));
		await tick();
		expect(cardOutput()).toBe("line 1\nline 2\n");

		// A repeat changes nothing the card shows and is not sent at all.
		expect(deliver(entry, update("line 1\nline 2\n"))).toBeNull();

		// A tool that keeps only a window of its output is not an append.
		deliver(entry, update("line 2\nline 3\n"));
		await tick();
		expect(cardOutput()).toBe("line 2\nline 3\n");

		deliver(entry, end("line 2\nline 3\nexit 0\n"));
		const card = state.items.find((item) => item.kind === "tool");
		expect(card).toMatchObject({ status: "done", output: "line 2\nline 3\nexit 0\n" });
	});

	test("updates between two frames of the browser merge into one append", async () => {
		const entry = freshEntry();
		attachMidTool();
		deliver(entry, start);
		deliver(entry, update("a"));
		deliver(entry, update("ab"));
		deliver(entry, update("abc"));
		await tick();
		expect(cardOutput()).toBe("abc");
		// The card keeps the tail it shows, however much arrives between flushes.
		const long = "x".repeat(20_000);
		deliver(entry, update(`abc${long}`));
		deliver(entry, update(`abc${long}y`));
		await tick();
		expect(cardOutput()).toBe(`${long}y`.slice(-8000));
	});

	test("images arrive once and survive text-only updates", async () => {
		const entry = freshEntry();
		attachMidTool();
		deliver(entry, start);
		const image = { type: "image", data: "aGk=", mimeType: "image/png" };
		const withImage = (text: string) =>
			({
				...update(text),
				partialResult: { content: [{ type: "text", text }, image] },
			}) as unknown as AgentSessionEvent;
		const first = deliver(entry, withImage("shot"));
		const second = deliver(entry, withImage("shot taken"));
		await tick();
		expect(first).toMatchObject({ images: [image] });
		expect(second).not.toHaveProperty("images");
		const card = state.items.find((item) => item.kind === "tool");
		expect(card).toMatchObject({ output: "shot taken", images: [image] });
	});

	test("an image and the first text in one flush window both reach the card", async () => {
		const entry = freshEntry();
		attachMidTool();
		deliver(entry, start);
		const image = { type: "image", data: "aGk=", mimeType: "image/png" };
		const frame = (text: string) =>
			({
				...update(text),
				partialResult: { content: [{ type: "text", text }, image] },
			}) as unknown as AgentSessionEvent;
		// The image alone arrives first; the text after it is a snapshot that does not repeat it.
		deliver(entry, frame(""));
		deliver(entry, frame("shot"));
		await tick();
		const card = state.items.find((item) => item.kind === "tool");
		expect(card).toMatchObject({ output: "shot", images: [image] });
	});

	test("a browser that attaches mid-tool is primed with the output so far, then follows the appends", async () => {
		const entry = freshEntry();
		// Browser A watches the whole call.
		attachMidTool();
		deliver(entry, start);
		deliver(entry, update("one\n"));
		deliver(entry, update("one\ntwo\n"));
		await tick();

		// Browser B attaches now: history rebuild, then the priming the session derives.
		attachMidTool();
		expect(cardOutput()).toBe("");
		for (const frame of streamingPrimeFrames(entry)) {
			applyEvent(JSON.parse(JSON.stringify(frame.event)) as WireSessionEvent);
		}
		await tick();
		expect(cardOutput()).toBe("one\ntwo\n");

		deliver(entry, update("one\ntwo\nthree\n"));
		await tick();
		expect(cardOutput()).toBe("one\ntwo\nthree\n");
		deliver(entry, end("one\ntwo\nthree\ndone\n"));
		expect(cardOutput()).toBe("one\ntwo\nthree\ndone\n");
		// A settled call is no longer primed.
		expect(streamingPrimeFrames(entry)).toEqual([]);
	});

	test("a stream that resumes from the ring replays the missed appends", async () => {
		const entry = freshEntry();
		attachMidTool();
		deliver(entry, start);
		deliver(entry, update("one\n"));
		await tick();
		const floor = snapshotDeltaSeq() - 1;
		// The stream is down while the session keeps sending.
		for (const text of ["one\ntwo\n", "one\ntwo\nthree\n"]) {
			const wire = toWireEvent(entry.handle, update(text));
			if (wire !== null) broadcastTo(entry.handle, { type: "event", event: wire });
		}
		for (const { value } of ringAfter(floor)) {
			const message = parseServerMessage(value);
			if (message?.kind !== "frame" || message.frame.type !== "event")
				throw new Error(`not an event frame: ${value}`);
			applyEvent(message.frame.event);
		}
		await tick();
		expect(cardOutput()).toBe("one\ntwo\nthree\n");
	});

	test("a history resync mid-tool is followed by a full snapshot, not an append onto the emptied card", async () => {
		const entry = freshEntry();
		attachMidTool();
		deliver(entry, start);
		deliver(entry, update("one\n"));
		deliver(entry, update("one\ntwo\n"));
		await tick();

		// A transcript-reloading call: the browsers rebuild the card from history.
		await broadcastHistory(entry.handle, []);
		attachMidTool();
		expect(cardOutput()).toBe("");

		deliver(entry, update("one\ntwo\nthree\n"));
		await tick();
		expect(cardOutput()).toBe("one\ntwo\nthree\n");
		// And the update after that is an append again.
		const next = deliver(entry, update("one\ntwo\nthree\nfour\n"));
		expect(next).toMatchObject({ output: "four\n", append: true });
	});
});

describe("live eval and wait status on the wire", () => {
	const settle = (toolName: string, text: string, details: unknown): AgentSessionEvent =>
		({
			type: "tool_execution_end",
			toolCallId: CALL,
			toolName,
			result: { content: [{ type: "text", text }], details },
		}) as unknown as AgentSessionEvent;
	/** The SDK's partial of an eval or wait call: the text so far and the call's details. */
	const partial = (toolName: string, text: string, details: unknown): AgentSessionEvent =>
		({
			type: "tool_execution_update",
			toolCallId: CALL,
			toolName,
			args: {},
			partialResult: { content: [{ type: "text", text }], details },
		}) as unknown as AgentSessionEvent;
	const evalDetails = (statusEvents: unknown[]) => ({ cells: [], statusEvents });
	const waitDetails = (durationMs: number, stage: string) => ({
		op: "wait",
		jobs: [
			{
				id: "Trace",
				type: "task",
				status: "running",
				label: "Trace the retry path",
				durationMs,
				stage,
				widget: { title: "a large widget view" },
				resultText: "a long result",
			},
		],
	});
	function toolCard() {
		const card = state.items.find((item) => item.kind === "tool");
		if (card?.kind !== "tool") throw new Error("no tool card");
		return card;
	}

	test("eval status events reach the card slimmed and only when they change; settling keeps the details", async () => {
		const entry = freshEntry();
		attachMidTool();
		deliver(entry, start);
		const log = { op: "log", message: "scanning", preview: "FILE BODY NEVER SENT" };
		const first = deliver(entry, partial("eval", "out\n", evalDetails([log])));
		await tick();
		expect(first).toMatchObject({
			live: { kind: "eval", status: [{ op: "log", message: "scanning" }] },
		});
		expect(JSON.stringify(first)).not.toContain("FILE BODY");
		expect(toolCard().live).toMatchObject({ kind: "eval", status: [{ op: "log" }] });

		// Same output and same status: nothing to send.
		expect(deliver(entry, partial("eval", "out\n", evalDetails([log])))).toBeNull();

		// A new event alone is an empty append: the output does not ride again.
		const progress = { op: "mcp_progress", id: "c1", tool: "linear/list", progress: 1, total: 4 };
		const next = deliver(entry, partial("eval", "out\n", evalDetails([log, progress])));
		expect(next).toMatchObject({ output: "", append: true });
		await tick();
		expect(cardOutput()).toBe("out\n");
		expect(toolCard().live).toMatchObject({
			status: [{ op: "log" }, { op: "mcp_progress", progress: 1 }],
		});

		const settled = { cells: [], statusEvents: [log, progress] };
		deliver(entry, settle("eval", "out\nmore\n", settled));
		expect(toolCard()).toMatchObject({ status: "done", details: settled });
		expect(toolCard().live).toBeUndefined();
	});

	test("a status frame and the first output in one flush window both reach the card", async () => {
		const entry = freshEntry();
		attachMidTool();
		deliver(entry, start);
		const log = { op: "log", message: "scanning" };
		// The status alone goes out as an empty append; the first output after it as a snapshot
		// without the status (it did not change). No flush between the two.
		deliver(entry, partial("eval", "", evalDetails([log])));
		deliver(entry, partial("eval", "out\n", evalDetails([log])));
		await tick();
		expect(cardOutput()).toBe("out\n");
		expect(toolCard().live).toMatchObject({ kind: "eval", status: [{ op: "log" }] });
	});

	test("a wait's tiles go out without widgets or results, and a clock tick alone is not sent", async () => {
		const entry = freshEntry();
		attachMidTool();
		deliver(entry, start);
		const first = deliver(entry, partial("wait", "", waitDetails(500, "reading")));
		await tick();
		expect(first).toMatchObject({
			live: { kind: "wait", jobs: [{ id: "Trace", stage: "reading" }] },
		});
		expect(JSON.stringify(first)).not.toContain("widget");
		expect(JSON.stringify(first)).not.toContain("a long result");
		expect(toolCard().live).toMatchObject({ kind: "wait" });

		expect(deliver(entry, partial("wait", "", waitDetails(1000, "reading")))).toBeNull();
		const changed = deliver(entry, partial("wait", "", waitDetails(1500, "writing the test")));
		expect(changed).toMatchObject({
			live: { jobs: [{ stage: "writing the test", durationMs: 1500 }] },
		});
	});

	test("a github run watch's steps reach the card on each poll, a late joiner is primed, and settling keeps the details", async () => {
		const watchDetails = (stepStatus: string, seconds: number, pollCount: number) => ({
			repo: "o/r",
			runId: 7,
			watch: {
				mode: "run",
				state: "watching",
				repo: "o/r",
				pollCount,
				run: {
					id: 7,
					workflowName: "CI",
					status: "in_progress",
					jobs: [
						{
							id: 1,
							name: "test",
							status: "in_progress",
							durationSeconds: seconds,
							steps: [
								{ number: 1, name: "Run tests", status: stepStatus, durationSeconds: seconds },
							],
						},
					],
				},
			},
		});
		const entry = freshEntry();
		attachMidTool();
		deliver(entry, start);
		const first = deliver(
			entry,
			partial("github", "Status: in_progress", watchDetails("in_progress", 5, 1)),
		);
		await tick();
		expect(first).toMatchObject({
			watch: {
				mode: "run",
				run: { jobs: [{ steps: [{ name: "Run tests", durationSeconds: 5 }] }] },
			},
		});
		expect(JSON.stringify(first)).not.toContain("pollCount");
		expect(toolCard().watch?.run?.jobs[0]?.steps?.[0]).toMatchObject({ status: "in_progress" });

		// Only the poll counter moved: nothing to send.
		expect(
			deliver(entry, partial("github", "Status: in_progress", watchDetails("in_progress", 5, 2))),
		).toBeNull();
		// A step finished: the whole snapshot goes out as an empty append.
		const next = deliver(
			entry,
			partial("github", "Status: in_progress", watchDetails("completed", 9, 3)),
		);
		expect(next).toMatchObject({
			output: "",
			append: true,
			watch: { run: { jobs: [{ durationSeconds: 9 }] } },
		});
		await tick();
		expect(toolCard().watch?.run?.jobs[0]?.steps?.[0]).toMatchObject({
			status: "completed",
			durationSeconds: 9,
		});

		// A late joiner is primed with the last snapshot.
		const primed = streamingPrimeFrames(entry);
		expect(primed).toHaveLength(1);
		expect(primed[0]).toMatchObject({ event: { toolName: "github", watch: { run: { id: 7 } } } });

		// The settled result ships its details whole.
		const settled = {
			repo: "o/r",
			watch: { ...watchDetails("completed", 12, 4).watch, state: "completed" },
		};
		deliver(entry, {
			type: "tool_execution_end",
			toolCallId: CALL,
			toolName: "github",
			result: { content: [{ type: "text", text: "All jobs passed." }], details: settled },
		} as unknown as AgentSessionEvent);
		expect(toolCard()).toMatchObject({ status: "done", details: settled });
	});

	test("a browser that attaches mid-call is primed with the live status, and a resync resends it", async () => {
		const entry = freshEntry();
		attachMidTool();
		deliver(entry, start);
		const details = evalDetails([{ op: "log", message: "scanning" }]);
		deliver(entry, partial("eval", "", details));
		await tick();

		attachMidTool();
		expect(toolCard().live).toBeUndefined();
		for (const frame of streamingPrimeFrames(entry)) {
			applyEvent(JSON.parse(JSON.stringify(frame.event)) as WireSessionEvent);
		}
		await tick();
		expect(toolCard().live).toMatchObject({ kind: "eval", status: [{ op: "log" }] });

		// The browsers rebuilt their cards from history: the next partial carries the status again.
		await broadcastHistory(entry.handle, []);
		attachMidTool();
		const after = deliver(entry, partial("eval", "", details));
		expect(after).toMatchObject({ live: { kind: "eval" } });
	});
});

describe("out:// replies on the wire", () => {
	const partial = (toolName: string, text: string, details: unknown): AgentSessionEvent =>
		({
			type: "tool_execution_update",
			toolCallId: CALL,
			toolName,
			args: {},
			partialResult: { content: [{ type: "text", text }], details },
		}) as unknown as AgentSessionEvent;
	const settle = (toolName: string, text: string, details: unknown): AgentSessionEvent =>
		({
			type: "tool_execution_end",
			toolCallId: CALL,
			toolName,
			result: { content: [{ type: "text", text }], details },
		}) as unknown as AgentSessionEvent;
	function toolCard() {
		const card = state.items.find((item) => item.kind === "tool");
		if (card?.kind !== "tool") throw new Error("no tool card");
		return card;
	}

	test("each reply list rides its frame once, whole, and the settled details keep it", async () => {
		const entry = freshEntry();
		attachMidTool();
		deliver(entry, start);
		const first = deliver(entry, partial("bash", "tests\n", { replies: ["one"] }));
		await tick();
		expect(first).toMatchObject({ output: "tests\n", replies: ["one"] });
		expect(toolCard().replies).toEqual(["one"]);

		// Same output, same replies: nothing to send.
		expect(deliver(entry, partial("bash", "tests\n", { replies: ["one"] }))).toBeNull();

		// More output with the same replies: the replies do not ride again.
		const grown = deliver(entry, partial("bash", "tests\nmore\n", { replies: ["one"] }));
		expect(grown).toEqual({
			type: "tool_execution_update",
			toolCallId: CALL,
			toolName: "bash",
			output: "more\n",
			append: true,
		});

		// A new reply alone is an empty append carrying the whole list.
		const next = deliver(entry, partial("bash", "tests\nmore\n", { replies: ["one", "two"] }));
		expect(next).toMatchObject({ output: "", append: true, replies: ["one", "two"] });
		await tick();
		expect(cardOutput()).toBe("tests\nmore\n");
		expect(toolCard().replies).toEqual(["one", "two"]);

		// A frame without replies keeps the card's.
		deliver(entry, partial("bash", "tests\nmore\nend\n", {}));
		await tick();
		expect(toolCard().replies).toEqual(["one", "two"]);

		const settled = { replies: ["one", "two"] };
		const done = deliver(entry, settle("bash", "tests\nmore\nend\n", settled));
		expect(done).toMatchObject({ type: "tool_execution_end", result: { details: settled } });
		expect(toolCard()).toMatchObject({ status: "done", details: settled });
	});

	test("an eval cell's replies take the same path", async () => {
		const entry = freshEntry();
		attachMidTool();
		deliver(entry, start);
		const wire = deliver(entry, partial("eval", "", { cells: [], replies: ["from a cell"] }));
		await tick();
		expect(wire).toMatchObject({ output: "", append: true, replies: ["from a cell"] });
		expect(toolCard().replies).toEqual(["from a cell"]);
	});

	test("a browser that attaches mid-call is primed with the replies, and a resync resends them", async () => {
		const entry = freshEntry();
		attachMidTool();
		deliver(entry, start);
		deliver(entry, partial("bash", "", { replies: ["early"] }));
		await tick();

		attachMidTool();
		expect(toolCard().replies).toBeUndefined();
		for (const frame of streamingPrimeFrames(entry)) {
			applyEvent(JSON.parse(JSON.stringify(frame.event)) as WireSessionEvent);
		}
		await tick();
		expect(toolCard().replies).toEqual(["early"]);

		// The browsers rebuilt their cards from history: the next partial carries the replies again.
		await broadcastHistory(entry.handle, []);
		attachMidTool();
		const after = deliver(entry, partial("bash", "", { replies: ["early"] }));
		expect(after).toMatchObject({ replies: ["early"] });
	});
});

describe("wire cost of one tool call", () => {
	const OUTPUT = "x".repeat(39_999) + "\n";

	/** The events the SDK emits around one bash call that prints OUTPUT, as the profile harness saw them. */
	function sdkTurn(): AgentSessionEvent[] {
		const assistant = assistantWithCall();
		const result = toolResultMessage(OUTPUT);
		const final = {
			...assistantWithCall(),
			content: [{ type: "text", text: "done" }],
			stopReason: "stop",
		};
		return [
			{ type: "agent_start" },
			{ type: "message_start", message: userMessage },
			{ type: "message_end", message: userMessage },
			{ type: "turn_start" },
			{ type: "message_start", message: assistant },
			{ type: "message_end", message: assistant },
			start,
			update(OUTPUT),
			update(OUTPUT),
			end(OUTPUT),
			{ type: "message_start", message: result },
			{ type: "message_end", message: result },
			{ type: "turn_end", message: assistant, toolResults: [result] },
			{ type: "message_start", message: final },
			{ type: "message_end", message: final },
			{ type: "turn_end", message: final, toolResults: [] },
			{
				type: "agent_end",
				messages: [userMessage, assistant, result, final],
			},
		] as unknown as AgentSessionEvent[];
	}

	test("the output rides the wire about twice (progress and result), not seven times", () => {
		const entry = freshEntry();
		let raw = 0;
		let wireBytes = 0;
		for (const event of sdkTurn()) {
			raw += JSON.stringify(event).length;
			const wire = toWireEvent(entry.handle, event);
			if (wire !== null) wireBytes += JSON.stringify(wire).length;
		}
		expect(raw).toBeGreaterThan(6 * OUTPUT.length);
		expect(wireBytes).toBeLessThan(2 * OUTPUT.length + 4_000);
	});

	test("the transcript and turn state are the same as from the unslimmed stream", async () => {
		const entry = freshEntry();
		setState("items", []);
		setState("streaming", false);
		for (const event of sdkTurn()) deliver(entry, event);
		await tick();
		expect(state.streaming).toBe(false);
		expect(state.items.map((item) => item.kind)).toEqual([
			"user",
			"assistant",
			"tool",
			"assistant",
		]);
		expect(state.items.find((item) => item.kind === "tool")).toMatchObject({
			status: "done",
			output: OUTPUT.slice(-8000),
		});
	});

	test("agent_end keeps the last assistant outcome, turn_end is a bare marker, tool-result messages are not sent", () => {
		const entry = freshEntry();
		const errored = {
			...assistantWithCall(),
			stopReason: "error",
			errorMessage: "rate limited",
		};
		const events = [
			{ type: "message_start", message: toolResultMessage("x") },
			{ type: "message_end", message: toolResultMessage("x") },
			{ type: "turn_end", message: errored, toolResults: [toolResultMessage("x")] },
			{
				type: "agent_end",
				messages: [userMessage, assistantWithCall(), toolResultMessage("x"), errored],
			},
		] as unknown as AgentSessionEvent[];
		expect(events.map((event) => toWireEvent(entry.handle, event))).toEqual([
			null,
			null,
			{ type: "turn_end" },
			{
				type: "agent_end",
				isTerminal: true,
				yielded: true,
				lastAssistant: { stopReason: "error", errorMessage: "rate limited" },
			},
		]);
	});

	test("a loop that stops while the run goes on (agent_pause) rides the wire as a flagged agent_end", () => {
		const entry = freshEntry();
		const messages = [userMessage, assistantWithCall()];
		const pause = (yielded: boolean, awaiting: boolean): AgentSessionEvent =>
			({ type: "agent_pause", messages, yielded, awaiting }) as unknown as AgentSessionEvent;
		expect(toWireEvent(entry.handle, pause(false, false))).toEqual({
			type: "agent_end",
			isTerminal: false,
			yielded: false,
			lastAssistant: { stopReason: "toolUse" },
		});
		expect(toWireEvent(entry.handle, pause(true, true))).toEqual({
			type: "agent_end",
			isTerminal: false,
			yielded: true,
			awaitingAsyncWork: true,
			lastAssistant: { stopReason: "toolUse" },
		});
	});
});

/** The details of a tool_execution_end frame, narrowed from the frame's unknown result. */
function toolEndDetails(wire: WireSessionEvent | null): Record<string, unknown> {
	if (wire?.type !== "tool_execution_end") throw new Error("expected a tool_execution_end frame");
	const details = wire.result?.details;
	if (!isRecord(details)) throw new Error("expected a result details object");
	return details;
}

/** The dispatch records a wire result carries under `toolCommands`. */
function dispatchObjects(details: Record<string, unknown>): Record<string, unknown>[] {
	const list = details.toolCommands;
	if (!Array.isArray(list) || !list.every(isRecord))
		throw new Error("expected toolCommands dispatch records");
	return list;
}

/** A dispatch's result details, checked to be an object. */
function innerOf(dispatch: Record<string, unknown>): Record<string, unknown> {
	if (!isRecord(dispatch.inner)) throw new Error("expected a dispatch inner object");
	return dispatch.inner;
}

/** A read or grep dispatch's display content block. */
function displayOf(dispatch: Record<string, unknown>): Record<string, unknown> {
	const display = innerOf(dispatch).displayContent;
	if (!isRecord(display)) throw new Error("expected display content");
	return display;
}

describe("nested tool commands on the wire", () => {
	const watch = {
		mode: "run",
		state: "completed",
		repo: "nibblebot/omp-web",
		pollCount: 12,
		run: {
			id: 7,
			workflowName: "CI",
			jobs: [{ id: 1, name: "lint", status: "completed", conclusion: "success" }],
		},
	};
	const nestedDetails = {
		trace: { frames: [1, 2, 3] },
		access: "read",
		toolCommands: [
			{
				tool: "github",
				mode: "execute",
				exitCode: 0,
				args: { op: "run_watch", run: "7" },
				inner: { watch, extra: "kept" },
			},
			{
				tool: "read",
				mode: "execute",
				exitCode: 0,
				args: { path: "package.json" },
				inner: {
					resolvedPath: "/repo/package.json",
					displayContent: { text: "row\n".repeat(10_000), startLine: 3, lineNumbers: [1, 2, 3] },
				},
			},
			{
				tool: "edit",
				mode: "execute",
				exitCode: 0,
				args: { path: "apps/web/store/toasts.ts" },
				inner: {
					path: "apps/web/store/toasts.ts",
					diff: "-12|old\n+12|new",
					oldText: "old".repeat(10_000),
					newText: "new".repeat(10_000),
				},
			},
		],
		changes: [
			{
				tool: "write",
				mode: "execute",
				exitCode: 0,
				args: { path: "docs/notes/new.md", content: "hello\n" },
				inner: { resolvedPath: "/repo/docs/notes/new.md" },
			},
		],
	};
	const endWith = (details: unknown): AgentSessionEvent =>
		({
			type: "tool_execution_end",
			toolCallId: CALL,
			toolName: "bash",
			result: { content: [{ type: "text", text: "done" }], details },
		}) as unknown as AgentSessionEvent;

	test("each dispatch keeps what its card renders: a bounded github watch, display text, the diff", () => {
		const entry = freshEntry();
		const wire = toWireEvent(entry.handle, endWith(nestedDetails));
		const details = toolEndDetails(wire);
		expect(details.shellTrace).toBe(true);
		expect(details.trace).toBeUndefined();
		const [github, read, edit] = dispatchObjects(details);
		// The github dispatch takes the same bound as a live watch: no poll counter, the run kept.
		expect(innerOf(github!).watch).toMatchObject({
			mode: "run",
			state: "completed",
			repo: "nibblebot/omp-web",
		});
		expect(innerOf(github!).watch).not.toHaveProperty("pollCount");
		expect(innerOf(github!).extra).toBe("kept");
		// A read's display text is capped for the nested card; its line-index array goes.
		const display = displayOf(read!);
		expect(String(display.text).length).toBeLessThan(17_000);
		expect(String(display.text)).toContain("elided for the transcript");
		expect(display.lineNumbers).toBeUndefined();
		expect(display.startLine).toBe(3);
		// An edit's before/after snapshots duplicate the diff the card draws.
		const editInner = innerOf(edit!);
		expect(editInner.diff).toBe("-12|old\n+12|new");
		expect(editInner.oldText).toBeUndefined();
		expect(editInner.newText).toBeUndefined();
		// File changes ride whole under their own small cap.
		expect(details.changes).toEqual([nestedDetails.changes[0]]);
	});

	test("a huge nested dispatch list stays bounded and the transcript keeps one item", () => {
		const entry = freshEntry();
		deliver(entry, start);
		const commands = Array.from({ length: 40 }, (_, i) => ({
			tool: "read",
			mode: "execute" as const,
			exitCode: 0,
			args: { path: `file-${i}.ts` },
			inner: { displayContent: { text: "x".repeat(20_000), startLine: 1 } },
		}));
		const wire = deliver(
			entry,
			endWith({ toolCommands: commands, changes: nestedDetails.changes }),
		);
		expect(JSON.stringify(wire).length).toBeLessThan(300_000);
		const details = toolEndDetails(wire);
		const kept = dispatchObjects(details);
		expect(kept.length).toBeGreaterThan(0);
		expect(kept.length).toBeLessThanOrEqual(40);
		expect(String(displayOf(kept[0]!).text)).toContain("elided for tool command details");
		// One bash item holds every nested card; none is pushed into the transcript.
		expect(state.items.filter((item) => item.kind === "tool")).toHaveLength(1);
		const item = state.items.find((entry) => entry.kind === "tool");
		expect(item?.kind === "tool" ? item.details : undefined).toMatchObject({
			changes: nestedDetails.changes,
		});
	});

	test("history frames take the same per-dispatch slimming", () => {
		const entry = freshEntry();
		const message: ToolResultMessage = {
			role: "toolResult",
			toolCallId: CALL,
			toolName: "bash",
			content: [{ type: "text", text: "done" }],
			details: nestedDetails,
			isError: false,
			timestamp: 2,
		};
		const wire = toWireEvent(entry.handle, {
			type: "message_end",
			message,
		} as unknown as AgentSessionEvent);
		expect(wire).toBeNull();
		// History goes through its own reader; a nested read's display text is capped there too.
		const historyMessage = messageWithoutShellTrace(message);
		if (historyMessage.role !== "toolResult" || !isRecord(historyMessage.details))
			throw new Error("expected a tool result with details");
		const details = historyMessage.details;
		const read = dispatchObjects(details)[1]!;
		expect(String(displayOf(read).text)).toContain("elided for the transcript");
		expect(details.shellTrace).toBe(true);
	});
});
