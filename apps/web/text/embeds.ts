import type { TokenizerAndRendererExtension, Tokens } from "marked";

/**
 * Embeds in an assistant reply: an `<img>` or `<iframe>` alone on its line. The SDK's prompt
 * invites them (`tui.renderEmbeds`); this is the markdown side of that contract. A block
 * extension turns such a line into an `embed` token, so it is its own block (a growing
 * paragraph after it never re-renders it) and everything else stays plain sanitized markdown.
 *
 * The token renders a placeholder `<div class="md-embed" data-embed=…>` and nothing more:
 * DOMPurify never allows `<iframe>`, and the placeholder carries only strings. The real
 * `<img>`/`<iframe>` is built after sanitizing by `chat/embeds.ts`, which validates the data
 * again, so a placeholder written by the model itself gains nothing.
 */

/**
 * Random per page load: the placeholders this module writes carry it, and only a placeholder that does
 * is ever drawn. Model markup that spells out a placeholder by hand cannot know it, so it stays an
 * inert element and can never become a live page or picture (or inherit the app's embed styling).
 */
export const EMBED_KEY: string = crypto.randomUUID();

export type EmbedTag = "img" | "iframe";

/** What an embed line asked for, before any URL is judged. */
export interface EmbedSpec {
	tag: EmbedTag;
	src: string;
	/** `alt` of an image, `title` of a page (each falls back to the other), possibly empty. */
	label: string;
	/** A normalized CSS length (`50%`, `320px`), only when the model's value was a valid one. */
	width?: string;
	height?: string;
}

/** How a stream of text meets an embed line: drawn, or held back while the line may still change. */
export type EmbedMode = "render" | "hold";

const ATTR = String.raw`[ \t]+[^\s"'<>/=]+(?:[ \t]*=[ \t]*(?:"[^"\n]*"|'[^'\n]*'|[^\s"'=<>\x60]+))?`;
/** A whole embed line, newline included: the tag alone, an `<iframe>` optionally closed on the same line. */
const EMBED_LINE = new RegExp(
	String.raw`^ {0,3}<(img|iframe)((?:${ATTR})*)[ \t]*\/?>(?:[ \t]*<\/iframe>)?[ \t]*(?:\n|$)`,
	"i",
);
const ATTR_PAIR =
	/[ \t]+([^\s"'<>/=]+)(?:[ \t]*=[ \t]*(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"'=<>`]+)))?/g;
const SIZE = /^(\d{1,5}(?:\.\d{1,3})?)(px|%|vw|vh|ch|em)?$/i;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** An attribute value as the browser would read it: the entities a model writes by hand. */
function decodeEntities(value: string): string {
	return value.replace(
		/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-z]+));/g,
		(all, dec, hex, name) => {
			if (name !== undefined) return ENTITIES[name] ?? all;
			const code = dec !== undefined ? Number(dec) : Number.parseInt(hex, 16);
			return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
		},
	);
}

/**
 * A `width`/`height` as a CSS length: a number is px, and only px, %, vw, vh, ch and em are
 * accepted (the units the prompt names). Anything else, zero included, is dropped.
 */
export function parseEmbedSize(value: string | undefined): string | undefined {
	const match = SIZE.exec(value?.trim() ?? "");
	if (match === null || Number(match[1]) <= 0) return undefined;
	return `${Number(match[1])}${(match[2] ?? "px").toLowerCase()}`;
}

/** The embed a source line spells out, or null when the line is not exactly one embed tag. */
export function parseEmbedLine(line: string): EmbedSpec | null {
	const match = EMBED_LINE.exec(line);
	if (match === null || match[0].length !== line.length) return null;
	return specOf(match);
}

