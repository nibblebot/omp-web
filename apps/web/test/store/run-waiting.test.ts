/**
 * A run paused on outside work (the wire's `agent_end` with `isTerminal: false` and
 * `awaitingAsyncWork`) is not idle: the store flags it so the activity bar can say so.
 * The flag starts only at that frame and clears when the run resumes or ends, on a streaming state
 * frame and on a transcript reset or session switch. The attached roster row keeps reading working
 * while it holds (the composer stays usable); the completion signals wait for the terminal end.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { WebSessionState, WireSessionEvent } from "#lib/wire/protocol";
import { rowActivity } from "../../fleet-ui/row-activity";
import { connect, loadHistory, setState, state } from "../../state";
import { applyEvent } from "../../store/chat";
import { rejectPendingCalls } from "../../store/transport";
import {
	FakeWebSocket,
	attached,
	dispatch,
	installTransportStubs,
	restoreBrowserGlobals,
} from "../web.testkit";

const start = { type: "agent_start" } as unknown as WireSessionEvent;
const end = (fields: Record<string, unknown>): WireSessionEvent =>
	({ type: "agent_end", ...fields }) as unknown as WireSessionEvent;

const PAUSED_ON_WORK = { isTerminal: false, yielded: true, awaitingAsyncWork: true };

beforeEach(() => {
	installTransportStubs();
	connect();
	FakeWebSocket.instances.at(-1)!.onopen?.();
});

afterEach(() => {
	rejectPendingCalls(new Error("test teardown"));
	restoreBrowserGlobals();
	setState({ streaming: false, awaitingAsyncWork: false, runReported: false });
});

describe("awaitingAsyncWork", () => {
	test("start, pause on outside work, resume, terminal end", () => {
		applyEvent(start);
		expect(state.awaitingAsyncWork).toBe(false);
		applyEvent(end(PAUSED_ON_WORK));
		expect(state.streaming).toBe(false);
		expect(state.awaitingAsyncWork).toBe(true);
		applyEvent(start);
		expect(state.streaming).toBe(true);
		expect(state.awaitingAsyncWork).toBe(false);
		applyEvent(end({ isTerminal: true, yielded: true }));
		expect(state.streaming).toBe(false);
		expect(state.awaitingAsyncWork).toBe(false);
	});

	test("a terminal end clears the flag without an agent_start between", () => {
		applyEvent(end(PAUSED_ON_WORK));
		expect(state.awaitingAsyncWork).toBe(true);
		applyEvent(end({ isTerminal: true, yielded: true }));
		expect(state.awaitingAsyncWork).toBe(false);
	});

	test("a pause the session resumes itself (queued input, continuation) never shows it", () => {
		applyEvent(start);
		applyEvent(end({ isTerminal: false, yielded: true }));
		expect(state.awaitingAsyncWork).toBe(false);
		applyEvent(start);
		applyEvent(end({ isTerminal: false, yielded: false }));
		expect(state.streaming).toBe(true);
		expect(state.awaitingAsyncWork).toBe(false);
	});

	test("a session that sends no isTerminal never shows it", () => {
		applyEvent(start);
		applyEvent(end({ yielded: true, awaitingAsyncWork: true }));
		expect(state.streaming).toBe(false);
		expect(state.awaitingAsyncWork).toBe(false);
	});

	test("a history load (session switch or resync) clears it", () => {
		applyEvent(end(PAUSED_ON_WORK));
		expect(state.awaitingAsyncWork).toBe(true);
		loadHistory([]);
		expect(state.awaitingAsyncWork).toBe(false);
	});

	test("a state frame of a streaming session clears it; an idle one keeps it", () => {
		applyEvent(end(PAUSED_ON_WORK));
		dispatch({ type: "state", state: { isStreaming: false } as WebSessionState });
		expect(state.awaitingAsyncWork).toBe(true);
		dispatch({ type: "state", state: { isStreaming: true } as WebSessionState });
		expect(state.awaitingAsyncWork).toBe(false);
	});

	test("a state frame of an open run restores it after a reload; a closed run clears it", () => {
		dispatch(attached("session-a"));
		loadHistory([]);
		dispatch({
			type: "state",
			state: { isStreaming: false, runActive: true } as WebSessionState,
		});
		expect(state.streaming).toBe(false);
		expect(state.awaitingAsyncWork).toBe(true);
		expect(rowActivity({ workspaceId: "session-a", status: "ready" })).toBe("in_progress");
		applyEvent(end({ isTerminal: true, yielded: true }));
		expect(state.awaitingAsyncWork).toBe(false);

		// A resync loads the history again, then primes again.
		loadHistory([]);
		dispatch({
			type: "state",
			state: { isStreaming: false, runActive: true } as WebSessionState,
		});
		expect(state.awaitingAsyncWork).toBe(true);
		dispatch({
			type: "state",
			state: { isStreaming: false, runActive: false } as WebSessionState,
		});
		expect(state.awaitingAsyncWork).toBe(false);
	});

	test("a live pause the session resumes itself is not restored by the state frame that follows it", () => {
		dispatch(attached("session-a"));
		loadHistory([]);
		dispatch({ type: "state", state: { isStreaming: true, runActive: true } as WebSessionState });
		applyEvent(start);
		applyEvent(end({ isTerminal: false, yielded: true }));
		dispatch({
			type: "state",
			state: { isStreaming: false, runActive: true } as WebSessionState,
		});
		expect(state.awaitingAsyncWork).toBe(false);
		// A closed run still clears at any time.
		applyEvent(end(PAUSED_ON_WORK));
		expect(state.awaitingAsyncWork).toBe(true);
		dispatch({
			type: "state",
			state: { isStreaming: false, runActive: false } as WebSessionState,
		});
		expect(state.awaitingAsyncWork).toBe(false);
	});

	test("a state frame from a session without runActive leaves the flag to the events", () => {
		applyEvent(end(PAUSED_ON_WORK));
		dispatch({ type: "state", state: { isStreaming: false } as WebSessionState });
		expect(state.awaitingAsyncWork).toBe(true);
		setState("awaitingAsyncWork", false);
		dispatch({ type: "state", state: { isStreaming: false } as WebSessionState });
		expect(state.awaitingAsyncWork).toBe(false);
	});

	test("an attach of another session clears it", () => {
		dispatch(attached("session-a"));
		applyEvent(end(PAUSED_ON_WORK));
		expect(state.awaitingAsyncWork).toBe(true);
		dispatch(attached("session-b"));
		expect(state.awaitingAsyncWork).toBe(false);
	});
});

describe("attached roster row while the run is paused", () => {
	const row = { workspaceId: "session-a", status: "ready" } as const;

	test("reads working from the pause until the terminal end", () => {
		dispatch(attached("session-a"));
		dispatch({ type: "state", state: { isStreaming: false, runActive: false } as WebSessionState });
		expect(rowActivity(row)).toBe("idle");
		applyEvent(start);
		expect(rowActivity(row)).toBe("in_progress");
		applyEvent(end(PAUSED_ON_WORK));
		expect(state.streaming).toBe(false);
		expect(rowActivity(row)).toBe("in_progress");
		applyEvent(end({ isTerminal: true, yielded: true }));
		expect(rowActivity(row)).toBe("idle");
	});

	test("a pause without outside work leaves the row to the next agent_start", () => {
		dispatch(attached("session-a"));
		applyEvent(start);
		applyEvent(end({ isTerminal: false, yielded: true }));
		expect(rowActivity(row)).toBe("idle");
	});

	test("a session that predates runActive reads idle after a pause: an old pause may never be ended", () => {
		dispatch(attached("session-a"));
		dispatch({ type: "state", state: { isStreaming: false } as WebSessionState });
		expect(state.runReported).toBe(false);
		applyEvent(start);
		applyEvent(end(PAUSED_ON_WORK));
		expect(state.streaming).toBe(false);
		expect(rowActivity(row)).toBe("idle");
	});

	test("the attached session's report is dropped with the session", () => {
		dispatch(attached("session-a"));
		dispatch({ type: "state", state: { isStreaming: false, runActive: false } as WebSessionState });
		expect(state.runReported).toBe(true);
		dispatch(attached("session-b"));
		expect(state.runReported).toBe(false);
	});
});
