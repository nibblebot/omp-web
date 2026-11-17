import { afterEach, describe, expect, test } from "bun:test";
import type { ClientCommand } from "#lib/wire/protocol";
import { LOCAL_COMMANDS, parseInput } from "../../prompt/commands";
import { connect, setState, state } from "../../state";
import { btwDispatch } from "../../store/btw";
import { clearBtwNotes } from "../../store/btw-notes";
import {
	FakeWebSocket,
	attached,
	callResult,
	flushMicrotasks,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
} from "../web.testkit";

afterEach(restoreBrowserGlobals);

function dispatchAttached(): void {
	FakeWebSocket.deliver(`{"frame":${JSON.stringify(attached("session-a"))}}`);
}

describe("btw command", () => {
	test("parseInput classifies /btw with and without a question", () => {
		expect(parseInput("/btw")).toEqual({ kind: "slash", name: "btw", args: "" });
		expect(parseInput("/btw what does this function do")).toEqual({
			kind: "slash",
			name: "btw",
			args: "what does this function do",
		});
		// parseInput keeps the trailing space verbatim (dispatchInput trims).
		expect(parseInput("/BTW  explain  main() ")).toEqual({
			kind: "slash",
			name: "btw",
			args: "explain  main() ",
		});
	});

	test("/btw bare opens the sheet, question asks", () => {
		expect(btwDispatch("")).toEqual({ kind: "sheet" });
		expect(btwDispatch("   ")).toEqual({ kind: "sheet" });
		expect(btwDispatch("what does this do")).toEqual({
			kind: "ask",
			question: "what does this do",
		});
	});

	test("bare /btw opens the btw modal and does not ask", () => {
		setState("modal", null);
		LOCAL_COMMANDS.btw!("");
		expect(state.modal).toBe("btw");
	});

	test("/btw with a question asks without opening the sheet: the answer is a note in the transcript", async () => {
		installTransportStubs();
		connect();
		FakeWebSocket.instances.at(-1)?.onopen?.();
		dispatchAttached();
		setState("modal", null);
		LOCAL_COMMANDS.btw!("what does this do");
		expect(state.modal).toBeNull();
		const asked = posted.find(
			(cmd): cmd is Extract<ClientCommand, { type: "call" }> =>
				cmd.type === "call" && cmd.method === "btwStart",
		);
		expect(asked?.args).toEqual(["what does this do"]);
		// A question the session refuses before any note exists is told as a toast, not left silent.
		FakeWebSocket.deliver(
			`{"frame":${JSON.stringify(callResult(asked!.id, undefined, false, "No active model available for /btw."))}}`,
		);
		await flushMicrotasks();
		expect(state.btw).toBeNull();
		expect(state.toasts.at(-1)?.text).toBe(
			"Side question failed: No active model available for /btw.",
		);
	});

	test("the btw-history command is gone (single sheet)", () => {
		expect(LOCAL_COMMANDS["btw-history"]).toBeUndefined();
	});

	describe("a failed question", () => {
		function boot(): Extract<ClientCommand, { type: "call" }> {
			installTransportStubs();
			connect();
			FakeWebSocket.instances.at(-1)?.onopen?.();
			dispatchAttached();
			setState({ modal: null, toasts: [] });
			LOCAL_COMMANDS.btw!("why?");
			return posted.findLast(
				(cmd): cmd is Extract<ClientCommand, { type: "call" }> =>
					cmd.type === "call" && cmd.method === "btwStart",
			)!;
		}

		function deliver(frame: unknown): void {
			FakeWebSocket.deliver(`{"frame":${JSON.stringify(frame)}}`);
		}

		afterEach(() => clearBtwNotes());

		test("a stop (or an error) the note already shows adds no toast", async () => {
			const asked = boot();
			deliver({
				type: "btw_record",
				streamId: asked.streamId,
				record: {
					id: "r1",
					leafId: null,
					question: "why?",
					answer: "partial",
					status: "cancelled",
					createdAt: 1,
					updatedAt: 2,
				},
			});
			deliver(callResult(asked.id, undefined, false, "BTW turn cancelled."));
			await flushMicrotasks();
			expect(state.toasts).toHaveLength(0);
			expect(state.btw).toBeNull();
			expect(state.btwNotes.notes.r1!.record.status).toBe("cancelled");
		});

		test("a question the session never saved says why in a toast", async () => {
			const asked = boot();
			deliver(callResult(asked.id, undefined, false, "A /btw action is in progress. Please wait."));
			await flushMicrotasks();
			expect(state.toasts.map((toast) => toast.text)).toEqual([
				"Side question failed: A /btw action is in progress. Please wait.",
			]);
		});
	});
});
