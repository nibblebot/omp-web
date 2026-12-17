/**
 * AssistantCard's thinking header: a finished thinking block shows the time the
 * SDK measured for it (`ThinkingContent.duration`, live and from history); a
 * block without one keeps the plain label. Rendered through solid's SSR
 * runtime, so no DOM is needed.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { AssistantCard } from "../../components/chat/transcript/cards/AssistantCard";
import { Markdown } from "../../components/ui/Markdown";
import type { Block, ChatItem } from "../../state";
import { installJsxShim, restoreJsxShim } from "../web.testkit";

function renderThinking(block: Block): string {
	const assistant: Extract<ChatItem, { kind: "assistant" }> = {
		kind: "assistant",
		id: 1,
		blocks: [block],
	};
	return renderToString(() => createComponent(AssistantCard, { assistant, thinking: true }));
}

// Bun has no DOMPurify: a body that mounts under SSR draws as the raw source.
beforeEach(() =>
	installJsxShim({
		onElement: (type, props) =>
			type === Markdown ? { value: `<div class="md">${String(props.src)}</div>` } : undefined,
	}),
);

afterAll(() => restoreJsxShim());

describe("AssistantCard thinking header", () => {
	test("shows the SDK-measured thinking time", () => {
		const html = renderThinking({ kind: "thinking", text: "Plan the change.", duration: 8400 });
		expect(html).toContain(">thinking · 8s</summary>");
	});

	test("a block the user opened while it streamed settles open, a closed one stays closed", () => {
		expect(renderThinking({ kind: "thinking", text: "Plan.", open: true })).toMatch(
			/<details[^>]*\sopen[\s>]/,
		);
		expect(renderThinking({ kind: "thinking", text: "Plan." })).not.toMatch(/<details[^>]*open/);
		expect(renderThinking({ kind: "thinking", text: "Plan.", open: false })).not.toMatch(
			/<details[^>]*open/,
		);
	});

	test("keeps the plain header when the block carries no measured time", () => {
		const html = renderThinking({ kind: "thinking", text: "Plan the change." });
		expect(html).toContain(">thinking</summary>");
		expect(html).not.toContain("thinking ·");
	});
});
