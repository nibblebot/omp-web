/**
 * The web mirrors the SDK's rich block grammar on its own marked (text/rich-blocks.ts says why).
 * This pins the mirror to the SDK: the same vocabulary, and the same blocks, titles, closers,
 * groups, inline tags and chips found in the same text by the TUI's lexer and the web's.
 */
import { describe, expect, test } from "bun:test";
import {
	DIRECTIVES as SDK_DIRECTIVES,
	INLINE_TAGS as SDK_INLINE_TAGS,
	directiveName as sdkDirectiveName,
} from "@oh-my-pi/pi-tui/text/markdown/directives";
import { lexMarkdown } from "@oh-my-pi/pi-tui/text/markdown/lexer";
import { Marked } from "marked";
import { DIRECTIVES, INLINE_TAGS, directiveName, richBlocks } from "../../text/rich-blocks";

const web = new Marked().use(richBlocks);

interface Lexed {
	readonly type: string;
	readonly raw?: string;
	readonly tokens?: readonly Lexed[];
	readonly items?: readonly Lexed[];
	readonly titleTokens?: readonly Lexed[];
	readonly [key: string]: unknown;
}

/**
 * The rich blocks, tags and chips of a token tree, one line each, indented by nesting. A block's
 * source is compared without its trailing line breaks: which token the blank lines after a block
 * ride with is each marked's own (the web's keeps them on the block, so segments still rebuild the text).
 */
function outline(tokens: readonly Lexed[], depth = 0, out: string[] = []): string[] {
	const pad = "  ".repeat(depth);
	for (const token of tokens) {
		if (token.type === "directive") {
			out.push(
				`${pad}${String(token.name)}${token.implicit === true ? " (implicit)" : ""} title=${JSON.stringify(token.title)} closed=${String(token.closed)} raw=${JSON.stringify(token.raw?.replace(/\n+$/, ""))}`,
			);
			outline(token.titleTokens ?? [], depth + 1, out);
			outline(token.tokens ?? [], depth + 1, out);
			continue;
		}
		if (token.type === "tag" || token.type === "location") {
			out.push(`${pad}${token.type} ${JSON.stringify(token.raw)}`);
			continue;
		}
		outline(token.tokens ?? [], depth, out);
		for (const item of token.items ?? []) outline(item.tokens ?? [], depth, out);
	}
	return out;
}

