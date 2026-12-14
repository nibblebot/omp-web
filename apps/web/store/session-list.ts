import type { SessionForkTrigger } from "@oh-my-pi/pi-coding-agent/session/session-entries";
import type { SessionStatus as ProcessStatus, SessionListEntry } from "#lib/wire/protocol";
import { displayTitle } from "../components/ui/title-icons";
import {
	groupWorkspaces,
	liveSessionFile,
	type AttachedSession,
	type WorkspaceMember,
} from "../fleet-ui/workspace-sessions";

// ---------------------------------------------------------------------------
// Pure session-list logic shared by the resume picker, the fleet sidebar's
// worktree session lists and (later) Analysis: row shape, Pinned / Today /
// Earlier grouping, title fallbacks, search matching and the client-side
// delete guard. No store state is read here; callers pass `now` and context
// explicitly so everything is deterministic.
// ---------------------------------------------------------------------------

/** Outcome of a stored session, as the session process reports it; anything else is `unknown`. */
export type SessionStatus =
	| "complete"
	| "interrupted"
	| "aborted"
	| "error"
	| "pending"
	| "unknown";

const KNOWN_STATUS: Record<SessionStatus, true> = {
	complete: true,
	interrupted: true,
	aborted: true,
	error: true,
	pending: true,
	unknown: true,
};

/** Narrow an untrusted status string; unrecognized values yield `undefined`. */
export function sessionStatus(value: unknown): SessionStatus | undefined {
	if (typeof value !== "string" || !Object.hasOwn(KNOWN_STATUS, value)) return undefined;
	return value as SessionStatus;
}

const STATUS_LABELS: Record<SessionStatus, string> = {
	complete: "Complete",
	interrupted: "Interrupted",
	aborted: "Aborted",
	error: "Ended with an error",
	pending: "In progress",
	unknown: "Status unknown",
};

/** Human label for a status dot (screen-reader text and tooltip). */
export function sessionStatusLabel(status: SessionStatus | undefined): string {
	return STATUS_LABELS[status ?? "unknown"];
}

/** The SDK's fork triggers, with the badge the picker shows for an opened copy. */
const FORK_TRIGGER_LABELS: Readonly<Record<SessionForkTrigger, string>> = {
	rewind: "Rewind",
	edit: "Edit",
	retry: "Retry",
	fork: "Fork",
	btw: "/btw",
	tan: "Tan",
	transfer: "Transfer",
	collab: "Collab",
	task: "Task",
	linked: "Linked",
};

const KNOWN_FORK_TRIGGERS = new Set<string>(Object.keys(FORK_TRIGGER_LABELS));

/** Narrow an untrusted header trigger; unrecognized values yield `undefined`. */
export function sessionForkTrigger(value: unknown): SessionForkTrigger | undefined {
	return typeof value === "string" && KNOWN_FORK_TRIGGERS.has(value)
		? (value as SessionForkTrigger)
		: undefined;
}

/** Badge text for an opened fork copy; `undefined` for the conversation's own line. */
export function sessionForkLabel(
	row: Pick<SessionRow, "familyOpen" | "forkTrigger" | "parentSessionFile">,
): string | undefined {
	if (
		row.familyOpen !== true ||
		row.forkTrigger === undefined ||
		row.parentSessionFile === undefined
	)
		return undefined;
	return FORK_TRIGGER_LABELS[row.forkTrigger];
}

/** The family toggle a row offers: open a folded family, or fold an opened one from its root. */
export function sessionFamilyToggle(
	row: Pick<SessionRow, "file" | "familyRoot" | "foldedCount" | "familyOpen">,
): { expanded: boolean; text: string; label: string } | undefined {
	const count = row.foldedCount ?? 0;
	if (count > 0) {
		return {
			expanded: false,
			text: `${count} more`,
			label: `Show ${count} more ${count === 1 ? "variant" : "variants"} of this session`,
		};
	}
	if (row.familyOpen === true && row.familyRoot !== undefined && row.file === row.familyRoot) {
		return { expanded: true, text: "fold", label: "Fold the variants of this session" };
	}
	return undefined;
}

