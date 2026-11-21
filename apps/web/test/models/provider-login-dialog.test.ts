/**
 * The login dialog's answer to a provider prompt: a menu or value prompt is a visible text
 * field under the provider's whole multi-line message, a secret prompt a masked password
 * field, a prompt that accepts a blank answer submits empty, and an account-risk warning is
 * answered with Accept / Decline instead of a field. Rendered through solid's SSR runtime;
 * the JSX shim drops the Modal shell and records the controls' props so their handlers run
 * without a DOM, and the answers are read from the commands the page sends.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { ProviderLoginDialog } from "../../components/models/ProviderLoginDialog";
import { Modal } from "../../components/ui/Modal";
import { connect, setState, state, type LoginPrompt } from "../../state";
import {
	dispatch,
	FakeWebSocket,
	installJsxShim,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
	restoreJsxShim,
} from "../web.testkit";

// The classic JSX transform builds a `fallback` eagerly, so a recorded control is not
// necessarily a rendered one: the HTML says what rendered, the props drive the handlers.
let buttons: Record<string, unknown>[] = [];
let inputs: Record<string, unknown>[] = [];

beforeEach(() => {
	installTransportStubs();
	restoreJsxShim();
	buttons = [];
	inputs = [];
	installJsxShim({
		onElement(type, props) {
			if (type === Modal) return { value: props.children };
			if (type === "button") buttons.push(props);
			if (type === "input" && props["aria-labelledby"] !== undefined) inputs.push(props);
			return undefined;
		},
	});
	connect();
	FakeWebSocket.instances.at(-1)!.onopen?.();
	posted.length = 0;
});

afterEach(() => {
	setState("loginCodeRequest", null);
	restoreBrowserGlobals();
});

afterAll(restoreJsxShim);

function render(prompt: LoginPrompt): string {
	setState("loginCodeRequest", prompt);
	return renderToString(() => createComponent(ProviderLoginDialog, { onClose: () => {} }));
}

function click(label: string): void {
	const button = buttons.find((props) => props.children === label);
	if (!button) throw new Error(`no ${label} button`);
	(button.onClick as () => void)();
}

function type(value: string): void {
	const input = inputs.at(-1);
	if (!input) throw new Error("no prompt field");
	(input.onInput as (e: { currentTarget: { value: string } }) => void)({
		currentTarget: { value },
	});
}

const sentCodes = () =>
	posted.flatMap((cmd) =>
		cmd.type === "login_code" ? [{ requestId: cmd.requestId, code: cmd.code }] : [],
	);

const MENU = "Select Kiro login method\n1. Identity Center\n2. Builder ID\n3. API key (ksk_…)";
const RISK =
	'⚠ Antigravity CLI: use at your own risk\n\nSigning in from third-party tools may suspend the account.\n\nType "yes" to accept the risk and continue';

describe("login prompt field", () => {
	test("a menu prompt is a visible text field labelled by the whole multi-line message", () => {
		const html = render({ requestId: "lr1", title: MENU, placeholder: "1" });
		expect(html).toContain(MENU);
		const labelId = /<span class="picker-label\s*" id="([^"]+)"/.exec(html)?.[1];
		expect(labelId).toBeDefined();
		expect(html).toContain(`aria-labelledby="${labelId}"`);
		expect(html).toContain('type="text"');
		expect(html).not.toContain('type="password"');
		expect(html).toMatch(/<button[^>]*disabled[^>]*>Submit<\/button>/);
		type("3");
		click("Submit");
		expect(sentCodes()).toEqual([{ requestId: "lr1", code: "3" }]);
		expect(state.loginCodeRequest).toBeNull();
	});

	test("a secret prompt is a masked password field the browser will not autofill", () => {
		const html = render({
			requestId: "lr2",
			title: "Paste your Kiro API key",
			placeholder: "ksk_...",
			secret: true,
		});
		expect(html).toContain('type="password"');
		expect(html).toContain('autocomplete="new-password"');
		expect(html).not.toContain('type="text"');
		type("ksk_offline");
		click("Submit");
		expect(sentCodes()).toEqual([{ requestId: "lr2", code: "ksk_offline" }]);
	});

	test("a key typed into a masked prompt is not the answer of the next prompt once its login ended", () => {
		const KEY = "ksk_typed_never_submitted";
		render({ requestId: "lr10", title: "Paste your Kiro API key", secret: true });
		type(KEY);
		// The login ends before Submit (a timeout, a dropped socket) and the next one opens
		// with a plain prompt: Kiro's method menu, answered with Enter.
		setState("loginCodeRequest", null);
		dispatch({ type: "login_code_request", requestId: "lr11", title: MENU, placeholder: "1" });
		const field = inputs.at(-1)!;
		(field.onKeyDown as (e: { key: string; isComposing: boolean; keyCode: number }) => void)({
			key: "Enter",
			isComposing: false,
			keyCode: 13,
		});
		click("Submit");
		// The menu's field holds nothing, so nothing is sent and the key never leaves the page.
		expect(sentCodes()).toEqual([]);
		expect(JSON.stringify(posted)).not.toContain(KEY);
	});

	test("a blank answer is sent only when the prompt accepts one", () => {
		render({ requestId: "lr3", title: "Code" });
		click("Submit");
		expect(sentCodes()).toEqual([]);
		buttons = [];
		inputs = [];
		const html = render({
			requestId: "lr4",
			title: "GitHub Enterprise URL/domain (blank for github.com)",
			allowEmpty: true,
		});
		expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Submit<\/button>/);
		click("Submit");
		expect(sentCodes()).toEqual([{ requestId: "lr4", code: "" }]);
	});

	test("an account-risk warning offers Accept / Decline instead of a field", () => {
		const html = render({
			requestId: "lr5",
			title: RISK,
			placeholder: "yes",
			riskAcknowledgement: true,
		});
		expect(html).toContain("Signing in from third-party tools may suspend the account.");
		// No typing instruction without a field to type in.
		expect(html).not.toContain('Type "yes"');
		expect(html).not.toContain('type="text"');
		expect(html).not.toContain('type="password"');
		expect(html).toContain("Accept the risk</button>");
		expect(html).toContain("Decline</button>");
		// The SDK continues only on "yes".
		click("Accept the risk");
		expect(sentCodes()).toEqual([{ requestId: "lr5", code: "yes" }]);
	});

	test("declining the account-risk warning answers anything but yes, which cancels the login", () => {
		render({ requestId: "lr6", title: RISK, placeholder: "yes", riskAcknowledgement: true });
		click("Decline");
		const [answer] = sentCodes();
		expect(answer?.requestId).toBe("lr6");
		expect(answer?.code.trim().toLowerCase()).not.toBe("yes");
	});
});

describe("login prompt frames", () => {
	test("a prompt that replaces an unanswered one keeps none of its flags", () => {
		dispatch({
			type: "login_code_request",
			requestId: "lr7",
			title: RISK,
			placeholder: "yes",
			riskAcknowledgement: true,
		});
		dispatch({ type: "login_code_request", requestId: "lr8", title: "API key", secret: true });
		dispatch({ type: "login_code_request", requestId: "lr9", title: "Code" });
		expect(state.loginCodeRequest).toEqual({ requestId: "lr9", title: "Code" });
	});
});
