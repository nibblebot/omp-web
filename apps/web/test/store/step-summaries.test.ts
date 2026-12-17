import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ServerFrame } from "#lib/wire/protocol";
import { connect, setState, state } from "../../state";
import { rejectPendingAttach, rejectPendingCalls } from "../../store/transport";
import {
	FakeWebSocket,
	attached,
	dispatch,
	installTransportStubs,
	restoreBrowserGlobals,
} from "../web.testkit";

const user = { role: "user", content: "go", timestamp: 1 };
const step = (timestamp: number) => ({
	role: "assistant",
	content: [{ type: "toolCall", id: `c${timestamp}`, name: "bash", arguments: { command: "ls" } }],
	stopReason: "toolUse",
	timestamp,
});

beforeEach(() => {
	installTransportStubs();
	setState({ currentWorkspaceId: "", stepSummaries: {}, connected: false });
	connect();
	FakeWebSocket.instances.at(-1)?.onopen?.();
});

afterEach(() => {
	rejectPendingCalls(new Error("test teardown"));
	rejectPendingAttach(new Error("test teardown"));
	setState("stepSummaries", {});
	restoreBrowserGlobals();
});

describe("step captions", () => {
	test("a step_summary frame lands under the step's timestamp, and a later one replaces it", () => {
		dispatch(attached("a"));
		dispatch({
			type: "step_summary",
			timestamp: 10,
			summary: "2 tests failed",
			scope: "a",
		} as unknown as ServerFrame);
		dispatch({
			type: "step_summary",
			timestamp: 20,
			summary: "Build passed",
			scope: "a",
		} as unknown as ServerFrame);
		dispatch({
			type: "step_summary",
			timestamp: 10,
			summary: "1 test failed",
			scope: "a",
		} as unknown as ServerFrame);
		expect({ ...state.stepSummaries }).toEqual({ "10": "1 test failed", "20": "Build passed" });
	});

	test("a frame stamped for a session this tab no longer views is dropped", () => {
		dispatch(attached("a"));
		dispatch(attached("b"));
		dispatch({
			type: "step_summary",
			timestamp: 10,
			summary: "stale",
			scope: "a",
		} as unknown as ServerFrame);
		expect({ ...state.stepSummaries }).toEqual({});
	});

	test("a history load replaces the captions: a reload, or the setting turned off, shows what it carries", () => {
		dispatch(attached("a"));
		dispatch({
			type: "history",
			messages: [user, step(10)],
			stepSummaries: { "10": "Listed 2 files" },
		} as unknown as ServerFrame);
		expect({ ...state.stepSummaries }).toEqual({ "10": "Listed 2 files" });
		dispatch({
			type: "step_summary",
			timestamp: 20,
			summary: "Live one",
			scope: "a",
		} as unknown as ServerFrame);
		dispatch({ type: "history", messages: [user, step(10)] } as unknown as ServerFrame);
		expect({ ...state.stepSummaries }).toEqual({});
	});

	test("a chunked history applies the captions of every chunk", () => {
		dispatch(attached("a"));
		dispatch({
			type: "history",
			messages: [user, step(10)],
			stepSummaries: { "10": "first" },
			final: false,
		} as unknown as ServerFrame);
		dispatch({ type: "history", messages: [step(11)], final: false } as unknown as ServerFrame);
		dispatch({
			type: "history",
			messages: [step(12)],
			stepSummaries: { "12": "third" },
			final: true,
		} as unknown as ServerFrame);
		expect({ ...state.stepSummaries }).toEqual({ "10": "first", "12": "third" });
	});

	test("a new attach drops the captions of the session left", () => {
		dispatch(attached("a"));
		dispatch({
			type: "step_summary",
			timestamp: 10,
			summary: "old",
			scope: "a",
		} as unknown as ServerFrame);
		dispatch(attached("b"));
		dispatch({ type: "history", messages: [user] } as unknown as ServerFrame);
		expect({ ...state.stepSummaries }).toEqual({});
	});
});
