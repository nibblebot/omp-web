/**
 * `/guided-goal` routing: the browser sends the command to the session's interview
 * relay (never to the model as text), exposes it as a local command, and marks the
 * answers that follow as interview replies until goal mode or a tool call ends it.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ClientCommand, ServerFrame } from "#lib/wire/protocol";
import { dispatchInput, LOCAL_COMMANDS } from "../../prompt/commands";
import { buildCommandRegistry, findCommand, refusalNotice } from "../../prompt/command-registry";
import { connect, setState, state } from "../../state";
import { applyEvent } from "../../store/chat";
import {
	dispatch,
	FakeWebSocket,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
} from "../web.testkit";

function openSocket(): void {
	connect();
	FakeWebSocket.instances.at(-1)!.onopen?.();
}

function postedCalls(method: string) {
	return posted.filter(
		(c): c is Extract<ClientCommand, { type: "call" }> => c.type === "call" && c.method === method,
	);
}

function answer(call: Extract<ClientCommand, { type: "call" }>, data: unknown): void {
	dispatch({ type: "call_result", id: call.id, ok: true, data });
}

async function flush(): Promise<void> {
	for (let i = 0; i < 5; i++) await Promise.resolve();
}

beforeEach(() => {
	installTransportStubs();
	setState({
		items: [],
		error: null,
		streaming: false,
		guidedGoalInterview: false,
		connected: false,
	});
});

afterEach(restoreBrowserGlobals);

describe("/guided-goal command routing", () => {
	test("is a local command, not the terminal-only row the mirror started with", () => {
		const registry = buildCommandRegistry({
			localNames: Object.keys(LOCAL_COMMANDS),
			remote: [],
			featureOf: () => undefined,
		});
		const entry = findCommand(registry, "guided-goal");
		expect(entry?.kind).toBe("local");
		expect(refusalNotice(entry!)).toBeUndefined();
		expect(LOCAL_COMMANDS["guided-goal"]).toBeFunction();
	});

	test("sends the rough objective to guidedGoal and never forwards a prompt", () => {
		openSocket();
		dispatchInput("/guided-goal make the tests pass", undefined, "enter");
		const calls = postedCalls("guidedGoal");
		expect(calls).toHaveLength(1);
		expect(calls[0]!.args).toEqual(["make the tests pass"]);
		expect(postedCalls("prompt")).toHaveLength(0);
	});

	test("a bare /guided-goal asks the agent to interview with no initial objective", () => {
		openSocket();
		dispatchInput("/guided-goal", undefined, "enter");
		expect(postedCalls("guidedGoal")[0]!.args).toEqual([""]);
	});

	test("marks replies as interview answers after the relay accepts, until a tool call", async () => {
		openSocket();
		dispatchInput("/guided-goal rough idea", undefined, "enter");
		const call = postedCalls("guidedGoal")[0]!;
		expect(state.guidedGoalInterview).toBe(false);
		answer(call, { delivery: "prompt" });
		await flush();
		expect(state.guidedGoalInterview).toBe(true);

		applyEvent({
			type: "tool_execution_start",
			toolCallId: "t1",
			toolName: "read",
			args: {},
		} as never);
		expect(state.guidedGoalInterview).toBe(false);
	});

	test("a goal record ends the interview flag too", async () => {
		openSocket();
		dispatchInput("/guided-goal rough idea", undefined, "enter");
		answer(postedCalls("guidedGoal")[0]!, { delivery: "prompt" });
		await flush();
		expect(state.guidedGoalInterview).toBe(true);
		applyEvent({
			type: "goal_updated",
			goal: {
				id: "g1",
				objective: "Ship it",
				status: "active",
				tokensUsed: 0,
				timeUsedSeconds: 0,
				createdAt: 1,
				updatedAt: 1,
			},
			state: {
				enabled: true,
				mode: "active",
				goal: {
					id: "g1",
					objective: "Ship it",
					status: "active",
					tokensUsed: 0,
					timeUsedSeconds: 0,
					createdAt: 1,
					updatedAt: 1,
				},
			},
		} as never);
		expect(state.guidedGoalInterview).toBe(false);
	});

	test("a refused relay leaves the continue shortcuts alone", async () => {
		openSocket();
		dispatchInput("/guided-goal rough idea", undefined, "enter");
		const call = postedCalls("guidedGoal")[0]!;
		dispatch({
			type: "call_result",
			id: call.id,
			ok: false,
			error: "Exit plan mode first",
		} as ServerFrame);
		await flush();
		// A refused start must not leave the interview flag stuck on.
		expect(state.guidedGoalInterview).toBe(false);
	});
});
