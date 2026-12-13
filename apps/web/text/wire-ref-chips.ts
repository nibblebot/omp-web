// Post-sanitize rendering of `$$IMG1$$`-style citations as chips.
//
// The markdown pipeline sanitizes first; this module rewrites citation tokens
// found in TEXT nodes of the mounted fragment. Chips are built with DOM APIs
// (`textContent`, `setAttribute`), so nothing a reply or an attachment path
// holds can become markup: there is no second HTML-string path around
// DOMPurify. Code spans and fences, links and existing chips are left alone.

import type { ImageArg } from "#lib/wire/protocol";
import { placePopover } from "../components/ui/popover-placement";
import {
	resolveWireRef,
	type WireRefEntry,
	type WireRefKind,
	type WireRefTable,
} from "../chat/wire-refs";
import { imageObjectUrl, isUnresolvedImage } from "./images";

const WIRE_TOKEN_RE = /\$\$(IMG|VID|AUD|ATT|MDL)([1-9][0-9]*)\$\$/g;

/** A text run between citations, or one citation token found in it. */
export type WireRefTextPart =
	| { readonly type: "text"; readonly text: string }
	| {
			readonly type: "ref";
			readonly reference: WireRefKind;
			readonly n: number;
			readonly token: string;
	  };

function referenceKind(value: string): WireRefKind | undefined {
	switch (value) {
		case "IMG":
		case "VID":
		case "AUD":
		case "ATT":
		case "MDL":
			return value;
		default:
			return undefined;
	}
}

/**
 * Split one text run into plain text and citation tokens. The pattern is the
 * SDK's own (`[1-9][0-9]*`, upper-case kinds), so an unresolved or malformed
 * token stays ordinary text; a `$$SEC1$$` secret placeholder never matches.
 */
export function splitWireRefText(text: string): WireRefTextPart[] {
	const parts: WireRefTextPart[] = [];
	let at = 0;
	for (const match of text.matchAll(WIRE_TOKEN_RE)) {
		const reference = referenceKind(match[1] ?? "");
		if (reference === undefined) continue;
		const n = Number(match[2]);
		if (!Number.isSafeInteger(n)) continue;
		if (match.index > at) parts.push({ type: "text", text: text.slice(at, match.index) });
		parts.push({ type: "ref", reference, n, token: match[0] });
		at = match.index + match[0].length;
	}
	if (at === 0) return text === "" ? [] : [{ type: "text", text }];
	if (at < text.length) parts.push({ type: "text", text: text.slice(at) });
	return parts;
}

const KIND_LABELS: Record<WireRefKind, string> = {
	IMG: "image",
	VID: "video",
	AUD: "audio",
	ATT: "paste",
	MDL: "model",
};

/** Chip text: what the citation names, short enough to sit in a sentence. */
export function wireRefChipLabel(entry: WireRefEntry): string {
	if (entry.kind === "MDL") return entry.model?.name ?? `model #${entry.n}`;
	return `${KIND_LABELS[entry.kind]} #${entry.n}`;
}

/** Hover title and accessible name: the label plus everything the preview cannot say. */
export function wireRefChipTitle(entry: WireRefEntry): string {
	const parts = [wireRefChipLabel(entry)];
	if (entry.path !== undefined) parts.push(entry.path);
	if (entry.dims !== undefined) parts.push(`${entry.dims.w}x${entry.dims.h}`);
	if (entry.durationSeconds !== undefined) parts.push(`${Math.round(entry.durationSeconds)}s`);
	if (entry.paste !== undefined) {
		parts.push(`${entry.paste.lines} line${entry.paste.lines === 1 ? "" : "s"}`);
	}
	if (entry.kind === "MDL" && entry.model?.selector !== undefined) parts.push(entry.model.selector);
	return parts.join(" · ");
}

/** Anchored hover card; `pointer-events: none` in CSS keeps it from stealing the pointer. */
export interface WireRefPreview {
	image?: ImageArg;
	paste?: WireRefEntry["paste"];
	model?: WireRefEntry["model"];
	title: string;
}

let previewRoot: HTMLDivElement | undefined;
let previewCleanup: (() => void) | undefined;

