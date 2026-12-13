/**
 * The session bar's precise badge: precise mode is a core web capability, so
 * the badge is always the exit control and dispatches setPreciseModeState.
 * Rendered through solid's SSR runtime; the JSX shim records the badge's props
 * so its click handler can be invoked without a DOM.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { StatusSegment } from "../../components/chat/status/StatusSegment";
import { SessionConfigBar } from "../../components/chat/status/SessionConfigBar";
import { connect, setState, state } from "../../state";
import {
	FakeWebSocket,
	installJsxShim,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
	restoreJsxShim,
} from "../web.testkit";

let badgeProps: Record<string, unknown>[] = [];

beforeEach(() => {
	installTransportStubs();
	restoreJsxShim();
	badgeProps = [];
	installJsxShim({
		onElement(type, props) {
			if (type === StatusSegment && String(props.class).includes("precise-badge"))
				badgeProps.push(props);
			return undefined;
		},
	});
});

afterEach(() => {
	restoreJsxShim();
	restoreBrowserGlobals();
});

const render = () => renderToString(() => createComponent(SessionConfigBar, {}));

describe("precise badge", () => {
	test("is absent while precise mode is off", () => {
		setState("preciseModeEnabled", false);
		expect(render()).not.toContain("precise-badge");
	});

	test("is a button that turns precise mode off", () => {
		setState("preciseModeEnabled", true);
		connect();
		FakeWebSocket.instances.at(-1)!.onopen?.();
		posted.length = 0;
		expect(render()).toMatch(/<button[^>]*precise-badge/);
		(badgeProps.find((props) => props.onClick !== undefined)!.onClick as () => void)();
		expect(posted).toContainEqual(
			expect.objectContaining({
				type: "call",
				method: "setPreciseModeState",
				args: [{ enabled: false }],
			}),
		);
		expect(state.preciseModeEnabled).toBe(true);
	});
});
