/**
 * omp's rich reply blocks in the web's markdown, the SDK's grammar (pi-tui
 * `text/markdown/directives.ts`) on the web's own marked: `:::name Title`
 * directives (flat and Pandoc closer styles, nesting by fence length, aliases),
 * GitHub/Obsidian `> [!KIND] Title` alerts, HTML `<details><summary>` folds,
 * inline tags (`[INFERENCE]`), `path:line` chips and ```` ```diff ```` fences.
 *
 * Chips and diff fences reuse the SDK's own modules (`location.ts`, `diff-fence.ts`): they
 * import nothing at runtime. The directive grammar is mirrored here because the SDK's runs on
 * its vendored marked (`@oh-my-pi/pi-utils/marked`): importing it would bundle a second marked
 * into the entry chunk, and its alert rule reads that lexer's internals (`blockquoteAt`), which
 * the web's marked does not have. The differences are where the two markeds differ: block
 * start hints get `src.slice(1)` here, so they anchor on a newline; inline hints have no
 * `startFrom`; a directive opener that would be a lazy continuation line of a list, quote or
 * table ends it, as the vendored lexer's block start check does. `test/text/rich-blocks.test.ts`
 * lexes a corpus with both and compares the blocks they find.
 *
 * Every renderer here writes inert, class-tagged markup that goes through the markdown
 * sanitizer like the rest; tabs and chip clicks are wired after sanitizing (`rich-block-decoration.ts`).
 */
import type {
	DirectiveKind,
	DirectiveName,
	RichTone,
} from "@oh-my-pi/pi-tui/text/markdown/directives";
import {
	type DiffSection,
	diffSections,
	isDiffLanguage,
} from "@oh-my-pi/pi-tui/text/markdown/diff-fence";
import {
	type LocationToken,
	locationExtension as sdkLocationExtension,
} from "@oh-my-pi/pi-tui/text/markdown/location";
import type { TokenizerExtension as SdkTokenizerExtension } from "@oh-my-pi/pi-utils/marked";
import {
	Renderer,
	Tokenizer,
	type Lexer,
	type MarkedExtension,
	type Parser,
	type Token,
	type TokenizerAndRendererExtension,
	type TokenizerThis,
	type Tokens,
} from "marked";

interface DirectiveSpec {
	readonly kind: DirectiveKind;
	/** The label a callout shows, or a fold's summary, without a title ("" for none). */
	readonly label: string;
	readonly tone: RichTone;
}

/** The vocabulary, as the SDK's `DIRECTIVES`. */
export const DIRECTIVES: Readonly<Record<DirectiveName, DirectiveSpec>> = {
	note: { kind: "callout", label: "Note", tone: "accent" },
	tip: { kind: "callout", label: "Tip", tone: "success" },
	important: { kind: "callout", label: "Important", tone: "violet" },
	warning: { kind: "callout", label: "Warning", tone: "warning" },
	caution: { kind: "callout", label: "Caution", tone: "error" },
	insight: { kind: "callout", label: "Insight", tone: "teal" },
	details: { kind: "fold", label: "Details", tone: "neutral" },
	tabs: { kind: "tabs", label: "", tone: "neutral" },
	tab: { kind: "tab", label: "", tone: "neutral" },
	columns: { kind: "columns", label: "", tone: "neutral" },
	column: { kind: "column", label: "", tone: "neutral" },
	steps: { kind: "steps", label: "", tone: "neutral" },
	stats: { kind: "stats", label: "", tone: "neutral" },
	tree: { kind: "tree", label: "", tone: "neutral" },
	cards: { kind: "cards", label: "", tone: "neutral" },
	card: { kind: "card", label: "", tone: "neutral" },
};

/** Lowercase names and aliases → canonical name. */
const NAMES = new Map<string, DirectiveName>([
	...(Object.keys(DIRECTIVES) as DirectiveName[]).map((name) => [name, name] as const),
	["info", "note"],
	["hint", "tip"],
	["warn", "warning"],
	["danger", "caution"],
	["error", "caution"],
	["fold", "details"],
	["timeline", "steps"],
	["metrics", "stats"],
	["grid", "cards"],
]);

/** The canonical name of a directive name or alias (ASCII case-insensitive); undefined outside the vocabulary. */
export function directiveName(word: string): DirectiveName | undefined {
	return NAMES.get(word.toLowerCase());
}