/** Show the floating preview above (or below) an anchor. */
export function showWireRefPreview(anchor: HTMLElement, preview: WireRefPreview): void {
	const doc = anchor.ownerDocument;
	const view = doc.defaultView;
	if (view === null) return;
	hideWireRefPreview();
	const root = doc.createElement("div");
	root.className = "popover wire-ref-preview";
	root.setAttribute("role", "tooltip");
	const image =
		preview.image !== undefined && !isUnresolvedImage(preview.image) ? preview.image : undefined;
	if (image !== undefined) {
		const img = doc.createElement("img");
		img.className = "wire-ref-preview-image";
		img.src = imageObjectUrl(image);
		img.alt = "";
		img.decoding = "async";
		root.appendChild(img);
	}
	if (preview.paste !== undefined) {
		const pre = doc.createElement("pre");
		pre.className = "wire-ref-preview-paste";
		pre.textContent = preview.paste.text;
		root.appendChild(pre);
	}
	if (preview.model !== undefined && image === undefined && preview.paste === undefined) {
		const selector = doc.createElement("div");
		selector.className = "wire-ref-preview-model";
		selector.textContent = preview.model.selector ?? preview.model.name;
		root.appendChild(selector);
	}
	const caption = doc.createElement("div");
	caption.className = "wire-ref-preview-caption";
	caption.textContent = preview.title;
	root.appendChild(caption);
	doc.body.appendChild(root);
	previewRoot = root;
	const place = placePopover(
		anchor.getBoundingClientRect(),
		{ width: view.innerWidth, height: view.innerHeight },
		{
			width: image !== undefined ? 360 : 420,
			side: "above",
			align: "start",
			gap: 6,
			margin: 8,
			minRoom: 160,
		},
	);
	root.style.left = `${place.left}px`;
	root.style.width = `${place.width}px`;
	root.style.maxHeight = `${place.maxHeight}px`;
	if (place.side === "above") root.style.bottom = `${place.offset}px`;
	else root.style.top = `${place.offset}px`;
	const hide = () => hideWireRefPreview();
	view.addEventListener("scroll", hide, { capture: true, passive: true });
	view.addEventListener("resize", hide);
	previewCleanup = () => {
		view.removeEventListener("scroll", hide, true);
		view.removeEventListener("resize", hide);
	};
}

export function hideWireRefPreview(): void {
	previewCleanup?.();
	previewCleanup = undefined;
	previewRoot?.remove();
	previewRoot = undefined;
}

/** Text nodes under these never become chips: code keeps its source, a link keeps its label. */
const SKIP_SELECTOR = "code, pre, a, script, style, textarea, .wire-ref-chip";

function createChip(
	doc: Document,
	entry: WireRefEntry,
	onZoom: ((image: ImageArg) => void) | undefined,
): HTMLElement {
	const image =
		entry.image !== undefined && !isUnresolvedImage(entry.image) ? entry.image : undefined;
	const clickable = image !== undefined && onZoom !== undefined;
	const chip = doc.createElement(clickable ? "button" : "span");
	if (clickable) chip.setAttribute("type", "button");
	chip.className = `wire-ref-chip wire-ref-chip--${entry.kind.toLowerCase()}`;
	// Identity for tests and for a re-decoration pass that must not chip its own output.
	chip.setAttribute("data-wire-ref", `${entry.kind}${entry.n}`);
	chip.setAttribute("data-wire-chip", "");
	if (image !== undefined) {
		const thumb = doc.createElement("img");
		thumb.className = "wire-ref-chip-thumb";
		thumb.src = imageObjectUrl(image);
		thumb.alt = "";
		thumb.decoding = "async";
		chip.appendChild(thumb);
	}
	const label = doc.createElement("span");
	label.className = "wire-ref-chip-label";
	label.textContent = wireRefChipLabel(entry);
	chip.appendChild(label);
	const previewable = image !== undefined || entry.paste !== undefined || entry.model !== undefined;
	const title = wireRefChipTitle(entry);
	chip.setAttribute("title", title);
	if (previewable || clickable) chip.setAttribute("aria-label", title);
	if (previewable) {
		if (!clickable) chip.setAttribute("tabindex", "0");
		const show = () =>
			showWireRefPreview(chip, {
				image,
				...(entry.paste !== undefined ? { paste: entry.paste } : {}),
				...(entry.model !== undefined ? { model: entry.model } : {}),
				title,
			});
		chip.addEventListener("pointerenter", show);
		chip.addEventListener("pointerleave", hideWireRefPreview);
		chip.addEventListener("focusin", show);
		chip.addEventListener("focusout", hideWireRefPreview);
	}
	if (clickable && image !== undefined && onZoom !== undefined) {
		chip.addEventListener("click", () => {
			hideWireRefPreview();
			onZoom(image);
		});
	}
	return chip;
}

/**
 * Replace citation tokens in `root`'s text nodes with chips resolved through
 * `table`; an unresolved token stays literal, as the TUI leaves it.
 */
export function decorateWireRefs(
	root: HTMLElement,
	table: WireRefTable,
	onZoom?: (image: ImageArg) => void,
): void {
	const doc = root.ownerDocument;
	const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
	const textNodes: Text[] = [];
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		if (node.nodeType === 3 && (node as Text).data.includes("$$")) textNodes.push(node as Text);
	}
	for (const node of textNodes) {
		const parent = node.parentElement;
		if (parent === null || parent.closest(SKIP_SELECTOR) !== null) continue;
		const parts = splitWireRefText(node.data);
		if (!parts.some((part) => part.type === "ref")) continue;
		const fragment = doc.createDocumentFragment();
		for (const part of parts) {
			if (part.type === "text") {
				fragment.appendChild(doc.createTextNode(part.text));
				continue;
			}
			const entry = resolveWireRef(table, part.reference, part.n);
			if (entry === undefined) {
				fragment.appendChild(doc.createTextNode(part.token));
				continue;
			}
			fragment.appendChild(createChip(doc, entry, onZoom));
		}
		node.replaceWith(fragment);
	}
}
