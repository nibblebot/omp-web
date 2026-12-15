import { createEffect, createMemo, For, Show, type Component } from "solid-js";
import type { ImageArg } from "#lib/wire/protocol";
import type { WireRefTable } from "../../chat/wire-refs";
import type { EmbedContext } from "../../chat/embed-hosts";
import { renderMarkdown, splitEmbedBlocks } from "../../text/markdown";
import { decorateRichBlocks } from "../../text/rich-block-decoration";
import { decorateWireRefs } from "../../text/wire-ref-decoration";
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

// The embed drawing code loads on the first embed a transcript shows, so it stays out of the entry
// chunk; a chunk that fails to load is retried a few times.
const EMBED_RETRY_MS = 3000;
const EMBED_MAX_ATTEMPTS = 3;
let embedsChunk: Promise<typeof import("../../chat/embeds")> | undefined;
function drawEmbeds(root: HTMLElement, ctx: EmbedContext, attempt = 0): void {
	embedsChunk ??= import("../../chat/embeds");
	embedsChunk.then(
		(loaded) => {
			if (root.isConnected) loaded.decorateEmbeds(root, ctx);
		},
		() => {
			embedsChunk = undefined;
			if (attempt + 1 < EMBED_MAX_ATTEMPTS) {
				setTimeout(() => {
					if (root.isConnected) drawEmbeds(root, ctx, attempt + 1);
				}, EMBED_RETRY_MS);
			}
		},
	);
}

// Parses only when `src` changes, and `renderMarkdown` caches by source, so a
// remounted block with the same text does not parse again. `class` adds to `md`.
// `embeds` draws an `<img>`/`<iframe>` alone on a line as an embed (assistant text only).
// `refs` turns `$IMAGE1$`-style citations into chips after the sanitized HTML is
// mounted, so the markdown/sanitizer path is unchanged. Tab groups of rich blocks
// become tab strips the same way, and `onFileChip` makes `path:line` chips buttons
// that hand it their path (without it they stay labels).
const MarkdownBlock: Component<{
	src: string;
	class?: string;
	embeds?: EmbedContext;
	refs?: WireRefTable;
	onZoom?: (image: ImageArg) => void;
	onFileChip?: (path: string) => void;
}> = (props) => {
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
		decorateRichBlocks(el, { tabs: true, onFileChip: props.onFileChip });
		if (props.refs !== undefined) decorateWireRefs(el, props.refs, props.onZoom);
		const embeds = props.embeds;
		if (embeds && el.querySelector(".md-embed[data-embed]")) drawEmbeds(el, embeds);
	});
	return <div class={props.class ? `md ${props.class}` : "md"} ref={el} />;
};

// A message with embed lines renders block by block (`splitEmbedBlocks`), so a block that draws again
// (highlighting finishing) never rebuilds the page or picture beside it.
export const Markdown: Component<{
	src: string;
	class?: string;
	embeds?: EmbedContext;
	refs?: WireRefTable;
	onZoom?: (image: ImageArg) => void;
	onFileChip?: (path: string) => void;
}> = (props) => {
	const blocks = createMemo(() => (props.embeds ? splitEmbedBlocks(props.src) : [props.src]));
	return (
		<Show
			when={blocks().length > 1}
			fallback={
				<MarkdownBlock
					src={props.src}
					class={props.class}
					embeds={props.embeds}
					refs={props.refs}
					onZoom={props.onZoom}
					onFileChip={props.onFileChip}
				/>
			}
		>
			<For each={blocks()}>
				{(block) => (
					<MarkdownBlock
						src={block}
						class={props.class}
						embeds={props.embeds}
						refs={props.refs}
						onZoom={props.onZoom}
						onFileChip={props.onFileChip}
					/>
				)}
			</For>
		</Show>
	);
};
