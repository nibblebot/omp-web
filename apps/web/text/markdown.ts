import DOMPurify from "dompurify";
import { Marked, type Token, type Tokens, type TokensList } from "marked";
import { embedExtension, type EmbedMode } from "./embeds";
import { highlightCodeRaw, highlightReady } from "./highlight";
import { isDirective, richBlocks } from "./rich-blocks";

let sanitizer: typeof DOMPurify | undefined;

/**
 * Return the sanitizer shared by rendering and removal diagnostics. Links open
 * outside the app (`target=_blank`): navigating the page itself would drop
 * the live socket, and an installed window has no URL bar to come back from.
 * The hook runs after sanitization, so the attributes it adds are not stripped.
 * `<style>` and `style=` are forbidden outright.
 */
export function getMarkdownSanitizer(): typeof DOMPurify {
	if (sanitizer === undefined) {
		sanitizer = DOMPurify();
		// Model markup never styles anything: a `<style>` block or `style` attribute could restyle or
		// reposition the app's own elements, an embed included, and the popover attributes and
		// `<dialog>` lift an element into the top layer, over the whole page. highlight.js and marked emit classes and
		// `align` attributes, never styles.
		sanitizer.setConfig({
			FORBID_TAGS: ["style", "dialog"],
			FORBID_ATTR: [
				"style",
				"popover",
				"popovertarget",
				"popovertargetaction",
				"command",
				"commandfor",
			],
		});
		sanitizer.addHook("afterSanitizeAttributes", (node) => {
			const href = node.nodeName.toLowerCase() === "a" ? node.getAttribute("href") : null;
			if (href === null || href.startsWith("#")) return;
			node.setAttribute("target", "_blank");
			node.setAttribute("rel", "noopener noreferrer");
		});
	}
	return sanitizer;
}

const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * True when a fenced code token's closing fence has arrived: the token spans
 * more than the opening line and its last non-blank line is a fence of the
 * same character that is at least as long as the opener. A streaming fence
 * that is still open ends in code, so it fails this check.
 */
