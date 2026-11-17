import { createEffect, createMemo, type Component } from "solid-js";
import { renderMarkdown } from "../../text/markdown";
import { copyText } from "../../text/clipboard";
import { COPY_FEEDBACK_MS } from "./CopyButton";

/**
 * Adds a top-right copy button to every fenced code block. Runs after
 * innerHTML is (re)set, so DOMPurify sanitization is untouched and streaming
 * re-renders just get re-decorated.
 */
function decorateCodeBlocks(root: HTMLElement): void {
	for (const pre of root.querySelectorAll("pre")) {
		if (pre.querySelector(":scope > .code-copy-btn")) continue;
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "code-copy-btn";
		btn.textContent = "copy";
		btn.addEventListener("click", () => {
			const text = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
			void copyText(text).then((ok) => {
				btn.textContent = ok ? "copied" : "failed";
				setTimeout(() => {
					btn.textContent = "copy";
				}, COPY_FEEDBACK_MS);
			});
		});
		// First child: a floated, sticky button then sits at the block's top-right and stays
		// there while a long line scrolls sideways (chat.css `.code-copy-btn`).
		pre.prepend(btn);
	}
}

// The embed drawing code loads on the first embed a transcript shows, so it stays out of the entry chunk.
let embedsModule: Promise<typeof import("../../chat/embeds")> | undefined;
function drawEmbeds(root: HTMLElement): void {
	embedsModule ??= import("../../chat/embeds");
	void embedsModule.then((module) => {
		if (root.isConnected) module.decorateEmbeds(root);
	});
}

// Parses only when `src` changes, and `renderMarkdown` caches by source, so a
// remounted block with the same text does not parse again. `class` adds to `md`.
// `embeds` draws an `<img>`/`<iframe>` alone on a line as an embed (assistant text only).
export const Markdown: Component<{ src: string; class?: string; embeds?: boolean }> = (props) => {
	const html = createMemo(() =>
		renderMarkdown(props.src, props.embeds ? { embeds: "render" } : undefined),
	);
	let el!: HTMLDivElement;
	// Set innerHTML inside the same effect as decoration: ordering is
	// guaranteed, unlike a separate JSX binding + effect pair.
	createEffect(() => {
		// eslint-disable-next-line solid/no-innerhtml -- sanitized by DOMPurify in renderMarkdown
		el.innerHTML = html();
		decorateCodeBlocks(el);
		if (props.embeds && el.querySelector(".md-embed[data-embed]")) drawEmbeds(el);
	});
	return <div class={props.class ? `md ${props.class}` : "md"} ref={el} />;
};