/** One session as every list surface renders it. Identity is `id` + `file`. */
export interface SessionRow {
	id: string;
	/** Absolute session log path (`.jsonl`). */
	file: string;
	title?: string;
	cwd: string;
	/** Short project name for rows from other projects (last cwd segment). */
	projectLabel: string;
	createdMs?: number;
	modifiedMs: number;
	messageCount: number;
	status?: SessionStatus;
	/** `provider/model` of the last persisted assistant reply, when the listing knew it. */
	model?: string;
	/** First user prompt (<= 500 chars; the session may send "(no messages)"). */
	firstMessage?: string;
	/** Tail of the conversation text, shown in the preview pane. */
	recentText?: string;
	/** What created this session from its parent (rewind, edit and retry are the folded automatic forks). */
	forkTrigger?: SessionForkTrigger;
	/** The session file this one was forked from. */
	parentSessionFile?: string;
	/** A newer file continues this conversation; resuming the row opens that copy. */
	continuedInFile?: string;
	/** Root session file of the automatic-fork family this row belongs to. */
	familyRoot?: string;
	/** Older rewind/edit/retry copies this row folds; the toggle opens them. */
	foldedCount?: number;
	/** The row is one of an opened family's copies. */
	familyOpen?: boolean;
	/** Side-lane nesting in an opened family (0 for the line the conversation took). */
	familyDepth?: number;
	/**
	 * Pinned/Today/Earlier placement and order when this row must stay with its
	 * family: every copy carries the family's newest write so the groups never
	 * split a family or sort a copy above its root. Display still uses `modifiedMs`.
	 */
	groupModifiedMs?: number;
	/** Built from the session's indexed title alone (no cwd, first prompt, message count or status), until its full scan lands. */
	partial?: boolean;
	pinned: boolean;
	scope: "local" | "global";
	/** The session attached to this browser right now. */
	current?: boolean;
	/** Set when no registered project owns the folder: the row cannot resume until the folder is added. */
	blocked?: { reason: string; addProjectPath: string };
}

/** A roster session as owner resolution sees it. */
export interface SessionOwnerEntry extends WorkspaceMember {
	status: ProcessStatus;
	lastSessionFile?: string;
}

/** A registered project as owner resolution sees it. */
export interface SessionOwnerProject {
	projectId: string;
	path: string;
}

/** Who a session's folder resolves to: a session, several (ambiguous), a registered project, or nobody. */
export type SessionOwner =
	| { kind: "workspace"; workspaceId: string }
	| { kind: "ambiguous"; workspaceIds: string[] }
	| { kind: "project"; projectId: string; path: string }
	| { kind: "none" };

export function trimTrailingSlashes(path: string): string {
	return path.replace(/\/+$/, "");
}

/**
 * Resolve the owner of a session folder. Sessions on the exact folder win: the row
 * that has `sessionFile` open (the attached row's live file counts), else the
 * workspace's primary row when they all belong to one workspace (several session
 * processes may share a folder); rows of different workspaces on one folder stay
 * `ambiguous` (one id per workspace) so the caller keeps the explicit choice.
 * Otherwise the longest registered project that is the folder or one of its
 * parents owns it (it is started on resume). A sibling prefix (`/work/foobar` vs
 * `/work/foo`) never matches.
 */
export function resolveSessionOwner(
	cwd: string,
	ctx: {
		roster: readonly SessionOwnerEntry[];
		projects: readonly SessionOwnerProject[];
		attached?: AttachedSession;
	},
	sessionFile?: string,
): SessionOwner {
	const folder = trimTrailingSlashes(cwd);
	if (folder === "") return { kind: "none" };
	const onFolder = ctx.roster.filter((session) => trimTrailingSlashes(session.cwd) === folder);
	if (onFolder.length > 0) {
		const open =
			sessionFile === undefined
				? undefined
				: onFolder.find(
						(session) =>
							session.status !== "asleep" && liveSessionFile(session, ctx.attached) === sessionFile,
					);
		if (open !== undefined) return { kind: "workspace", workspaceId: open.workspaceId };
		// Grouped on the trimmed folder, so a trailing slash never splits a workspace.
		const primaries = [
			...groupWorkspaces(onFolder.map((session) => ({ ...session, cwd: folder }))).rowsOf.keys(),
		];
		const [only] = primaries;
		if (only !== undefined && primaries.length === 1)
			return { kind: "workspace", workspaceId: only };
		return { kind: "ambiguous", workspaceIds: primaries };
	}
	let owner: SessionOwnerProject | undefined;
	for (const project of ctx.projects) {
		const root = trimTrailingSlashes(project.path);
		if (root === "" || (folder !== root && !folder.startsWith(`${root}/`))) continue;
		if (!owner || root.length > trimTrailingSlashes(owner.path).length) owner = project;
	}
	return owner
		? { kind: "project", projectId: owner.projectId, path: owner.path }
		: { kind: "none" };
}

