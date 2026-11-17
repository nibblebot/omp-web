/**
 * Parser for the SDK grep tool's text output (pi-coding-agent tools/grep.ts and
 * pi-tui tools/grouped-file-output.ts, match-line-format.ts). Shapes handled:
 *
 * - Grouped (a directory or several paths): `# dir/` and `## file.ts#TAG`
 *   headers nested one `#` per level, the shared prefix folded into the top
 *   header; blank lines separate groups.
 * - Flat (one file): an optional `[path#TAG]` header, then match rows.
 * - Match rows: `*12:text` (hashline mode) or `*12|text` (plain), context rows
 *   with a space marker instead of `*`; the display form `*12│text` is accepted too.
 * - `...` (or `│...`) between non-adjacent context runs.
 * - Anything else (limit/warning notes, "No matches") stays a text row.
 */

export type SearchRow =
	| { kind: "file"; path: string }
	| {
			kind: "line";
			/** Full path of the owning file, when known. */
			path: string | undefined;
			no: number;
			mark: boolean;
			text: string;
			/** Column of the first match, when the SDK appended ` [col N]` to a cut line. */
			col: number | undefined;
	  }
	| { kind: "gap" }
	| { kind: "text"; text: string };

const GROUP_HEADER = /^(#+) (.*)$/;
const FLAT_HEADER = /^\[(.+)#[0-9a-z]+\]$/i;
const HEADER_TAG = /#[0-9a-f]+$/i;
const HEADER_SUFFIX = /\s+\([^)]*\)\s*$/;
const MATCH_LINE = /^([ *]?)(\d+)[:|│](.*)$/;
const GAP_LINE = /^\s*(?:│)?\.\.\.$/;
const COLUMN_SUFFIX = / \[col (\d+)\]$/;

/** Parse grep output; `fallbackPath` owns rows that precede any header (single-file scope). */
export function parseGrepOutput(output: string, fallbackPath?: string): SearchRow[] {
	const rows: SearchRow[] = [];
	const dirs: string[] = [];
	let current = fallbackPath;
	for (const line of output.split("\n")) {
		if (line.length === 0) continue;
		const group = GROUP_HEADER.exec(line);
		if (group) {
			const depth = group[1].length;
			const rest = group[2].trimEnd();
			dirs.length = Math.min(dirs.length, depth - 1);
			if (rest.endsWith("/")) {
				dirs[depth - 1] = rest.slice(0, -1).replace(HEADER_SUFFIX, "");
				continue;
			}
			const name = rest.replace(HEADER_SUFFIX, "").replace(HEADER_TAG, "");
			current = [...dirs.filter(Boolean), name].join("/");
			rows.push({ kind: "file", path: current });
			continue;
		}
		const flat = FLAT_HEADER.exec(line);
		if (flat) {
			current = flat[1];
			rows.push({ kind: "file", path: current });
			continue;
		}
		const match = MATCH_LINE.exec(line);
		if (match) {
			let text = match[3];
			let col: number | undefined;
			const cut = match[1] === "*" ? COLUMN_SUFFIX.exec(text) : null;
			if (cut) {
				col = Number(cut[1]);
				text = text.slice(0, cut.index);
			}
			rows.push({
				kind: "line",
				path: current,
				no: Number(match[2]),
				mark: match[1] === "*",
				text,
				col,
			});
			continue;
		}
		if (GAP_LINE.test(line)) {
			rows.push({ kind: "gap" });
			continue;
		}
		rows.push({ kind: "text", text: line });
	}
	return rows;
}

/** Binary files named in the warning row before the rest collapse into a count (the SDK's own note caps at the same number). */
export const BINARY_MATCH_SHOWN = 5;

export interface BinaryMatches {
	/** The first `BINARY_MATCH_SHOWN` paths, as the SDK reported them (relative to the session's working directory, absolute outside it). */
	shown: string[];
	/** Paths past the cap; 0 when every one is shown. */
	more: number;
}

/**
 * The binary files a grep result says also match (`details.binaryMatches`, SDK 18.20.0+: native grep
 * skips binary files unless named and lists those whose content matches). Details are untrusted and
 * absent on older transcripts: anything but an array yields `null`, non-string and blank entries are
 * dropped, and an array with no usable path yields `null` (no warning).
 */
export function parseBinaryMatches(details: unknown): BinaryMatches | null {
	if (typeof details !== "object" || details === null || !("binaryMatches" in details)) return null;
	const raw = details.binaryMatches;
	if (!Array.isArray(raw)) return null;
	const paths = raw.filter((p): p is string => typeof p === "string" && p.trim() !== "");
	if (paths.length === 0) return null;
	return {
		shown: paths.slice(0, BINARY_MATCH_SHOWN),
		more: Math.max(0, paths.length - BINARY_MATCH_SHOWN),
	};
}

/** The warning row's text: `Binary files also match: a, b and 3 more files`. */
export function binaryMatchText(binary: BinaryMatches): string {
	const list = binary.shown.join(", ");
	if (binary.more === 0) return `Binary files also match: ${list}`;
	return `Binary files also match: ${list} and ${binary.more} more ${binary.more === 1 ? "file" : "files"}`;
}

/** The SDK's own `Binary files also match (...)` note line, which the structured warning row replaces. */
const BINARY_NOTE = /^Binary files also match\b/;

/** Drop the SDK's text note for binary matches from parsed rows once the structured warning row stands in for it. */
export function withoutBinaryNote(rows: SearchRow[]): SearchRow[] {
	return rows.filter((row) => row.kind !== "text" || !BINARY_NOTE.test(row.text));
}
