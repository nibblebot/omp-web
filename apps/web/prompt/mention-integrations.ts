/**
 * `@computer`, `@browser` and `@int:` completion rows for the composer.
 *
 * The rows themselves are the session's integration mention entries: the
 * SDK's `IntegrationsMentionSource` lists the mentionable eval preludes and the
 * connected MCP resources, and the session sends that list over
 * `getIntegrationMentions`. Accepting a row inserts the SDK's mention URL
 * unchanged (`help://eval/computer`, `mcp://<uri>`); submitting the prompt lets
 * the session parse it and switch the mentioned tool on for the session, so the
 * browser never rewrites the text.
 */
import type { IntegrationMentionEntry } from "#lib/wire/protocol";
import { fuzzyRank } from "./autocomplete";

/** Rows a plain `@` query adds above the file list; `@int:` lists every entry. */
export const MIXED_INTEGRATION_MENTIONS = 4;
/** Cap for an `@int:` listing (the session already caps its rows). */
export const MAX_INTEGRATION_MENTIONS = 25;

export interface IntegrationMentionQuery {
	/** Text after `@` with an `int:` namespace stripped. */
	query: string;
	/** The token opened with `int:`: list integrations only, never files. */
	scoped: boolean;
}

/** `@int:` (any case) scopes to integrations; every other `@` body is a mixed query. */
export function parseIntegrationMention(body: string): IntegrationMentionQuery {
	const colon = body.indexOf(":");
	if (colon > 0 && body.slice(0, colon).toLowerCase() === "int") {
		return { scoped: true, query: body.slice(colon + 1) };
	}
	return { scoped: false, query: body };
}

export interface IntegrationMentionRow {
	label: string;
	detail: string;
	/** Text that replaces the `@…` token: the SDK mention URL plus a trailing space. */
	apply: string;
	entry: IntegrationMentionEntry;
}

/**
 * Match strength of one key for `query`: exact, prefix, substring, then (only
 * in an explicit `@int:` scope) a scattered subsequence, mirroring the SDK
 * source's tiers. Substring rather than fuzzy outside that scope keeps a
 * short query like "brow" from matching letters scattered through a URI.
 */
function keyRank(query: string, key: string, fuzzy: boolean): number | null {
	if (!key) return null;
	const needle = query.toLowerCase();
	const candidate = key.toLowerCase();
	if (candidate === needle) return 0;
	const at = candidate.indexOf(needle);
	if (at === 0) return 1;
	if (at > 0) return 2;
	return fuzzy ? fuzzyRank(query, key) : null;
}

/**
 * Match strength of `entry` for `query`: the best of its label, URL and server.
 * Only an explicit `@int:` query also searches the dim detail and falls back to
 * fuzzy matching, as the SDK source does in the integrations scope.
 */
function entryRank(query: string, entry: IntegrationMentionEntry, scoped: boolean): number | null {
	const keys = [entry.label, entry.url, entry.server ?? ""];
	if (scoped) keys.push(entry.detail);
	let best: number | null = null;
	for (const key of keys) {
		const rank = keyRank(query, key, scoped);
		if (rank !== null && (best === null || rank < best)) best = rank;
	}
	return best;
}

/**
 * Completion rows for the `@` body under the caret, best match first. An empty
 * query keeps the session's order, which is why the preludes (Computer use,
 * Browser) lead a fresh `@`. A plain `@` shows a few rows above the file list;
 * `@int:` shows every integration row.
 */
export function integrationMentionRows(
	body: string,
	entries: readonly IntegrationMentionEntry[],
	limit?: number,
): IntegrationMentionRow[] {
	const { query, scoped } = parseIntegrationMention(body);
	const cap = limit ?? (scoped ? MAX_INTEGRATION_MENTIONS : MIXED_INTEGRATION_MENTIONS);
	const needle = query.trim();
	const ranked: Array<{ rank: number; order: number; entry: IntegrationMentionEntry }> = [];
	entries.forEach((entry, order) => {
		const rank = entryRank(needle, entry, scoped);
		if (rank !== null) ranked.push({ rank, order, entry });
	});
	ranked.sort((a, b) => a.rank - b.rank || a.order - b.order);
	return ranked.slice(0, cap).map(({ entry }) => ({
		label: entry.label,
		detail: entry.server ? `${entry.server} · ${entry.detail}` : entry.detail,
		apply: `${entry.url} `,
		entry,
	}));
}

/** The SDK's mention URL grammar for the schemes integrations use. */
const INTEGRATION_MENTION_RE = /(^|[\s"'`(<=])((?:help|mcp):\/\/[^\s"'`()<>\p{Cc}]+)/gu;

export interface DraftIntegrationMention {
	entry: IntegrationMentionEntry;
	/** Start of the URL itself; the delimiter before it stays. */
	start: number;
	/** End of the URL itself (exclusive). */
	end: number;
}

/** Mentions of a known integration entry in a draft, in text order. */
export function integrationMentionsInDraft(
	text: string,
	entries: readonly IntegrationMentionEntry[],
): DraftIntegrationMention[] {
	if (!text.includes("://")) return [];
	const byUrl = new Map(entries.map((entry) => [entry.url, entry]));
	const found: DraftIntegrationMention[] = [];
	for (const match of text.matchAll(INTEGRATION_MENTION_RE)) {
		const url = match[2]!;
		const entry = byUrl.get(url);
		if (!entry) continue;
		const start = (match.index ?? 0) + match[1]!.length;
		found.push({ entry, start, end: start + url.length });
	}
	return found;
}

/** Remove one draft mention and one separator space, keeping the rest of the draft as written. */
export function removeIntegrationMention(text: string, mention: DraftIntegrationMention): string {
	let start = mention.start;
	let end = mention.end;
	if (end < text.length && /\s/.test(text[end]!)) end++;
	else if (start > 0 && /\s/.test(text[start - 1]!)) start--;
	return text.slice(0, start) + text.slice(end);
}
