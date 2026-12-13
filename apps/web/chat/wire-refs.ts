// Session-bound lookup for the SDK's `$$IMG1$$`-style citations (SDK 19.4.2+).
//
// A reply cites an attachment, a kept paste or a tagged model by its wire
// reference (`$$IMG1$$`, `$$VID1$$`, `$$AUD1$$`, `$$ATT1$$`, `$$MDL1$$`). The
// TUI resolves those tokens through `SessionAtomRefs` and
// `buildWireReferenceResolver` over the messages on the branch; this module is
// the web's port of that lookup, restricted to what the transcript draws.
//
// References are bound when a user submission is accepted: rich-text atoms
// carry a `ref`, and an attached image with no rich-text atom (a web composer
// prompt) gets one through the hidden `image-attachment` notice's `details.ref`.
// A notice precedes its user message, so the lookup collects notices and
// applies them to the next user message, exactly as the SDK resolver does.
//
// The table is plain data (no class): the store holds one and structured-clones
// it for the design system, and the history builder attaches its own to the
// assistant items of a subagent transcript.

import type { RichTextPart } from "@oh-my-pi/pi-wire";
import type { ImageArg } from "#lib/wire/protocol";
import { isRecord } from "#lib/wire/type-guards";

/** The kinds a reply may cite; model-facing secrets are not drawn as citations. */
export type WireRefKind = "IMG" | "VID" | "AUD" | "ATT" | "MDL";

export interface WireRefDims {
	readonly w: number;
	readonly h: number;
}

/** Bounded copy of a kept paste, for the hover preview. */
export interface WireRefPaste {
	/** The paste text, capped at {@link PASTE_PREVIEW_CHARS}. */
	readonly text: string;
	/** Lines in the whole paste, not just the stored preview. */
	readonly lines: number;
	readonly truncated: boolean;
}

export interface WireRefModel {
	/** Display name the model tag carried. */
	readonly name: string;
	/** Exact `provider/id` selector, when the atom carried one. */
	readonly selector?: string;
	/** Model-mention pseudonym (`m1`). */
	readonly agent?: string;
}

/** One resolved citation. */
export interface WireRefEntry {
	readonly kind: WireRefKind;
	readonly n: number;
	/** The citation token the reply wrote (`$$IMG1$$`). */
	readonly token: string;
	/** Inline bytes of the cited image, when the branch still holds them. */
	readonly image?: ImageArg;
	/** File the attachment came from (the hidden notice's path), for the tooltip. */
	readonly path?: string;
	readonly dims?: WireRefDims;
	readonly durationSeconds?: number;
	readonly paste?: WireRefPaste;
	readonly model?: WireRefModel;
}

interface PendingAttachmentNotice {
	readonly kind: "image" | "video" | "audio";
	readonly index: number;
	readonly ref?: number;
	readonly path: string;
	readonly durationSeconds?: number;
}

/** The branch's citation table. Plain data so the store can hold and clone it. */
export interface WireRefTable {
	/** Resolved entries by `KIND:n`. */
	entries: Record<string, WireRefEntry>;
	/** Attachment notices waiting for the user message they belong to. */
	pending: PendingAttachmentNotice[];
}

/** Paste text kept for the hover preview; the full text stays in the message's rich text. */
export const PASTE_PREVIEW_CHARS = 4000;

const MEDIA_ATTACHMENT_TYPES: Record<string, "image" | "video" | "audio"> = {
	"image-attachment": "image",
	"video-attachment": "video",
	"audio-attachment": "audio",
};
const SKILL_PROMPT_TYPE = "skill-prompt";
const MODEL_AGENT_RE = /^m([1-9][0-9]*)$/;

export function createWireRefTable(): WireRefTable {
	return { entries: {}, pending: [] };
}

export function wireRefKey(kind: WireRefKind, n: number): string {
	return `${kind}:${n}`;
}

/** Look up a citation; undefined keeps the token literal in the transcript. */
export function resolveWireRef(
	table: WireRefTable | undefined,
	kind: WireRefKind,
	n: number,
): WireRefEntry | undefined {
	return table?.entries[wireRefKey(kind, n)];
}

/** Add one resolved citation. The last writer wins, as the SDK resolver's `record` does. */
function record(
	table: WireRefTable,
	kind: WireRefKind,
	n: number,
	entry: Omit<WireRefEntry, "kind" | "n" | "token">,
): void {
	table.entries[wireRefKey(kind, n)] = {
		kind,
		n,
		token: `$$${kind}${n}$$`,
		...entry,
	};
}

