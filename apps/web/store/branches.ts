import { call } from "../state";

/**
 * Browser-side branch graph vocabulary. The wire answer is composed by
 * `apps/session/graph-model-adapter.ts` from the session tree (the same SDK
 * conversation tree and lane layout `/tree`'s Branches tab draws), so the
 * shapes here mirror that read-only method's `SessionBranchesPage`.
 */
export type BranchGraphCell = "node" | "rail" | "blank" | "across" | "cross" | "tee" | "corner";

/** Where a branch row's lanes run. */
export interface BranchGraphShape {
	/** Side branches between the row and the root: a fork's first branch stays at its depth, later ones nest one deeper. */
	depth: number;
	/** A lane runs into the row from above: every row but one at a root. */
	top: boolean;
	/** The row has branches leaving it. */
	parent: boolean;
	/** The row's lanes, left to right; the row's marker is its `node` cell. */
	cells: BranchGraphCell[];
	/** The lanes still running under the row. */
	below: boolean[];
}

/** A split (where branches part) or a leaf (where one ends) of the session's conversation tree. */
export interface BranchRow {
	kind: "split" | "leaf";
	/** The entry the row stands on, and a switch moves the leaf to: a split's last shared entry, a leaf's last entry. */
	at: string;
	/** The path keys ending on a leaf. A split carries the ends folded into it. */
	keys: string[];
	shape: BranchGraphShape;
	/** A split's closest prompt before it, a leaf's name (why its branch split). */
	label: string;
	/** A split's nested branch prompt or a leaf's ending exchange. */
	detail?: string;
	/** The label the user set on the `at` entry; absent when it has none. */
	entryLabel?: string;
	/** The current branch runs through this row (or ends on it). */
	current: boolean;
}

/** The session tree's split and branch-end rows, the current branch first. */
export interface SessionBranchesPage {
	sessionId: string;
	/** The tree revision `navigateTree` checks: a switch to a row passes this page's. */
	revision: string;
	leafId: string | null;
	/** Each row stands on its own entry: no two rows share an `at`. */
	rows: BranchRow[];
}

/** Branch ends and split points across `rows`; a split's folded ends count as branches too. */
export function branchSummary(rows: readonly BranchRow[]): { branches: number; splits: number } {
	let branches = 0;
	let splits = 0;
	for (const row of rows) {
		if (row.kind === "split") {
			splits += 1;
			branches += row.keys.length;
		} else branches += Math.max(1, row.keys.length);
	}
	return { branches, splits };
}

/**
 * The rows a search shows, as the TUI's Branches tab searches: every whitespace-separated token
 * of `query` must occur, case-insensitive, in what the row reads (its label, detail and entry label).
 * Runs in the browser on the loaded rows, never as a request.
 */
export function branchRowsMatching(
	rows: readonly BranchRow[],
	query: string,
): readonly BranchRow[] {
	const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (tokens.length === 0) return rows;
	return rows.filter((row) => {
		const text = `${row.label} ${row.detail ?? ""} ${row.entryLabel ?? ""}`.toLowerCase();
		return tokens.every((token) => text.includes(token));
	});
}

/**
 * The row a selection lands on: the one standing on `entryId`, else the current branch's own row
 * (the one standing on the leaf, else the last row the current branch runs through), else the first.
 */
export function branchRowFor(
	rows: readonly BranchRow[],
	entryId: string | null,
	leafId: string | null,
): BranchRow | undefined {
	return (
		(entryId === null ? undefined : rows.find((row) => row.at === entryId)) ??
		(leafId === null ? undefined : rows.find((row) => row.at === leafId)) ??
		rows.findLast((row) => row.current) ??
		rows[0]
	);
}

/** The session's branches as they are now: every load asks the session (each turn changes them). */
export async function loadBranches(): Promise<SessionBranchesPage> {
	return (await call("getSessionBranches", [])) as SessionBranchesPage;
}
