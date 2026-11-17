import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ClientCommand } from "#lib/wire/protocol";
import { placeBtwNotes } from "../../chat/btw-notes";
import { connect, state, type ChatItem } from "../../state";
import { clearBtwNotes } from "../../store/btw-notes";
import type { BtwRecordView } from "../../store/slices/btw";
import {
	FakeWebSocket,
	attached,
	callResult,
	dispatch,
	flushMicrotasks,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
} from "../web.testkit";

type Call = Extract<ClientCommand, { type: "call" }>;

function view(id: string, createdAt: number): BtwRecordView {
	return {
		id,
		leafId: "leaf",
		question: `question ${id}`,
		answer: `answer ${id}`,
		status: "complete",
		createdAt,
		updatedAt: createdAt + 1,
	};
}

function wire(id: string, createdAt: number, extra: Record<string, unknown> = {}) {
	return { ...view(id, createdAt), ...extra };
}

function user(id: number, timestamp: number): ChatItem {
	return { kind: "user", id, text: `user ${id}`, timestamp };
}

function assistant(id: number, timestamp: number): ChatItem {
	return { kind: "assistant", id, blocks: [], timestamp };
}

const tool = (id: number): ChatItem => ({
	kind: "tool",
	id,
	toolCallId: `call-${id}`,
	name: "read",
	args: {},
	status: "done",
	output: "",
});

/** The item ids and note record ids of a transcript, in order, as one string each. */
function shape(items: readonly ChatItem[]): string[] {
	return items.map((item) =>
		item.kind === "btw" ? `btw:${item.recordId}` : `${item.kind}:${item.id}`,
	);
}

describe("placeBtwNotes", () => {
	const ids = () => {
		let next = 100;
		return () => next++;
	};

	test("a note goes before the first message created after its question", () => {
		const items = [user(1, 100), assistant(2, 110), tool(3), user(4, 300), assistant(5, 310)];
		const placed = placeBtwNotes(items, [view("n", 200)], ids());
		expect(shape(placed)).toEqual([
			"user:1",
			"assistant:2",
			"tool:3",
			"btw:n",
			"user:4",
			"assistant:5",
		]);
	});

	test("a question newer than every message goes last, and a transcript with no stamps ends with its notes", () => {
		expect(
			shape(placeBtwNotes([user(1, 100), assistant(2, 110)], [view("n", 500)], ids())),
		).toEqual(["user:1", "assistant:2", "btw:n"]);
		expect(shape(placeBtwNotes([tool(1)], [view("n", 500)], ids()))).toEqual(["tool:1", "btw:n"]);
	});

	test("notes at one place keep the order they were asked in, whatever the list order", () => {
		const placed = placeBtwNotes(
			[user(1, 100), user(2, 900)],
			[view("b", 400), view("a", 300)],
			ids(),
		);
		expect(shape(placed)).toEqual(["user:1", "btw:a", "btw:b", "user:2"]);
	});

	test("a transcript that already shows its notes comes back as itself, and a gone record drops its note", () => {
		const first = placeBtwNotes([user(1, 100), user(2, 900)], [view("a", 300)], ids());
		expect(placeBtwNotes(first, [view("a", 300)], ids())).toBe(first);
		expect(shape(placeBtwNotes(first, [], ids()))).toEqual(["user:1", "user:2"]);
	});
});

type FrameRecord = ReturnType<typeof wire>;

function callsOf(method: string): Call[] {
	return posted.filter((cmd): cmd is Call => cmd.type === "call" && cmd.method === method);
}

async function answerList(records: FrameRecord[]): Promise<void> {
	const pending = callsOf("btwList").at(-1)!;
	dispatch(callResult(pending.id, { records, total: records.length }));
	await flushMicrotasks();
}

function messages() {
	return [
		{ role: "user", content: [{ type: "text", text: "first" }], timestamp: 100 },
		{ role: "assistant", content: [{ type: "text", text: "one" }], timestamp: 110 },
		{ role: "user", content: [{ type: "text", text: "second" }], timestamp: 500 },
		{ role: "assistant", content: [{ type: "text", text: "two" }], timestamp: 510 },
	];
}

const noteIds = () => state.items.flatMap((item) => (item.kind === "btw" ? [item.recordId] : []));

beforeEach(() => {
	installTransportStubs();
	connect();
	FakeWebSocket.instances.at(-1)?.onopen?.();
	dispatch(attached("session-a"));
});

afterEach(() => {
	clearBtwNotes();
	restoreBrowserGlobals();
});

