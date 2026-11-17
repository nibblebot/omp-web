/**
 * A run paused on outside work (the wire's `agent_end` with `isTerminal: false` and
 * `awaitingAsyncWork`) is not idle: the store flags it so the activity bar can say so.
 * The flag starts only at that frame and clears when the run resumes or ends, on Stop and on a
 * transcript reset.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { WireSessionEvent } from "#lib/wire/protocol";
import { connect, loadHistory, setState, state } from "../../state";
import { applyEvent, stopTurn } from "../../store/chat";
import { rejectPendingCalls } from "../../store/transport";
import {
	FakeWebSocket,
	callResult,
	dispatch,
	flushMicrotasks,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
} from "../web.testkit";

const start = { type: "agent_start" } as unknown as WireSessionEvent;
const end = (fields: Record<string, unknown>): WireSessionEvent =>
	({ type: "agent_end", ...fields }) as unknown as WireSessionEvent;

const PAUSED_ON_WORK = { isTerminal: false, yielded: true, awaitingAsyncWork: true };

afterEach(() => {
	rejectPendingCalls(new Error("test teardown"));
	restoreBrowserGlobals();
	setState({ streaming: false, awaitingAsyncWork: false });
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

	test("Stop clears it once the abort is answered, not before", async () => {
		installTransportStubs();
		connect();
		FakeWebSocket.instances.at(-1)!.onopen?.();
		posted.length = 0;
		applyEvent(end(PAUSED_ON_WORK));
		const stopped = stopTurn();
		await flushMicrotasks();
		expect(state.awaitingAsyncWork).toBe(true);
		const abort = posted.find((c) => c.type === "call" && c.method === "abort");
		dispatch(callResult(abort!.id, undefined));
		await stopped;
		expect(state.awaitingAsyncWork).toBe(false);
	});
});
