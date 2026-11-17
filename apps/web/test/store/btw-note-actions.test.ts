import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ClientCommand } from "#lib/wire/protocol";
import { connect, setState, state } from "../../state";
import {
	btwHistoryRecords,
	btwInjectFailure,
	btwInjectKey,
	btwInjecting,
	btwSelectedId,
	closeBtwHistory,
	injectBtw,
	rediscoverBtwHistory,
} from "../../store/btw-history";
import { branchNote, copyNote, openNoteInHistory } from "../../store/btw-note-actions";
import { clearBtwNotes } from "../../store/btw-notes";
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

function turn(question: string, extra: Record<string, unknown> = {}) {
	return {
		question,
		answer: `answer to ${question}`,
		status: "complete",
		createdAt: 100,
		updatedAt: 101,
		...extra,
	};
}

function record(id: string, extra: Record<string, unknown> = {}) {
	return { id, leafId: "leaf", ...turn(`question ${id}`), ...extra };
}

function callsOf(method: string): Call[] {
	return posted.filter((cmd): cmd is Call => cmd.type === "call" && cmd.method === method);
}

async function answer(method: string, data: unknown, error?: string): Promise<void> {
	const pending = callsOf(method).at(-1)!;
	dispatch(callResult(pending.id, data, error === undefined, error));
	await flushMicrotasks();
}

/** The session says this record is a note of the transcript (what a `btw_record` frame leaves). */
function note(rec: Record<string, unknown>): void {
	dispatch({ type: "btw_record", record: rec } as never);
}

const toasts = () => state.toasts.map((toast) => toast.text);

beforeEach(() => {
	installTransportStubs();
	connect();
	FakeWebSocket.instances.at(-1)!.onopen?.();
	dispatch(attached("session-a"));
	setState("toasts", []);
});

afterEach(() => {
	closeBtwHistory();
	clearBtwNotes();
	restoreBrowserGlobals();
});

describe("inject from a note", () => {
	const threaded = () =>
		record("r1", { followUps: [turn("and then?", { inject: "pending" })], inject: undefined });

	test("a follow-up turn's send is keyed by that turn, so it shows sending, then sent", async () => {
		note(threaded());
		const sending = injectBtw("r1");
		expect(callsOf("btwInject").map((cmd) => cmd.args)).toEqual([["r1"]]);
		expect(btwInjecting().has(btwInjectKey("r1", 1))).toBe(true);
		expect(btwInjecting().has(btwInjectKey("r1", 0))).toBe(false);
		await answer("btwInject", {
			record: record("r1", { followUps: [turn("and then?", { inject: "sent" })] }),
		});
		expect(await sending).toBe(true);
		expect(btwInjecting().size).toBe(0);
		expect(btwInjectFailure()).toBeNull();
	});

	test("a refusal is flagged on the follow-up turn, and the same call retries", async () => {
		note(threaded());
		const refused = injectBtw("r1");
		await answer("btwInject", undefined, "Prompt dropped before provider dispatch.");
		expect(await refused).toBe(false);
		expect(btwInjectFailure()).toEqual({
			key: btwInjectKey("r1", 1),
			message: "Prompt dropped before provider dispatch.",
		});
		void injectBtw("r1");
		expect(btwInjectFailure()).toBeNull();
		expect(callsOf("btwInject")).toHaveLength(2);
		await answer("btwInject", { record: threaded() });
	});
});

describe("history from a note", () => {
	test("a note older than the sheet's page keeps its thread open once the list arrives", async () => {
		note(record("old"));
		openNoteInHistory("old");
		expect(state.modal).toBe("btw");
		expect(btwSelectedId()).toBe("old");
		expect(callsOf("btwPage").map((cmd) => cmd.args)).toEqual([["old", null, 20]]);

		// The sheet mounts and lists its newest 50, which do not include the note's record.
		rediscoverBtwHistory();
		const page = Array.from({ length: 50 }, (_, index) => record(`new${index}`));
		await answer("btwList", { records: page, total: 80 });
		expect(btwSelectedId()).toBe("old");
		expect(btwHistoryRecords().map((item) => item.id)).toContain("old");
		expect(btwHistoryRecords()).toHaveLength(51);
	});

	test("a selection with no note behind it is still cleared when the list lacks it", async () => {
		openNoteInHistory("gone");
		rediscoverBtwHistory();
		await answer("btwList", { records: [record("a")], total: 1 });
		expect(btwSelectedId()).toBeNull();
	});
});

describe("branch from a note", () => {
	test("an answer the session cannot branch says why and never calls btwPromote", async () => {
		const branching = branchNote("r1");
		await answer("btwPromotePreview", {
			eligible: false,
			reason: "multi-turn side conversations remain in BTW history",
		});
		await branching;
		expect(callsOf("btwPromote")).toHaveLength(0);
		expect(toasts()).toEqual([
			"Cannot branch this side question: multi-turn side conversations remain in BTW history.",
		]);
	});

	test("an eligible answer branches a new session and says so", async () => {
		const branching = branchNote("r1");
		await answer("btwPromotePreview", { eligible: true });
		await flushMicrotasks();
		expect(callsOf("btwPromote").map((cmd) => cmd.args)).toEqual([["r1"]]);
		await answer("btwPromote", { cancelled: false, sessionFile: "/tmp/new.jsonl" });
		await branching;
		expect(toasts()).toEqual(["Branched into a new session from this side question."]);
	});

	test("a session hook that cancels the branch is reported, not mistaken for one", async () => {
		const branching = branchNote("r1");
		await answer("btwPromotePreview", { eligible: true });
		await flushMicrotasks();
		await answer("btwPromote", { cancelled: true });
		await branching;
		expect(toasts()).toEqual(["A session hook cancelled the branch; the session is unchanged."]);
	});

	test("a failed branch call is reported", async () => {
		const branching = branchNote("r1");
		await answer("btwPromotePreview", { eligible: true });
		await flushMicrotasks();
		await answer("btwPromote", undefined, "Cannot branch /btw: a turn is still running");
		await branching;
		expect(toasts()[0]).toContain("a turn is still running");
	});
});

describe("copy from a note", () => {
	test("asks the session for the answer text and says when there is none", async () => {
		const copying = copyNote("r1");
		expect(callsOf("btwCopy").map((cmd) => cmd.args)).toEqual([["r1"]]);
		await answer("btwCopy", { text: null });
		await copying;
		expect(toasts()).toEqual(["Nothing to copy: this side question has no answer text yet."]);
	});

	test("reports a clipboard that refuses", async () => {
		const copying = copyNote("r1");
		await answer("btwCopy", { text: "the answer" });
		await copying;
		expect(toasts()).toEqual(["Copy failed: the clipboard is unavailable here."]);
	});
});