/** A rich block: a callout, fold, stepper, tile set, tree, a group (tabs, columns, cards) or one member of one. */
export interface DirectiveToken extends Tokens.Generic {
	type: "directive";
	raw: string;
	name: DirectiveName;
	/** Title source, trimmed ("" for none): a callout's label, a fold's summary, a tab's or column's label. */
	title: string;
	titleTokens: Token[];
	/** The body's blocks. */
	tokens: Token[];
	/** Whether a closer (`:::`, `</details>`) ended it; an unclosed block runs to the end of its container. */
	closed: boolean;
	/** A `tabs`/`columns`/`cards` group formed from consecutive sibling `tab`/`column`/`card` blocks. */
	implicit?: true;
}

/** Inline tags: lowercase name → the label its pill shows and its tone, as the SDK's `INLINE_TAGS`. */
export const INLINE_TAGS: Readonly<
	Record<string, { readonly label: string; readonly tone: RichTone }>
> = {
	inference: { label: "inference", tone: "warning" },
};

interface InlineTagToken extends Tokens.Generic {
	type: "tag";
	/** Key of {@link INLINE_TAGS}. */
	name: string;
}

/** Whether `token` is a rich block. */
export function isDirective(token: Token | undefined): token is DirectiveToken {
	return token?.type === "directive";
}

