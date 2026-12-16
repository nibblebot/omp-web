/**
 * Extension autocomplete in the composer (`ctx.ui.addAutocompleteProvider` in the session): when
 * to ask the session's `extensionCompletions`, what text to send, and how a picked row's
 * precomputed edit applies. Pure; usePromptAutocomplete drives it.
 */

import type {
	ExtensionAutocompleteAdvert,
	ExtensionCompletionEdit,
	ExtensionCompletionItem,
} from "#lib/wire/protocol";
import { fenceOpen, type AcToken } from "./autocomplete";

/** Characters of the draft before the caret sent with a query. */
export const EXTENSION_CONTEXT_CHARS = 2_000;
/** Characters of the caret's line after the caret sent with a query. */
const EXTENSION_TAIL_CHARS = 500;

/**
 * The token an extension provider may complete: the run of non-space characters ending at the
 * caret, with the caret at its end (whitespace or the end of the draft follows) and outside a
 * code fence. With advertised `triggers` it must contain one of them; without, any word token
 * qualifies. Null when the session advertises no provider.
 */
export function extensionToken(
	text: string,
	caret: number,
	advert: ExtensionAutocompleteAdvert | undefined,
): AcToken | null {
	if (!advert) return null;
	if (caret < text.length && !/\s/.test(text[caret]!)) return null;
	const before = text.slice(0, caret);
	const m = /\S+$/.exec(before);
	if (!m) return null;
	const token = m[0];
	if (advert.triggers && !advert.triggers.some((t) => token.includes(t))) return null;
	if (fenceOpen(before)) return null;
	return { mode: "extension", query: token, start: caret - token.length, end: caret };
}

/**
 * The `[text, cursor]` window an `extensionCompletions` call sends, and where it starts in the
 * draft: at most {@link EXTENSION_CONTEXT_CHARS} before the caret (from a line start when one is
 * near) and the rest of the caret's line, capped. Never splits a surrogate pair.
 */
export function extensionQueryWindow(
	text: string,
	caret: number,
): { args: [string, number]; offset: number } {
	let start = Math.max(0, caret - EXTENSION_CONTEXT_CHARS);
	if (start > 0) {
		const lineStart = text.indexOf("\n", start);
		if (lineStart >= 0 && lineStart < caret) start = lineStart + 1;
		else if (isLowSurrogate(text.charCodeAt(start))) start++;
	}
	const lineEnd = text.indexOf("\n", caret);
	let end = Math.min(lineEnd < 0 ? text.length : lineEnd, caret + EXTENSION_TAIL_CHARS);
	if (end < text.length && isLowSurrogate(text.charCodeAt(end))) end--;
	return { args: [text.slice(start, end), caret - start], offset: start };
}

function isLowSurrogate(code: number): boolean {
	return code >= 0xdc00 && code <= 0xdfff;
}

/** One popup row of an extension answer, its edit moved into draft offsets. */
export interface ExtensionRow {
	label: string;
	description?: string;
	edit: ExtensionCompletionEdit;
}

/** `edit` as a span of the window plus a caret inside the edited window; null when malformed. */
function checkedEdit(edit: unknown, windowLength: number): ExtensionCompletionEdit | null {
	if (!edit || typeof edit !== "object") return null;
	if (!("start" in edit && "end" in edit && "insert" in edit && "caret" in edit)) return null;
	const { start, end, insert, caret } = edit;
	if (
		typeof start !== "number" ||
		typeof end !== "number" ||
		typeof caret !== "number" ||
		typeof insert !== "string" ||
		!Number.isInteger(start) ||
		!Number.isInteger(end) ||
		!Number.isInteger(caret) ||
		start < 0 ||
		start > end ||
		end > windowLength ||
		caret < 0 ||
		caret > windowLength - (end - start) + insert.length
	) {
		return null;
	}
	return { start, end, insert, caret };
}

/**
 * The rows of an `extensionCompletions` answer for a window of `windowLength` characters that
 * starts at `offset` in the draft; malformed rows are dropped, never trusted.
 */
export function extensionRows(
	reply: unknown,
	offset: number,
	windowLength: number,
): ExtensionRow[] {
	if (!reply || typeof reply !== "object" || !("items" in reply)) return [];
	const items: unknown = reply.items;
	if (!Array.isArray(items)) return [];
	const rows: ExtensionRow[] = [];
	for (const item of items as Partial<ExtensionCompletionItem>[]) {
		if (!item || typeof item.label !== "string") continue;
		const checked = checkedEdit(item.edit, windowLength);
		if (!checked) continue;
		const { start, end, insert, caret } = checked;
		const edit = { start: start + offset, end: end + offset, insert, caret: caret + offset };
		rows.push(
			typeof item.description === "string" && item.description !== ""
				? { label: item.label, description: item.description, edit }
				: { label: item.label, edit },
		);
	}
	return rows;
}

/** The draft after a picked row's edit, and where the caret goes. */
export function applyExtensionEdit(
	text: string,
	edit: ExtensionCompletionEdit,
): { text: string; caret: number } {
	return {
		text: text.slice(0, edit.start) + edit.insert + text.slice(edit.end),
		caret: edit.caret,
	};
}