export type SessionGroupKey = "pinned" | "today" | "earlier";

export interface SessionGroup {
	key: SessionGroupKey;
	label: string;
	rows: SessionRow[];
	count: number;
}

export interface GroupedSessions {
	groups: SessionGroup[];
	/** Sum of every group's count: the one number every header and footer shows. */
	total: number;
}

const GROUP_LABELS: Record<SessionGroupKey, string> = {
	pinned: "Pinned",
	today: "Today",
	earlier: "Earlier",
};

const NO_MESSAGES = "(no messages)";
const TITLE_MAX = 80;

/** Start of the local calendar day containing `nowMs`. */
function startOfLocalDay(nowMs: number): number {
	const d = new Date(nowMs);
	d.setHours(0, 0, 0, 0);
	return d.getTime();
}

/**
 * Pinned (newest first), Today (local calendar day of `nowMs`), then Earlier.
 * Empty groups are omitted. Nothing is filtered or dropped, so
 * `total === sum(group.count)`.
 */
export function groupSessions(rows: readonly SessionRow[], nowMs: number): GroupedSessions {
	const dayStart = startOfLocalDay(nowMs);
	const at = (row: SessionRow): number => row.groupModifiedMs ?? row.modifiedMs;
	const buckets: Record<SessionGroupKey, SessionRow[]> = { pinned: [], today: [], earlier: [] };
	for (const row of rows) {
		if (row.pinned) buckets.pinned.push(row);
		else if (at(row) >= dayStart) buckets.today.push(row);
		else buckets.earlier.push(row);
	}
	const groups: SessionGroup[] = [];
	for (const key of ["pinned", "today", "earlier"] as const) {
		const list = buckets[key].toSorted((a, b) => at(b) - at(a));
		if (list.length > 0)
			groups.push({ key, label: GROUP_LABELS[key], rows: list, count: list.length });
	}
	return { groups, total: groups.reduce((sum, g) => sum + g.count, 0) };
}

function firstLine(text: string | undefined): string {
	if (text === undefined) return "";
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed) return trimmed;
	}
	return "";
}

/** First line of the first prompt, or "" when the session has none. */
function promptLine(row: SessionRow): string {
	const line = firstLine(row.firstMessage);
	return line === NO_MESSAGES ? "" : line;
}

/** The explicit title the user or agent gave, or "" (ids never count as titles). */
function explicitTitle(row: SessionRow): string {
	const title = displayTitle(row.title)?.trim() ?? "";
	return title === row.id ? "" : title;
}

/**
 * What a row is called: the explicit title, else the first prompt's first
 * line, else `Untitled · <local time>`. Never a raw id or file name.
 */