const OPENER = /^ {0,3}(:{3,})[ \t]*([A-Za-z][A-Za-z0-9-]*)(?![A-Za-z0-9-])(?=[ \t[]|$)(.*)$/;
/** Openers at the start of a line after the first: marked hands a block start hint `src.slice(1)`. */
const LATER_OPENERS = /\n {0,3}:{3,}[ \t]*([A-Za-z][A-Za-z0-9-]*)(?![A-Za-z0-9-])(?=[ \t[]|$)/gm;
const CLOSER = /^ {0,3}(:{3,})[ \t]*$/;
const FENCE_OPENER = /^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/;
/** The first non-space character of a line within 3 columns of indent. */
const LEAD = /^ {0,3}(\S)/;

/** End of the line starting at `pos` (its `\n`, or the end of `src`). */
function lineEnd(src: string, pos: number): number {
	const nl = src.indexOf("\n", pos);
	return nl === -1 ? src.length : nl;
}

/** Start of the line after the one ending at `end`. */
function nextLine(src: string, end: number): number {
	return end < src.length ? end + 1 : end;
}

/** An open code fence: its character and length. */
interface Fence {
	readonly char: string;
	readonly length: number;
}

/** The code fence `line` opens; undefined for any other line (indented 4+ columns included). */
function fenceOpener(line: string): Fence | undefined {
	const match = FENCE_OPENER.exec(line);
	const marker = match?.[1] ?? match?.[2];
	return marker ? { char: marker[0], length: marker.length } : undefined;
}

/** Whether `line` closes `fence`. */
function closesFence(line: string, fence: Fence): boolean {
	const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
	return match !== null && match[1][0] === fence.char && match[1].length >= fence.length;
}

/** Where a block ends: its body's end, its source's end, and whether a closer ended it. */
interface Extent {
	readonly bodyEnd: number;
	readonly end: number;
	readonly closed: boolean;
}

/**
 * Index in `open` (colon counts, outermost first) of the directive a closer of
 * `colons` colons closes: the innermost opened with exactly as many, else the
 * innermost opened with fewer; -1 when none.
 */
function closedIndex(open: readonly number[], colons: number): number {
	for (let i = open.length - 1; i >= 0; i--) if (open[i] === colons) return i;
	for (let i = open.length - 1; i >= 0; i--) if (open[i] < colons) return i;
	return -1;
}

/**
 * Where the directive opened with `colons` colons, whose body starts at `pos`,
 * ends: the closer rules applied to the lines of its container from there.
 * Openers inside the body nest (out-of-vocabulary names too, so their closer
 * stays theirs); colon lines inside fenced code are code.
 */
function directiveExtent(src: string, pos: number, colons: number): Extent {
	const open = [colons];
	let fence: Fence | undefined;
	while (pos < src.length) {
		const end = lineEnd(src, pos);
		const line = src.slice(pos, end);
		const next = nextLine(src, end);
		if (fence) {
			if (closesFence(line, fence)) fence = undefined;
		} else {
			const lead = LEAD.exec(line)?.[1];
			if (lead === ":") {
				const closer = CLOSER.exec(line);
				if (closer) {
					const at = closedIndex(open, closer[1].length);
					if (at === 0) return { bodyEnd: pos, end: next, closed: true };
					if (at > 0) open.length = at;
				} else {
					const opener = OPENER.exec(line);
					if (opener) open.push(opener[1].length);
				}
			} else if (lead === "`" || lead === "~") fence = fenceOpener(line);
		}
		pos = next;
	}
	return { bodyEnd: src.length, end: src.length, closed: false };
}

/** A directive's opener line. */
interface Opener {
	readonly name: DirectiveName;
	readonly colons: number;
	readonly title: string;
	/** Where the body starts in the source. */
	readonly bodyStart: number;
}

/** The opener `src` starts with, when its name is in the vocabulary. */
function openerAt(src: string): Opener | undefined {
	const end = lineEnd(src, 0);
	const match = OPENER.exec(src.slice(0, end));
	if (!match) return undefined;
	const name = directiveName(match[2]);
	if (!name) return undefined;
	let title = match[3].trim();
	if (title.startsWith("[") && title.endsWith("]")) title = title.slice(1, -1).trim();
	return { name, colons: match[1].length, title, bodyStart: nextLine(src, end) };
}

/** On the body of a group block: the member name whose blocks there form no group of their own. */
const kGroupMember = Symbol("directive.groupMember");

type GroupBody = Token[] & { [kGroupMember]?: DirectiveName };

/** Group name → member name. */
const GROUP_MEMBER: Partial<Record<DirectiveName, DirectiveName>> = {
	tabs: "tab",
	columns: "column",
	cards: "card",
};
/** Member name → group name. */
const MEMBER_GROUP: Partial<Record<DirectiveName, DirectiveName>> = {
	tab: "tabs",
	column: "columns",
	card: "cards",
};

/** One stat tile's parts, lexed with the block (`value · label`, `before → after · label`). */
interface StatTile {
	readonly before?: Token[];
	readonly value: Token[];
	readonly label: Token[];
}

/** The tiles of each list directly in a `stats` body. */
const statTiles = new WeakMap<Token, StatTile[]>();

/** A tile's parts: the label after the last ` · `, a value split at ` → ` (or ` -> `) into before and after. */
function statTileOf(lexer: Lexer, item: Tokens.ListItem): StatTile {
	const source = item.text.replace(/\s*\n\s*/g, " ").trim();
	const cut = source.lastIndexOf(" · ");
	const value = cut < 0 ? source : source.slice(0, cut);
	const label = lexer.inline(cut < 0 ? "" : source.slice(cut + 3), []);
	const arrow = /\s(?:→|->)\s/.exec(value);
	if (arrow === null) return { value: lexer.inline(value, []), label };
	return {
		before: lexer.inline(value.slice(0, arrow.index), []),
		value: lexer.inline(value.slice(arrow.index + arrow[0].length), []),
		label,
	};
}

function makeDirective(
	lexer: Lexer,
	name: DirectiveName,
	raw: string,
	title: string,
	body: string,
	closed: boolean,
): DirectiveToken {
	const titleTokens: Token[] = [];
	if (title) lexer.inline(title, titleTokens);
	const tokens: GroupBody = [];
	const member = GROUP_MEMBER[name];
	if (member) tokens[kGroupMember] = member;
	// A body is a document of its own: its paragraphs stay paragraphs inside a list item too.
	const top = lexer.state.top;
	lexer.state.top = true;
	lexer.blockTokens(body, tokens);
	lexer.state.top = top;
	if (name === "stats") {
		for (const child of tokens) {
			if (child.type === "list")
				statTiles.set(
					child,
					(child as Tokens.List).items.map((item) => statTileOf(lexer, item)),
				);
		}
	}
	return { type: "directive", raw, name, title, titleTokens, tokens, closed };
}

/** The directive `src` starts with, opened by `opener`. */
function directiveFrom(lexer: Lexer, src: string, opener: Opener): DirectiveToken {
	const extent = directiveExtent(src, opener.bodyStart, opener.colons);
	return makeDirective(
		lexer,
		opener.name,
		src.slice(0, extent.end),
		opener.title,
		src.slice(opener.bodyStart, extent.bodyEnd),
		extent.closed,
	);
}

/**
 * A `tab` (`column`, `card`) block outside its group's body, with the closed
 * sibling blocks of its name that follow it after only blank lines: an implicit
 * group (of one for a lone block).
 */
function implicitGroup(lexer: Lexer, src: string, first: DirectiveToken): DirectiveToken {
	const members: Token[] = [first];
	let end = first.raw.length;
	let last = first;
	while (last.closed) {
		let pos = end;
		while (pos < src.length) {
			const lineStop = lineEnd(src, pos);
			if (src.slice(pos, lineStop).trim() !== "") break;
			pos = nextLine(src, lineStop);
		}
		if (pos >= src.length) break;
		const opener = openerAt(src.slice(pos));
		if (opener?.name !== first.name) break;
		const next = directiveFrom(lexer, src.slice(pos), opener);
		if (pos > end) members.push({ type: "space", raw: src.slice(end, pos) });
		members.push(next);
		end = pos + next.raw.length;
		last = next;
	}
	return {
		type: "directive",
		raw: src.slice(0, end),
		name: MEMBER_GROUP[first.name] as DirectiveName,
		title: "",
		titleTokens: [],
		tokens: members,
		closed: last.closed,
		implicit: true,
	};
}

/** Text that may go into an attribute value or element content. */
function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

/** Plain text of inline tokens (what a stat's numbers and a tree node's `/` are read from). */
function inlinePlain(tokens: readonly Token[]): string {
	let text = "";
	for (const token of tokens) {
		if ("tokens" in token && Array.isArray(token.tokens) && token.type !== "text")
			text += inlinePlain(token.tokens);
		else text += "text" in token && typeof token.text === "string" ? token.text : token.raw;
	}
	return text;
}

/** One tab, column or card of a group: the member block and the blocks of the group's body that join it. */
interface Panel {
	readonly member: DirectiveToken;
	readonly blocks: Token[];
}

/**
 * The panels of a group: each `member` child with the blocks after it (blocks
 * before the first join the first). A lone member (`member` undefined) is a
 * group of one. Undefined when the body holds no member.
 */
function groupPanels(
	token: DirectiveToken,
	member: DirectiveName | undefined,
): Panel[] | undefined {
	if (member === undefined) return [{ member: token, blocks: token.tokens }];
	const panels: Panel[] = [];
	const leading: Token[] = [];
	for (const child of token.tokens) {
		if (isDirective(child) && child.name === member)
			panels.push({ member: child, blocks: child.tokens.slice() });
		else if (panels.length > 0) panels[panels.length - 1].blocks.push(child);
		else leading.push(child);
	}
	if (panels.length === 0) return undefined;
	if (leading.length > 0) panels[0].blocks.unshift(...leading);
	return panels;
}

/** A panel's title as inline HTML, or `fallback` when it has none. */
function panelTitle(parser: Parser, panel: Panel, fallback: string): string {
	return panel.member.title ? parser.parseInline(panel.member.titleTokens) : escapeHtml(fallback);
}

/** A toned box: the kind's label (or the title) first, then the body. */
function calloutHtml(parser: Parser, token: DirectiveToken): string {
	const spec = DIRECTIVES[token.name];
	const title = token.title ? parser.parseInline(token.titleTokens) : escapeHtml(spec.label);
	return `<div class="md-callout" data-kind="${token.name}" data-tone="${spec.tone}"><p class="md-callout-title">${title}</p>${parser.parse(token.tokens)}</div>\n`;
}

/** A native fold, closed until opened. */
function foldHtml(parser: Parser, token: DirectiveToken): string {
	const summary = token.title
		? parser.parseInline(token.titleTokens)
		: escapeHtml(DIRECTIVES.details.label);
	return `<details class="md-fold"><summary>${summary}</summary><div class="md-fold-body">${parser.parse(token.tokens)}</div></details>\n`;
}

/** Every panel in source order under its label; `rich-block-decoration.ts` turns a settled group into a tab strip. */
function tabsHtml(
	parser: Parser,
	token: DirectiveToken,
	member: DirectiveName | undefined,
): string {
	const panels = groupPanels(token, member);
	if (!panels) return parser.parse(token.tokens);
	let out = '<div class="md-tabs">';
	panels.forEach((panel, index) => {
		out += `<section class="md-tab"><p class="md-tab-label">${panelTitle(parser, panel, `Tab ${index + 1}`)}</p>${parser.parse(panel.blocks)}</section>`;
	});
	return `${out}</div>\n`;
}

/** Side by side while they fit, wrapping on narrow widths; every column gets a title row when one has a title. */
function columnsHtml(
	parser: Parser,
	token: DirectiveToken,
	member: DirectiveName | undefined,
): string {
	const panels = groupPanels(token, member);
	if (!panels) return parser.parse(token.tokens);
	const titled = panels.some((panel) => panel.member.title !== "");
	let out = '<div class="md-columns">';
	for (const panel of panels) {
		const title = titled ? `<p class="md-column-title">${panelTitle(parser, panel, "")}</p>` : "";
		out += `<div class="md-column">${title}${parser.parse(panel.blocks)}</div>`;
	}
	return `${out}</div>\n`;
}

/** A wrapping grid of boxes, the title on top. */
function cardsHtml(
	parser: Parser,
	token: DirectiveToken,
	member: DirectiveName | undefined,
): string {
	const panels = groupPanels(token, member);
	if (!panels) return parser.parse(token.tokens);
	let out = '<div class="md-cards">';
	for (const panel of panels) {
		const title = panel.member.title
			? `<p class="md-card-title">${parser.parseInline(panel.member.titleTokens)}</p>`
			: "";
		out += `<div class="md-card">${title}${parser.parse(panel.blocks)}</div>`;
	}
	return `${out}</div>\n`;
}

type StepStatus = "done" | "failed" | "pending";

const STEP_MARKER = /^(✓|✔|\[[xX]\]|✗|✘|\[!\]|○|\[ \])\s+/;
const STEP_STATUS: Readonly<Record<string, StepStatus>> = {
	"✓": "done",
	"✔": "done",
	"[x]": "done",
	"[X]": "done",
	"✗": "failed",
	"✘": "failed",
	"[!]": "failed",
	"○": "pending",
	"[ ]": "pending",
};
const STEP_GLYPH: Readonly<Record<StepStatus, string>> = { done: "✓", failed: "✗", pending: "○" };

/** A step's status and its blocks without the status marker (a GFM task box counts as one). */
function stepOf(item: Tokens.ListItem): { status: StepStatus; blocks: Token[] } {
	if (item.task) {
		return {
			status: item.checked === true ? "done" : "pending",
			blocks: item.tokens.filter((child) => child.type !== "checkbox"),
		};
	}
	const index = item.tokens.findIndex((child) => child.type !== "space");
	const first = item.tokens[index] as Tokens.Text | Tokens.Paragraph | undefined;
	const lead = first?.tokens?.[0];
	const marker = lead?.type === "text" ? STEP_MARKER.exec(lead.text) : null;
	if (first === undefined || lead === undefined || marker === null) {
		return { status: "pending", blocks: item.tokens };
	}
	const text = lead as Tokens.Text;
	const length = marker[0].length;
	const stripped: Tokens.Text = {
		...text,
		text: text.text.slice(length),
		raw: text.raw.startsWith(marker[0]) ? text.raw.slice(length) : text.raw,
	};
	const blocks = item.tokens.slice();
	blocks[index] = { ...first, tokens: [stripped, ...(first.tokens ?? []).slice(1)] } as Token;
	return { status: STEP_STATUS[marker[1]], blocks };
}

/** Steps numbered from `start + 1`, each with its status glyph. */
function stepsHtml(parser: Parser, items: readonly Tokens.ListItem[], start: number): string {
	let out = '<ol class="md-steps">';
	items.forEach((item, index) => {
		const { status, blocks } = stepOf(item);
		out += `<li class="md-step" data-status="${status}"><span class="md-step-head"><span class="md-step-glyph" role="img" aria-label="${status}">${STEP_GLYPH[status]}</span><span class="md-step-number">${start + index + 1}.</span></span><div class="md-step-body">${parser.parse(blocks)}</div></li>`;
	});
	return `${out}</ol>\n`;
}

/** The change from `before` to `after` in percent, rounded; only for numbers in the same units, from a nonzero `before`. */
function statDelta(before: string, after: string): number | undefined {
	const number = /^([-+]?\d+(?:\.\d+)?)(.*)$/s;
	const from = number.exec(before.trim());
	const to = number.exec(after.trim());
	if (!from || !to || from[2].trim() !== to[2].trim()) return undefined;
	const base = Number(from[1]);
	if (base === 0) return undefined;
	const pct = Math.round(((Number(to[1]) - base) / base) * 100);
	return pct === 0 ? undefined : pct;
}

/** Stat tiles: the value large (`before → after (±n%)`), the label under it. */
function statsHtml(parser: Parser, list: Tokens.List): string {
	let out = '<div class="md-stats">';
	for (const tile of statTiles.get(list) ?? []) {
		let figure = "";
		if (tile.before !== undefined) {
			figure += `<span class="md-stat-before">${parser.parseInline(tile.before)}</span><span class="md-stat-arrow" aria-label="to">→</span>`;
		}
		figure += `<strong class="md-stat-value">${parser.parseInline(tile.value)}</strong>`;
		const delta =
			tile.before === undefined
				? undefined
				: statDelta(inlinePlain(tile.before), inlinePlain(tile.value));
		if (delta !== undefined) {
			figure += `<span class="md-stat-delta">${delta < 0 ? "−" : "+"}${Math.abs(delta)}%</span>`;
		}
		const label =
			tile.label.length > 0
				? `<span class="md-stat-label">${parser.parseInline(tile.label)}</span>`
				: "";
		out += `<div class="md-stat"><span class="md-stat-figure">${figure}</span>${label}</div>`;
	}
	return `${out}</div>\n`;
}

/**
 * Tree nodes with guide lines: a node's label, its other blocks, then its
 * children. A directory (a label ending in `/`, or a node with children) is marked `data-dir`.
 */
function treeHtml(parser: Parser, list: Tokens.List): string {
	let out = '<ul class="md-tree">';
	for (const item of list.items) {
		const children: Tokens.List[] = [];
		const others: Token[] = [];
		let label: Token[] | undefined;
		for (const child of item.tokens) {
			if (child.type === "space" || child.type === "checkbox") continue;
			if (child.type === "list") children.push(child as Tokens.List);
			else if (label === undefined && (child.type === "text" || child.type === "paragraph"))
				label = "tokens" in child ? (child.tokens ?? []) : [];
			else others.push(child);
		}
		const directory =
			children.length > 0 || (label !== undefined && inlinePlain(label).trimEnd().endsWith("/"));
		out += `<li class="md-tree-node"${directory ? ' data-dir=""' : ""}><span class="md-tree-label">${label ? parser.parseInline(label) : ""}</span>`;
		if (others.length > 0) out += `<div class="md-tree-more">${parser.parse(others)}</div>`;
		for (const child of children) out += treeHtml(parser, child);
		out += "</li>";
	}
	return `${out}</ul>`;
}

/**
 * `steps`, `stats` and `tree`: each list directly in the body drawn as the
 * block's steps, tiles or nodes; other blocks as usual, in source order.
 */
function listBlockHtml(parser: Parser, token: DirectiveToken): string {
	let out = "";
	let number = 0;
	for (const child of token.tokens) {
		if (child.type === "space") continue;
		if (child.type !== "list") {
			out += parser.parse([child]);
			continue;
		}
		const list = child as Tokens.List;
		if (token.name === "steps") {
			out += stepsHtml(parser, list.items, number);
			number += list.items.length;
		} else if (token.name === "stats") out += statsHtml(parser, list);
		else out += `${treeHtml(parser, list)}\n`;
	}
	return out;
}

function directiveHtml(parser: Parser, token: DirectiveToken): string {
	switch (DIRECTIVES[token.name].kind) {
		case "callout":
			return calloutHtml(parser, token);
		case "fold":
			return foldHtml(parser, token);
		case "tabs":
			return tabsHtml(parser, token, "tab");
		// A `tab`, `column` or `card` outside its group's body is lexed into an implicit group; inside one, its group draws it.
		case "tab":
			return tabsHtml(parser, token, undefined);
		case "columns":
			return columnsHtml(parser, token, "column");
		case "column":
			return columnsHtml(parser, token, undefined);
		case "cards":
			return cardsHtml(parser, token, "card");
		case "card":
			return cardsHtml(parser, token, undefined);
		case "steps":
		case "stats":
		case "tree":
			return listBlockHtml(parser, token);
	}
}

/** `:::name Title` … `:::` blocks. */
const directiveExtension: TokenizerAndRendererExtension = {
	name: "directive",
	level: "block",
	childTokens: ["titleTokens", "tokens"],
	start(src) {
		LATER_OPENERS.lastIndex = 0;
		for (let match = LATER_OPENERS.exec(src); match; match = LATER_OPENERS.exec(src)) {
			if (directiveName(match[1])) return match.index + 1;
		}
		return undefined;
	},
	tokenizer(this: TokenizerThis, src, tokens) {
		if (!/^ {0,3}:/.test(src)) return undefined;
		const opener = openerAt(src);
		if (!opener) return undefined;
		const token = directiveFrom(this.lexer, src, opener);
		const container: GroupBody = tokens;
		if (MEMBER_GROUP[token.name] && container[kGroupMember] !== token.name) {
			return implicitGroup(this.lexer, src, token);
		}
		return token;
	},
	renderer(token) {
		return directiveHtml(this.parser, token as DirectiveToken);
	},
};

const ALERT = /^ {0,3}>[ \t]*\[!([A-Za-z][A-Za-z0-9-]*)\]([^\n]*)/;

/** A quote whose first line is `[!KIND]` (a callout name or alias), with the rest of that line as its title. */
const alertExtension: TokenizerAndRendererExtension = {
	name: "alert",
	level: "block",
	childTokens: ["titleTokens", "tokens"],
	tokenizer(this: TokenizerThis, src) {
		const match = ALERT.exec(src);
		if (!match) return undefined;
		const name = directiveName(match[1]);
		if (!name || DIRECTIVES[name].kind !== "callout") return undefined;
		// A quote ends at a blank line at the latest: read only up to one.
		const blank = /\n[ \t]*(?:\n|$)/.exec(src);
		// marked's own quote rule (lazy continuation lines included) finds its extent; the body it
		// lexed on the way is dropped with the inline work it queued, and lexed again without the `[!KIND]` line.
		// marked's types keep the lexer's tokenizer private; it is the one whose rules read this lexer's state.
		const lexer = this.lexer as unknown as { readonly tokenizer: Tokenizer };
		const queued = this.lexer.inlineQueue.length;
		const quote = lexer.tokenizer.blockquote(blank ? src.slice(0, blank.index + 1) : src);
		this.lexer.inlineQueue.length = queued;
		if (!quote) return undefined;
		const nl = quote.text.indexOf("\n");
		const body = nl === -1 ? "" : quote.text.slice(nl + 1);
		return makeDirective(this.lexer, name, quote.raw, match[2].trim(), body, false);
	},
};

const DETAILS_OPEN = /^ {0,3}<details(?:\s[^>]*)?>/i;
const SUMMARY = /^[ \t]*<summary(?:\s[^>]*)?>(.*?)<\/summary>/i;
const DETAILS_TAG = /<(\/?)details(?:\s[^>]*)?>/gi;

/** HTML `<details>`, its `<summary>` on the opener line or the next, as the fold `:::details Summary` is. */
const detailsExtension: TokenizerAndRendererExtension = {
	name: "details",
	level: "block",
	childTokens: ["titleTokens", "tokens"],
	tokenizer(this: TokenizerThis, src) {
		const open = DETAILS_OPEN.exec(src);
		if (!open) return undefined;
		let pos = open[0].length;
		let stop = lineEnd(src, pos);
		let summary = SUMMARY.exec(src.slice(pos, stop));
		if (!summary && src.slice(pos, stop).trim() === "" && stop < src.length) {
			const below = stop + 1;
			const belowStop = lineEnd(src, below);
			summary = SUMMARY.exec(src.slice(below, belowStop));
			if (summary) {
				pos = below;
				stop = belowStop;
			}
		}
		let title = "";
		if (summary) {
			title = summary[1].trim();
			pos += summary[0].length;
		}
		const bodyStart = pos;
		let depth = 1;
		let fence: Fence | undefined;
		// The rest of the opener (or summary) line is body text, never a fence.
		let lineStart = false;
		while (pos < src.length) {
			const line = src.slice(pos, stop);
			const opened = fence || !lineStart ? undefined : fenceOpener(line);
			if (fence) {
				if (closesFence(line, fence)) fence = undefined;
			} else if (opened) {
				fence = opened;
			} else {
				DETAILS_TAG.lastIndex = 0;
				for (let tag = DETAILS_TAG.exec(line); tag; tag = DETAILS_TAG.exec(line)) {
					depth += tag[1] ? -1 : 1;
					if (depth === 0) {
						const end = nextLine(src, stop);
						return makeDirective(
							this.lexer,
							"details",
							src.slice(0, end),
							title,
							src.slice(bodyStart, pos + tag.index),
							true,
						);
					}
				}
			}
			pos = nextLine(src, stop);
			stop = lineEnd(src, pos);
			lineStart = true;
		}
		return makeDirective(this.lexer, "details", src, title, src.slice(bodyStart), false);
	},
};

const TAG_NAMES = Object.keys(INLINE_TAGS).join("|");
const TAG = new RegExp(`^\\[(${TAG_NAMES})\\]`, "i");
const TAG_SCAN = new RegExp(`\\[(?:${TAG_NAMES})\\]`, "i");

/**
 * Inside a link label or an image's alt text an inline tag or chip draws as the text it was
 * written as: a chip is no link inside a link, and alt text is plain.
 */
let labelDepth = 0;

/**
 * `[INFERENCE]` and the other {@link INLINE_TAGS}: a tag unless it is a link's
 * label (followed by `(` or `[`) or a reference definition of its name exists.
 * Code spans and code blocks never reach it.
 */
const inlineTagExtension: TokenizerAndRendererExtension = {
	name: "tag",
	level: "inline",
	start(src) {
		const at = src.search(TAG_SCAN);
		return at < 0 ? undefined : at;
	},
	tokenizer(this: TokenizerThis, src) {
		const match = TAG.exec(src);
		if (!match) return undefined;
		const after = src[match[0].length];
		if (after === "(" || after === "[") return undefined;
		const name = match[1].toLowerCase();
		if (this.lexer.tokens.links[name]) return undefined;
		return { type: "tag", raw: match[0], name };
	},
	renderer(token) {
		if (labelDepth > 0) return escapeHtml(token.raw);
		const { name } = token as InlineTagToken;
		const tag = INLINE_TAGS[name];
		return `<span class="md-tag" data-tone="${tag.tone}">${escapeHtml(tag.label)}</span>`;
	},
};

/** The SDK's chip rule: its hint and tokenizer read nothing but their arguments. */
const sdkLocations = sdkLocationExtension as SdkTokenizerExtension;

/**
 * File:line chips (`src/foo.ts:42`, `` `a/b.rs:3:7` ``): the SDK's own rule. A chip is an inert
 * span holding the file name and line, the whole location in its title and `data-loc`.
 */
const locationExtension: TokenizerAndRendererExtension = {
	name: "location",
	level: "inline",
	start(src) {
		return sdkLocations.startFrom?.call(this as never, src, 0);
	},
	tokenizer(src, tokens) {
		return sdkLocations.tokenizer.call(this as never, src, tokens as never) as
			| Tokens.Generic
			| undefined;
	},
	renderer(token) {
		const location = token as unknown as LocationToken;
		const text = escapeHtml(location.text);
		if (labelDepth > 0) return location.code ? `<code>${text}</code>` : text;
		// The compact label leaves out the directories; the title keeps the whole location.
		const label = escapeHtml(location.text.slice(location.path.lastIndexOf("/") + 1));
		return `<span class="md-loc" data-loc="${text}" title="${text}"><span class="md-loc-label">${label}</span></span>`;
	},
};

/** One file section of a diff fence: its path, then every line in its class. */
function diffSectionHtml(section: DiffSection): string {
	let out =
		section.path === undefined ? "" : `<p class="md-diff-file">${escapeHtml(section.path)}</p>`;
	out += "<pre><code>";
	// Each line is its own block row ending in its newline, so a copy of the block is the diff as written.
	for (const line of section.lines) {
		out += `<span class="md-diff-line" data-kind="${line.kind}">${escapeHtml(line.text)}\n</span>`;
	}
	return `${out}</code></pre>`;
}

/**
 * Lines that open a directive and would otherwise continue the construct `src` starts with as a lazy
 * line: the source up to the first such line, or undefined when none does before the construct ends.
 * `maxIndent` is the deepest indent such a line may have (deeper belongs to a list item);
 * `blankEnds` stops at the first blank line (a quote or table), else at a blank line followed by an
 * unindented line that is not a list item (a list).
 */
function beforeLazyOpener(src: string, maxIndent: number, blankEnds: boolean): string | undefined {
	let pos = nextLine(src, lineEnd(src, 0));
	let afterBlank = false;
	while (pos < src.length) {
		const end = lineEnd(src, pos);
		const line = src.slice(pos, end);
		if (line.trim() === "") {
			if (blankEnds) return undefined;
			afterBlank = true;
		} else {
			const indent = /^ */.exec(line)?.[0].length ?? 0;
			if (indent <= maxIndent) {
				const opener = OPENER.exec(line);
				if (opener && directiveName(opener[2])) return src.slice(0, pos);
				if (afterBlank && !/^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/.test(line)) return undefined;
			}
			afterBlank = false;
		}
		pos = nextLine(src, end);
	}
	return undefined;
}

const LIST_START = /^( {0,3})(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/;

/** The web's markdown extension for rich blocks: `use` it on a `Marked` instance. */
export const richBlocks: MarkedExtension = {
	extensions: [
		directiveExtension,
		alertExtension,
		detailsExtension,
		inlineTagExtension,
		locationExtension,
	],
	tokenizer: {
		list(src) {
			const start = LIST_START.exec(src);
			if (start === null) return false;
			const cut = beforeLazyOpener(src, start[1].length, false);
			return cut === undefined ? false : Tokenizer.prototype.list.call(this, cut);
		},
		blockquote(src) {
			if (!/^ {0,3}>/.test(src)) return false;
			const cut = beforeLazyOpener(src, 3, true);
			return cut === undefined ? false : Tokenizer.prototype.blockquote.call(this, cut);
		},
		table(src) {
			if (!src.slice(0, lineEnd(src, 0)).includes("|")) return false;
			const cut = beforeLazyOpener(src, 3, true);
			return cut === undefined ? false : Tokenizer.prototype.table.call(this, cut);
		},
	},
	renderer: {
		code(token) {
			const language = token.lang?.match(/^\S*/)?.[0];
			if (!isDiffLanguage(language)) return false;
			return `<div class="md-diff">${diffSections(token.text, token.lang).map(diffSectionHtml).join("")}</div>\n`;
		},
		link(token) {
			labelDepth++;
			try {
				return Renderer.prototype.link.call(this, token);
			} finally {
				labelDepth--;
			}
		},
		image(token) {
			labelDepth++;
			try {
				return Renderer.prototype.image.call(this, token);
			} finally {
				labelDepth--;
			}
		},
	},
};
