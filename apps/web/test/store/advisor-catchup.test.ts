/**
 * Live advisor catch-up: the additive SDK 19.4.10 `advisor_catchup_start` /
 * `advisor_catchup_end` frame events open and close the wait the primary run is
 * parked on at a turn boundary. A session that predates them never sends one,
 * so absence is the idle state; a stale wait must not survive a resync or a
 * stopped loop.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { WireSessionEvent } from "#lib/wire/protocol";
import { connect, loadHistory, setState, state } from "../../state";
import { applyAdvisorCatchup, type AdvisorCatchupEvent } from "../../store/slices/advisor";
import { applyEvent } from "../../store/chat";
import { rejectPendingCalls } from "../../store/transport";
import { FakeWebSocket, installTransportStubs, restoreBrowserGlobals } from "../web.testkit";

const start = (advisors: string[]): WireSessionEvent =>
	({ type: "advisor_catchup_start", advisors }) as WireSessionEvent;
const end = { type: "advisor_catchup_end" } as unknown as WireSessionEvent;
const agentEnd = { type: "agent_end", isTerminal: true, yielded: true } as WireSessionEvent;

beforeEach(() => {
	installTransportStubs();
	connect();
	FakeWebSocket.instances.at(-1)!.onopen?.();
});

afterEach(() => {
	rejectPendingCalls(new Error("test teardown"));
	restoreBrowserGlobals();
	setState({ streaming: false, advisorCatchup: undefined });
});

describe("applyAdvisorCatchup", () => {
	test("start opens the wait with a copy of the names", () => {
		const advisors = ["architect"];
		const opened = applyAdvisorCatchup(undefined, { type: "advisor_catchup_start", advisors });
		expect(opened).toEqual({ advisors: ["architect"] });
		advisors.push("reviewer");
		expect(opened).toEqual({ advisors: ["architect"] });
	});

	test("end clears the wait", () => {
		expect(
			applyAdvisorCatchup({ advisors: ["architect"] }, { type: "advisor_catchup_end" }),
		).toBeUndefined();
	});

	test("an empty list is a wait on the default advisor, not idle", () => {
		expect(applyAdvisorCatchup(undefined, { type: "advisor_catchup_start", advisors: [] })).toEqual(
			{ advisors: [] },
		);
	});

	test("a repeated start keeps the object; malformed names are dropped", () => {
		const current = { advisors: ["architect"] } as const;
		expect(
			applyAdvisorCatchup(current, { type: "advisor_catchup_start", advisors: ["architect"] }),
		).toBe(current);
		const malformed = {
			type: "advisor_catchup_start",
			advisors: [7, "", "architect"],
		} as unknown as AdvisorCatchupEvent;
		expect(applyAdvisorCatchup(undefined, malformed)).toEqual({ advisors: ["architect"] });
	});
});

describe("advisor catch-up frames drive the live wait", () => {
	test("start names the wait and end clears it", () => {
		applyEvent(start(["architect", "reviewer"]));
		expect(state.advisorCatchup).toEqual({ advisors: ["architect", "reviewer"] });
		applyEvent(end);
		expect(state.advisorCatchup).toBeUndefined();
	});

	test("a stopped loop clears a wait whose end never arrived", () => {
		applyEvent(start(["architect"]));
		applyEvent(agentEnd);
		expect(state.advisorCatchup).toBeUndefined();
	});

	test("a new loop start drops the previous turn's wait", () => {
		applyEvent(start(["architect"]));
		applyEvent({ type: "agent_start" } as WireSessionEvent);
		expect(state.advisorCatchup).toBeUndefined();
	});

	test("a history load drops a stale wait from before the resync", () => {
		applyEvent(start(["architect"]));
		loadHistory([]);
		expect(state.advisorCatchup).toBeUndefined();
	});
});
