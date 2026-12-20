/**
 * `steeringTarget: aside` in the composer: while the agent works, a plain message goes to the
 * session's aside (`steerAside`) and steers as usual only when no side turn took it; a command,
 * an idle agent or the `steer` setting never reach the aside; a stopped agent's hand-back returns
 * the messages this tab sent to its composer.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { dispatchInput } from "../../prompt/commands";
import { setState } from "../../state";
import { applyAsideHandBack } from "../../store/aside";
import { promptInsert, setPromptInsert } from "../../store/chat";
import * as transport from "../../store/transport";

let calls: Array<{ method: string; args: unknown[] }> = [];
let aside: unknown = { taken: false };
let restore: () => void = () => {};

beforeEach(() => {
	calls = [];
	aside = { taken: false };
	const spy = spyOn(transport, "call").mockImplementation((method, args = []) => {
		calls.push({ method, args });
		return Promise.resolve(method === "steerAside" ? aside : undefined);
	});
	restore = () => spy.mockRestore();
	setState({ streaming: true, settingValues: { steeringTarget: "aside" } });
	setPromptInsert(null);
});

afterEach(() => {
	restore();
	setState({ streaming: false, settingValues: {} });
});

const methods = () => calls.map((call) => call.method);

describe("dispatching a message while the agent works", () => {
	test("goes to the aside, and does not also steer when a side turn took it", async () => {
		aside = { taken: true, id: "m1" };
		dispatchInput("also add tests", undefined, "enter");
		await Promise.resolve();
		await Promise.resolve();
		expect(calls).toEqual([{ method: "steerAside", args: ["also add tests", undefined] }]);
	});

	test("steers as usual when no side turn took it", async () => {
		dispatchInput("also add tests", undefined, "enter");
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
		expect(calls).toEqual([
			{ method: "steerAside", args: ["also add tests", undefined] },
			{ method: "steer", args: ["also add tests", undefined] },
		]);
	});

	test("the steer setting, an idle agent and a command never reach the aside", () => {
		setState("settingValues", { steeringTarget: "steer" });
		dispatchInput("also add tests", undefined, "enter");
		expect(methods()).toEqual(["steer"]);

		calls = [];
		setState("settingValues", { steeringTarget: "aside" });
		setState("streaming", false);
		dispatchInput("also add tests", undefined, "enter");
		expect(methods()).toEqual(["prompt"]);

		calls = [];
		setState("streaming", true);
		dispatchInput("also add tests", undefined, "followup");
		expect(methods()).toEqual(["followUp"]);

		calls = [];
		dispatchInput("-> steer this", undefined, "enter");
		expect(methods()).toEqual(["steer"]);
	});
});

describe("a hand-back", () => {
	test("returns the messages this tab sent, ahead of what was typed since, and ignores others", async () => {
		aside = { taken: true, id: "mine" };
		dispatchInput("first", undefined, "enter");
		await Promise.resolve();
		await Promise.resolve();
		applyAsideHandBack([
			{ id: "someone-else", text: "not mine" },
			{ id: "mine", text: "first" },
		]);
		expect(promptInsert()).toMatchObject({ text: "first", replace: true });
		// Handled once: a replayed frame restores nothing more.
		setPromptInsert(null);
		applyAsideHandBack([{ id: "mine", text: "first" }]);
		expect(promptInsert()).toBeNull();
	});
});
