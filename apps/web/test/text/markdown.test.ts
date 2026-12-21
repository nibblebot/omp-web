import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { EMBED_KEY } from "../../text/embeds";
import type {
	highlightCode as HighlightCode,
	highlightCodeRaw as HighlightCodeRaw,
	highlightLines as HighlightLines,
	languageForPath as LanguageForPath,
	loadHighlighter as LoadHighlighter,
} from "../../text/highlight";
import type {
	getMarkdownSanitizer as GetMarkdownSanitizer,
	renderMarkdown as RenderMarkdown,
	createStreamSplitter as CreateStreamSplitter,
	splitEmbedBlocks as SplitEmbedBlocks,
} from "../../text/markdown";

// ---------------------------------------------------------------------------
// Minimal DOM double.
//
// Bun's test runner has no DOM, and dompurify refuses to sanitize without one
// (isSupported is false, so `DOMPurify.sanitize` is undefined), which would
// leave renderMarkdown untestable. This double implements just the surface
// dompurify's string path touches: a node tree with prototype accessors, a
// document-order NodeIterator, an HTML tokenizer that honors raw-text elements
// and quoted attributes, and an HTML serializer. It is NOT a browser DOM or a
// spec HTML parser: no layout, shadow roots or document fragments, no
// implied-tag or foreign-content parsing, and only the common named entities
// decode — deliberately scoped to the fixed inputs below, where the `removed`
// assertions fail loudly if the double ever stops handing dompurify the
// dangerous node it must strip.
// ---------------------------------------------------------------------------
const HTML_NS = "http://www.w3.org/1999/xhtml";
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const COMMENT_NODE = 8;
const DOCUMENT_NODE = 9;

const VOID_TAGS: Record<string, true> = {
	area: true,
	base: true,
	br: true,
	col: true,
	embed: true,
	hr: true,
	img: true,
	input: true,
	link: true,
	meta: true,
	param: true,
	source: true,
	track: true,
	wbr: true,
};

/** Elements whose content the tokenizer must swallow as text, closing tag included. */
const RAW_TEXT_TAGS: Record<string, true> = {
	script: true,
	style: true,
	textarea: true,
	title: true,
	xmp: true,
	iframe: true,
	noembed: true,
	noframes: true,
	plaintext: true,
};

class MinAttr {
	value: string;
	constructor(
		readonly name: string,
		value: string,
		readonly namespaceURI: string | null = null,
	) {
		this.value = value;
	}
}

class MinNode {
	#type: number;
	#name: string;
	#owner: MinDocument | null;
	#parent: MinNode | null = null;
	#children: MinNode[] = [];

	constructor(type: number, name: string, owner: MinDocument | null) {
		this.#type = type;
		this.#name = name;
		this.#owner = owner;
	}

