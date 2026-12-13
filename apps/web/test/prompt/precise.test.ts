/**
 * `/precise` (SDK 19.6.0): the web's local handler drives the session's
 * setPreciseModeState instead of forwarding terminal-only text, and a prompt
 * rides along only after the mode switch is acknowledged.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ClientCommand } from "#lib/wire/protocol";
import { dispatchInput } from "../../prompt/commands";
import { preciseDispatch } from "../../prompt/precise";
import { connect, setState, state } from "../../state";
import {
	callResult,
	dispatch,
	FakeWebSocket,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
} from "../web.testkit";

beforeEach(() => {
	installTransportStubs();
	setState({
		items: [],
		streaming: false,
		preciseModeEnabled: false,
		error: null,
		modal: null,
	});
	connect();
	FakeWebSocket.instances.at(-1)!.onopen?.();
	posted.length = 0;
});

afterEach(restoreBrowserGlobals);

type CallCommand = Extract<ClientCommand, { type: "call" }>;

function preciseCalls(): CallCommand[] {
	return posted.filter(
		(c): c is CallCommand => c.type === "call" && c.method === "setPreciseModeState",
	);
}

async function flushMicrotasks(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
}

describe("preciseDispatch", () => {
	test("a bare /precise toggles against the current state", () => {
		setState("preciseModeEnabled", false);
		expect(preciseDispatch().args[0]).toEqual({ enabled: true });
		setState("preciseModeEnabled", true);
		expect(preciseDispatch().args[0]).toEqual({ enabled: false });
	});

	test("a prompt always enters precise mode, even when it is already on", () => {
		setState("preciseModeEnabled", false);
		expect(preciseDispatch("inspect the cut corners").args[0].enabled).toBe(true);
		setState("preciseModeEnabled", true);
		expect(preciseDispatch("inspect the cut corners").args[0].enabled).toBe(true);
		expect(preciseDispatch("   ").args[0].enabled).toBe(false);
	});
});

describe("/precise as a local command", () => {
	test("dispatches the toggled mode and never forwards the text", () => {
		dispatchInput("/precise", undefined, "enter");
		expect(preciseCalls()).toMatchObject([{ args: [{ enabled: true }] }]);
		expect(posted.some((c) => c.type === "call" && c.method === "prompt")).toBe(false);
	});

	test("a prompt enters precise mode and sends the prompt after the answer", async () => {
		dispatchInput("/precise inspect the cut corners", undefined, "enter");
		const [toggle] = preciseCalls();
		expect(toggle).toMatchObject({ args: [{ enabled: true }] });
		expect(posted.some((c) => c.type === "call" && c.method === "prompt")).toBe(false);
		dispatch(callResult(toggle.id, undefined));
		await flushMicrotasks();
		expect(posted).toContainEqual(
			expect.objectContaining({
				type: "call",
				method: "prompt",
				args: ["inspect the cut corners"],
			}),
		);
	});

	test("a refused mode switch reports the session's exclusion reason and drops the prompt", async () => {
		dispatchInput("/precise inspect it", undefined, "enter");
		const [toggle] = preciseCalls();
		dispatch(callResult(toggle.id, undefined, false, "Exit plan mode first"));
		await flushMicrotasks();
		expect(state.error).toContain("Exit plan mode first");
		expect(posted.some((c) => c.type === "call" && c.method === "prompt")).toBe(false);
	});
});