export function sessionDisplayTitle(row: SessionRow): string {
	const title = explicitTitle(row);
	if (title) return title;
	const prompt = promptLine(row);
	if (prompt) {
		return prompt.length > TITLE_MAX ? `${prompt.slice(0, TITLE_MAX - 1).trimEnd()}…` : prompt;
	}
	const stamp = row.modifiedMs || row.createdMs;
	if (!stamp) return "Untitled";
	const time = new Date(stamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	return `Untitled · ${time}`;
}

/**
 * What an expanded row shows: the latest conversation, else the first prompt; "" when it
 * has neither, or when the first prompt is already shown whole as the row's title.
 */
export function sessionExpandText(row: SessionRow): string {
	const recent = row.recentText?.trim();
	if (recent) return recent;
	const prompt = row.firstMessage?.trim();
	if (!prompt || prompt === NO_MESSAGES) return "";
	const titledByPrompt = !explicitTitle(row) && prompt === promptLine(row);
	return titledByPrompt && prompt.length <= TITLE_MAX ? "" : prompt;
}

/** A fleet `SessionListEntry` (list_workspace_sessions / EmptyTranscript) as a SessionRow; no pin state. */
export function sessionRowFromListEntry(
	entry: SessionListEntry,
	currentFile: string | undefined,
): SessionRow {
	const status = sessionStatus(entry.status);
	return {
		id: entry.id,
		file: entry.path,
		...(entry.name ? { title: entry.name } : {}),
		...(entry.firstMessage ? { firstMessage: entry.firstMessage } : {}),
		...(status !== undefined ? { status } : {}),
		cwd: entry.cwd,
		projectLabel: projectLabelFromCwd(entry.cwd),
		modifiedMs: entry.modifiedAt,
		messageCount: entry.messageCount,
		pinned: false,
		scope: "local",
		current: entry.path === currentFile,
	};
}

/** Short project name for a cwd: its last path segment. */
export function projectLabelFromCwd(cwd: string): string {
	const segments = cwd.split(/[\\/]/).filter(Boolean);
	return segments.at(-1) ?? "(no directory)";
}

/**
 * Case-insensitive literal search: every whitespace-separated term must occur
 * in the title, cwd, id, first prompt or recent conversation text.
 */
export function matchSessionRow(row: SessionRow, query: string): boolean {
	const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (terms.length === 0) return true;
	const haystack = [row.title, row.cwd, row.id, row.firstMessage, row.recentText]
		.filter((part): part is string => typeof part === "string")
		.join("\n")
		.toLowerCase();
	return terms.every((term) => haystack.includes(term));
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Compact relative age against an explicit clock; past a week, the local date. */
export function formatSessionAge(ms: number, nowMs: number): string {
	if (!ms) return "unknown time";
	const diff = nowMs - ms;
	if (diff < MINUTE_MS) return "just now";
	if (diff < 7 * DAY_MS) return formatRelativeSessionAge(ms, nowMs);
	return new Date(ms).toLocaleDateString();
}

/** Relative age only, never a date, for tight spots (the sidebar's session
 *  items): "now", "5m ago", "3h ago", "2d ago", "3w ago", "4mo ago", "2y ago". */
export function formatRelativeSessionAge(ms: number, nowMs: number): string {
	const diff = nowMs - ms;
	if (diff < MINUTE_MS) return "now";
	if (diff < HOUR_MS) return `${Math.floor(diff / MINUTE_MS)}m ago`;
	if (diff < DAY_MS) return `${Math.floor(diff / HOUR_MS)}h ago`;
	if (diff < 7 * DAY_MS) return `${Math.floor(diff / DAY_MS)}d ago`;
	if (diff < 30 * DAY_MS) return `${Math.floor(diff / (7 * DAY_MS))}w ago`;
	if (diff < 365 * DAY_MS) return `${Math.floor(diff / (30 * DAY_MS))}mo ago`;
	return `${Math.floor(diff / (365 * DAY_MS))}y ago`;
}

export const SESSION_TITLE_MAX = 200;

/** Trimmed single-line session title (1..200 chars), or null when unusable. */
export function normalizeSessionTitle(raw: string): string | null {
	const title = raw.replace(/\s+/g, " ").trim();
	return title.length >= 1 && title.length <= SESSION_TITLE_MAX ? title : null;
}

export interface SessionDeleteContext {
	/** The session file attached to this browser, if any. */
	attachedFile: string | null;
	/** The session advertises rename/delete of non-attached sessions. */
	manageAvailable: boolean;
}

export type SessionDeleteCheck =
	| {
			ok: true;
			/** Delete goes through the attached-session `deleteSession` call. */ current: boolean;
	  }
	| { ok: false; reason: string };

/**
 * Client-side guard the store consults before it asks the session to delete.
 * The session stays authoritative (realpath jail, listing membership, header
 * id, writer lock); this only refuses what can never be valid.
 */
export function validateSessionDelete(
	row: Pick<SessionRow, "id" | "file" | "current">,
	ctx: SessionDeleteContext,
): SessionDeleteCheck {
	if (!row.id) return { ok: false, reason: "This session has no id, so it cannot be deleted." };
	if (!row.file)
		return { ok: false, reason: "This session has no log file, so it cannot be deleted." };
	if (!/\.jsonl$/i.test(row.file)) {
		return { ok: false, reason: "Only .jsonl session logs can be deleted." };
	}
	if (row.current === true || row.file === ctx.attachedFile) return { ok: true, current: true };
	if (!ctx.manageAvailable) {
		return { ok: false, reason: "This server cannot delete sessions that are not attached." };
	}
	return { ok: true, current: false };
}
