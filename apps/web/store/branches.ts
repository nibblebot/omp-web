import { call, state } from "../state";
import { graphGeneration } from "./graph";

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
	/** The entry the row stands on: a split's last shared entry, a leaf's last entry. */
	at?: string;
	/** The path keys ending on a leaf. A split carries the ends folded into it. */
	keys: string[];
	shape: BranchGraphShape;
	/** A split's closest prompt before it, a leaf's name (why its branch split). */
	label: string;
	/** A split's nested branch prompt or a leaf's ending exchange. */
	detail?: string;
	/** The current branch runs through this row (or ends on it). */
	current: boolean;
}

/** The session tree's split and branch-end rows, the current branch first. */
export interface SessionBranchesPage {
	sessionId: string;
	revision: string;
	leafId: string | null;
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

/** Last answer, keyed by session and graph generation: a navigation or switch refetches. */
let cached: SessionBranchesPage | null = null;
let cacheKey = "";
/** Latest load: an older answer that lands late never replaces a newer one or the cache. */
let issue = 0;

/**
 * Load the session tree's branches. The answer is cached until the transcript is
 * replaced (`noteTranscriptReplaced` bumps `graphGeneration`) or the session
 * changes; `refresh` asks the server again. A call in flight when the graph
 * changes is dropped rather than cached, since its rows would name a tree the
 * browser no longer shows.
 */
export async function loadBranches(
	options: { refresh?: boolean } = {},
): Promise<SessionBranchesPage> {
	const generation = graphGeneration();
	const key = `${state.sessionId}\u0000${generation}`;
	if (!options.refresh && cached !== null && cacheKey === key) return cached;
	const mine = ++issue;
	const page = (await call("getSessionBranches", [])) as SessionBranchesPage;
	if (generation !== graphGeneration()) throw new Error("Branches changed while loading; refresh");
	if (mine === issue) {
		cached = page;
		cacheKey = `${page.sessionId}\u0000${graphGeneration()}`;
	}
	return page;
}