function isClosedFence(raw: string): boolean {
	const lines = raw.trimEnd().split("\n");
	if (lines.length < 2) return false;
	const open = OPEN_FENCE.exec(lines[0]);
	if (!open) return false;
	const fence = open[1];
	const close = /^ {0,3}(`+|~+)[ \t]*$/.exec(lines[lines.length - 1]);
	return close !== null && close[1][0] === fence[0] && close[1].length >= fence.length;
}

// Closed fences with a registered language are highlighted here, so the hljs
// markup is part of the string DOMPurify sanitizes (one pass over the whole
// fragment; `highlightCodeRaw` is unsanitized on purpose). Returning false falls
// back to marked's default `<pre><code class="language-x">` output, which is
// what open fences, unknown languages and the not-yet-loaded state render.
// Rich blocks (`rich-blocks.ts`: directives, alerts, folds, tags, chips, diff
// fences) are part of every pipeline; a diff fence never reaches the highlighter.
// `consultedHighlighter` records that a render depended on the highlighter's
// ready state, so a cached result is only reused under the state it was made in.
let consultedHighlighter = false;
function createMarked(embeds?: EmbedMode): Marked {
	const instance = new Marked({
		renderer: {
			code({ text, lang, raw }: Tokens.Code) {
				const language = lang?.match(/^\S*/)?.[0];
				if (!language || !isClosedFence(raw)) return false;
				consultedHighlighter = true;
				const html = highlightCodeRaw(text.replace(/\n$/, ""), language);
				if (html === null) return false;
				const cls = language.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
				return `<pre><code class="language-${cls}">${html}\n</code></pre>\n`;
			},
		},
	});
	instance.use(richBlocks);
	if (embeds !== undefined) instance.use({ extensions: [embedExtension(embeds)] });
	return instance;
}
const markdown = createMarked();
// Embed lines (`<img>`/`<iframe>` alone on a line) are their own tokens, and only where the
// caller draws embeds: `render` draws them, `hold` is for a streaming tail and draws none.
const markdownEmbeds = createMarked("render");
const markdownHold = createMarked("hold");

interface Rendered {
	/** Sanitized HTML: only ever the output of `DOMPurify.sanitize`. */
	html: string;
	/** The highlighter's ready state the render saw, or null when it never consulted it. */
	highlighted: boolean | null;
}

// Rendered markdown by source text. Remounting a settled message (switching
// back to a session, a virtualized list re-entering the viewport) re-renders the
// same text, and the live stream renders each frozen segment that a settled
// message later contains. Bounded by entry count and by the characters held
// (source + HTML); the least recently used entry goes first.
const RENDER_CACHE_MAX_ENTRIES = 4000;
const RENDER_CACHE_MAX_CHARS = 16_000_000;

/** Which rendering of a source an entry holds: the same text renders differently with embeds on. */
type Variant = "plain" | "embeds";

/** One LRU of rendered sources, a plain and an embeds rendering per source, under one bound. */
class RenderCache {
	#entries = new Map<string, Partial<Record<Variant, Rendered>>>();
	#chars = 0;

	has(src: string, variant: Variant): boolean {
		return this.#entries.get(src)?.[variant] !== undefined;
	}

	peek(src: string, variant: Variant): Rendered | undefined {
		return this.#entries.get(src)?.[variant];
	}

	get(src: string, variant: Variant): string | undefined {
		const holder = this.#entries.get(src);
		const entry = holder?.[variant];
		if (holder === undefined || entry === undefined) return undefined;
		// Reading the signal re-subscribes a memo to the highlighter finishing its load.
		if (entry.highlighted !== null && entry.highlighted !== highlightReady()) return undefined;
		this.#entries.delete(src);
		this.#entries.set(src, holder);
		return entry.html;
	}

	put(src: string, variant: Variant, entry: Rendered): void {
		// One giant message must not flush every other entry.
		if (src.length + entry.html.length > RENDER_CACHE_MAX_CHARS / 8) return;
		const holder = this.#entries.get(src) ?? {};
		const old = holder[variant];
		if (this.#entries.has(src)) this.#entries.delete(src);
		else this.#chars += src.length;
		if (old !== undefined) this.#chars -= old.html.length;
		holder[variant] = entry;
		this.#entries.set(src, holder);
		this.#chars += entry.html.length;
		for (const [key, evicted] of this.#entries) {
			if (this.#entries.size <= RENDER_CACHE_MAX_ENTRIES && this.#chars <= RENDER_CACHE_MAX_CHARS)
				break;
			if (key === src) continue;
			this.#entries.delete(key);
			this.#chars -=
				key.length + (evicted.plain?.html.length ?? 0) + (evicted.embeds?.html.length ?? 0);
		}
	}
}

const renderCache = new RenderCache();

/** A markdown parser and the cache variant its output is stored under. */
interface Pipeline {
	marked: Marked;
	variant: Variant;
}
const plain: Pipeline = { marked: markdown, variant: "plain" };
const withEmbeds: Pipeline = { marked: markdownEmbeds, variant: "embeds" };

/** Sanitized HTML of already-lexed `tokens`; sanitization is mandatory, because model output can contain raw HTML. */
function renderTokens(marked: Marked, tokens: Token[]): Rendered {
	consultedHighlighter = false;
	const html = getMarkdownSanitizer().sanitize(marked.parser(tokens));
	return { html, highlighted: consultedHighlighter ? highlightReady() : null };
}

/** `\r\n` and lone `\r` read as `\n`, as marked's lexer does, so token `raw` strings concatenate back into the source. */
function normalizeNewlines(src: string): string {
	return src.includes("\r") ? src.replace(/\r\n?/g, "\n") : src;
}

/**
 * Top-level blocks of `tokens[from, to)` grouped into segments: each is one
 * non-blank block followed by the blank lines after it (blank lines before the
 * first block ride with it), so the segments concatenate back to the source.
 */
function segmentsOf(tokens: Token[], from: number, to: number): string[] {
	const out: string[] = [];
	let seg = "";
	let hasBlock = false;
	for (let i = from; i < to; i++) {
		const token = tokens[i];
		if (token.type !== "space" && hasBlock) {
			out.push(seg);
			seg = "";
		}
		seg += token.raw;
		if (token.type !== "space") hasBlock = true;
	}
	if (seg !== "") out.push(seg);
	return out;
}

/** A source this long may be a streamed message whose segments are already rendered. */
const SEGMENTED_MIN_CHARS = 1500;

/**
 * Renders a long source from the cached HTML of its top-level blocks when most
 * of it is cached (a message that just finished streaming), rendering and
 * caching the misses; undefined when the cache would not help or when a block
 * is not self-contained. Link reference definitions resolve across blocks and
 * a raw HTML block can span blank lines, so a source with either renders whole.
 */
function renderFromSegments(
	pipeline: Pipeline,
	src: string,
	tokens: TokensList,
): Rendered | undefined {
	if (Object.keys(tokens.links).length > 0 || tokens.some((token) => token.type === "html")) {
		return undefined;
	}
	const segments = segmentsOf(tokens, 0, tokens.length);
	if (segments.join("") !== normalizeNewlines(src)) return undefined;
	let cached = 0;
	for (const segment of segments) {
		if (renderCache.has(segment, pipeline.variant)) cached += segment.length;
	}
	if (cached * 2 < src.length) return undefined;
	let html = "";
	let highlighted: boolean | null = null;
	for (const segment of segments) {
		let entry = renderCache.peek(segment, pipeline.variant);
		if (
			entry === undefined ||
			(entry.highlighted !== null && entry.highlighted !== highlightReady())
		) {
			entry = renderTokens(pipeline.marked, pipeline.marked.lexer(segment));
			renderCache.put(segment, pipeline.variant, entry);
		}
		html += entry.html;
		if (entry.highlighted !== null) highlighted = entry.highlighted;
	}
	return { html, highlighted };
}

// `highlightCodeRaw` reads the highlighter's ready signal, so a memo wrapping
// this call re-runs once highlight.js finishes loading (cache hits that depend
// on it read the signal too). `cache: false` skips the cache for text that will
// not be rendered again, such as the streaming tail. `embeds` is for assistant text
// (see embeds.ts): "render" draws an `<img>`/`<iframe>` alone on a line as an embed
// placeholder, "hold" (the streaming tail) draws such a line, and one still being
// typed, as nothing. Without it those lines are ordinary sanitized HTML.
export function renderMarkdown(
	src: string,
	options?: { cache?: boolean; embeds?: EmbedMode },
): string {
	const embeds = options?.embeds;
	const useCache = options?.cache !== false && embeds !== "hold";
	const pipeline = embeds === "render" ? withEmbeds : plain;
	if (useCache) {
		const hit = renderCache.get(src, pipeline.variant);
		if (hit !== undefined) return hit;
	}
	const marked = embeds === "hold" ? markdownHold : pipeline.marked;
	const tokens = marked.lexer(src);
	const entry =
		(useCache && src.length >= SEGMENTED_MIN_CHARS
			? renderFromSegments(pipeline, src, tokens)
			: undefined) ?? renderTokens(marked, tokens);
	if (useCache) renderCache.put(src, pipeline.variant, entry);
	return entry.html;
}

/**
 * The blocks of an assistant message that has embed lines, as sources that render one by one, so a
 * block that re-renders (highlighting finishing) never rebuilds an embed, a loaded page included.
 * The source itself, as the only element, when it has no embed line or its blocks are not
 * self-contained (link reference definitions resolve across blocks, a raw HTML block can span
 * blank lines).
 */
export function splitEmbedBlocks(src: string): string[] {
	if (!src.includes("<")) return [src];
	const tokens = markdownEmbeds.lexer(src);
	if (
		!tokens.some((token) => token.type === "embed") ||
		Object.keys(tokens.links).length > 0 ||
		tokens.some((token) => token.type === "html")
	) {
		return [src];
	}
	const segments = segmentsOf(tokens, 0, tokens.length);
	return segments.join("") === normalizeNewlines(src) ? segments : [src];
}

/** A line that is only digits: possibly an ordered-list marker still being typed. */
const BARE_NUMBER = /^ {0,3}\d{1,9}$/;
/** A line that starts with a colon: possibly a directive opener still being typed. */
const COLON_LINE = /^ {0,3}:/;

/** A streaming markdown source as frozen blocks (final, rendered once) and the open tail (re-rendered per frame). */
export interface StreamSplit {
	frozen: readonly string[];
	tail: string;
}

/**
 * A splitter for one growing markdown source. A block is frozen once a later
 * block has started, so what it holds is final: the lexer, not blank lines,
 * decides where blocks end (a list with a blank line between items stays one
 * block, a fence with blank lines in it too). Only the unfrozen remainder is
 * lexed on each call. `frozen` keeps its identity until a block freezes; strings
 * are the exact source slices, so they key `renderMarkdown`'s cache. When the
 * source stops extending what was frozen (a different text altogether), it
 * starts over.
 */
export function createStreamSplitter(options?: { embeds?: boolean }): (src: string) => StreamSplit {
	// With embeds, a line that is (or may become) an embed is a block of its own, as the tail draws it.
	const marked = options?.embeds === true ? markdownHold : markdown;
	let frozen: readonly string[] = [];
	let frozenText = "";
	return (source) => {
		const src = normalizeNewlines(source);
		if (!src.startsWith(frozenText)) {
			frozen = [];
			frozenText = "";
		}
		let rest = frozenText === "" ? src : src.slice(frozenText.length);
		const tokens = marked.lexer(rest);
		let open = tokens.length - 1;
		while (open >= 0 && tokens[open].type === "space") open--;
		// A bare number may be the start of an ordered-list marker ("2" of "2. two"):
		// the block before it, a list, would then still be growing.
		while (open > 0 && BARE_NUMBER.test(tokens[open].raw)) {
			open--;
			while (open > 0 && tokens[open].type === "space") open--;
		}
		// A colon line still being typed may be a directive opener that turns back into text
		// (`:::note` on its way to `:::notes`), which joins the block right above it, or a
		// `:::tab` (`:::column`, `:::card`) opener that joins the group of them above it.
		if (open > 0 && COLON_LINE.test(tokens[open].raw)) {
			let line = "";
			for (let i = open; i < tokens.length; i++) line += tokens[i].raw;
			let before = open - 1;
			while (before > 0 && tokens[before].type === "space") before--;
			const above = tokens[before];
			if (
				!line.includes("\n") &&
				(before === open - 1 || (isDirective(above) && above.implicit === true))
			) {
				open = before;
			}
		}
		// tokens[open] is the block still growing; blank lines after it are its own.
		if (open > 1 || (open === 1 && tokens[0].type !== "space")) {
			const segments = segmentsOf(tokens, 0, open);
			const text = segments.join("");
			if (rest.startsWith(text)) {
				frozen = frozen.concat(segments);
				frozenText += text;
				rest = rest.slice(text.length);
			}
		}
		return { frozen, tail: rest };
	};
}
