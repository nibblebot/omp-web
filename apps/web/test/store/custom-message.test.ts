/**
 * Displayable custom messages without a card of their own (an extension's
 * `pi.sendMessage({ display: true })`, the session's own notices): one generic
 * card each, from the reload (history) path and live (`message_end`), marked
 * when the message is kept out of the model's context (`excludeFromContext`,
 * SDK 19.0.0). Hidden messages, and displayable types the web draws on their own
 * card, shows elsewhere or keeps out on purpose, draw no generic card.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { ServerFrame } from "#lib/wire/protocol";
import { CustomMessageCard } from "../../components/chat/transcript/cards/CustomMessageCard";
import { Markdown } from "../../components/ui/Markdown";
import { connect, setState, state } from "../../state";
import type { CustomMessageItem } from "../../store/slices/custom-message";
import {
	FakeWebSocket,
	assistantMsg,
	attached,
	dispatch,
	installJsxShim,
	installTransportStubs,
	itemCounts,
	restoreBrowserGlobals,
	restoreJsxShim,
	userMsg,
} from "../web.testkit";

function custom(
	customType: string,
	content: unknown,
	extra: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		role: "custom",
		customType,
		content,
		display: true,
		attribution: "agent",
		timestamp: 1_000,
		...extra,
	};
}

const ev = (event: unknown): ServerFrame => ({ type: "event", event }) as ServerFrame;
const history = (messages: unknown[]): ServerFrame =>
	({ type: "history", messages }) as ServerFrame;

const customItems = (): CustomMessageItem[] =>
	state.items.filter((it): it is CustomMessageItem => it.kind === "customMessage");

describe("transcript items", () => {
	beforeEach(() => {
		installTransportStubs();
		setState("items", []);
		connect();
		FakeWebSocket.instances.at(-1)!.onopen?.();
		dispatch(attached("session-a"));
	});

	afterEach(() => {
		setState("items", []);
		restoreBrowserGlobals();
	});

	test("history: an extension's displayable message is a card in transcript order, labeled with its type", () => {
		dispatch(
			history([
				userMsg("deploy"),
				custom("deploy-status", "**Staging** is green."),
				assistantMsg("shipping"),
			]),
		);
		expect(state.items.map((it) => it.kind)).toEqual(["user", "customMessage", "assistant"]);
		expect(customItems()[0]).toMatchObject({
			customType: "deploy-status",
			text: "**Staging** is green.",
			excludedFromContext: false,
		});
	});

	test("history: text parts join and images drop; a legacy hook message renders too", () => {
		dispatch(
			history([
				custom("chart", [
					{ type: "text", text: "Line one" },
					{ type: "image", data: "aGk=", mimeType: "image/png" },
					{ type: "text", text: "Line two" },
				]),
				{ ...custom("hook-note", "from a hook"), role: "hookMessage" },
			]),
		);
		expect(customItems().map((it) => [it.customType, it.text])).toEqual([
			["chart", "Line one\nLine two"],
			["hook-note", "from a hook"],
		]);
	});

	test("history: a message kept out of the model's context is marked", () => {
		dispatch(history([custom("timing", "Turn took 4s", { excludeFromContext: true })]));
		expect(customItems()[0]?.excludedFromContext).toBe(true);
	});

	test("history: a /btw steering prompt is a custom card, never the user's own message", () => {
		dispatch(
			history([
				userMsg("refactor"),
				custom("btw-inject", "Fix the build first.", { attribution: "user" }),
			]),
		);
		expect(state.items.map((it) => it.kind)).toEqual(["user", "customMessage"]);
		expect(customItems()[0]).toMatchObject({
			customType: "btw-inject",
			text: "Fix the build first.",
		});
	});

	test("history: hidden messages and messages without a type draw nothing", () => {
		dispatch(
			history([
				userMsg("go"),
				custom("ttsr-injection", "rule text", { display: false }),
				custom("deploy-status", "no display flag", { display: undefined }),
				custom("", "untyped"),
			]),
		);
		expect(itemCounts()).toEqual({ user: 1 });
	});

	test("history: displayable types the web shows elsewhere or keeps out draw no card", () => {
		const hidden = [
			"async-result",
			"launch-completion",
			"irc:relay",
			"irc:autoreply",
			"irc:workpool",
			"skill-prompt",
			"background-tan-dispatch",
			"live-delegation",
			"collab-entry-too-large",
			"lsp-late-diagnostic",
			"handoff",
		];
		dispatch(history([userMsg("go"), ...hidden.map((type) => custom(type, `${type} body`))]));
		expect(itemCounts()).toEqual({ user: 1 });
	});

	test("history: types with their own card draw only that card", () => {
		dispatch(
			history([
				custom("advisor", "notes", { details: { notes: [{ note: "check the lockfile" }] } }),
				custom("collab-prompt", "guest question", { details: { from: "ana" } }),
				custom("irc:incoming", "<irc/>", { details: { id: "m1", from: "Peer", message: "hi" } }),
				custom("async-notify", "<system-notice/>", {
					details: {
						reports: [
							{
								id: "bg_1",
								type: "bash",
								pattern: "x",
								lines: ["x"],
								omitted: 0,
								running: true,
								stopped: false,
							},
						],
					},
				}),
			]),
		);
		expect(state.items.map((it) => it.kind)).toEqual([
			"advisor",
			"guestPrompt",
			"agentMessage",
			"jobNotify",
		]);
	});

	test("live: the message_end draws one card, its message_start none", () => {
		dispatch(history([]));
		const record = custom("timing", "Turn took 4s", { excludeFromContext: true });
		dispatch(ev({ type: "message_start", message: record }));
		expect(state.items).toEqual([]);
		dispatch(ev({ type: "message_end", message: record }));
		expect(itemCounts()).toEqual({ customMessage: 1 });
		expect(customItems()[0]).toMatchObject({ customType: "timing", excludedFromContext: true });
	});

	test("live: a hidden or denylisted message draws nothing", () => {
		dispatch(history([]));
		for (const record of [
			custom("deploy-status", "quiet", { display: false }),
			custom("skill-prompt", "# Skill body"),
		]) {
			dispatch(ev({ type: "message_start", message: record }));
			dispatch(ev({ type: "message_end", message: record }));
		}
		expect(state.items).toEqual([]);
	});
});

describe("CustomMessageCard", () => {
	// The Markdown body (sanitized through DOMPurify, which needs a DOM) is stood in for by its source.
	beforeEach(() =>
		installJsxShim({
			onElement: (type, props) =>
				type === Markdown ? { value: `<div class="md">MD[${String(props.src)}]</div>` } : undefined,
		}),
	);
	afterAll(restoreJsxShim);

	const item = (over: Partial<CustomMessageItem> = {}): CustomMessageItem => ({
		kind: "customMessage",
		id: 1,
		customType: "deploy-status",
		text: "**Staging** is green.",
		excludedFromContext: false,
		...over,
	});
	const render = (it: CustomMessageItem) =>
		renderToString(() => createComponent(CustomMessageCard, { item: it }));

	test("labels the card with the message type and renders the text as Markdown, undimmed", () => {
		const html = render(item());
		expect(html).toContain("deploy-status");
		expect(html).toContain("MD[**Staging** is green.]");
		expect(html).not.toContain("dimmed");
		expect(html).not.toContain("not sent to the model");
	});

	test("a /btw steering prompt is labelled btw → main, never its raw type", () => {
		const html = render(item({ customType: "btw-inject", text: "Fix the build first." }));
		expect(html).toContain("btw → main");
		expect(html).not.toContain("btw-inject");
		expect(html).toContain("MD[Fix the build first.]");
		expect(render(item())).not.toContain("btw → main");
	});

	test("a message kept out of the model's context is dimmed and says so", () => {
		const html = render(item({ excludedFromContext: true }));
		expect(html).toContain("dimmed");
		expect(html).toContain("not sent to the model");
	});

	test("a message with no text draws its label alone", () => {
		const html = render(item({ text: "  \n" }));
		expect(html).toContain("deploy-status");
		expect(html).not.toContain("MD[");
	});

	test("a long message folds: its Markdown stays out until the card is opened", () => {
		const text = Array.from({ length: 30 }, (_, i) => `- check ${i + 1}`).join("\n");
		const html = render(item({ text }));
		expect(html).toContain("<details");
		expect(html).toContain("30 lines");
		expect(html).not.toContain("MD[");
		expect(render(item())).not.toContain("<details");
	});

	test("a folded single long line counts as one line", () => {
		const html = render(item({ text: "x".repeat(2500) }));
		expect(html).toContain("<details");
		expect(html).toContain("1 line<");
	});
});
