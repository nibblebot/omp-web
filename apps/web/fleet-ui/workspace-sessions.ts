import type {
	RosterEntry,
	SessionListEntry,
	SessionStatus,
	WorkspaceKind,
} from "#lib/wire/protocol";

// ---------------------------------------------------------------------------
// Workspaces and their sessions, as the sidebar shows them. A workspace is
// every non-clone roster row of one project on one folder (the main checkout
// or a linked worktree): several session processes may run there at once.
// The first row in roster order is the workspace's primary row, the one the
// sidebar renders; the others are secondary rows that show only as items of
// the workspace's session list. A clone is always a workspace of its own.
// Everything here is pure: callers pass the attached session and the rows.
// ---------------------------------------------------------------------------

/** Most items a workspace's inline session list shows (live sessions are never cut). */
export const WORKSPACE_RECENT_SESSIONS = 5;

/** What workspace grouping reads from a roster row. */
export interface WorkspaceMember {
	workspaceId: string;
	cwd: string;
	projectId?: string;
	workspaceKind?: WorkspaceKind;
}

/** Identity of the workspace a row belongs to: project + folder, or the clone itself. */
export function workspaceKey(row: WorkspaceMember): string {
	if (row.workspaceKind === "clone") return `clone\u0000${row.workspaceId}`;
	return `${row.projectId ?? ""}\u0000${row.cwd}`;
}

export interface WorkspaceGroups<T extends WorkspaceMember> {
	/** Rows of each workspace, keyed by its primary row's id, in roster order (primary first). */
	rowsOf: ReadonlyMap<string, readonly T[]>;
	/** The primary row id of every row's workspace (a primary maps to itself). */
	primaryOf: ReadonlyMap<string, string>;
}

/** Group `rows` (roster order) into workspaces; the first row of each is its primary. */
export function groupWorkspaces<T extends WorkspaceMember>(rows: readonly T[]): WorkspaceGroups<T> {
	const primaryByKey = new Map<string, string>();
	const rowsOf = new Map<string, T[]>();
	const primaryOf = new Map<string, string>();
	for (const row of rows) {
		const key = workspaceKey(row);
		const primary = primaryByKey.get(key);
		if (primary === undefined) {
			primaryByKey.set(key, row.workspaceId);
			rowsOf.set(row.workspaceId, [row]);
			primaryOf.set(row.workspaceId, row.workspaceId);
		} else {
			rowsOf.get(primary)!.push(row);
			primaryOf.set(row.workspaceId, primary);
		}
	}
	return { rowsOf, primaryOf };
}

/** The attached session, as far as a row's live file is concerned. */
export interface AttachedSession {
	workspaceId: string;
	sessionFile?: string;
}

/** The session file a row has open: the attached row's live file, else its `lastSessionFile`. */
export function liveSessionFile(
	row: Pick<RosterEntry, "workspaceId" | "lastSessionFile">,
	attached: AttachedSession | undefined,
): string | undefined {
	if (attached !== undefined && row.workspaceId === attached.workspaceId)
		return attached.sessionFile ?? row.lastSessionFile;
	return row.lastSessionFile;
}

/** A row of a workspace whose process is not asleep, with the session file it has open. */
export interface LiveSession {
	workspaceId: string;
	file: string | undefined;
}

/**
 * "+" starting a new session in a workspace: the row that runs it (an asleep
 * row waking into it, or the row a spawn created), null while the spawn is
 * unanswered.
 */
export interface NewSessionStart {
	workspaceId: string | null;
}

/** One item of a workspace's session list. */
export type WorkspaceSessionItem =
	| {
			kind: "live";
			/** `live:<workspaceId>`: stable while the row lives, whatever file it has open. */
			key: string;
			workspaceId: string;
			file: string | undefined;
			/** The listing entry of `file`, when the listing has it (a brand-new session has none). */
			entry?: SessionListEntry;
	  }
	| { kind: "recent"; key: string; file: string; entry: SessionListEntry }
	| {
			kind: "starting";
			/** `starting`: one per workspace, stable from the click until the new session runs. */
			key: string;
	  };

function liveItem(live: LiveSession, entry?: SessionListEntry): WorkspaceSessionItem {
	return {
		kind: "live",
		key: `live:${live.workspaceId}`,
		workspaceId: live.workspaceId,
		file: live.file,
		...(entry !== undefined ? { entry } : {}),
	};
}

/**
 * The items of a workspace's session list: the new session "+" is starting
 * (`starting`), then one per live row, then the newest listing entries
 * (`listing` is newest first) whose file no live row has open, until `limit`
 * items. Live items are never dropped by the cap. A live item sits at its
 * file's listing position; one whose file the listing lacks (a session not
 * written yet, or a listing older than the row) goes first after the starting
 * item. The row a new session is starting in shows only as the starting item,
 * never on the session it still has open, which stays listed as a recent one.
 */