const CORPUS = [
	// Callouts, titles, aliases, closer styles.
	":::note Title with **bold**\nbody\n:::\n\nafter",
	":::WARN [Bracketed title]\nx\n:::",
	"::: tip\nspaced opener\n:::",
	":::info\nflat closer\n:::\n:::danger\nnext\n:::",
	":::unknown\nnot a block\n:::",
	":::important\nmust\n:::\n\n:::insight Why\nbecause\n:::\n\n:::hint\nh\n:::\n\n:::caution\nc\n:::",
	"x:::note mid-line\n",
	// Nesting by fence length and colon lines in code.
	"::::tabs\n:::tab A\none\n:::\n:::tab B\ntwo\n:::\n::::\n",
	":::note\n:::tip\ninner\n:::\nstill note\n:::\nout",
	":::::columns\n::::column Left\n:::note\nn\n:::\n::::\n::::column Right\nr\n::::\n:::::",
	":::details\n```\n:::\n```\n:::\n",
	":::details\n~~~md\n:::note\n~~~\nafter fence\n:::",
	// Implicit groups.
	":::tab A\none\n:::\n\n:::tab B\ntwo\n:::\nafter",
	":::column\nl\n:::\n:::column\nr\n:::\n\n:::card One\nc\n:::",
	":::card Lone\nonly\n:::",
	// Unclosed blocks run to the end of their container.
	":::warning Still typing\n- a\n- b",
	"::::tabs\n:::tab A\none\n:::\n:::tab B\ntw",
	// Openers that interrupt a paragraph, a list, a quote and a table, and one indented under a list item.
	"intro\n:::tip\nx\n:::",
	"- a\n- b\n:::note\nx\n:::",
	"- a\n  :::note\n  x\n  :::\n",
	"> q\n:::note\nx\n:::",
	"| a | b |\n|---|---|\n| 1 | 2 |\n:::note\nx\n:::",
	// Blank-free text: each list, quote and table ends at its own opener, wherever the next one is.
	"- a\n# h\n> q\nlazy\n- b\n:::note\nx\n:::\n> c\n:::tip\ny\n:::\n| a |\n|---|\n| 1 |\n:::caution\nz\n:::\n- d\n  :::warning\n  in item\n  :::\n- e",
	// Alerts.
	"> [!WARNING] Careful\n> body\nlazy\n\npara",
	"> [!tip]\n> short",
	"> [!BANANA]\n> stays a quote",
	"> [!NOTE] Title only",
	// HTML folds.
	"<details>\n<summary>Logs</summary>\n\nThe **body**.\n\n</details>\n",
	"<details><summary>Inline</summary>body</details>\nafter",
	"<details>\n<details><summary>In</summary>x</details>\nouter\n</details>",
	"<details>\nunclosed",
	// List blocks.
	":::steps\n- ✓ one\n- ✗ two\n- ○ three\n- [x] task\n:::",
	":::timeline\n1. ✔ a\n2. ✘ b\n:::",
	":::stats\n- 12 ms → 8 ms · p50\n- 42 · files\n:::",
	":::tree\n- src/\n  - a.ts\n- README.md\n:::",
	// Inline tags.
	"I think [INFERENCE] it works, not [INFERENCE](x) or [inference][r].",
	"[Inference] at the start, `[INFERENCE]` in code.",
	"[INFERENCE]\n\n[inference]: https://example.com",
	// Chips.
	"see src/foo.ts:42 and `a/b.rs:3:7`, (c.ts:5), ./d/e.go:4-9 and f.py:108,234.",
	"text www.x.com/a.ts:3 and https://x.com/b.ts:4 and word.ts:6x and noext:3",
	"~/notes/a.md:2 and /abs/path.ts:9: done",
	"[a link to a/b.ts:3](https://x.y) and ![alt c.ts:4](i.png)",
	// Mixed with diff fences.
	"```diff src/a.ts\n@@ -1 +1 @@\n-a\n+b\n```\n\n:::note\nafter diff\n:::",
];

describe("rich block grammar", () => {
	test("the vocabulary and inline tags are the SDK's", () => {
		expect(DIRECTIVES).toEqual(SDK_DIRECTIVES);
		expect(INLINE_TAGS).toEqual(SDK_INLINE_TAGS);
		const words = [
			...Object.keys(SDK_DIRECTIVES),
			"info",
			"hint",
			"warn",
			"danger",
			"error",
			"fold",
			"timeline",
			"metrics",
			"grid",
			"NOTE",
			"Tip",
			"callout",
			"tabset",
			"",
		];
		for (const word of words) expect(directiveName(word)).toBe(sdkDirectiveName(word));
	});

	test.each(CORPUS)("finds what the SDK's lexer finds in %j", (src) => {
		const found = outline(web.lexer(src) as unknown as Lexed[]);
		expect(found).toEqual(outline(lexMarkdown(src) as unknown as Lexed[]));
	});

	test("the corpus covers every block kind, alerts, folds, tags and chips", () => {
		const all = CORPUS.flatMap((src) => outline(web.lexer(src) as unknown as Lexed[])).join("\n");
		for (const name of Object.keys(DIRECTIVES)) expect(all).toContain(`${name} `);
		expect(all).toContain("(implicit)");
		expect(all).toContain("closed=false");
		expect(all).toContain('tag "[INFERENCE]"');
		expect(all).toContain('location "src/foo.ts:42"');
	});
});
