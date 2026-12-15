/**
 * What `text/rich-block-decoration.ts` adds to mounted, sanitized markdown: tab strips over settled
 * tab groups and buttons for `path:line` chips. Bun's runner has no DOM, so the markup the renderer
 * writes is parsed into a small element double with just the surface the decoration touches
 * (children, attributes, dataset, events with bubbling, focus, and the simple selectors it queries).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Marked } from "marked";
import { decorateRichBlocks } from "../../text/rich-block-decoration";
import { richBlocks } from "../../text/rich-blocks";

type FakeNode = FakeElement | FakeText;

class FakeText {
	parent: FakeElement | null = null;
	constructor(public data: string) {}
	get textContent(): string {
		return this.data;
	}
}

interface FakeEvent {
	type: string;
	target: FakeElement;
	key?: string;
	defaultPrevented: boolean;
	preventDefault(): void;
}

/** One compound selector: a tag, classes, `[attr]` and `:not(…)` parts. */
type Matcher = (el: FakeElement) => boolean;

function compound(selector: string): Matcher {
	const parts: Matcher[] = [];
	const tag = /^[a-z][a-z0-9-]*/i.exec(selector)?.[0];
	if (tag !== undefined) parts.push((el) => el.tagName === tag.toUpperCase());
	for (const part of selector
		.slice(tag?.length ?? 0)
		.matchAll(/\.([\w-]+)|\[([\w-]+)\]|:not\(([^)]*)\)/g)) {
		const [, cls, attr, not] = part;
		if (cls !== undefined) parts.push((el) => el.className.split(/\s+/).includes(cls));
		else if (attr !== undefined) parts.push((el) => el.hasAttribute(attr));
		else if (not !== undefined) {
			const inner = compound(not);
			parts.push((el) => !inner(el));
		}
	}
	return (el) => parts.every((matches) => matches(el));
}

let doc: { activeElement: FakeElement | null; createElement(tag: string): FakeElement };

class FakeElement {
	readonly tagName: string;
	readonly attrs = new Map<string, string>();
	childNodes: FakeNode[] = [];
	parent: FakeElement | null = null;
	readonly #listeners = new Map<string, Array<(event: FakeEvent) => void>>();