export function mergeWorkspaceSessions(
	live: readonly LiveSession[],
	listing: readonly SessionListEntry[],
	starting?: NewSessionStart,
	limit: number = WORKSPACE_RECENT_SESSIONS,
): WorkspaceSessionItem[] {
	const startingId = starting?.workspaceId ?? null;
	const rows = startingId === null ? live : live.filter((row) => row.workspaceId !== startingId);
	const liveByFile = new Map<string, LiveSession>();
	for (const row of rows) {
		if (row.file !== undefined && !liveByFile.has(row.file)) liveByFile.set(row.file, row);
	}
	const listed = new Set<string>();
	for (const entry of listing) if (liveByFile.has(entry.path)) listed.add(entry.path);
	const items: WorkspaceSessionItem[] =
		starting !== undefined ? [{ kind: "starting", key: "starting" }] : [];
	for (const row of rows) {
		const placed =
			row.file !== undefined && listed.has(row.file) && liveByFile.get(row.file) === row;
		if (!placed) items.push(liveItem(row));
	}
	let budget = Math.max(0, limit - rows.length - (starting !== undefined ? 1 : 0));
	const seen = new Set<string>();
	for (const entry of listing) {
		if (seen.has(entry.path)) continue;
		seen.add(entry.path);
		const row = liveByFile.get(entry.path);
		if (row !== undefined) {
			items.push(liveItem(row, entry));
			continue;
		}
		if (budget === 0) continue;
		budget--;
		items.push({ kind: "recent", key: `file:${entry.path}`, file: entry.path, entry });
	}
	return items;
}

/** A workspace row as the open and new-session choices see it. */
export interface TargetRow {
	workspaceId: string;
	status: SessionStatus;
	/** The session file the row has open (liveSessionFile). */
	file: string | undefined;
	sessionEmpty?: boolean;
}

/**
 * Where a pick goes: `switch` attaches a row that already runs the session,
 * `resume` wakes or switches a row onto the file, `new` starts a fresh session
 * in a row, `spawn` starts another session process on the workspace's folder.
 */
export type SessionTarget =
	| { kind: "switch"; workspaceId: string }
	| { kind: "resume"; workspaceId: string }
	| { kind: "new"; workspaceId: string }
	| { kind: "spawn" };

/** Where opening a session goes. */
export type OpenTarget = Exclude<SessionTarget, { kind: "new" }>;
/** Where a new session goes. */
export type NewSessionTarget = Exclude<SessionTarget, { kind: "resume" }>;

/**
 * Where opening `file` of a workspace goes (`rows` primary first). A row that
 * has it open is switched to; else an asleep row wakes on it (the one that last
 * had it, else the primary, else any); else a new row resumes it, so no busy
 * process is switched away from its session. A clone has one row, which
 * resumes the file whatever it runs.
 */
export function chooseOpenTarget(
	rows: readonly TargetRow[],
	file: string,
	clone: boolean,
): OpenTarget {
	const primary = rows[0];
	if (primary === undefined) return { kind: "spawn" };
	if (clone) return { kind: "resume", workspaceId: primary.workspaceId };
	const open = rows.find((row) => row.status !== "asleep" && row.file === file);
	if (open !== undefined) return { kind: "switch", workspaceId: open.workspaceId };
	const asleep =
		rows.find((row) => row.status === "asleep" && row.file === file) ??
		(primary.status === "asleep" ? primary : undefined) ??
		rows.find((row) => row.status === "asleep");
	if (asleep !== undefined) return { kind: "resume", workspaceId: asleep.workspaceId };
	return { kind: "spawn" };
}

/**
 * Where "new session" in a workspace goes (`rows` primary first): a live row
 * whose session is still empty is switched to; else an asleep row (the primary
 * first) wakes and starts one; else a new row starts one. A running session is
 * never replaced. A clone starts it in its one row.
 */
export function chooseNewSessionTarget(
	rows: readonly TargetRow[],
	clone: boolean,
): NewSessionTarget {
	const primary = rows[0];
	if (primary === undefined) return { kind: "spawn" };
	if (clone) return { kind: "new", workspaceId: primary.workspaceId };
	const empty = rows.find(
		(row) => row.status !== "asleep" && (row.sessionEmpty === true || row.file === undefined),
	);
	if (empty !== undefined) return { kind: "switch", workspaceId: empty.workspaceId };
	const asleep =
		(primary.status === "asleep" ? primary : undefined) ??
		rows.find((row) => row.status === "asleep");
	if (asleep !== undefined) return { kind: "new", workspaceId: asleep.workspaceId };
	return { kind: "spawn" };
}
