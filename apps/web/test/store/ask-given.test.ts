/**
 * The ask form's `ui_given` reports (store/modals.ts): what the user has answered so far goes
 * to the session once the changes pause and at once when the composer sends, under a command
 * id of its own (the request id is the answer's dedup slot) and never as a ui_response, and
 * only while that form is still the one shown.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import type { UiFormGiven } from "#lib/wire/ask-form";
import { connect, sendUiResponse, setState } from "../../state";
import { flushUiGiven, reportUiGiven, UI_GIVEN_PAUSE_MS } from "../../store/modals";
import {
	FakeWebSocket,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
} from "../web.testkit";

const REDIS: UiFormGiven = { kind: "given", answers: [{ kind: "choice", index: 0, checked: [1] }] };
const REDIS_NOTED: UiFormGiven = {
	kind: "given",
	answers: [{ kind: "choice", index: 0, checked: [1], notes: [{ option: 1, text: "needs ops" }] }],
};

beforeEach(() => {
	vi.useFakeTimers();
	installTransportStubs();
	connect();
	FakeWebSocket.instances.at(-1)!.onopen?.();
	setState("uiRequest", { id: "ui7", method: "formDialog", params: {} });
	posted.length = 0;
});

afterEach(() => {
	// Nothing a test left waiting may land in the next one.
	setState("uiRequest", null);
	flushUiGiven();
	restoreBrowserGlobals();
	vi.useRealTimers();
});

describe("ui_given reports", () => {
	test("the latest report goes out once the changes pause, under its own id", () => {
		reportUiGiven("ui7", REDIS);
		vi.advanceTimersByTime(UI_GIVEN_PAUSE_MS - 1);
		reportUiGiven("ui7", REDIS_NOTED);
		vi.advanceTimersByTime(UI_GIVEN_PAUSE_MS - 1);
		expect(posted).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(posted).toEqual([
			{ type: "ui_given", id: expect.any(String), requestId: "ui7", given: REDIS_NOTED },
		]);
		expect(posted[0]!.id).not.toBe("ui7");
	});

	test("a flush sends the waiting report at once, and only once", () => {
		reportUiGiven("ui7", REDIS);
		flushUiGiven();
		expect(posted).toEqual([
			{ type: "ui_given", id: expect.any(String), requestId: "ui7", given: REDIS },
		]);
		flushUiGiven();
		vi.advanceTimersByTime(UI_GIVEN_PAUSE_MS);
		expect(posted).toHaveLength(1);
	});

	test("a report for a form no longer shown is dropped, so only the submit goes", () => {
		reportUiGiven("ui7", REDIS);
		const submit = { kind: "submit", answers: [] };
		sendUiResponse("ui7", submit);
		flushUiGiven();
		expect(posted).toEqual([{ type: "ui_response", id: "ui7", result: submit }]);

		// A newer form replaced the one the report was for.
		setState("uiRequest", { id: "ui8", method: "formDialog", params: {} });
		reportUiGiven("ui7", REDIS);
		flushUiGiven();
		expect(posted).toHaveLength(1);
	});
});