	constructor(tag: string) {
		this.tagName = tag.toUpperCase();
	}
	get children(): FakeElement[] {
		return this.childNodes.filter((node): node is FakeElement => node instanceof FakeElement);
	}
	getAttribute(name: string): string | null {
		return this.attrs.get(name) ?? null;
	}
	setAttribute(name: string, value: string): void {
		this.attrs.set(name, String(value));
	}
	hasAttribute(name: string): boolean {
		return this.attrs.has(name);
	}
	get className(): string {
		return this.getAttribute("class") ?? "";
	}
	set className(value: string) {
		this.setAttribute("class", value);
	}
	get id(): string {
		return this.getAttribute("id") ?? "";
	}
	set id(value: string) {
		this.setAttribute("id", value);
	}
	get title(): string {
		return this.getAttribute("title") ?? "";
	}
	set title(value: string) {
		this.setAttribute("title", value);
	}
	set type(value: string) {
		this.setAttribute("type", value);
	}
	get hidden(): boolean {
		return this.attrs.has("hidden");
	}
	set hidden(value: boolean) {
		if (value) this.attrs.set("hidden", "");
		else this.attrs.delete("hidden");
	}
	get tabIndex(): number {
		return Number(this.getAttribute("tabindex") ?? "-1");
	}
	set tabIndex(value: number) {
		this.setAttribute("tabindex", String(value));
	}
	get dataset(): Record<string, string | undefined> {
		const attr = (key: string) => `data-${key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
		return new Proxy(
			{},
			{
				get: (_, key) =>
					typeof key === "string" ? (this.attrs.get(attr(key)) ?? undefined) : undefined,
				set: (_, key, value) => {
					if (typeof key === "string") this.attrs.set(attr(key), String(value));
					return true;
				},
			},
		);
	}
	get textContent(): string {
		return this.childNodes.map((node) => node.textContent).join("");
	}
	set textContent(value: string) {
		this.childNodes = [];
		this.append(new FakeText(value));
	}
	append(...nodes: FakeNode[]): void {
		for (const node of nodes) {
			node.parent?.removeChild(node);
			node.parent = this;
			this.childNodes.push(node);
		}
	}
	prepend(...nodes: FakeNode[]): void {
		for (const node of nodes.toReversed()) {
			node.parent?.removeChild(node);
			node.parent = this;
			this.childNodes.unshift(node);
		}
	}
	replaceWith(node: FakeElement): void {
		const parent = this.parent;
		if (parent === null) return;
		node.parent?.removeChild(node);
		parent.childNodes[parent.childNodes.indexOf(this)] = node;
		node.parent = parent;
		this.parent = null;
	}
	removeChild(node: FakeNode): void {
		this.childNodes = this.childNodes.filter((child) => child !== node);
	}
	addEventListener(type: string, listener: (event: FakeEvent) => void): void {
		this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
	}
	/** Dispatches on this element and bubbles through its ancestors. */
	dispatch(type: string, key?: string): FakeEvent {
		const event: FakeEvent = {
			type,
			target: this,
			key,
			defaultPrevented: false,
			preventDefault() {
				this.defaultPrevented = true;
			},
		};
		this.bubble(event);
		return event;
	}
	/** Runs this element's listeners for `event`, then its parent's. */
	bubble(event: FakeEvent): void {
		for (const listener of this.#listeners.get(event.type) ?? []) listener(event);
		this.parent?.bubble(event);
	}
	click(): void {
		this.dispatch("click");
	}
	focus(): void {
		doc.activeElement = this;
	}
	matches(selector: string): boolean {
		return compound(selector)(this);
	}
	/** Descendants matching `selector`, or with `:scope > …` the children that match the rest. */
	querySelectorAll(selector: string): FakeElement[] {
		const scoped = /^:scope\s*>\s*(.+)$/.exec(selector);
		if (scoped !== null) return this.children.filter(compound(scoped[1]));
		const matches = compound(selector);
		const out: FakeElement[] = [];
		const walk = (el: FakeElement) => {
			for (const child of el.children) {
				if (matches(child)) out.push(child);
				walk(child);
			}
		};
		walk(this);
		return out;
	}
	querySelector(selector: string): FakeElement | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}
}

const VOID: Record<string, true> = { br: true, hr: true, img: true, input: true };
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(text: string): string {
	return text.replace(
		/&(?:#(\d+)|([a-z]+));/g,
		(all, code: string | undefined, name: string | undefined) =>
			code !== undefined ? String.fromCodePoint(Number(code)) : (ENTITIES[name ?? ""] ?? all),
	);
}

/** Well-formed renderer output as an element tree under a `div.md` root. */
function mount(html: string): FakeElement {
	const root = new FakeElement("div");
	root.className = "md";
	let open = root;
	for (const [, closing, tag, attrs, text] of html.matchAll(
		/<(\/?)([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g,
	)) {
		if (text !== undefined) {
			open.append(new FakeText(decode(text)));
		} else if (closing === "/") {
			open = open.parent ?? root;
		} else {
			const el = new FakeElement(tag);
			for (const [, name, value] of attrs.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) {
				el.setAttribute(name, decode(value ?? ""));
			}
			open.append(el);
			if (VOID[tag.toLowerCase()] !== true) open = el;
		}
	}
	return root;
}

const marked = new Marked().use(richBlocks);
const render = (src: string): FakeElement => mount(marked.parse(src) as string);
/** The decoration API takes the page's elements; the double stands in for them. */
const decorate = (root: FakeElement, options: Parameters<typeof decorateRichBlocks>[1]) =>
	decorateRichBlocks(root as unknown as HTMLElement, options);

let restore: (() => void) | undefined;
beforeAll(() => {
	const saved = {
		document: Object.getOwnPropertyDescriptor(globalThis, "document"),
		HTMLElement: Object.getOwnPropertyDescriptor(globalThis, "HTMLElement"),
	};
	doc = { activeElement: null, createElement: (tag) => new FakeElement(tag) };
	Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
	Object.defineProperty(globalThis, "HTMLElement", {
		value: FakeElement,
		configurable: true,
		writable: true,
	});
	restore = () => {
		for (const [name, descriptor] of Object.entries(saved)) {
			if (descriptor !== undefined) Object.defineProperty(globalThis, name, descriptor);
			else Reflect.deleteProperty(globalThis, name);
		}
	};
});
afterAll(() => {
	restore?.();
	restore = undefined;
});

describe("path:line chips", () => {
	test("a chip becomes a button whose path, label and title come from data-loc alone", () => {
		const root = render("See src/web/app.ts:42 now.");
		// Markup that claims one location but shows another (a model writing the span by hand) gains nothing.
		const span = root.querySelector("span.md-loc");
		span?.setAttribute("data-loc", "lib/x.rs:3:7");
		span?.querySelector(".md-loc-label")?.append(new FakeText(" click me"));
		const opened: string[] = [];
		decorate(root, { tabs: true, onFileChip: (path) => opened.push(path) });
		expect(root.querySelectorAll("span.md-loc")).toHaveLength(0);
		const [button] = root.querySelectorAll("button.md-loc");
		expect(button.getAttribute("type")).toBe("button");
		expect(button.textContent).toBe("x.rs:3:7");
		expect(button.title).toBe("Download lib/x.rs");
		button.click();
		expect(opened).toEqual(["lib/x.rs"]);
	});

	test("a ~/ path or a data-loc that is no location stays a label, and so does every chip without onFileChip", () => {
		const root = render("Notes in ~/notes/a.md:2 and src/a.ts:1.");
		root.querySelectorAll("span.md-loc")[1]?.setAttribute("data-loc", "not a location");
		const opened: string[] = [];
		decorate(root, { tabs: true, onFileChip: (path) => opened.push(path) });
		expect(root.querySelectorAll("button.md-loc")).toHaveLength(0);
		expect(root.querySelectorAll("span.md-loc").map((chip) => chip.title)).toEqual([
			"~/notes/a.md:2",
			"src/a.ts:1",
		]);
		const plain = render("See src/a.ts:1.");
		decorate(plain, { tabs: true });
		expect(plain.querySelectorAll("button.md-loc")).toHaveLength(0);
		expect(plain.querySelector("span.md-loc")?.title).toBe("src/a.ts:1");
		expect(opened).toEqual([]);
	});
});

describe("tab groups", () => {
	const TABS =
		"::::tabs\n:::tab TypeScript\none\n:::\n:::tab\ntwo\n:::\n:::tab Go\nthree\n:::\n::::\n";
	const selection = (root: FakeElement) => ({
		selected: root
			.querySelectorAll("button.ui-tab")
			.map((tab) => tab.getAttribute("aria-selected")),
		stops: root.querySelectorAll("button.ui-tab").map((tab) => tab.tabIndex),
		shown: root.querySelectorAll("section.md-tab").map((panel) => !panel.hidden),
	});

	test("a settled group becomes a tab strip over its panels, the first one selected", () => {
		const root = render(TABS);
		decorate(root, { tabs: true });
		const group = root.querySelector(".md-tabs");
		const [strip] = group?.children ?? [];
		expect(strip.className).toBe("ui-tabs md-tab-strip");
		expect(strip.getAttribute("role")).toBe("tablist");
		expect(group?.hasAttribute("data-tabbed")).toBe(true);
		const tabs = strip.children;
		const panels = root.querySelectorAll("section.md-tab");
		// An untitled tab is named as the flat view labels it.
		expect(tabs.map((tab) => tab.textContent)).toEqual(["TypeScript", "Tab 2", "Go"]);
		tabs.forEach((tab, index) => {
			expect(tab.getAttribute("role")).toBe("tab");
			expect(tab.getAttribute("aria-controls")).toBe(panels[index].id);
			expect(panels[index].getAttribute("role")).toBe("tabpanel");
			expect(panels[index].getAttribute("aria-labelledby")).toBe(tab.id);
		});
		expect(new Set(tabs.map((tab) => tab.id)).size).toBe(3);
		expect(selection(root)).toEqual({
			selected: ["true", "false", "false"],
			stops: [0, -1, -1],
			shown: [true, false, false],
		});
	});

	test("a click selects a tab; arrows, Home and End move focus and selection, wrapping at the ends", () => {
		const root = render(TABS);
		decorate(root, { tabs: true });
		const tabs = root.querySelectorAll("button.ui-tab");
		tabs[1].click();
		expect(selection(root).shown).toEqual([false, true, false]);
		expect(tabs[1].dispatch("keydown", "ArrowRight").defaultPrevented).toBe(true);
		expect(doc.activeElement).toBe(tabs[2]);
		expect(selection(root)).toEqual({
			selected: ["false", "false", "true"],
			stops: [-1, -1, 0],
			shown: [false, false, true],
		});
		tabs[2].dispatch("keydown", "ArrowRight");
		expect(selection(root).shown).toEqual([true, false, false]);
		tabs[0].dispatch("keydown", "End");
		expect(selection(root).shown).toEqual([false, false, true]);
		tabs[2].dispatch("keydown", "Home");
		expect(doc.activeElement).toBe(tabs[0]);
		expect(selection(root).shown).toEqual([true, false, false]);
		// Any other key is left alone.
		expect(tabs[0].dispatch("keydown", "a").defaultPrevented).toBe(false);
		expect(selection(root).shown).toEqual([true, false, false]);
	});

	test("a streaming tail and a lone tab keep their panels flat", () => {
		const tail = render(TABS);
		decorate(tail, { tabs: false });
		expect(tail.querySelectorAll(".md-tab-strip")).toHaveLength(0);
		expect(tail.querySelectorAll("section.md-tab").map((panel) => panel.hidden)).toEqual([
			false,
			false,
			false,
		]);
		const lone = render(":::tab Only\nx\n:::\n");
		decorate(lone, { tabs: true });
		expect(lone.querySelectorAll(".md-tab-strip")).toHaveLength(0);
	});

	test("decorating again changes nothing: one strip per group, chips already buttons", () => {
		const root = render(`${TABS}\nSee src/a.ts:1.`);
		const opened: string[] = [];
		const options = { tabs: true, onFileChip: (path: string) => opened.push(path) };
		decorate(root, options);
		const strip = root.querySelector(".md-tab-strip");
		const button = root.querySelector("button.md-loc");
		decorate(root, options);
		expect(root.querySelectorAll(".md-tab-strip")).toEqual([strip as FakeElement]);
		expect(root.querySelectorAll("button.md-loc")).toEqual([button as FakeElement]);
		button?.click();
		expect(opened).toEqual(["src/a.ts"]);
	});
});
