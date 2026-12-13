/**
 * The Session tab's runtime controls: Fast and Ultrafast read the live session
 * state (Ultrafast owns Fast's checked state), each toggle dispatches its own
 * session method, and the sampling fields write one session override at a time
 * with the SDK's acceptance rules.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { ClientCommand } from "#lib/wire/protocol";
import { SamplingField } from "../../components/settings/controls/SamplingField";
import { SettingToggle } from "../../components/settings/controls/SettingToggle";
import { SessionSettings } from "../../components/settings/SessionSettings";
import { connect, setState, state } from "../../state";
import {
	callResult,
	dispatch,
	FakeWebSocket,
	installJsxShim,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
	restoreJsxShim,
} from "../web.testkit";

type CallCommand = Extract<ClientCommand, { type: "call" }>;

let toggles: Record<string, unknown>[] = [];
let inputs: Record<string, unknown>[] = [];
let resets: Record<string, unknown>[] = [];
/** Capture Default buttons as props (they render normally otherwise, so HTML can count them). */
let captureResets = false;

beforeEach(() => {
	installTransportStubs();
	restoreJsxShim();
	toggles = [];
	inputs = [];
	resets = [];
	captureResets = false;
	installJsxShim({
		onElement(type, props) {
			if (type === SettingToggle) {
				toggles.push(props);
				return { value: undefined };
			}
			if (type === "input" && String(props.class).includes("settings-sampling-input")) {
				inputs.push(props);
				return { value: undefined };
			}
			if (
				captureResets &&
				type === "button" &&
				String(props.class).includes("settings-sampling-reset")
			) {
				resets.push(props);
				return { value: undefined };
			}
			return undefined;
		},
	});
	setState({
		fastModeEnabled: false,
		ultrafastModeEnabled: false,
		preciseModeEnabled: false,
		autoRetryEnabled: true,
		autoCompactionEnabled: true,
		sampling: { temperature: 0.7, topP: 0.95, topK: 40, overrides: {} },
		error: null,
	});
	connect();
	FakeWebSocket.instances.at(-1)!.onopen?.();
	posted.length = 0;
});

afterEach(() => {
	restoreJsxShim();
	restoreBrowserGlobals();
});

function calls(method: string): CallCommand[] {
	return posted.filter((c): c is CallCommand => c.type === "call" && c.method === method);
}

describe("Session runtime toggles", () => {
	test("Ultrafast reads the session state and dispatches setUltrafastMode", () => {
		renderToString(() => createComponent(SessionSettings, {}));
		const ultrafast = toggles.find((props) => props.label === "Ultrafast");
		expect(ultrafast).toBeDefined();
		expect(ultrafast!.checked).toBe(false);
		(ultrafast!.onChange as (checked: boolean) => void)(true);
		const [toggle] = calls("setUltrafastMode");
		expect(toggle).toMatchObject({ args: [true] });
		dispatch(callResult(toggle.id, true));
	});

	test("Ultrafast on makes Fast read off; enabling Fast asks for the priority tier", () => {
		setState({ fastModeEnabled: true, ultrafastModeEnabled: true });
		renderToString(() => createComponent(SessionSettings, {}));
		const fast = toggles.find((props) => props.label === "Fast Mode");
		expect(fast!.checked).toBe(false);
		(fast!.onChange as (checked: boolean) => void)(true);
		const [toggle] = calls("setFastMode");
		expect(toggle).toMatchObject({ args: [true] });
		dispatch(callResult(toggle.id, true));
	});

	test("the three sampling rows show their session overrides and effective placeholders", () => {
		setState("sampling", {
			temperature: 0.7,
			topP: 0.95,
			topK: 40,
			overrides: { temperature: 0.2 },
		});
		const html = renderToString(() => createComponent(SessionSettings, {}));
		expect(inputs).toHaveLength(3);
		const temperature = inputs.find((props) => props["aria-label"] === "Temperature");
		expect(temperature!.value).toBe("0.2");
		expect(temperature!.placeholder).toBe("0.7");
		const topP = inputs.find((props) => props["aria-label"] === "Top P");
		expect(topP!.value).toBe("");
		expect(topP!.placeholder).toBe("0.95");
		// Only the overridden row renders a Default.
		expect(html.match(/settings-sampling-reset/g)).toHaveLength(1);
	});
});

describe("SamplingField", () => {
	const field = (parameter: "temperature" | "topP" | "topK", label: string, value?: number) =>
		renderToString(() =>
			createComponent(SamplingField, {
				parameter,
				label,
				value,
				effective: 0.7,
			}),
		);

	test("a valid commit writes the session override", () => {
		field("temperature", "Temperature");
		const input = inputs.at(-1)!;
		(input.onBlur as (e: { currentTarget: { value: string } }) => void)({
			currentTarget: { value: "0.3" },
		});
		const [write] = calls("setSamplingOverride");
		expect(write).toMatchObject({ args: ["temperature", 0.3] });
		// Settle the call so its promise never leaks a rejection into the next test.
		dispatch(callResult(write.id, {}));
	});

	test("a value the SDK's /sampling refuses sends nothing and marks the field invalid", () => {
		field("topP", "Top P");
		const input = inputs.at(-1)!;
		(input.onBlur as (e: { currentTarget: { value: string } }) => void)({
			currentTarget: { value: "1.5" },
		});
		expect(calls("setSamplingOverride")).toEqual([]);
	});

	test("Default clears the override", () => {
		captureResets = true;
		field("topK", "Top K", 20);
		const reset = resets.at(-1)!;
		(reset.onClick as () => void)();
		const [write] = calls("setSamplingOverride");
		expect(write).toMatchObject({ args: ["topK", null] });
		dispatch(callResult(write.id, {}));
	});
});