	get nodeType(): number {
		return this.#type;
	}
	get nodeName(): string {
		return this.#name;
	}
	get ownerDocument(): MinDocument | null {
		return this.#owner;
	}
	get parentNode(): MinNode | null {
		return this.#parent;
	}
	get childNodes(): MinNode[] {
		return this.#children;
	}
	get firstChild(): MinNode | null {
		return this.#children[0] ?? null;
	}
	get nextSibling(): MinNode | null {
		const parent = this.#parent;
		if (!parent) return null;
		const index = parent.#children.indexOf(this);
		return index === -1 ? null : (parent.#children[index + 1] ?? null);
	}
	get firstElementChild(): MinElement | null {
		for (const child of this.#children) if (child instanceof MinElement) return child;
		return null;
	}
	get textContent(): string {
		let out = "";
		for (const child of this.#children) out += child.textContent;
		return out;
	}
	hasChildNodes(): boolean {
		return this.#children.length > 0;
	}
	appendChild(node: MinNode): MinNode {
		return this.insertBefore(node, null);
	}
	insertBefore(node: MinNode, reference: MinNode | null): MinNode {
		const index = reference === null ? this.#children.length : this.#children.indexOf(reference);
		if (index === -1) throw new Error("reference node is not a child");
		node.#parent?.removeChild(node);
		node.#parent = this;
		if (this.#owner) node.#adopt(this.#owner);
		this.#children.splice(index, 0, node);
		return node;
	}
	removeChild(node: MinNode): MinNode {
		const index = this.#children.indexOf(node);
		if (index === -1) throw new Error("node is not a child");
		this.#children.splice(index, 1);
		node.#parent = null;
		return node;
	}
	#adopt(owner: MinDocument): void {
		this.#owner = owner;
		for (const child of this.#children) child.#adopt(owner);
	}
}

class MinText extends MinNode {
	#data: string;
	constructor(data: string, owner: MinDocument | null = null) {
		super(TEXT_NODE, "#text", owner);
		this.#data = data;
	}
	get data(): string {
		return this.#data;
	}
	get textContent(): string {
		return this.#data;
	}
}

class MinComment extends MinNode {
	#data: string;
	constructor(data: string, owner: MinDocument | null = null) {
		super(COMMENT_NODE, "#comment", owner);
		this.#data = data;
	}
	get data(): string {
		return this.#data;
	}
	get textContent(): string {
		return this.#data;
	}
}

class MinElement extends MinNode {
	#tag: string;
	#namespace: string;
	#attrs: MinAttr[] = [];

	constructor(tag: string, namespace: string = HTML_NS, owner: MinDocument | null = null) {
		super(ELEMENT_NODE, tag, owner);
		this.#tag = tag;
		this.#namespace = namespace;
	}
	get tagName(): string {
		return this.#tag;
	}
	get namespaceURI(): string {
		return this.#namespace;
	}
	get attributes(): MinAttr[] {
		return this.#attrs;
	}
	get children(): MinElement[] {
		return this.childNodes.filter((child): child is MinElement => child instanceof MinElement);
	}
	getAttribute(name: string): string | null {
		return this.#attr(name)?.value ?? null;
	}
	hasAttribute(name: string): boolean {
		return this.#attr(name) !== null;
	}
	setAttribute(name: string, value: string): void {
		this.setAttributeNS(null, name, value);
	}
	setAttributeNS(namespace: string | null, name: string, value: string): void {
		const existing = this.#attr(name);
		if (existing) existing.value = value;
		else this.#attrs.push(new MinAttr(name, value, namespace));
	}
	getAttributeNode(name: string): MinAttr | null {
		return this.#attr(name);
	}
	removeAttribute(name: string): void {
		const attr = this.#attr(name);
		if (attr) this.removeAttributeNode(attr);
	}
	removeAttributeNode(attr: MinAttr): MinAttr {
		const index = this.#attrs.indexOf(attr);
		if (index === -1) throw new Error("attribute is not on this element");
		this.#attrs.splice(index, 1);
		return attr;
	}
	#attr(name: string): MinAttr | null {
		for (const attr of this.#attrs) if (attr.name === name) return attr;
		return null;
	}
	get innerHTML(): string {
		return serializeChildren(this);
	}
}

class MinDocument extends MinNode {
	readonly implementation = {
		createHTMLDocument: (): MinDocument => new MinDocument(),
		// DOMPurify 3.5's support check looks for createDocument (its parser fallback).
		createDocument: (): MinDocument => new MinDocument(),
	};

	constructor() {
		super(DOCUMENT_NODE, "#document", null);
	}

	get documentElement(): MinElement | null {
		const child = this.childNodes.find((node): node is MinElement => node instanceof MinElement);
		return child ?? null;
	}
	get body(): MinElement | null {
		const html = this.documentElement;
		if (!html) return null;
		if (html.tagName === "body") return html;
		return html.children.find((child) => child.tagName === "body") ?? null;
	}
	createElement(name: string): MinElement {
		return new MinElement(name, HTML_NS, this);
	}
	createTextNode(data: string): MinText {
		return new MinText(data, this);
	}
	createComment(data: string): MinComment {
		return new MinComment(data, this);
	}
	getElementsByTagName(name: string): MinElement[] {
		return collectByTagName(this, name);
	}
	createNodeIterator(root: MinNode, whatToShow: number): MinNodeIterator {
		return new MinNodeIterator(root, whatToShow);
	}
}

type TrailStep = { node: MinNode; nextSibling: MinNode | null };

/**
 * `nextNode()` in document order, masked by `whatToShow`. dompurify removes
 * the node it just visited (sometimes after hoisting that node's children into
 * the parent), so the walk precomputes where it resumes instead of relying on
 * the visited node still being attached.
 */
class MinNodeIterator {
	readonly root: MinNode;
	readonly whatToShow: number;
	#started = false;
	#last: MinNode | null = null;
	#hoistedChild: MinNode | null = null;
	#trail: TrailStep[] = [];

	constructor(root: MinNode, whatToShow: number) {
		this.root = root;
		this.whatToShow = whatToShow;
	}

	nextNode(): MinNode | null {
		let candidate = this.#started ? this.#resume() : this.root;
		while (candidate && !this.#accepts(candidate)) candidate = this.#advance(candidate);
		if (!candidate) return null;
		this.#record(candidate);
		return candidate;
	}

	#resume(): MinNode | null {
		if (!this.#last) return null;
		if (this.#attached(this.#last)) return this.#advance(this.#last);
		const hoisted = this.#hoistedChild;
		if (hoisted && this.#attached(hoisted)) return hoisted;
		for (let index = this.#trail.length - 1; index >= 0; index--) {
			const step = this.#trail[index];
			if (!step || !this.#attached(step.node)) continue;
			if (step.nextSibling && this.#attached(step.nextSibling)) return step.nextSibling;
		}
		return null;
	}

	#advance(node: MinNode): MinNode | null {
		if (node.firstChild) return node.firstChild;
		let cursor: MinNode | null = node;
		while (cursor && cursor !== this.root) {
			if (cursor.nextSibling) return cursor.nextSibling;
			cursor = cursor.parentNode;
		}
		return null;
	}

	#record(node: MinNode): void {
		this.#started = true;
		this.#last = node;
		this.#hoistedChild = node.firstChild;
		this.#trail = [];
		for (let cursor: MinNode | null = node; cursor; cursor = cursor.parentNode) {
			this.#trail.push({ node: cursor, nextSibling: cursor.nextSibling });
			if (cursor === this.root) break;
		}
	}

	#attached(node: MinNode): boolean {
		for (let cursor: MinNode | null = node; cursor; cursor = cursor.parentNode) {
			if (cursor === this.root) return true;
		}
		return false;
	}

	#accepts(node: MinNode): boolean {
		return (this.whatToShow & (1 << (node.nodeType - 1))) !== 0;
	}
}

class MinDOMParser {
	parseFromString(html: string): MinDocument {
		const doc = new MinDocument();
		const htmlEl = doc.createElement("html");
		htmlEl.appendChild(doc.createElement("head"));
		htmlEl.appendChild(doc.createElement("body"));
		doc.appendChild(htmlEl);
		parseInto(doc.body as MinElement, html, doc);
		return doc;
	}
}

function collectByTagName(root: MinNode, name: string): MinElement[] {
	const wanted = name.toLowerCase();
	const found: MinElement[] = [];
	const walk = (node: MinNode): void => {
		for (const child of node.childNodes) {
			if (!(child instanceof MinElement)) continue;
			if (wanted === "*" || child.tagName === wanted) found.push(child);
			walk(child);
		}
	};
	walk(root);
	return found;
}

function parseInto(parent: MinNode, html: string, doc: MinDocument): void {
	const open: MinElement[] = [];
	const append = (node: MinNode): void => {
		(open[open.length - 1] ?? parent).appendChild(node);
	};
	const appendText = (text: string): void => {
		const decoded = decodeEntities(text);
		if (decoded !== "") append(doc.createTextNode(decoded));
	};
	let index = 0;
	while (index < html.length) {
		const lt = html.indexOf("<", index);
		if (lt === -1) {
			appendText(html.slice(index));
			break;
		}
		if (lt > index) appendText(html.slice(index, lt));
		if (html.startsWith("<!--", lt)) {
			const end = html.indexOf("-->", lt + 4);
			append(doc.createComment(html.slice(lt + 4, end === -1 ? html.length : end)));
			index = end === -1 ? html.length : end + 3;
			continue;
		}
		if (html.startsWith("<!", lt) || html.startsWith("<?", lt)) {
			const end = html.indexOf(">", lt);
			index = end === -1 ? html.length : end + 1;
			continue;
		}
		const gt = findTagEnd(html, lt);
		if (gt === -1) {
			appendText(html.slice(lt));
			break;
		}
		const raw = html.slice(lt + 1, gt);
		if (raw.startsWith("/")) {
			const name = raw.slice(1).trim().toLowerCase();
			for (let depth = open.length - 1; depth >= 0; depth--) {
				if (open[depth]?.tagName === name) {
					open.length = depth;
					break;
				}
			}
			index = gt + 1;
			continue;
		}
		const selfClosing = raw.endsWith("/");
		const inner = selfClosing ? raw.slice(0, -1) : raw;
		const nameMatch = /^[^\s/>]+/.exec(inner);
		if (nameMatch === null) {
			appendText(html.slice(lt, gt + 1));
			index = gt + 1;
			continue;
		}
		const name = nameMatch[0].toLowerCase();
		const element = doc.createElement(name);
		parseAttributes(element, inner.slice(nameMatch[0].length));
		append(element);
		index = gt + 1;
		if (!selfClosing && RAW_TEXT_TAGS[name]) {
			const close = html.toLowerCase().indexOf(`</${name}`, index);
			const textEnd = close === -1 ? html.length : close;
			if (textEnd > index) element.appendChild(doc.createTextNode(html.slice(index, textEnd)));
			const closeEnd = close === -1 ? -1 : html.indexOf(">", close);
			index = closeEnd === -1 ? html.length : closeEnd + 1;
			continue;
		}
		if (!selfClosing && !VOID_TAGS[name]) open.push(element);
	}
}

function findTagEnd(html: string, from: number): number {
	let quote: string | null = null;
	for (let index = from; index < html.length; index++) {
		const char = html[index];
		if (quote) {
			if (char === quote) quote = null;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			continue;
		}
		if (char === ">") return index;
	}
	return -1;
}

const ATTRIBUTE = /\s*([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/g;

function parseAttributes(element: MinElement, text: string): void {
	for (const match of text.matchAll(ATTRIBUTE)) {
		const name = match[1]!.toLowerCase();
		const value = match[2] ?? match[3] ?? match[4] ?? "";
		element.setAttribute(name, decodeEntities(value));
	}
}

function decodeEntities(text: string): string {
	return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body: string) => {
		if (body === "amp") return "&";
		if (body === "lt") return "<";
		if (body === "gt") return ">";
		if (body === "quot") return '"';
		if (body === "apos") return "'";
		if (body === "nbsp") return "\u00a0";
		if (body.startsWith("#")) {
			const hex = body[1] === "x" || body[1] === "X";
			const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
			if (!Number.isNaN(code) && code > 0) return String.fromCodePoint(code);
		}
		return match;
	});
}

function serializeChildren(node: MinNode): string {
	let out = "";
	for (const child of node.childNodes) out += serializeNode(child);
	return out;
}

function serializeNode(node: MinNode): string {
	if (node instanceof MinText) return escapeText(node.data);
	if (node instanceof MinComment) return `<!--${node.data}-->`;
	if (node instanceof MinElement) {
		const attrs = node.attributes
			.map((attr) => ` ${attr.name}="${escapeAttr(attr.value)}"`)
			.join("");
		const open = `<${node.tagName}${attrs}>`;
		if (VOID_TAGS[node.tagName]) return open;
		return `${open}${serializeChildren(node)}</${node.tagName}>`;
	}
	return serializeChildren(node);
}

function escapeText(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

const NODE_FILTER = {
	SHOW_ALL: 0xffffffff,
	SHOW_ELEMENT: 1,
	SHOW_ATTRIBUTE: 2,
	SHOW_TEXT: 4,
	SHOW_CDATA_SECTION: 8,
	SHOW_ENTITY_REFERENCE: 16,
	SHOW_ENTITY: 32,
	SHOW_PROCESSING_INSTRUCTION: 64,
	SHOW_COMMENT: 128,
	SHOW_DOCUMENT: 256,
	SHOW_DOCUMENT_TYPE: 512,
	SHOW_DOCUMENT_FRAGMENT: 1024,
	SHOW_NOTATION: 2048,
};

/** Install the double as `globalThis.window`; restore only while still owned. */
function installMinimalDom(): () => void {
	const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
	const window = {
		document: new MinDocument(),
		DOMParser: MinDOMParser,
		Node: MinNode,
		Element: MinElement,
		NodeFilter: NODE_FILTER,
		HTMLFormElement: class HTMLFormElement {},
		NamedNodeMap: class NamedNodeMap {},
	} as unknown as Window & typeof globalThis;
	const installed: PropertyDescriptor = {
		value: window,
		writable: true,
		enumerable: true,
		configurable: true,
	};
	Object.defineProperty(globalThis, "window", installed);
	return () => {
		const current = Object.getOwnPropertyDescriptor(globalThis, "window");
		if (
			current?.value !== window ||
			current.writable !== installed.writable ||
			current.enumerable !== installed.enumerable ||
			current.configurable !== installed.configurable
		) {
			return;
		}
		if (previous) Object.defineProperty(globalThis, "window", previous);
		else Reflect.deleteProperty(globalThis, "window");
	};
}

let restoreMinimalDom: (() => void) | undefined;
let renderMarkdown: typeof RenderMarkdown;
let createStreamSplitter: typeof CreateStreamSplitter;
let splitEmbedBlocks: typeof SplitEmbedBlocks;
let getMarkdownSanitizer: typeof GetMarkdownSanitizer;
let highlightCode: typeof HighlightCode;
let highlightCodeRaw: typeof HighlightCodeRaw;
let highlightLines: typeof HighlightLines;
let languageForPath: typeof LanguageForPath;
let loadHighlighter: typeof LoadHighlighter;

// Import in the hook after installing the DOM double so the first sanitizer
// creation sees this window, without mutating globals while collecting tests.
//
// The highlighter keeps its load state and caches per module instance, and any file that
// rendered a code card earlier in a shared process has already loaded it. This file needs the
// unloaded state, so it runs against private instances of both modules: markdown.ts reaches
// highlight.ts by its plain specifier, so that specifier is mocked to the private highlighter
// for the file and handed back to the shared instance afterwards.
type HighlightModule = typeof import("../../text/highlight");
type MarkdownModule = typeof import("../../text/markdown");
let sharedHighlight: HighlightModule | undefined;
let fileHighlight: HighlightModule | undefined;
beforeAll(async () => {
	restoreMinimalDom = installMinimalDom();
	sharedHighlight = await import("../../text/highlight");
	const highlightPath: string = "../../text/highlight.ts?fresh=markdown-test";
	const markdownPath: string = "../../text/markdown.ts?fresh=markdown-test";
	const privateHighlight: HighlightModule = await import(highlightPath);
	fileHighlight = privateHighlight;
	mock.module("../../text/highlight", () => privateHighlight);
	({ renderMarkdown, createStreamSplitter, getMarkdownSanitizer, splitEmbedBlocks } = (await import(
		markdownPath
	)) as MarkdownModule);
	({ highlightCode, highlightCodeRaw, highlightLines, languageForPath, loadHighlighter } =
		privateHighlight);
});
afterAll(() => {
	restoreMinimalDom?.();
	restoreMinimalDom = undefined;
	if (sharedHighlight !== undefined) {
		const shared = sharedHighlight;
		mock.module("../../text/highlight", () => shared);
		sharedHighlight = undefined;
		fileHighlight = undefined;
	}
});

/**
 * What the sanitizer stripped during its last run, as `element:<tag>` /
 * `attribute:<name>` entries. Asserting on it proves the dangerous markup was
 * really parsed and removed, which an output-only assertion cannot: a double
 * that silently dropped the node would produce the same clean output.
 */
function removedBySanitizer(): string[] {
	const DOMPurify = getMarkdownSanitizer();
	return DOMPurify.removed.map((entry) =>
		"element" in entry
			? `element:${entry.element.nodeName}`
			: `attribute:${entry.attribute?.name ?? "null"}`,
	);
}

describe("renderMarkdown", () => {
	test("<script> is stripped", () => {
		expect(renderMarkdown("safe <script>alert(1)</script> done")).toBe("<p>safe  done</p>\n");
		expect(removedBySanitizer()).toEqual(["element:script"]);
	});

	test("<img onerror=...> keeps the image but loses the handler", () => {
		const src = `look <img src="https://e/x.png" onerror="alert(1)">`;
		expect(renderMarkdown(src)).toBe('<p>look <img src="https://e/x.png"></p>\n');
		expect(removedBySanitizer()).toEqual(["attribute:onerror"]);
	});

	test("a javascript: href is neutralized", () => {
		const src = `<a href="javascript:alert(1)">click</a>`;
		expect(renderMarkdown(src)).toBe("<p><a>click</a></p>\n");
		expect(removedBySanitizer()).toEqual(["attribute:href"]);
	});

	test("benign markdown (emphasis, code) survives intact, and links open in a new tab", () => {
		const src = "*a* and `code <x>` and [link](https://example.com) and [top](#top)";
		expect(renderMarkdown(src)).toBe(
			'<p><em>a</em> and <code>code &lt;x&gt;</code> and <a href="https://example.com" target="_blank" rel="noopener noreferrer">link</a> and <a href="#top">top</a></p>\n',
		);
		expect(removedBySanitizer()).toEqual([]);
	});
});

describe("renderMarkdown wire-reference tokens", () => {
	// Citations become chips only after this sanitized HTML is mounted
	// (text/wire-ref-chips.ts reads text nodes); the markdown path must hand
	// the token through as plain text and never as markup.
	test("a citation token survives sanitization as text", () => {
		expect(renderMarkdown("see $$IMG1$$ and $$ATT2$$.")).toBe(
			"<p>see $$IMG1$$ and $$ATT2$$.</p>\n",
		);
		expect(removedBySanitizer()).toEqual([]);
	});

	test("raw HTML around a token is sanitized as before", () => {
		expect(renderMarkdown("cite $$IMG1$$ <script>alert(1)</script>")).toBe(
			"<p>cite $$IMG1$$ </p>\n",
		);
		expect(removedBySanitizer()).toEqual(["element:script"]);
		expect(renderMarkdown('cite $$IMG1$$ <img src="https://e/x.png" onerror="alert(1)">')).toBe(
			'<p>cite $$IMG1$$ <img src="https://e/x.png"></p>\n',
		);
		expect(removedBySanitizer()).toEqual(["attribute:onerror"]);
	});

	test("a token inside a code span stays source, not a citation", () => {
		expect(renderMarkdown("`$$IMG1$$`")).toBe("<p><code>$$IMG1$$</code></p>\n");
		expect(removedBySanitizer()).toEqual([]);
	});
});

describe("createStreamSplitter", () => {
	test("freezes a block once the next one has started", () => {
		const split = createStreamSplitter();
		expect(split("a")).toEqual({ frozen: [], tail: "a" });
		expect(split("a\n\nb")).toEqual({ frozen: ["a\n\n"], tail: "b" });
		expect(split("a\n\nb\n\nc")).toEqual({ frozen: ["a\n\n", "b\n\n"], tail: "c" });
	});

	test("blank lines after the open block do not freeze it", () => {
		const split = createStreamSplitter();
		expect(split("a\n\n")).toEqual({ frozen: [], tail: "a\n\n" });
	});

	test("does not split on blank lines inside a fenced code block", () => {
		const split = createStreamSplitter();
		const src = "```js\nconst a = 1;\n\nconst b = 2;\n```\n\nafter";
		expect(split(src)).toEqual({
			frozen: ["```js\nconst a = 1;\n\nconst b = 2;\n```\n\n"],
			tail: "after",
		});
	});

	test("unclosed fence keeps everything after the last frozen block in the tail", () => {
		const split = createStreamSplitter();
		const src = "intro\n\n```\nopen block\n\nstill open";
		expect(split(src)).toEqual({ frozen: ["intro\n\n"], tail: "```\nopen block\n\nstill open" });
	});

	test("a list with a blank line between items stays one open block", () => {
		const split = createStreamSplitter();
		expect(split("intro\n\n- a\n\n- b")).toEqual({ frozen: ["intro\n\n"], tail: "- a\n\n- b" });
		// An indented continuation after a blank line still belongs to the last item.
		expect(split("intro\n\n- a\n\n  more").tail).toBe("- a\n\n  more");
		// Unindented text after the blank line ends the list.
		expect(split("intro\n\n- a\n\nafter")).toEqual({
			frozen: ["intro\n\n", "- a\n\n"],
			tail: "after",
		});
	});

	test("frozen blocks plus the tail always rebuild the source, however it grows", () => {
		const doc = [
			"# Title\ntext under it\n\n",
			"1. one\n\n2. two\n\n",
			"| a | b |\n|---|---|\n| 1 | 2 |\n\n",
			"```ts\nlet x = 1;\n\nlet y = 2;\n```\n\n",
			"> quote\n> more\n\n",
			"para\r\nwith crlf\n\n",
			"- x\n  - nested\n\n",
			"end",
		].join("");
		const split = createStreamSplitter();
		let frozenAtEnd: readonly string[] = [];
		for (let i = 1; i <= doc.length; i++) {
			const src = doc.slice(0, i);
			const { frozen, tail } = split(src);
			expect(frozen.join("") + tail).toBe(src.replace(/\r\n?/g, "\n"));
			expect(frozen.every((segment) => segment.trim() !== "")).toBe(true);
			frozenAtEnd = frozen;
		}
		expect(frozenAtEnd).toHaveLength(8);
	});

	test("a block is never frozen before the text that could still join it has arrived", () => {
		// A bare "2" of "2. two" reads as a paragraph for a moment: it must not freeze the list above it.
		const docs = [
			"intro\n\n1. one\n\n2. two\n\n10. ten\n\n- bullet\n\n- more\n\n  indented\n\nend",
			"1. x\n\n   ```\n   code\n\n   more\n   ```\n\n2. y\n\n3. z\n\ntail text\n\n",
			"> a\nlazy\n\n> b\n\ntext\n\n",
			"<div>\nhi\n\n</div>\n\nafter\n\n",
			"- a\n  - b\n\n    c\n\n  - d\n- e\n\nend\n\n",
			"Setext\n======\n\nPara\n---\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nend\n\n",
			"text\n\n    indented code\n\n    more code\n\nafter\n\n",
			"- [ ] task\n- [x] done\n\n* star\n\n* star2\n\n+ plus\n\nend",
			"10. ten\n\n11. eleven\n\n100. hundred\n\nend",
			"1) paren\n\n2) two\n\nend",
		];
		for (const doc of docs) {
			// What a growing source froze must be what the finished source froze, block for block.
			const settled = createStreamSplitter()(doc).frozen;
			const split = createStreamSplitter();
			for (let i = 1; i <= doc.length; i++) {
				const { frozen, tail } = split(doc.slice(0, i));
				expect(frozen.join("") + tail).toBe(doc.slice(0, i));
				expect(frozen).toEqual(settled.slice(0, frozen.length));
			}
		}
	});

	test("the frozen list keeps its identity until a block freezes", () => {
		const split = createStreamSplitter();
		const first = split("a\n\nb").frozen;
		expect(split("a\n\nbc").frozen).toBe(first);
		expect(split("a\n\nbc\n\nd").frozen).not.toBe(first);
	});

	test("a source that no longer extends the frozen blocks starts over", () => {
		const split = createStreamSplitter();
		split("one\n\ntwo");
		expect(split("other\n\ntext")).toEqual({ frozen: ["other\n\n"], tail: "text" });
	});
});

describe("renderMarkdown cache", () => {
	test("a repeated source renders to the same sanitized string", () => {
		const src = "text <script>alert(1)</script> and *emphasis*";
		const first = renderMarkdown(src);
		expect(first).not.toContain("<script");
		expect(renderMarkdown(src)).toBe(first);
		expect(renderMarkdown(src, { cache: false })).toBe(first);
	});

	test("a long message renders to the HTML of its blocks rendered one by one", () => {
		const blocks = Array.from(
			{ length: 40 },
			(_, i) => `Paragraph ${i} with *emphasis* and some filler words to give it weight.\n\n`,
		);
		blocks.push("```ts\nconst answer = 42;\n```\n\n", "- one\n\n- two\n\n", "the end");
		// Render each block alone first, as the live stream does.
		const parts = blocks.map((block) => renderMarkdown(block));
		const whole = blocks.join("");
		expect(whole.length).toBeGreaterThan(1500);
		expect(renderMarkdown(whole)).toBe(parts.join(""));
		// The whole-source render takes the single sanitizer pass; both agree.
		expect(renderMarkdown(whole, { cache: false })).toBe(parts.join(""));
	});

	// The live stream renders each frozen block alone, so a settled long message finds its blocks cached.
	// Blocks that only make sense together must still render as the whole source does.
	const filler = Array.from(
		{ length: 30 },
		(_, i) => `Paragraph ${i} with *emphasis* and some filler words to give it weight.\n\n`,
	);
	const renderedAfterBlocks = (blocks: string[]): { whole: string; cached: string } => {
		const whole = blocks.join("");
		expect(whole.length).toBeGreaterThan(1500);
		const uncached = renderMarkdown(whole, { cache: false });
		for (const block of blocks) renderMarkdown(block);
		return { whole: uncached, cached: renderMarkdown(whole) };
	};

	test("a link reference defined in another block still resolves in a long message", () => {
		const { whole, cached } = renderedAfterBlocks([
			"See [the docs][d] for more.\n\n",
			...filler,
			"[d]: https://example.com\n",
		]);
		expect(whole).toContain(
			'<a href="https://example.com" target="_blank" rel="noopener noreferrer">the docs</a>',
		);
		expect(cached).toBe(whole);
	});

	test("an HTML block that spans blank lines stays in one piece in a long message", () => {
		const { whole, cached } = renderedAfterBlocks([
			"<div>\n<b>Logs</b>\n\nThe **body** text.\n\n</div>\n\n",
			...filler,
			"the end",
		]);
		expect(whole).toContain("<div>\n<b>Logs</b>");
		expect(cached).toBe(whole);
	});

	test("a fold or callout that spans blank lines stays in one piece in a long message", () => {
		const { whole, cached } = renderedAfterBlocks([
			"<details>\n<summary>Logs</summary>\n\nThe **body** text.\n\n</details>\n\n",
			":::note\nfirst\n\nsecond\n:::\n\n",
			...filler,
			"the end",
		]);
		expect(whole).toContain(
			'<details class="md-fold"><summary>Logs</summary><div class="md-fold-body"><p>The <strong>body</strong> text.</p>\n</div></details>',
		);
		expect(whole).toContain("<p>first</p>\n<p>second</p>\n</div>");
		expect(cached).toBe(whole);
	});
});

describe("highlightCode", () => {
	test("returns null until the library has loaded, then highlights", async () => {
		// Earlier tests in this file already started the file's highlighter loading, and the grammars
		// are cached once any file has loaded them, so the unloaded state only exists in a pair of
		// modules nothing else has touched: a private highlighter and a markdown renderer bound to it.
		const unloadedHighlightPath: string = "../../text/highlight.ts?fresh=unloaded-test";
		const unloadedMarkdownPath: string = "../../text/markdown.ts?fresh=unloaded-test";
		const unloaded: HighlightModule = await import(unloadedHighlightPath);
		mock.module("../../text/highlight", () => unloaded);
		try {
			const markdown: MarkdownModule = await import(unloadedMarkdownPath);
			// First call triggers the lazy load and renders plain.
			expect(unloaded.highlightCode("const a = 1;", "ts")).toBeNull();
			// A markdown render cached before the load must not outlive it.
			const fenced = 'before the load\n\n```json\n{"a": 1}\n```\n';
			const plain = markdown.renderMarkdown(fenced);
			expect(plain).not.toContain("hljs-");
			expect(markdown.renderMarkdown(fenced)).toBe(plain);
			await unloaded.loadHighlighter();
			const html = unloaded.highlightCode("const a = 1;", "ts");
			expect(html).toContain('<span class="hljs-keyword">const</span>');
			const highlighted = markdown.renderMarkdown(fenced);
			expect(highlighted).toContain("hljs-");
			expect(markdown.renderMarkdown(fenced)).toBe(highlighted);
		} finally {
			const own = fileHighlight;
			if (own !== undefined) mock.module("../../text/highlight", () => own);
		}
	});

	test("resolves aliases and returns null for unknown or missing languages", async () => {
		await loadHighlighter();
		for (const alias of [
			"sh",
			"shell",
			"zsh",
			"py",
			"tsx",
			"js",
			"jsx",
			"yml",
			"toml",
			"html",
			"c++",
			"golang",
			"rs",
		]) {
			expect(highlightCode("x", alias)).not.toBeNull();
		}
		expect(highlightCode("x", "klingon")).toBeNull();
		expect(highlightCode("x", undefined)).toBeNull();
		expect(highlightCode("x", "")).toBeNull();
	});

	test("escapes markup inside the code", async () => {
		await loadHighlighter();
		const html = highlightCode('<img src=x onerror="alert(1)">', "html");
		expect(html).not.toBeNull();
		expect(html).not.toContain("<img");
		expect(html).toContain("&lt;");
	});

	test("the raw variant is hljs output as is, and the safe one matches it for plain markup", async () => {
		await loadHighlighter();
		const raw = highlightCodeRaw('<img src=x onerror="alert(1)">', "html");
		expect(raw).not.toBeNull();
		// hljs escapes the code, so the raw HTML carries no element of its own.
		expect(raw).not.toContain("<img");
		expect(highlightCode('<img src=x onerror="alert(1)">', "html")).toBe(raw);
		expect(highlightCodeRaw("x", "klingon")).toBeNull();
	});

	test("repeat calls hit the cache and return an identical string", async () => {
		await loadHighlighter();
		const first = highlightCode("def f(): return 1", "python");
		expect(first).not.toBeNull();
		expect(highlightCode("def f(): return 1", "python")).toBe(first);
	});
});

describe("languageForPath", () => {
	test("maps extensions onto registered grammars", () => {
		const cases: Record<string, string> = {
			"a.ts": "typescript",
			"a/b/c.TSX": "typescript",
			"x.mts": "typescript",
			"x.cts": "typescript",
			"a.js": "javascript",
			"a.jsx": "javascript",
			"a.mjs": "javascript",
			"a.cjs": "javascript",
			"a.py": "python",
			"a.rs": "rust",
			"a.go": "go",
			"a.json": "json",
			"tsconfig.jsonc": "json",
			"a.yaml": "yaml",
			"a.yml": "yaml",
			"Cargo.toml": "ini",
			"a.ini": "ini",
			"a.css": "css",
			"a.html": "xml",
			"a.xml": "xml",
			"icon.svg": "xml",
			"a.sql": "sql",
			"a.diff": "diff",
			"a.patch": "diff",
			"README.md": "markdown",
			"a.c": "c",
			"a.h": "c",
			"a.cpp": "cpp",
			"a.cc": "cpp",
			"a.hpp": "cpp",
			"A.java": "java",
			"a.sh": "bash",
			"a.bash": "bash",
			"a.zsh": "bash",
			"/home/u/.zshrc": "bash",
			".gitconfig": "ini",
		};
		for (const [path, lang] of Object.entries(cases)) {
			expect(languageForPath(path)).toBe(lang);
		}
	});

	test("every mapped language is registered", async () => {
		await loadHighlighter();
		for (const path of ["a.ts", "a.js", "a.py", "a.toml", "a.svg", "a.hh", "a.zsh", "a.jsonc"]) {
			expect(highlightCode("x", languageForPath(path))).not.toBeNull();
		}
	});

	test("unknown, missing and extensionless names have no language", () => {
		for (const path of [
			"",
			"Makefile",
			"Dockerfile",
			".gitignore",
			"a.klingon",
			"dir.ts/noext",
			"a.constructor",
			"a.toString",
		]) {
			expect(languageForPath(path)).toBeUndefined();
		}
	});

	test("tolerates read selectors and archive members", () => {
		expect(languageForPath("src/a.ts:10-20")).toBe("typescript");
		expect(languageForPath("src/a.py:raw:5-9")).toBe("python");
		expect(languageForPath("bundle.zip:src/a.rs")).toBe("rust");
		expect(languageForPath("bundle.tar.gz:notes.md")).toBe("markdown");
	});
});

/** Every `<span ...>` is closed and nothing but spans nests. */
function balanced(html: string): boolean {
	let depth = 0;
	for (const m of html.matchAll(/<(\/?)span\b[^>]*>/g)) {
		depth += m[1] ? -1 : 1;
		if (depth < 0) return false;
	}
	return depth === 0;
}

describe("highlightLines", () => {
	test("returns null before load, for unknown languages and oversized input", async () => {
		await loadHighlighter();
		expect(highlightLines("x", undefined)).toBeNull();
		expect(highlightLines("x", "klingon")).toBeNull();
		expect(highlightLines("a\n".repeat(60_000), "ts")).toBeNull();
	});

	test("one entry per input line, trailing newline gives a final empty entry", async () => {
		await loadHighlighter();
		const lines = highlightLines("const a = 1;\nconst b = 2;\n", "ts");
		expect(lines).toHaveLength(3);
		expect(lines?.[0]).toContain('<span class="hljs-keyword">const</span>');
		expect(lines?.[1]).toContain('<span class="hljs-keyword">const</span>');
		expect(lines?.[2]).toBe("");
		expect(highlightLines("", "ts")).toEqual([""]);
	});

	test("a multi-line block comment stays colored on every row with balanced spans", async () => {
		await loadHighlighter();
		const code = "/**\n * doc\n\n */\nconst x = 1;";
		const lines = highlightLines(code, "ts");
		expect(lines).toHaveLength(5);
		for (const line of lines ?? []) expect(balanced(line)).toBe(true);
		// Each comment row, including the blank one, is wrapped in the comment span.
		for (const i of [0, 1, 2, 3]) expect(lines?.[i]).toMatch(/^<span class="hljs-comment">/);
		expect(lines?.[1]).toContain(" * doc");
		expect(lines?.[4]).toContain('<span class="hljs-keyword">const</span>');
	});

	test("a multi-line template string and python docstring keep the string span per row", async () => {
		await loadHighlighter();
		const ts = highlightLines("const s = `a\nb\nc`;", "ts");
		expect(ts).toHaveLength(3);
		expect(ts?.[1]).toBe('<span class="hljs-string">b</span>');
		for (const line of ts ?? []) expect(balanced(line)).toBe(true);
		const py = highlightLines('"""doc\nmore\n"""\nx = 1', "python");
		expect(py).toHaveLength(4);
		expect(py?.[1]).toBe('<span class="hljs-string">more</span>');
		for (const line of py ?? []) expect(balanced(line)).toBe(true);
	});

	test("joined lines equal the whole-text highlight and markup stays escaped", async () => {
		await loadHighlighter();
		const code = '<img src=x onerror="alert(1)">\n<!-- c\nd -->\n<b>x</b>';
		const lines = highlightLines(code, "html");
		expect(lines).toHaveLength(4);
		for (const line of lines ?? []) {
			expect(balanced(line)).toBe(true);
			expect(line).not.toContain("<img");
			expect(line).not.toContain("<b>");
		}
		const flat = (lines ?? []).join("\n").replace(/<\/?span\b[^>]*>/g, "");
		const whole = (highlightCode(code, "html") ?? "").replace(/<\/?span\b[^>]*>/g, "");
		expect(flat).toBe(whole);
	});

	test("repeat calls hit the cache and return the same array", async () => {
		await loadHighlighter();
		const first = highlightLines("x = 1\ny = 2", "py");
		expect(first).not.toBeNull();
		expect(highlightLines("x = 1\ny = 2", "py")).toBe(first);
	});
});

describe("renderMarkdown code fences", () => {
	test("a closed fence is highlighted and keeps the language-x shape", async () => {
		await loadHighlighter();
		const html = renderMarkdown("```ts\nconst a = 1;\n```\n");
		expect(html).toContain('<pre><code class="language-ts">');
		expect(html).toContain("hljs-keyword");
	});

	test("an open (unterminated) fence renders exactly as plain", async () => {
		await loadHighlighter();
		const html = renderMarkdown("```ts\nconst a = 1;\n");
		expect(html).toBe('<pre><code class="language-ts">const a = 1;\n</code></pre>\n');
	});

	test("a fence closed by a shorter fence stays open", async () => {
		await loadHighlighter();
		const html = renderMarkdown("````ts\nconst a = 1;\n```\n");
		expect(html).not.toContain("hljs-");
	});

	test("tilde fences close with tildes", async () => {
		await loadHighlighter();
		expect(renderMarkdown("~~~ts\nconst a = 1;\n~~~\n")).toContain("hljs-keyword");
		expect(renderMarkdown("~~~ts\nconst a = 1;\n")).not.toContain("hljs-");
	});

	test("unknown or missing language renders plain", async () => {
		await loadHighlighter();
		expect(renderMarkdown("```klingon\nconst a = 1;\n```\n")).toBe(
			'<pre><code class="language-klingon">const a = 1;\n</code></pre>\n',
		);
		expect(renderMarkdown("```\nconst a = 1;\n```\n")).toBe(
			"<pre><code>const a = 1;\n</code></pre>\n",
		);
	});

	test("markup inside a highlighted fence stays escaped", async () => {
		await loadHighlighter();
		const html = renderMarkdown('```html\n<img src=x onerror="alert(1)">\n```\n');
		expect(html).toContain("hljs-");
		expect(html).not.toContain("<img");
		expect(removedBySanitizer()).toEqual([]);
	});
});

describe("renderMarkdown embeds", () => {
	const embedsOn = { embeds: "render" } as const;

	test("an <img> alone on its line becomes a placeholder with its data, only when embeds are on", () => {
		const src = `look:\n\n<img src="shot.png" alt="the page" width="50%" height="120">\n`;
		expect(renderMarkdown(src, embedsOn)).toBe(
			`<p>look:</p>\n<div class="md-embed" data-embed-key="${EMBED_KEY}" data-embed="img" data-src="shot.png" data-label="the page" data-width="50%" data-height="120px"><span class="md-embed-label">the page</span></div>\n`,
		);
		// Embeds off: the same text is ordinary sanitized HTML, as before.
		expect(renderMarkdown(src)).toBe(
			'<p>look:</p>\n<img src="shot.png" alt="the page" width="50%" height="120">\n',
		);
	});

	test("an <iframe> alone on its line, closed or not, is a placeholder whose label is its title", () => {
		const html = renderMarkdown(
			`<iframe src="https://example.com/a?x=1&y=2" title="Docs"></iframe>\n`,
			embedsOn,
		);
		expect(html).toContain('data-embed="iframe"');
		expect(html).toContain('data-src="https://example.com/a?x=1&amp;y=2"');
		expect(html).toContain('data-label="Docs"');
		expect(renderMarkdown(`<iframe src="page.html">\n`, embedsOn)).toContain(
			'data-src="page.html"',
		);
		expect(html).not.toContain("<iframe");
	});

	test("an embed line that interrupts a paragraph is its own block", () => {
		const html = renderMarkdown(`before\n<img src="a.png" alt="a">\nafter`, embedsOn);
		expect(html).toBe(
			`<p>before</p>\n<div class="md-embed" data-embed-key="${EMBED_KEY}" data-embed="img" data-src="a.png" data-label="a"><span class="md-embed-label">a</span></div>\n<p>after</p>\n`,
		);
	});

	test("an embed inside a list item is still an embed", () => {
		expect(renderMarkdown(`- item\n\n  <img src="a.png" alt="a">\n`, embedsOn)).toContain(
			"md-embed",
		);
	});

	test("a tag that is not alone on its line, or inside a fence, is no embed", () => {
		for (const src of [
			`caption <img src="a.png" alt="a">`,
			`<img src="a.png" alt="a"> caption`,
			'```html\n<img src="a.png" alt="a">\n```',
			`    <img src="a.png" alt="a">`,
			`<img alt="no source">`,
		]) {
			expect(renderMarkdown(src, embedsOn)).not.toContain("md-embed");
		}
	});

	test("sizes keep only the units the prompt names", () => {
		const html = renderMarkdown(
			`<img src="a.png" width="30vw" height="calc(100% - 1px)">\n<img src="b.png" width="0" height="-3">\n<img src="c.png" width="2em" height="10ch">\n`,
			embedsOn,
		);
		expect(html).toContain('data-src="a.png" data-label="" data-width="30vw">');
		expect(html).toContain('data-src="b.png" data-label=""><');
		expect(html).toContain('data-width="2em" data-height="10ch"');
	});

	test("attributes that would run code never reach the output", () => {
		const html = renderMarkdown(
			`<img src="a.png" alt="a" onload="alert(1)" srcdoc="<b>x</b>">\n<iframe src="javascript:alert(1)" title="x" onload="alert(2)" srcdoc="<script>1</script>"></iframe>\n`,
			embedsOn,
		);
		expect(html).not.toMatch(/onload|srcdoc|<iframe|<img/i);
		// A javascript: source is data in a placeholder; chat/embeds.ts refuses to load it.
		expect(html).toContain('data-src="javascript:alert(1)"');
	});

	test("a placeholder the model writes by hand is only a div the sanitizer allows", () => {
		const html = renderMarkdown(
			`<div class="md-embed" data-embed="iframe" data-src="x" onclick="alert(1)">y</div>`,
			embedsOn,
		);
		expect(html).not.toContain("onclick");
		expect(removedBySanitizer()).toEqual(["attribute:onclick"]);
	});

	test("the embeds cache never serves a plain render and the reverse", () => {
		const src = `<img src="cache.png" alt="c">\n`;
		const plain = renderMarkdown(src);
		const embed = renderMarkdown(src, embedsOn);
		expect(embed).toContain("md-embed");
		expect(plain).not.toContain("md-embed");
		expect(renderMarkdown(src)).toBe(plain);
		expect(renderMarkdown(src, embedsOn)).toBe(embed);
	});

	test("held text draws no embed line and no half tag", () => {
		const hold = { embeds: "hold", cache: false } as const;
		expect(renderMarkdown(`done\n<img src="a.png" alt="a">\n`, hold)).toBe("<p>done</p>\n");
		for (const partial of [
			"<",
			"<i",
			"<im",
			"<img",
			`<img src="a.p`,
			"<ifra",
			`<iframe src="x" title="y`,
		]) {
			const html = renderMarkdown(`text\n${partial}`, hold);
			expect(html).not.toContain("&lt;im");
			expect(html).not.toContain("&lt;if");
			expect(html).not.toContain("md-embed");
		}
		// `<`, `<i` and a tag that turns out to be something else are ordinary text again.
		expect(renderMarkdown("a <i>b</i>", hold)).toBe("<p>a <i>b</i></p>\n");
		expect(renderMarkdown(`<img src="a.png"> trailing\nnext`, hold)).toContain("trailing");
	});
});

describe("renderMarkdown styling", () => {
	test("a <style> block is stripped", () => {
		expect(renderMarkdown("intro\n\n<style>.md-embed{position:fixed;inset:0}</style>")).toBe(
			"<p>intro</p>\n",
		);
		expect(removedBySanitizer()).toEqual(["element:style"]);
	});

	test("style attributes are stripped, so model markup cannot move an embed or set its size variables", () => {
		const html = renderMarkdown(
			`<div class="md-embed" style="--embed-w:9999px;position:fixed" data-embed="img" data-src="a.png">x</div>`,
			{ embeds: "render" },
		);
		expect(html).not.toMatch(/style=|position:fixed|--embed-w/i);
		expect(removedBySanitizer()).toEqual(["attribute:style"]);
		expect(renderMarkdown(`<p style="color:red">y</p>`)).toBe("<p>y</p>");
	});

	test("markdown output that carries no style is untouched: tables keep align, fences keep classes", () => {
		const html = renderMarkdown("| a | b |\n|:-:|--|\n| 1 | 2 |\n\n```ts\nlet x = 1;\n```");
		expect(html).toContain('align="center"');
		expect(html).toContain('<pre><code class="language-ts">');
		expect(removedBySanitizer()).toEqual([]);
	});
});

describe("renderMarkdown forged embed placeholders", () => {
	test("a placeholder the markdown wrote carries the page's key; one written by hand never can", () => {
		const real = renderMarkdown(`<img src="a.png" alt="a">`, { embeds: "render" });
		expect(real).toContain(`data-embed-key="${EMBED_KEY}"`);
		expect(EMBED_KEY).toMatch(/^[0-9a-f-]{36}$/);
		const forged = renderMarkdown(
			`<div class="md-embed fixed inset-0" data-embed="iframe" data-src="https://evil.example/" data-embed-key="guess">x</div>`,
			{ embeds: "render" },
		);
		expect(forged).toContain('data-embed="iframe"');
		expect(forged).not.toContain(EMBED_KEY);
		const missing = renderMarkdown(
			`<div class="md-embed" data-embed="img" data-src="a.png">x</div>`,
			{
				embeds: "render",
			},
		);
		expect(missing).not.toContain("data-embed-key");
	});

	test("popover attributes and <dialog> are stripped, so no markup reaches the top layer", () => {
		const html = renderMarkdown(
			`<div popover="manual" id="p" class="md-embed" data-embed="iframe" data-src="https://evil.example/">x</div>`,
			{ embeds: "render" },
		);
		expect(html).not.toContain("popover");
		expect(removedBySanitizer()).toEqual(["attribute:popover"]);
		expect(
			renderMarkdown(
				`<button popovertarget="p" popovertargetaction="show" command="show-popover" commandfor="p">go</button>`,
			),
		).toBe("<p><button>go</button></p>\n");
		expect(removedBySanitizer().sort()).toEqual([
			"attribute:command",
			"attribute:commandfor",
			"attribute:popovertarget",
			"attribute:popovertargetaction",
		]);
		expect(renderMarkdown("intro\n\n<dialog open>hi</dialog>")).not.toContain("dialog");
		expect(removedBySanitizer()).toEqual(["element:dialog"]);
	});

	test("a forged placeholder nested in a [popover] is inert markup in a div with no popover", () => {
		const html = renderMarkdown(
			`<div popover class="md-embed" data-embed="iframe" data-src="x"><div class="md-embed" data-embed="iframe" data-src="y">z</div></div>`,
			{ embeds: "render" },
		);
		expect(html).not.toMatch(/popover|data-embed-key/);
	});
});

describe("splitEmbedBlocks", () => {
	test("a message with embed lines splits into blocks that concatenate back to it", () => {
		const src = `Intro.\n\n<img src="a.png" alt="a">\n\n\`\`\`ts\nlet x = 1;\n\`\`\`\n\n<iframe src="p.html" title="p"></iframe>\n\nEnd`;
		const blocks = splitEmbedBlocks(src);
		expect(blocks.length).toBeGreaterThan(3);
		expect(blocks.join("")).toBe(src);
		expect(blocks.filter((block) => block.startsWith("<"))).toHaveLength(2);
	});

	test("text with no embed line, reference links or raw html blocks stays whole", () => {
		for (const src of [
			"plain\n\ntext",
			"<b>x</b>\n\ny",
			`[a]: http://x\n\n<img src="a.png">\n\n[a]`,
			`<div>\n\n<img src="a.png">\n</div>`,
		]) {
			expect(splitEmbedBlocks(src)).toEqual([src]);
		}
	});
});

describe("createStreamSplitter with embeds", () => {
	const doc = `Intro text.\n<img src="a.png" alt="a">\nAfter the picture.\n\n<iframe src="https://example.com" title="t"></iframe>\n\nEnd`;

	test("an embed line is its own frozen segment, whatever streams after it", () => {
		const split = createStreamSplitter({ embeds: true });
		let sawEmbedFrozen = false;
		for (let i = 1; i <= doc.length; i++) {
			const src = doc.slice(0, i);
			const { frozen, tail } = split(src);
			expect(frozen.join("") + tail).toBe(src);
			// A frozen segment never changes once it exists, and no half tag is ever frozen.
			for (const segment of frozen) {
				expect(segment).not.toMatch(/<(?:i|im|img|if|ifr|ifra|ifram|iframe)?$/);
			}
			if (frozen.includes(`<img src="a.png" alt="a">\n`)) sawEmbedFrozen = true;
		}
		expect(sawEmbedFrozen).toBe(true);
	});

	test("a growing embed line is held in the tail until it is a line, then frozen once a block follows", () => {
		const split = createStreamSplitter({ embeds: true });
		expect(split('hi\n<img src="a.p')).toEqual({ frozen: ["hi\n"], tail: '<img src="a.p' });
		expect(split('hi\n<img src="a.png" alt="a">\n')).toEqual({
			frozen: ["hi\n"],
			tail: '<img src="a.png" alt="a">\n',
		});
		expect(split('hi\n<img src="a.png" alt="a">\nnext')).toEqual({
			frozen: ["hi\n", '<img src="a.png" alt="a">\n'],
			tail: "next",
		});
	});

	test("the frozen embed segment renders as an embed through the embeds pipeline", () => {
		expect(renderMarkdown(`<img src="a.png" alt="a">\n`, { embeds: "render" })).toContain(
			"md-embed",
		);
	});
});

describe("renderMarkdown rich blocks", () => {
	// Every block renders as inert, class-tagged markup that passes the sanitizer whole:
	// `removedBySanitizer` stays empty, so nothing the renderer wrote needed stripping.
	const rendered = (src: string): string => {
		const html = renderMarkdown(src, { cache: false });
		expect(removedBySanitizer()).toEqual([]);
		return html;
	};

	test("callouts carry their kind and tone, a title replacing the kind's label", () => {
		expect(rendered(":::note\nRead **this**.\n:::\n")).toBe(
			'<div class="md-callout" data-kind="note" data-tone="accent"><p class="md-callout-title">Note</p><p>Read <strong>this</strong>.</p>\n</div>\n',
		);
		const kinds: Array<[string, string, string]> = [
			["tip", "tip", "success"],
			["important", "important", "violet"],
			["warning", "warning", "warning"],
			["caution", "caution", "error"],
			["insight", "insight", "teal"],
			// Aliases resolve to their callout.
			["info", "note", "accent"],
			["danger", "caution", "error"],
			["WARN", "warning", "warning"],
		];
		for (const [written, kind, tone] of kinds) {
			expect(rendered(`:::${written} Mind \`x\`\nbody\n:::\n`)).toContain(
				`<div class="md-callout" data-kind="${kind}" data-tone="${tone}"><p class="md-callout-title">Mind <code>x</code></p>`,
			);
		}
	});

	test("GitHub alerts are callouts, lazy lines included, and an unknown kind stays a quote", () => {
		expect(rendered("> [!WARNING] Before you push\n> Run the gate.\nstill quoted\n\nafter")).toBe(
			'<div class="md-callout" data-kind="warning" data-tone="warning"><p class="md-callout-title">Before you push</p><p>Run the gate.\nstill quoted</p>\n</div>\n<p>after</p>\n',
		);
		expect(rendered("> [!TIP]\n> Short.")).toContain(
			'<p class="md-callout-title">Tip</p><p>Short.</p>',
		);
		expect(rendered("> [!BANANA]\n> text")).toContain("<blockquote>");
	});

	test("folds: `:::details` and HTML <details> are closed folds whose body is markdown", () => {
		expect(rendered(":::details Full log\n```\nline 1\n```\n:::\n")).toBe(
			'<details class="md-fold"><summary>Full log</summary><div class="md-fold-body"><pre><code>line 1\n</code></pre>\n</div></details>\n',
		);
		expect(rendered("<details><summary>Why</summary>\n\nBecause *so*.\n</details>\n")).toBe(
			'<details class="md-fold"><summary>Why</summary><div class="md-fold-body"><p>Because <em>so</em>.</p>\n</div></details>\n',
		);
	});

	test("nesting goes by fence length: the outer block takes more colons", () => {
		const html = rendered(
			"::::tabs\n:::tab TypeScript\n`let x = 1;`\n:::\n:::tab Rust\n`let x = 1;`\n:::\n::::\nafter\n",
		);
		expect(html).toBe(
			'<div class="md-tabs"><section class="md-tab"><p class="md-tab-label">TypeScript</p><p><code>let x = 1;</code></p>\n</section><section class="md-tab"><p class="md-tab-label">Rust</p><p><code>let x = 1;</code></p>\n</section></div>\n<p>after</p>\n',
		);
		// With equal fences the first `:::` closes the inner block, the next the outer one.
		expect(rendered(":::note\n:::tip\ninner\n:::\nstill note\n:::\nout\n")).toBe(
			'<div class="md-callout" data-kind="note" data-tone="accent"><p class="md-callout-title">Note</p><div class="md-callout" data-kind="tip" data-tone="success"><p class="md-callout-title">Tip</p><p>inner</p>\n</div>\n<p>still note</p>\n</div>\n<p>out</p>\n',
		);
		// Colon lines inside a code fence are code.
		expect(rendered(":::details\n```\n:::\n```\n:::\n")).toContain("<code>:::\n</code>");
	});

	test("sibling tabs, columns and cards form a group of their own; untitled tabs are numbered", () => {
		expect(rendered(":::tab\none\n:::\n\n:::tab\ntwo\n:::\n")).toBe(
			'<div class="md-tabs"><section class="md-tab"><p class="md-tab-label">Tab 1</p><p>one</p>\n</section><section class="md-tab"><p class="md-tab-label">Tab 2</p><p>two</p>\n</section></div>\n',
		);
		expect(rendered(":::column Before\nold\n:::\n:::column\nnew\n:::\n")).toBe(
			'<div class="md-columns"><div class="md-column"><p class="md-column-title">Before</p><p>old</p>\n</div><div class="md-column"><p class="md-column-title"></p><p>new</p>\n</div></div>\n',
		);
		expect(rendered("::::grid\n:::card Fast\nyes\n:::\n:::card\nno title\n:::\n::::\n")).toBe(
			'<div class="md-cards"><div class="md-card"><p class="md-card-title">Fast</p><p>yes</p>\n</div><div class="md-card"><p>no title</p>\n</div></div>\n',
		);
	});

	test("steps number through the block, each with the status its marker or task box names", () => {
		const html = rendered(
			":::steps\n- ✓ Built the bundle\n- ✗ Ran the smoke\n\nBetween.\n\n- [x] Fixed it\n- Plain step\n:::\n",
		);
		const step = (status: string, glyph: string, n: number, body: string) =>
			`<li class="md-step" data-status="${status}"><span class="md-step-head"><span class="md-step-glyph" role="img" aria-label="${status}">${glyph}</span><span class="md-step-number">${n}.</span></span><div class="md-step-body">${body}</div></li>`;
		expect(html).toBe(
			`<ol class="md-steps">${step("done", "✓", 1, "Built the bundle")}${step("failed", "✗", 2, "Ran the smoke")}</ol>\n<p>Between.</p>\n<ol class="md-steps">${step("done", "✓", 3, "Fixed it")}${step("pending", "○", 4, "Plain step")}</ol>\n`,
		);
		expect(html).not.toContain("checkbox");
	});

	test("stats show value and label, and a before → after change with its percentage", () => {
		expect(
			rendered(
				":::stats\n- 12 ms → 9 ms · p50 latency\n- **42** · files\n- 3 -> 3 · retries\n:::\n",
			),
		).toBe(
			'<div class="md-stats"><div class="md-stat"><span class="md-stat-figure"><span class="md-stat-before">12 ms</span><span class="md-stat-arrow" aria-label="to">→</span><strong class="md-stat-value">9 ms</strong><span class="md-stat-delta">−25%</span></span><span class="md-stat-label">p50 latency</span></div><div class="md-stat"><span class="md-stat-figure"><strong class="md-stat-value"><strong>42</strong></strong></span><span class="md-stat-label">files</span></div><div class="md-stat"><span class="md-stat-figure"><span class="md-stat-before">3</span><span class="md-stat-arrow" aria-label="to">→</span><strong class="md-stat-value">3</strong></span><span class="md-stat-label">retries</span></div></div>\n',
		);
	});

	test("a tree marks directories: a trailing slash or children", () => {
		expect(rendered(":::tree\n- src/\n  - app.ts\n- docs\n  - a.md\n- README.md\n:::\n")).toBe(
			'<ul class="md-tree"><li class="md-tree-node" data-dir=""><span class="md-tree-label">src/</span><ul class="md-tree"><li class="md-tree-node"><span class="md-tree-label">app.ts</span></li></ul></li><li class="md-tree-node" data-dir=""><span class="md-tree-label">docs</span><ul class="md-tree"><li class="md-tree-node"><span class="md-tree-label">a.md</span></li></ul></li><li class="md-tree-node"><span class="md-tree-label">README.md</span></li></ul>\n',
		);
	});

	test("[INFERENCE] is a badge, except as a link label, inside code or with a definition of its name", () => {
		expect(rendered("It holds [INFERENCE].")).toBe(
			'<p>It holds <span class="md-tag" data-tone="warning">inference</span>.</p>\n',
		);
		expect(rendered("[inference](https://e.x) and `[INFERENCE]`")).not.toContain("md-tag");
		expect(rendered("[INFERENCE]\n\n[inference]: https://e.x")).not.toContain("md-tag");
	});

	test("path:line references are chips: the file and line shown, the whole location in the title", () => {
		expect(rendered("See src/web/app.ts:42 and `lib/a.rs:3:7`.")).toBe(
			'<p>See <span class="md-loc" data-loc="src/web/app.ts:42" title="src/web/app.ts:42"><span class="md-loc-label">app.ts:42</span></span> and <span class="md-loc" data-loc="lib/a.rs:3:7" title="lib/a.rs:3:7"><span class="md-loc-label">a.rs:3:7</span></span>.</p>\n',
		);
		// Not a location: a URL, a word without an extension or a path, a time.
		for (const src of ["https://e.x/a.ts:3", "at noon:30", "version:2", "x.ts:3x"]) {
			expect(rendered(src)).not.toContain("md-loc");
		}
		// Inside a link label it is the text it was written as: a chip is no link inside a link.
		expect(rendered("[see a/b.ts:3](https://e.x)")).toBe(
			'<p><a href="https://e.x" target="_blank" rel="noopener noreferrer">see a/b.ts:3</a></p>\n',
		);
	});

	test("diff fences class every line and name the file from the info string or the +++ header", () => {
		expect(rendered("```diff src/a.ts\n@@ -1,2 +1,2 @@\n-old <b>\n+new\n ctx\n```\n")).toBe(
			'<div class="md-diff"><p class="md-diff-file">src/a.ts</p><pre><code><span class="md-diff-line" data-kind="hunk">@@ -1,2 +1,2 @@\n</span><span class="md-diff-line" data-kind="del">-old &lt;b&gt;\n</span><span class="md-diff-line" data-kind="add">+new\n</span><span class="md-diff-line" data-kind="context"> ctx\n</span></code></pre></div>\n',
		);
		const sections = rendered(
			"```patch\n--- a/one.ts\n+++ b/one.ts\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/two.ts b/two.ts\n@@ -1 +1 @@\n-c\n+d\n```\n",
		);
		expect(sections).toContain('<p class="md-diff-file">one.ts</p>');
		expect(sections).toContain('<p class="md-diff-file">two.ts</p>');
		expect(sections).toContain(
			'<span class="md-diff-line" data-kind="header">--- a/one.ts\n</span>',
		);
		// Other fences keep the highlighter's shape.
		expect(rendered("```ts\nlet x = 1;\n```")).toContain('<pre><code class="language-ts">');
	});

	test("model HTML inside a block is sanitized like any other", () => {
		const attrs = renderMarkdown(':::note\n<b style="color:red" onclick="x()">bold</b>\n:::\n', {
			cache: false,
		});
		expect(attrs).toContain("<p><b>bold</b></p>");
		expect(removedBySanitizer().sort()).toEqual(["attribute:onclick", "attribute:style"]);
		const style = renderMarkdown("> [!NOTE]\n> <style>.md{display:none}</style>", {
			cache: false,
		});
		expect(style).not.toContain("<style");
		expect(removedBySanitizer()).toEqual(["element:style"]);
	});

	test("an unclosed block runs to the end of the text and renders whole", () => {
		expect(rendered("::::tabs\n:::tab A\none\n:::\n:::tab B\ntw")).toBe(
			'<div class="md-tabs"><section class="md-tab"><p class="md-tab-label">A</p><p>one</p>\n</section><section class="md-tab"><p class="md-tab-label">B</p><p>tw</p>\n</section></div>\n',
		);
		expect(rendered(":::warning Still typing\n- a\n- b")).toContain(
			'<p class="md-callout-title">Still typing</p><ul>\n<li>a</li>\n<li>b</li>\n</ul>\n</div>',
		);
	});
});

describe("createStreamSplitter with rich blocks", () => {
	test("an unclosed block stays in the tail until its closer arrives and a block follows", () => {
		const split = createStreamSplitter();
		expect(split("intro\n\n:::note Heads up\nbody\n\nmore")).toEqual({
			frozen: ["intro\n\n"],
			tail: ":::note Heads up\nbody\n\nmore",
		});
		expect(split("intro\n\n:::note Heads up\nbody\n\nmore\n:::\n\nnext")).toEqual({
			frozen: ["intro\n\n", ":::note Heads up\nbody\n\nmore\n:::\n\n"],
			tail: "next",
		});
	});

	test("a block is never frozen before an opener being typed could still join it", () => {
		const docs = [
			"intro\n:::note Title\nbody\n:::\nafter\n\n",
			"para\n:::notes are not blocks\nmore\n\nend",
			":::tab A\none\n:::\n\n:::tab B\ntwo\n:::\n\n:::tab C\nthree\n:::\n\nend",
			"::::columns\n:::column L\nx\n:::\n:::column R\ny\n:::\n::::\n\n> [!TIP] t\n> body\n\n- a\n- b\n:::steps\n- ✓ s\n:::\n\nend",
			"<details>\n<summary>Log</summary>\n\nline\n\n</details>\n\n```diff\n-a\n+b\n```\n\nend",
		];
		for (const doc of docs) {
			// What a growing source froze must be what the finished source froze, block for block.
			const settled = createStreamSplitter()(doc).frozen;
			const split = createStreamSplitter();
			for (let i = 1; i <= doc.length; i++) {
				const { frozen, tail } = split(doc.slice(0, i));
				expect(frozen.join("") + tail).toBe(doc.slice(0, i));
				expect(frozen).toEqual(settled.slice(0, frozen.length));
			}
		}
	});

	test("an implicit tab group freezes as one block, with every tab in it", () => {
		const doc = ":::tab A\none\n:::\n\n:::tab B\ntwo\n:::\n\nend";
		expect(createStreamSplitter()(doc).frozen).toEqual([
			":::tab A\none\n:::\n\n:::tab B\ntwo\n:::\n\n",
		]);
	});
});
