/**
 * The ask form's `ui_given` reports (store/modals.ts): what the user has answered so far goes
 * to the session once the changes pause and at once when the composer sends, under a command
 * id of its own (the request id is the answer's dedup slot) and never as a ui_response, and
 * only to the very form it was made in. Request ids count per session process, so a switch to
 * another session or a reconnect to a restarted one can show a different form under the same
 * id: the form's `reportGiven` token tells them apart.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import type { UiFormGiven } from "#lib/wire/ask-form";
import type { ClientCommand } from "#lib/wire/protocol";
import { rejectPendingAttach, rejectPendingCalls } from "../../store/transport";
import { connect, sendUiResponse, setState, state } from "../../state";
import { dropUiGiven, flushUiGiven, reportUiGiven, UI_GIVEN_PAUSE_MS } from "../../store/modals";
import {
	attached,
	dispatch,
	FakeWebSocket,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
} from "../web.testkit";

const answers: UiFormGiven["answers"] = [{ kind: "choice", index: 0, checked: [1] }];
const REDIS: UiFormGiven = { kind: "given", form: "form-a", answers };
const REDIS_NOTED: UiFormGiven = {
	kind: "given",
	form: "form-a",
	answers: [{ kind: "choice", index: 0, checked: [1], notes: [{ option: 1, text: "needs ops" }] }],
};

/** The session shows a form: a `formDialog` ui_request whose report token is `form`. */
function showForm(id: string, form: string): void {
	dispatch({ type: "ui_request", id, method: "formDialog", params: { reportGiven: form } });
}

function reports(): Extract<ClientCommand, { type: "ui_given" }>[] {
	return posted.filter(
		(c): c is Extract<ClientCommand, { type: "ui_given" }> => c.type === "ui_given",
	);
}

beforeEach(() => {
	vi.useFakeTimers();
	installTransportStubs();
	setState({ currentWorkspaceId: "", reconnectDelay: 0, uiRequest: null });
	connect();
	FakeWebSocket.instances.at(-1)!.onopen?.();
	dispatch(attached("d1"));
	showForm("ui7", "form-a");
	posted.length = 0;
});

afterEach(() => {
	// Nothing a test left waiting may land in the next one.
	dropUiGiven();
	setState("uiRequest", null);
	rejectPendingCalls(new Error("test teardown"));
	rejectPendingAttach(new Error("test teardown"));
	restoreBrowserGlobals();
	vi.useRealTimers();
});

describe("ui_given reports", () => {
	test("the latest report goes out once the changes pause, under its own id", () => {
		reportUiGiven("ui7", REDIS);
		vi.advanceTimersByTime(UI_GIVEN_PAUSE_MS - 1);
		reportUiGiven("ui7", REDIS_NOTED);
		vi.advanceTimersByTime(UI_GIVEN_PAUSE_MS - 1);
		expect(reports()).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(reports()).toEqual([
			{ type: "ui_given", id: expect.any(String), requestId: "ui7", given: REDIS_NOTED },
		]);
		expect(reports()[0]!.id).not.toBe("ui7");
	});

	test("a flush sends the waiting report at once, and only once", () => {
		reportUiGiven("ui7", REDIS);
		flushUiGiven();
		expect(reports()).toEqual([
			{ type: "ui_given", id: expect.any(String), requestId: "ui7", given: REDIS },
		]);
		flushUiGiven();
		vi.advanceTimersByTime(UI_GIVEN_PAUSE_MS);
		expect(reports()).toHaveLength(1);
	});

	test("a report for a form that was answered is dropped, so only the submit goes", () => {
		reportUiGiven("ui7", REDIS);
		const submit = { kind: "submit", answers: [] };
		sendUiResponse("ui7", submit);
		flushUiGiven();
		expect(posted.filter((c) => c.type !== "call")).toEqual([
			{ type: "ui_response", id: "ui7", result: submit },
		]);
	});

	test("the form going away drops its own waiting report, never another form's", () => {
		reportUiGiven("ui7", REDIS);
		dropUiGiven("form-b");
		dropUiGiven("form-a");
		vi.advanceTimersByTime(UI_GIVEN_PAUSE_MS);
		flushUiGiven();
		expect(reports()).toEqual([]);
	});

	test("a switch within the pause drops the report: the next session's form under the same id never gets it", () => {
		reportUiGiven("ui7", REDIS);
		dispatch(attached("d2"));
		// The other session process counts its own request ids: its form is ui7 too.
		showForm("ui7", "form-b");
		vi.advanceTimersByTime(UI_GIVEN_PAUSE_MS);
		flushUiGiven();
		expect(state.uiRequest?.id).toBe("ui7");
		expect(reports()).toEqual([]);
	});

	test("a reconnect never delivers an old report to a new form under the same id", () => {
		reportUiGiven("ui7", REDIS);
		// The socket drops before the pause ends: the report waits for the connection.
		FakeWebSocket.instances.at(-1)!.serverClose(1006);
		vi.advanceTimersByTime(UI_GIVEN_PAUSE_MS);
		expect(reports()).toEqual([]);
		// The session process restarted meanwhile: the redial attaches to it and it shows a new form
		// that took the same id.
		vi.advanceTimersByTime(state.reconnectDelay);
		FakeWebSocket.instances.at(-1)!.onopen?.();
		dispatch(attached("d1"));
		showForm("ui7", "form-b");
		// The composer sends: no report reaches the new form.
		flushUiGiven();
		expect(reports()).toEqual([]);

		// The same reconnect back to the same form still delivers what waited.
		reportUiGiven("ui7", { ...REDIS, form: "form-b" });
		FakeWebSocket.instances.at(-1)!.serverClose(1006);
		vi.advanceTimersByTime(UI_GIVEN_PAUSE_MS + state.reconnectDelay);
		FakeWebSocket.instances.at(-1)!.onopen?.();
		flushUiGiven();
		expect(reports()).toEqual([
			{
				type: "ui_given",
				id: expect.any(String),
				requestId: "ui7",
				given: { ...REDIS, form: "form-b" },
			},
		]);
	});
});