describe("transcript notes", () => {
	test("a loaded history reads the notes on its branch and places them folded where they were asked", async () => {
		dispatch({ type: "history", messages: messages() } as never);
		expect(callsOf("btwList").map((cmd) => cmd.args)).toEqual([[{ limit: 200, onBranch: true }]]);
		await answerList([wire("r1", 300)]);
		expect(shape(state.items)).toEqual([
			expect.stringMatching(/^user:/),
			expect.stringMatching(/^assistant:/),
			"btw:r1",
			expect.stringMatching(/^user:/),
			expect.stringMatching(/^assistant:/),
		]);
		expect(state.btwNotes.notes.r1!.open).toBe(false);
		expect(state.btwNotes.loaded).toBe(true);
	});

	test("a history that loads again keeps the notes in place", async () => {
		dispatch({ type: "history", messages: messages() } as never);
		await answerList([wire("r1", 300)]);
		dispatch({ type: "history", messages: messages() } as never);
		expect(noteIds()).toEqual(["r1"]);
		await answerList([wire("r1", 300)]);
		expect(noteIds()).toEqual(["r1"]);
	});

	test("a note the session no longer lists leaves the transcript", async () => {
		dispatch({ type: "history", messages: messages() } as never);
		await answerList([wire("r1", 300), wire("r2", 520)]);
		expect(noteIds()).toEqual(["r1", "r2"]);
		dispatch({ type: "history", messages: messages() } as never);
		await answerList([wire("r2", 520)]);
		expect(noteIds()).toEqual(["r2"]);
	});

	test("a question asked now opens as a note at the end and streams to its settled answer", async () => {
		dispatch({ type: "history", messages: messages() } as never);
		await answerList([]);
		dispatch({
			type: "btw_record",
			record: wire("live", 900, { answer: "", status: "running" }),
			streamId: 3,
		} as never);
		expect(noteIds()).toEqual(["live"]);
		expect(shape(state.items).at(-1)).toBe("btw:live");
		expect(state.btwNotes.notes.live!.open).toBe(true);

		dispatch({ type: "ephemeral_delta", id: 3, text: "Hel", recordId: "live" } as never);
		dispatch({ type: "ephemeral_delta", id: 3, text: "lo", recordId: "live" } as never);
		await flushMicrotasks();
		expect(state.btwNotes.notes.live!.record.answer).toBe("Hello");

		dispatch({ type: "btw_record", record: wire("live", 900, { answer: "Hello there" }) } as never);
		expect(state.btwNotes.notes.live!.record).toMatchObject({
			status: "complete",
			answer: "Hello there",
		});
		expect(noteIds()).toEqual(["live"]);
	});

	test("a follow-up streams into the thread's newest turn, and a read while it runs keeps the text streamed so far", async () => {
		dispatch({ type: "history", messages: messages() } as never);
		await answerList([wire("r1", 300)]);
		const turn = {
			question: "and?",
			answer: "",
			status: "running",
			createdAt: 950,
			updatedAt: 950,
		};
		dispatch({ type: "btw_record", record: wire("r1", 300, { followUps: [turn] }) } as never);
		dispatch({ type: "ephemeral_delta", id: 4, text: "partial", recordId: "r1" } as never);
		await flushMicrotasks();
		expect(state.btwNotes.notes.r1!.record.followUps![0]!.answer).toBe("partial");
		expect(state.btwNotes.notes.r1!.record.answer).toBe("answer r1");

		// A history resync while it runs reads the saved record, which holds no streamed text yet.
		dispatch({ type: "history", messages: messages() } as never);
		await answerList([wire("r1", 300, { followUps: [turn] })]);
		expect(state.btwNotes.notes.r1!.record.followUps![0]!.answer).toBe("partial");
	});

	test("text for a record this tab does not know is dropped", async () => {
		dispatch({ type: "history", messages: messages() } as never);
		await answerList([]);
		dispatch({ type: "ephemeral_delta", id: 5, text: "orphan", recordId: "ghost" } as never);
		await flushMicrotasks();
		expect(state.btwNotes.notes.ghost).toBeUndefined();
	});

	test("a record frame before the notes were read waits for the read to place it", async () => {
		dispatch({ type: "history", messages: messages() } as never);
		dispatch({ type: "btw_record", record: wire("early", 520) } as never);
		expect(noteIds()).toEqual([]);
		await answerList([wire("early", 520)]);
		expect(noteIds()).toEqual(["early"]);
	});

	test("a reader that joins mid-answer starts from the text so far and appends the deltas after it", async () => {
		dispatch({ type: "history", messages: messages() } as never);
		await answerList([wire("r1", 300, { answer: "so far", status: "running" })]);
		dispatch({ type: "ephemeral_delta", id: 6, text: " and more", recordId: "r1" } as never);
		await flushMicrotasks();
		expect(state.btwNotes.notes.r1!.record.answer).toBe("so far and more");
	});

	test("a read pages through nextAfter until every note is in", async () => {
		dispatch({ type: "history", messages: messages() } as never);
		const first = callsOf("btwList").at(-1)!;
		dispatch(callResult(first.id, { records: [wire("r1", 300)], total: 2, nextAfter: "r1" }));
		await flushMicrotasks();
		expect(callsOf("btwList").map((cmd) => cmd.args)).toEqual([
			[{ limit: 200, onBranch: true }],
			[{ limit: 200, onBranch: true, afterId: "r1" }],
		]);
		expect(state.btwNotes.loaded).toBe(false);
		await answerList([wire("r2", 520)]);
		expect(noteIds()).toEqual(["r1", "r2"]);
		expect(state.btwNotes.loaded).toBe(true);
	});

	test("a record a frame updated while the read ran stays as the frame left it", async () => {
		dispatch({ type: "history", messages: messages() } as never);
		dispatch({
			type: "btw_record",
			record: wire("r1", 300, { answer: "fresh", status: "running" }),
		} as never);
		// The read began before the frame, so what it holds is older.
		await answerList([wire("r1", 300, { answer: "", status: "running" })]);
		expect(state.btwNotes.notes.r1!.record.answer).toBe("fresh");
		expect(noteIds()).toEqual(["r1"]);
	});

	test("a read that completes after a session switch is dropped", async () => {
		dispatch({ type: "history", messages: messages() } as never);
		const stale = callsOf("btwList").at(-1)!;
		dispatch(attached("session-b"));
		dispatch(callResult(stale.id, { records: [wire("old", 300)], total: 1 }));
		await flushMicrotasks();
		expect(state.btwNotes.notes.old).toBeUndefined();
		expect(noteIds()).toEqual([]);
		expect(state.btwNotes.loaded).toBe(false);
	});

	test("an answer that arrives after the notes were cleared is dropped by the read, not only by the call", async () => {
		dispatch({ type: "history", messages: messages() } as never);
		clearBtwNotes();
		await answerList([wire("old", 300)]);
		expect(state.btwNotes.notes.old).toBeUndefined();
		expect(state.btwNotes.loaded).toBe(false);
	});
});