function specOf(match: RegExpExecArray): EmbedSpec | null {
	const tag = match[1].toLowerCase() as EmbedTag;
	if (tag === "img" && /<\/iframe>/i.test(match[0])) return null;
	const attrs = new Map<string, string>();
	for (const pair of match[2].matchAll(ATTR_PAIR)) {
		const name = pair[1].toLowerCase();
		if (attrs.has(name)) continue;
		attrs.set(name, decodeEntities(pair[2] ?? pair[3] ?? pair[4] ?? ""));
	}
	const src = attrs.get("src")?.trim();
	if (src === undefined || src === "") return null;
	const spec: EmbedSpec = {
		tag,
		src,
		label: (
			(tag === "img" ? attrs.get("alt") : attrs.get("title")) ??
			attrs.get("alt") ??
			attrs.get("title") ??
			""
		).trim(),
	};
	const width = parseEmbedSize(attrs.get("width"));
	const height = parseEmbedSize(attrs.get("height"));
	if (width !== undefined) spec.width = width;
	if (height !== undefined) spec.height = height;
	return spec;
}

/**
 * Whether an unterminated last line may still turn into an embed line: `<img`, `<iframe` or
 * their first letters (`<im`, `<ifra`; `<i` alone could be italics). The model streams a tag a
 * few characters at a time, and half of one must not show up as text.
 */
function mayBecomeEmbed(line: string): boolean {
	const lower = line.replace(/^ {0,3}/, "").toLowerCase();
	const name = /^<([a-z]*)/.exec(lower)?.[1];
	if (name === undefined) return false;
	if (name === "img" || name === "iframe") return true;
	return (
		lower === `<${name}` &&
		name.length >= 2 &&
		("img".startsWith(name) || "iframe".startsWith(name))
	);
}

/**
 * True when the last `cut` characters of streaming `text`, shown raw in the fading span, could be (part of)
 * an embed line: they hold the start of a tag (`<i…`), or the line they end is one still being typed.
 */
export function freshMayShowEmbed(text: string, cut: number): boolean {
	const lastLine = text.slice(text.lastIndexOf("\n") + 1);
	return /<\s*i/i.test(text.slice(text.length - cut)) || /^ {0,3}<\s*i/i.test(lastLine);
}

function escapeAttr(value: string): string {
	return value.replace(/[&"<>]/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

/** Token an embed line becomes. `spec` is absent for a line held back (rendered as nothing). */
interface EmbedToken extends Tokens.Generic {
	type: "embed";
	spec?: EmbedSpec;
}

/**
 * The marked extension for embed lines. `render` mode draws the placeholder for a whole embed
 * line. `hold` mode is for text that is still streaming: it swallows an embed line and a line
 * that may still become one, and draws nothing, so no half tag shows as text and no page is
 * mounted (and reloaded) per frame; the line draws once it is frozen into its own segment.
 */
export function embedExtension(mode: EmbedMode): TokenizerAndRendererExtension {
	const hold = mode === "hold";
	return {
		name: "embed",
		level: "block",
		start(src: string) {
			const at = src.search(hold ? /\n {0,3}<(?:im|if)/i : /\n {0,3}<(?:img|iframe)/i);
			return at < 0 ? undefined : at + 1;
		},
		tokenizer(src: string): EmbedToken | undefined {
			const match = EMBED_LINE.exec(src);
			if (match !== null) {
				const spec = specOf(match);
				if (spec === null) return undefined;
				return hold ? { type: "embed", raw: match[0] } : { type: "embed", raw: match[0], spec };
			}
			if (hold && !src.includes("\n") && mayBecomeEmbed(src)) return { type: "embed", raw: src };
			return undefined;
		},
		renderer(token: Tokens.Generic): string {
			const { spec } = token as EmbedToken;
			if (spec === undefined) return "";
			const size =
				(spec.width === undefined ? "" : ` data-width="${escapeAttr(spec.width)}"`) +
				(spec.height === undefined ? "" : ` data-height="${escapeAttr(spec.height)}"`);
			const label = escapeAttr(spec.label === "" ? spec.src : spec.label);
			return `<div class="md-embed" data-embed-key="${EMBED_KEY}" data-embed="${spec.tag}" data-src="${escapeAttr(spec.src)}" data-label="${escapeAttr(spec.label)}"${size}><span class="md-embed-label">${label}</span></div>\n`;
		},
	};
}