function positiveInt(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function finiteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function textOf(value: unknown): string | undefined {
	return typeof value === "string" && value !== "" ? value : undefined;
}

function dimsOf(value: unknown): WireRefDims | undefined {
	if (!isRecord(value)) return undefined;
	const w = positiveInt(value.w);
	const h = positiveInt(value.h);
	return w !== undefined && h !== undefined ? { w, h } : undefined;
}

/** Model-mention pseudonym (`m1`) to its 1-based citation number. */
export function modelRefNumber(agent: string | undefined): number | undefined {
	const match = MODEL_AGENT_RE.exec(agent ?? "");
	return match ? Number(match[1]) : undefined;
}

/** The rich text a user message was authored with (a TUI prompt, or a client that sends rich text). */
export function readUserRichText(message: unknown): readonly RichTextPart[] | undefined {
	if (!isRecord(message) || message.role !== "user") return undefined;
	return Array.isArray(message.richText) && message.richText.length > 0
		? (message.richText as readonly RichTextPart[])
		: undefined;
}

function readSkillRichText(message: Record<string, unknown>): readonly RichTextPart[] | undefined {
	const details = message.details;
	if (!isRecord(details)) return undefined;
	for (const key of ["richText", "argsRichText"]) {
		const value = details[key];
		if (Array.isArray(value) && value.length > 0) return value as readonly RichTextPart[];
	}
	return undefined;
}

/** Direct image blocks of a user message's content, in the order the rich-text `n` indexes them. */
function imagesOf(content: unknown): ImageArg[] {
	const images: ImageArg[] = [];
	if (!Array.isArray(content)) return images;
	for (const block of content) {
		if (!isRecord(block) || block.type !== "image") continue;
		if (typeof block.data !== "string" || typeof block.mimeType !== "string") continue;
		images.push({
			type: "image",
			data: block.data,
			mimeType: block.mimeType,
			...(typeof block.detail === "string" ? { detail: block.detail } : {}),
		});
	}
	return images;
}

function flattenParts(
	input: unknown,
	out: Record<string, unknown>[] = [],
): Record<string, unknown>[] {
	if (Array.isArray(input)) {
		for (const part of input) flattenParts(part, out);
	} else if (isRecord(input)) {
		out.push(input);
	}
	return out;
}

/** Plain text of rich text, used for a kept paste's preview. */
export function richTextPlainText(input: unknown): string {
	if (typeof input === "string") return input;
	if (Array.isArray(input)) {
		let out = "";
		for (const part of input) out += richTextPlainText(part);
		return out;
	}
	if (!isRecord(input)) return "";
	const type = input.type;
	if (type === "md") return typeof input.data === "string" ? input.data : "";
	if (type === "paste") return richTextPlainText(input.content);
	if (type === "model") {
		const selector = textOf(input.selector);
		return selector ? `^${selector}` : "";
	}
	if (type === "skill" && typeof input.name === "string") return `/skill:${input.name}`;
	if (type === "mention" && typeof input.url === "string") return input.url;
	return "";
}

function pastePreviewOf(content: unknown): WireRefPaste {
	const text = richTextPlainText(content);
	const lines = text === "" ? 0 : text.split("\n").length;
	return text.length > PASTE_PREVIEW_CHARS
		? { text: text.slice(0, PASTE_PREVIEW_CHARS), lines, truncated: true }
		: { text, lines, truncated: false };
}

function findNotice(
	notices: readonly PendingAttachmentNotice[],
	index: number,
	kind?: "image" | "video" | "audio",
): PendingAttachmentNotice | undefined {
	return notices.find(
		(notice) => notice.index === index && (kind === undefined || notice.kind === kind),
	);
}

function indexRichParts(
	table: WireRefTable,
	input: unknown,
	images: readonly ImageArg[],
	notices: readonly PendingAttachmentNotice[],
): void {
	for (const part of flattenParts(input)) {
		const type = part.type;
		if (type === "image" || type === "video") {
			const n = positiveInt(part.n);
			if (n === undefined) continue;
			const kind: WireRefKind = type === "video" ? "VID" : "IMG";
			const ref = positiveInt(part.ref) ?? n;
			const notice = findNotice(notices, n, type);
			const image = images[n - 1];
			const path = textOf(part.link) ?? notice?.path;
			const dims = dimsOf(part.dims);
			record(table, kind, ref, {
				...(image !== undefined ? { image } : {}),
				...(path !== undefined ? { path } : {}),
				...(dims !== undefined ? { dims } : {}),
			});
		} else if (type === "audio") {
			const n = positiveInt(part.n);
			if (n === undefined) continue;
			const ref = positiveInt(part.ref) ?? n;
			const notice = findNotice(notices, n, "audio");
			const path = textOf(part.link) ?? notice?.path;
			const durationSeconds = finiteNumber(part.duration) ?? notice?.durationSeconds;
			record(table, "AUD", ref, {
				...(path !== undefined ? { path } : {}),
				...(durationSeconds !== undefined ? { durationSeconds } : {}),
			});
		} else if (type === "paste") {
			const n = positiveInt(part.n);
			if (part.wrapped === true && n !== undefined) {
				const ref = positiveInt(part.ref) ?? n;
				record(table, "ATT", ref, { paste: pastePreviewOf(part.content) });
			}
			// Pastes nest text and (possibly) image atoms; images still index by the message's `n`.
			indexRichParts(table, part.content, images, notices);
		} else if (type === "model") {
			const n = modelRefNumber(textOf(part.agent));
			if (n === undefined) continue;
			const selector = textOf(part.selector);
			const name = textOf(part.name) ?? selector ?? `model ${n}`;
			record(table, "MDL", n, {
				model: {
					name,
					...(selector !== undefined ? { selector } : {}),
					...(typeof part.agent === "string" ? { agent: part.agent } : {}),
				},
			});
		}
	}
}

/**
 * Feed one session message, in branch order, into the table. Attachment
 * notices are held until their user message; an assistant message ends that
 * window, so a stray notice never attaches to a later turn.
 */
export function observeWireRef(table: WireRefTable, message: unknown): void {
	if (!isRecord(message)) return;
	const role = message.role;
	const customType = textOf(message.customType);

	if (customType !== undefined) {
		const kind = MEDIA_ATTACHMENT_TYPES[customType];
		if (kind !== undefined && isRecord(message.details)) {
			const index = positiveInt(message.details.index);
			const path = textOf(message.details.path);
			if (index !== undefined && path !== undefined) {
				table.pending.push({
					kind,
					index,
					...(positiveInt(message.details.ref) !== undefined
						? { ref: positiveInt(message.details.ref) as number }
						: {}),
					path,
					...(finiteNumber(message.details.durationSeconds) !== undefined
						? { durationSeconds: finiteNumber(message.details.durationSeconds) as number }
						: {}),
				});
			}
			return;
		}
	}

	const isUser = role === "user";
	const isUserSkill =
		role === "custom" && customType === SKILL_PROMPT_TYPE && message.attribution === "user";
	if (!isUser && !isUserSkill) {
		if (role === "assistant") table.pending = [];
		return;
	}

	const authored = isUser ? readUserRichText(message) : readSkillRichText(message);
	const notices = table.pending;
	table.pending = [];
	const images = imagesOf(message.content);
	if (authored !== undefined) indexRichParts(table, authored, images, notices);
	// Cover attached images a non-composer prompt embedded without a rich-text atom: their wire
	// number is the notice's `ref`, and the notice's index names the image in `content`.
	for (let i = 0; i < images.length; i++) {
		const n = i + 1;
		const notice = findNotice(notices, n);
		const kind: WireRefKind = notice?.kind === "video" ? "VID" : "IMG";
		const ref = notice?.ref ?? n;
		if (table.entries[wireRefKey(kind, ref)] !== undefined) continue;
		const image = images[i];
		record(table, kind, ref, {
			...(image !== undefined ? { image } : {}),
			...(notice?.path !== undefined ? { path: notice.path } : {}),
		});
	}
}

/** Feed a whole branch (or one history page) in order. */
export function observeWireRefMessages(table: WireRefTable, messages: readonly unknown[]): void {
	for (const message of messages) observeWireRef(table, message);
}

/** Local image indexes (`atom.n`) a rich-text message draws inline, so its thumbnail row can skip them. */
export function inlineImageIndexes(input: unknown): ReadonlySet<number> {
	const indexes = new Set<number>();
	for (const part of flattenParts(input)) {
		const type = part.type;
		if (type === "image" || type === "video") {
			const n = positiveInt(part.n);
			if (n !== undefined) indexes.add(n);
		} else if (type === "paste" && part.wrapped !== true) {
			for (const index of inlineImageIndexes(part.content)) indexes.add(index);
		}
	}
	return indexes;
}
