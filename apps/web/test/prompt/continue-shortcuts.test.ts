import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ClientCommand, ImageArg } from "#lib/wire/protocol";
import { dispatchInput, isContinueShortcut } from "../../prompt/commands";
import { connect, setState } from "../../state";
import {
	FakeWebSocket,
	attached,
	flushMicrotasks,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
} from "../web.testkit";

afterEach(() => {
	(setState as unknown as (key: string, value: unknown) => void)("guidedGoalInterview", false);
	restoreBrowserGlobals();
});

/** Dial, open and attach the fake socket the way the mux does. */
function connectTransport(): void {
	installTransportStubs();
	connect();
	FakeWebSocket.instances.at(-1)!.onopen?.();
	FakeWebSocket.deliver(`{"frame":${JSON.stringify(attached("session-a"))}}`);
	posted.length = 0;
}

/** Prompt-family calls only: the attach's background reads (getJobTree) ride the same socket. */
function calls(): Array<Extract<ClientCommand, { type: "call" }>> {
	const submit = new Set(["prompt", "steer", "followUp", "resumeAgent"]);
	return posted.filter(
		(cmd): cmd is Extract<ClientCommand, { type: "call" }> =>
			cmd.type === "call" && submit.has(cmd.method),
	);
}

const IMAGE: ImageArg = { type: "image", data: "aGk=", mimeType: "image/png" };

beforeEach(() => {
	setState({
		items: [],
		streaming: false,
		uiRequest: null,
		settingValues: {},
	});
	// The guided-goal capability adds this field to the store; write it through the permissive setter.
	(setState as unknown as (key: string, value: unknown) => void)("guidedGoalInterview", false);
});

describe("isContinueShortcut", () => {
	test("an unset setting reads as the SDK default: exactly . or c", () => {
		setState("settingValues", {});
		expect(isContinueShortcut(".", false)).toBe(true);
		expect(isContinueShortcut("c", false)).toBe(true);
		expect(isContinueShortcut("C", false)).toBe(false);
		expect(isContinueShortcut("..", false)).toBe(false);
		expect(isContinueShortcut("continue", false)).toBe(false);
		expect(isContinueShortcut("", false)).toBe(false);
	});

	test("the configured list replaces the default, including an empty list", () => {
		setState("settingValues", { "input.continueShortcuts": ["."] });
		expect(isContinueShortcut(".", false)).toBe(true);
		expect(isContinueShortcut("c", false)).toBe(false);

		setState("settingValues", { "input.continueShortcuts": [] });
		expect(isContinueShortcut(".", false)).toBe(false);
		expect(isContinueShortcut("c", false)).toBe(false);
	});

	test("a malformed value falls back to the default rather than disabling continue", () => {
		setState("settingValues", { "input.continueShortcuts": "c" });
		expect(isContinueShortcut(".", false)).toBe(true);
		expect(isContinueShortcut("c", false)).toBe(true);
	});

	test("a letter or digit is a reply while a dialog waits, punctuation still continues", () => {
		expect(isContinueShortcut("c", true)).toBe(false);
		expect(isContinueShortcut(".", true)).toBe(true);
	});
});

describe("the composer continue shortcut", () => {
	test("a lone . resumes through the session instead of prompting or steering", async () => {
		connectTransport();
		dispatchInput("  .  ", undefined, "enter");
		await flushMicrotasks();
		expect(calls().map((cmd) => [cmd.method, cmd.args])).toEqual([["resumeAgent", ["."]]]);
	});

	test("a lone c resumes even while a turn streams (never steers it)", async () => {
		connectTransport();
		setState("streaming", true);
		dispatchInput("c", undefined, "enter");
		await flushMicrotasks();
		expect(calls().map((cmd) => cmd.method)).toEqual(["resumeAgent"]);
	});

	test("the follow-up key is the same shortcut", async () => {
		connectTransport();
		dispatchInput(".", undefined, "followup");
		await flushMicrotasks();
		expect(calls().map((cmd) => cmd.method)).toEqual(["resumeAgent"]);
	});

	test("an empty configured list sends . and c as ordinary messages", async () => {
		connectTransport();
		setState("settingValues", { "input.continueShortcuts": [] });
		dispatchInput(".", undefined, "enter");
		await flushMicrotasks();
		expect(calls().map((cmd) => [cmd.method, cmd.args])).toEqual([["prompt", [".", null]]]);
	});

	test("an unselected letter still sends as a message", async () => {
		connectTransport();
		setState("settingValues", { "input.continueShortcuts": ["."] });
		dispatchInput("c", undefined, "enter");
		await flushMicrotasks();
		expect(calls().map((cmd) => cmd.method)).toEqual(["prompt"]);
	});

	test("an attached image keeps . a normal message", async () => {
		connectTransport();
		dispatchInput(".", [IMAGE], "enter");
		await flushMicrotasks();
		expect(calls().map((cmd) => [cmd.method, cmd.args])).toEqual([["prompt", [".", [IMAGE]]]]);
	});

	test("while the ask form waits, . stays the message that skips it", async () => {
		connectTransport();
		setState("uiRequest", { id: "form-1", method: "formDialog", params: {} });
		dispatchInput(".", undefined, "enter");
		await flushMicrotasks();
		expect(calls().map((cmd) => cmd.method)).toEqual(["prompt"]);
	});

	test("during a guided-goal interview c is a reply and . still continues", async () => {
		connectTransport();
		(setState as unknown as (key: string, value: unknown) => void)("guidedGoalInterview", true);
		dispatchInput("c", undefined, "enter");
		await flushMicrotasks();
		expect(calls().map((cmd) => cmd.method)).toEqual(["prompt"]);

		posted.length = 0;
		dispatchInput(".", undefined, "enter");
		await flushMicrotasks();
		expect(calls().map((cmd) => cmd.method)).toEqual(["resumeAgent"]);
	});
});
