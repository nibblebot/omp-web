/**
 * Targeted resume and resume-list pins: session-side adapter.
 *
 * OWNERSHIP: this module is the ONLY place that composes the SDK resume /
 * pins surface for browser-driven resume. Session method wiring in methods.ts
 * calls {@link createResumeHandlers}; the fleet edge, protocol, state and web
 * prompt command table are NEVER touched here.
 *
 * SDK reuse (installed @oh-my-pi/pi-coding-agent 19.6.1; revalidate on bump):
 * - session/session-listing.ts: `listSessionsForPicker` and
 *   `listAllSessionsForPicker` (the picker's two-pass listing: cached and
 *   history.db-titled rows at once, then the full scan with sessions another
 *   client started (header `origin`) and unpinned empties dropped, which also
 *   writes the scanned titles back to history.db; the `visibleInPicker`
 *   filter they apply is module-private), `PickerListing`,
 *   and `listSessions` / `listAllSessions` (the full scans that
 *   {@link resolveResumeTarget} matches against). The matcher
 *   `sessionMatchesResumeArg` and `sessionIdFromSessionPath` are
 *   module-PRIVATE in the SDK, so {@link matchesResumeArg} below mirrors
 *   their exact grammar (case-insensitive ID-prefix, filename-prefix,
 *   fileSessionId-after-last-underscore) instead of inventing a second one.
 *   `findSessionContinuation` follows a conversation that went on in a newer
 *   file (another process held the file, or it was replaced) so resuming an
 *   old copy never revives the transcript before the move.
 * - modes/view-model/overlays/session-families.ts: `foldSessionFamilies`
 *   groups the SDK's automatic forks (`rewind`/`edit`/`retry`, whose header
 *   names the parent) into one picker row, keeping pinned sessions visible
 *   and opening a family when the browser asks (the root path in
 *   `openFamilies`).
 * - `SessionInfo.model` is the `provider/model` of the last persisted
 *   assistant reply; the picker shows it per row.
 * - session/session-storage.ts: `FileSessionStorage` (the only storage that
 *   reads and writes history.db).
 * - session/session-pins.ts: `loadPinnedSessionIds` / `toggleSessionPin` /
 *   `unpinSession` (the atomic, idempotent unpin used on session delete;
 *   cross-process file lock, atomic replace; server-owned file, durable
 *   across restart) + `sortPinnedFirst` (stable pinned-first; unknown ids
 *   no-op).
 * - session/session-paths.ts: `computeDefaultSessionDir` (canonical
 *   cwd-derived dir, same derivation the session's list_sessions uses).
 *
 * SECURITY: ID/prefix/allowed-host-paths only. Path-shaped args are
 * realpath-jailed to the session dir and must resolve to a KNOWN session
 * file — recoverable files are never invented. Secrets and tokens never
 * appear in DTOs. No stdout writes (OMP_SESSION| reserved).
 *
 * Wire handlers use the existing call_result transport.
 */

import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { foldSessionFamilies } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/session-families";
import type { SessionForkTrigger } from "@oh-my-pi/pi-coding-agent/session/session-entries";
import {
	findSessionContinuation,
	listAllSessions,
	listAllSessionsForPicker,
	listSessions,
	listSessionsForPicker,
	type PickerListing,
	type SessionContinuation,
	type SessionInfo,
	type SessionStatus,
} from "@oh-my-pi/pi-coding-agent/session/session-listing";
import {
	loadPinnedSessionIds,
	sortPinnedFirst,
	toggleSessionPin,
	unpinSession,
} from "@oh-my-pi/pi-coding-agent/session/session-pins";
import { computeDefaultSessionDir } from "@oh-my-pi/pi-coding-agent/session/session-paths";
import { FileSessionStorage } from "@oh-my-pi/pi-coding-agent/session/session-storage";
import type { LifecycleMirror } from "./lifecycle-adapter";
import {
	deleteResumeSession,
	renameResumeSession,
	ResumeInputError,
	type ResumeManageDeps,
} from "./resume-manage";
import type { SessionEntry } from "./session-entry";

// ---------------------------------------------------------------------------
// Shared shapes (JSON-safe; Dates are epoch millis, Sets are arrays)
// ---------------------------------------------------------------------------

/** A newer copy of a conversation opened in place of the session file that was asked for. */
export interface ResumeContinuedFrom {
	/** Id of the session that was asked for. */
	id: string;
	/** Its file, the transcript resuming it would have revived. */
	sessionFile: string;
	/** Copies the conversation went on in, the asked-for file and the opened one included. */
	copies: number;
}

/** One resumable session for the picker. Identity is `id` + `sessionFile`. */
export interface ResumeCandidate {
	id: string;
	/** Absolute main JSONL path — the switchSession argument. */
	sessionFile: string;
	cwd: string;
	title?: string;
	createdMs: number;
	modifiedMs: number;
	messageCount: number;
	size: number;
	status?: SessionStatus;
	/** Capped display snippet (never the full transcript). */
	firstMessage: string;
	/** Last <=600 chars of conversation text (preview pane). */
	recentText?: string;
	/** `provider/model` of the last persisted assistant reply (SDK `SessionInfo.model`). */
	model?: string;
	/** What created this session from its parent (header `forkTrigger`). */
	forkTrigger?: SessionForkTrigger;
	/** The session file this one was forked from, when it was. */
	parentSessionFile?: string;
	/** Id of the session a rewind, edit or retry branches off in the conversation. */
	branchOf?: string;
	/** Id of the session whose conversation this file continues (header `continuationOf`). */
	continuationOf?: string;
	/** A newer file continues this conversation; resuming this row opens that copy. */
	continuedInFile?: string;
	/** Root session file of the automatic-fork family this row belongs to (two or more copies). */
	familyRoot?: string;
	/** Older rewind/edit/retry copies folded into this row; the picker's toggle opens them. */
	foldedCount?: number;
	/** The family is opened: this row is one of its copies. */
	familyOpen?: boolean;
	/** Side-lane nesting of this copy in an opened family (0 for the line the conversation took). */
	familyDepth?: number;
	/** Set when a newer copy was opened instead of the file that was asked for. */
	continuedFrom?: ResumeContinuedFrom;
	pinned: boolean;
	scope: "local" | "global";
}

/** Capability pair for server-advertised availability (never version-guessed). */
export interface ResumeCapability {
	available: boolean;
	reason?: string;
}

export type ResumeRefusalReason = "unauthorized-path" | "missing-arg";

export type ResolveResumeTarget =
	| { kind: "unique"; session: ResumeCandidate; scope: "local" | "global" }
	| { kind: "ambiguous"; candidates: ResumeCandidate[] }
	| { kind: "missing"; scopeChecked: "local" | "global"; searched: number }
	| { kind: "refused"; reason: ResumeRefusalReason; message: string };

/** Cap on ambiguous-choice lists (ID prefixes can match many sessions). */
export const AMBIGUOUS_CAP = 20;

/** Default/max rows for resumeList. Mirrors the session list_sessions ceiling. */
export const RESUME_LIST_DEFAULT_LIMIT = 100;
export const RESUME_LIST_MAX_LIMIT = 200;

const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// ---------------------------------------------------------------------------
// Resume selector grammar (mirrors the SDK-private sessionMatchesResumeArg)
// ---------------------------------------------------------------------------

/**
 * Case-insensitive ID-prefix, filename-prefix, or fileSessionId-after-last-
 * underscore match. Kept byte-identical to the SDK's private matcher so the
 * browser resolves exactly what the TUI `/resume <arg>` resolves.
 */
export function matchesResumeArg(id: string, sessionPath: string, sessionArg: string): boolean {
	const normalizedArg = sessionArg.toLowerCase();
	if (normalizedArg.length === 0) return false;
	if (id.toLowerCase().startsWith(normalizedArg)) return true;
	const fileName = path.basename(sessionPath, ".jsonl").toLowerCase();
	if (fileName.startsWith(normalizedArg)) return true;
	const separator = fileName.lastIndexOf("_");
	if (separator < 0) return false;
	return fileName.slice(separator + 1).startsWith(normalizedArg);
}

/** Picker-shape additions the list/resolver compute beyond one {@link SessionInfo}. */
type CandidateExtras = Partial<
	Pick<
		ResumeCandidate,
		| "continuedInFile"
		| "familyRoot"
		| "foldedCount"
		| "familyOpen"
		| "familyDepth"
		| "continuedFrom"
	>
>;

function toCandidate(
	info: SessionInfo,
	scope: "local" | "global",
	pinned: ReadonlySet<string>,
	extras: CandidateExtras = {},
): ResumeCandidate {
	const recentText = info.allMessagesText.slice(-600).trim();
	return {
		id: info.id,
		sessionFile: info.path,
		cwd: info.cwd,
		...(info.title !== undefined ? { title: info.title } : {}),
		createdMs: info.created.getTime(),
		modifiedMs: info.modified.getTime(),
		messageCount: info.messageCount,
		size: info.size,
		...(info.status !== undefined ? { status: info.status } : {}),
		firstMessage: info.firstMessage.slice(0, 500),
		...(recentText.length > 0 ? { recentText } : {}),
		...(info.model !== undefined ? { model: info.model } : {}),
		...(info.forkTrigger !== undefined ? { forkTrigger: info.forkTrigger } : {}),
		...(info.parentSessionPath !== undefined ? { parentSessionFile: info.parentSessionPath } : {}),
		...(info.branchOf !== undefined ? { branchOf: info.branchOf } : {}),
		...(info.continuationOf !== undefined ? { continuationOf: info.continuationOf } : {}),
		...extras,
		pinned: pinned.has(info.id),
		scope,
	};
}

/** The newer copy of `sessionFile`'s conversation, when it went on in another file. */
export function followSessionContinuation(
	sessionFile: string,
	storage: FileSessionStorage = new FileSessionStorage(),
): Promise<SessionContinuation | undefined> {
	return findSessionContinuation(sessionFile, storage);
}

function continuedFrom(continuation: SessionContinuation, askedId: string): ResumeContinuedFrom {
	return { id: askedId, sessionFile: continuation.from, copies: continuation.copies };
}

/**
 * The candidate an explicit resume key opens: `match`, or the copy its
 * conversation went on in. Resuming the old file would revive the transcript
 * as it was before the move, so the newest copy is the one to switch to (the
 * SDK's `findSessionContinuation`; a deliberate fork never sets
 * `continuationOf`, so it is never followed).
 */
async function uniqueCandidate(
	match: SessionInfo,
	scope: "local" | "global",
	pinned: ReadonlySet<string>,
	storage: FileSessionStorage,
): Promise<ResumeCandidate> {
	const continuation = await followSessionContinuation(match.path, storage);
	if (continuation === undefined) return toCandidate(match, scope, pinned);
	return toCandidate(continuation.session, scope, pinned, {
		continuedFrom: continuedFrom(continuation, match.id),
	});
}

export interface ResumeQuery {
	cwd: string;
	sessionDir?: string;
	agentDir?: string;
	allowGlobalFallback?: boolean;
}

function resolveSessionDir(query: ResumeQuery): string {
	return query.sessionDir ?? computeDefaultSessionDir(query.cwd, new FileSessionStorage());
}

/** True when the arg is path-shaped (never treated as an ID prefix). */
function looksLikePath(arg: string): boolean {
	return arg.includes("/") || arg.includes("\\") || arg.endsWith(".jsonl") || arg.startsWith(".");
}

/** Realpath of `candidate`, or null when it does not exist. */
async function tryRealpath(candidate: string): Promise<string | null> {
	try {
		return await realpath(candidate);
	} catch {
		return null;
	}
}

/**
 * Resolve a resume argument to a unique session, an explicit ambiguous
 * choice list, a scoped miss, or a refusal. Bare/empty input is a miss (the
 * web store opens the picker instead). Wrong profile/workspace/cwd scoping
 * beyond this session is refused roster-side by the web store (wake/switch of
 * the owning session via the existing spawn_resume+attach path) — this
 * adapter never spawns a parallel attachment.
 */
export async function resolveResumeTarget(
	sessionArg: string,
	query: ResumeQuery,
): Promise<ResolveResumeTarget> {
	const raw = sessionArg.trim();
	if (raw.length === 0) {
		return {
			kind: "refused",
			reason: "missing-arg",
			message: "Provide a session ID, ID prefix, or authorized session path.",
		};
	}
	const sessionDir = resolveSessionDir(query);
	const storage = new FileSessionStorage();
	const pinned = await loadPinnedSessionIds(query.agentDir);

	// Path-shaped args: realpath jail to the session dir, then membership
	// against KNOWN session files only. Outside the dir -> refused; inside
	// but unknown/missing -> missing (never invent a recoverable file).
	if (looksLikePath(raw)) {
		const realDir = await tryRealpath(sessionDir);
		if (realDir === null) {
			return { kind: "missing", scopeChecked: "local", searched: 0 };
		}
		const candidate = path.resolve(query.cwd, raw);
		const realCandidate = await tryRealpath(candidate);
		if (realCandidate === null) {
			return { kind: "missing", scopeChecked: "local", searched: 0 };
		}
		const rel = path.relative(realDir, realCandidate);
		if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
			return {
				kind: "refused",
				reason: "unauthorized-path",
				message: "Session paths must live inside this project's session directory.",
			};
		}
		const local = await listSessions(sessionDir, storage);
		const match = local.find((s) => s.path === realCandidate || s.path === candidate);
		if (!match) {
			return { kind: "missing", scopeChecked: "local", searched: local.length };
		}
		return {
			kind: "unique",
			session: await uniqueCandidate(match, "local", pinned, storage),
			scope: "local",
		};
	}

	// ID / prefix grammar: local first, then the SDK's global fallback rule
	// (explicit sessionDir opts out unless allowGlobalFallback is set).
	const local = await listSessions(sessionDir, storage);
	const localMatches = local.filter((s) => matchesResumeArg(s.id, s.path, raw));
	if (localMatches.length === 1 && localMatches[0]) {
		return {
			kind: "unique",
			session: await uniqueCandidate(localMatches[0], "local", pinned, storage),
			scope: "local",
		};
	}
	if (localMatches.length > 1) {
		return {
			kind: "ambiguous",
			candidates: localMatches.slice(0, AMBIGUOUS_CAP).map((s) => toCandidate(s, "local", pinned)),
		};
	}
	const mayFallBack = query.sessionDir === undefined || query.allowGlobalFallback === true;
	if (!mayFallBack) {
		return { kind: "missing", scopeChecked: "local", searched: local.length };
	}
	const global = await listAllSessions(storage);
	const globalMatches = global.filter((s) => matchesResumeArg(s.id, s.path, raw));
	if (globalMatches.length === 1 && globalMatches[0]) {
		return {
			kind: "unique",
			session: await uniqueCandidate(globalMatches[0], "global", pinned, storage),
			scope: "global",
		};
	}
	if (globalMatches.length > 1) {
		return {
			kind: "ambiguous",
			candidates: globalMatches
				.slice(0, AMBIGUOUS_CAP)
				.map((s) => toCandidate(s, "global", pinned)),
		};
	}
	return { kind: "missing", scopeChecked: "global", searched: local.length + global.length };
}

// ---------------------------------------------------------------------------
// Resume listing + durable pins
// ---------------------------------------------------------------------------

export type ResumeListPhase = "preliminary" | "complete";

export interface ListResumeCandidatesOptions {
	cwd: string;
	sessionDir?: string;
	/** Agent sessions root; required to list other projects (`allProjects`). */
	sessionsRoot?: string;
	agentDir?: string;
	pinnedIds?: ReadonlySet<string>;
	query?: string;
	limit?: number;
	allProjects?: boolean;
	/** `preliminary` answers with the rows history.db titles at once; `complete` (default) waits for the full scan. */
	phase?: ResumeListPhase;
	/** Scans a `preliminary` call started, for the `complete` call that follows it to take over. */
	heldListings?: HeldListings;
	/**
	 * Root session files of automatic-fork families (rewind/edit/retry copies)
	 * whose copies the picker has opened. Empty (the default) folds each family
	 * into one row.
	 */
	openFamilies?: readonly string[];
	/**
	 * The attached session's file: its family shows that session's row instead
	 * of folding it into the newest copy. Omitted when nothing is attached.
	 */
	currentSessionFile?: string;
}

/** A picker row built from history.db's indexed title, file name and stat alone. */
export type ResumePartialCandidate = Pick<
	ResumeCandidate,
	"id" | "sessionFile" | "title" | "createdMs" | "modifiedMs" | "size" | "pinned" | "scope"
> & { partial: true };

export interface ResumeListResult {
	candidates: Array<ResumeCandidate | ResumePartialCandidate>;
	pinnedIds: string[];
	sessionDir: string;
	total: number;
	allProjects: boolean;
	/** False only for a `preliminary` answer whose full scan is still running. */
	complete: boolean;
}

/** One picker scan the SDK started, kept for the `complete` call that follows the `preliminary` one. */
interface HeldListing {
	at: number;
	listing: PickerListing;
	pinned: ReadonlySet<string>;
}

/** Held scans by scope: at most one per (this project | every project) key. */
export type HeldListings = Map<string, HeldListing>;

/** A held scan is the same request's only briefly; later it may be stale (a rename, a delete). */
const HELD_LISTING_MS = 30_000;

function toPartialCandidate(
	info: SessionInfo,
	scope: "local" | "global",
	pinned: ReadonlySet<string>,
): ResumePartialCandidate {
	return {
		id: info.id,
		sessionFile: info.path,
		...(info.title !== undefined ? { title: info.title } : {}),
		createdMs: info.created.getTime(),
		modifiedMs: info.modified.getTime(),
		size: info.size,
		pinned: pinned.has(info.id),
		scope,
		partial: true,
	};
}

/**
 * Picker listing through the SDK's two-pass `listSessionsForPicker` /
 * `listAllSessionsForPicker`: empties are dropped (pins kept) by the SDK, the
 * rows are pinned-first via `sortPinnedFirst`, with an optional search over
 * id/prefix, title, cwd, first prompt, and full conversation text. Without
 * `allProjects` only this project's directory is listed (`scope: "local"`);
 * with it every project under the sessions root is listed and other projects'
 * rows are `"global"`.
 *
 * `phase: "preliminary"` answers with the rows history.db indexes a title for
 * (`partial: true`: file name, stat and title only, no cwd, first prompt,
 * message count or status; the search covers only what they carry) and
 * `complete: false`, while the SDK's full scan keeps running. The `complete`
 * call that follows takes that scan over (and the scan has already written the
 * titles it read back to history.db). A preliminary answer is already
 * `complete: true` when the SDK had nothing indexed to show first, or when
 * every file is in its process-wide scan cache (a reopen after a full scan).
 * With `allProjects`, a titled row whose folder the SDK's transcript index
 * does not know waits for the full scan.
 */
export async function listResumeCandidates(
	options: ListResumeCandidatesOptions,
): Promise<ResumeListResult> {
	const sessionDir = options.sessionDir ?? resolveSessionDir({ cwd: options.cwd });
	const allProjects = options.allProjects === true;
	const phase = options.phase ?? "complete";
	const held = options.heldListings;
	const key = `${allProjects ? "all" : "dir"}\0${path.resolve(sessionDir)}\0${options.sessionsRoot ?? ""}`;
	let scan = phase === "complete" ? held?.get(key) : undefined;
	held?.delete(key);
	if (scan !== undefined && Date.now() - scan.at > HELD_LISTING_MS) scan = undefined;
	if (scan === undefined) {
		const storage = new FileSessionStorage();
		const pinned =
			options.pinnedIds !== undefined
				? options.pinnedIds
				: await loadPinnedSessionIds(options.agentDir);
		const listing = allProjects
			? await listAllSessionsForPicker(storage, pinned, options.sessionsRoot)
			: await listSessionsForPicker(sessionDir, storage, pinned);
		scan = { at: Date.now(), listing, pinned };
	}
	const { listing, pinned } = scan;
	let sessions: SessionInfo[];
	let complete = true;
	if (phase === "complete") {
		sessions = await listing.complete;
	} else {
		// Nothing awaits the scan here, so a failed one must not surface as an unhandled rejection.
		listing.complete.catch(() => {});
		// An already-settled scan wins this race (its reaction is queued first); a running one never does.
		const settled = await Promise.race([listing.complete, Promise.resolve(undefined)]);
		if (settled !== undefined) {
			sessions = settled;
		} else {
			sessions = listing.sessions;
			complete = false;
			held?.set(key, scan);
		}
	}
	const localDir = path.resolve(sessionDir);
	const scopeOf = (s: SessionInfo): "local" | "global" =>
		allProjects && path.dirname(path.resolve(s.path)) !== localDir ? "global" : "local";
	const q = (options.query ?? "").trim().toLowerCase();
	const searched =
		q.length === 0
			? sessions
			: sessions.filter(
					(s) =>
						matchesResumeArg(s.id, s.path, q) ||
						(s.title ?? "").toLowerCase().includes(q) ||
						s.cwd.toLowerCase().includes(q) ||
						s.firstMessage.toLowerCase().includes(q) ||
						s.allMessagesText.toLowerCase().includes(q),
				);
	const ordered = sortPinnedFirst(searched, pinned);
	const limit = Math.min(
		Math.max(options.limit ?? RESUME_LIST_DEFAULT_LIMIT, 1),
		RESUME_LIST_MAX_LIMIT,
	);
	const continuedIn = continuedInFiles(ordered);
	// A search lists every match on its own, as the terminal picker does: a family
	// folds only in the unfiltered list, where the rows it hides are old copies of
	// the same conversation. Preliminary rows carry no parent/trigger fields yet,
	// so nothing folds before the full scan lands.
	const folded =
		q.length === 0 && complete
			? foldSessionFamilies(
					ordered,
					new Set(options.openFamilies ?? []),
					(session) => pinned.has(session.id),
					options.currentSessionFile,
				)
			: undefined;
	const rows = folded?.rows ?? ordered;
	const extrasOf = (info: SessionInfo): CandidateExtras => {
		if (folded === undefined) return {};
		const root = folded.familyOf.get(info.path);
		const count = folded.folded.get(info.path);
		const shape = root === undefined ? undefined : folded.shapes.get(info.path);
		return {
			...(root !== undefined ? { familyRoot: root } : {}),
			...(count !== undefined ? { foldedCount: count } : {}),
			...(shape !== undefined ? { familyOpen: true, familyDepth: shape.depth } : {}),
		};
	};
	return {
		candidates: rows.slice(0, limit).map((info) => {
			if (!complete) return toPartialCandidate(info, scopeOf(info), pinned);
			const target = continuedIn.get(info.id);
			return toCandidate(info, scopeOf(info), pinned, {
				...extrasOf(info),
				...(target !== undefined ? { continuedInFile: target } : {}),
			});
		}),
		pinnedIds: [...pinned],
		sessionDir,
		// Folded rows stand for their whole family, so the count matches what the
		// picker can show (a search counts every session).
		total: rows.length,
		allProjects,
		complete,
	};
}

/** Path of the newer copy of each listed conversation, by the older copy's session id. */
function continuedInFiles(sessions: readonly SessionInfo[]): Map<string, string> {
	const byId = new Map(sessions.map((session) => [session.id, session]));
	const newest = new Map<string, SessionInfo>();
	for (const copy of sessions) {
		if (copy.continuationOf === undefined) continue;
		const older = byId.get(copy.continuationOf);
		if (!older || older.path === copy.path) continue;
		const known = newest.get(older.id);
		if (!known || copy.modified.getTime() > known.modified.getTime()) newest.set(older.id, copy);
	}
	return new Map([...newest].map(([id, copy]) => [id, copy.path]));
}

/**
 * Toggle one resume-list pin (durable: server-owned pins file, survives
 * restart). UI copy MUST call this a "resume-list pin": it only orders the
 * resume picker — it is not a credential/account pin (automatic OAuth
 * session stickiness) and it does not change what the model keeps in
 * context.
 */
export async function toggleResumePin(
	sessionId: string,
	agentDir?: string,
): Promise<{ pinned: boolean; pinnedIds: string[] }> {
	if (!SESSION_ID_RE.test(sessionId)) {
		throw new ResumeInputError(`unsafe sessionId: ${sessionId}`);
	}
	const pinned =
		agentDir === undefined
			? await toggleSessionPin(sessionId)
			: await toggleSessionPin(sessionId, agentDir);
	const pinnedIds = await loadPinnedSessionIds(agentDir);
	return { pinned, pinnedIds: [...pinnedIds] };
}

// ---------------------------------------------------------------------------
// Method binder (single integration point; methods.ts is the only caller)
// ---------------------------------------------------------------------------

export interface ResumeContext extends ResumeQuery {
	/** Agent sessions root (every project dir); cross-project listing. */
	sessionsRoot?: string;
	/** Fleet mirror for acknowledged deletion; absent on unpaired sessions. */
	lifecycleMirror?: LifecycleMirror;
}

function argAt(args: unknown[], index: number): Record<string, unknown> {
	const first = args[index];
	if (typeof first === "object" && first !== null) return first as Record<string, unknown>;
	return {};
}

function strField(obj: Record<string, unknown>, key: string): string | undefined {
	const v = obj[key];
	return typeof v === "string" ? v : undefined;
}

/** Named `call` handler table returned by {@link createResumeHandlers}. */
export type ResumeHandlers = Record<
	string,
	(args: unknown[], entry?: SessionEntry) => Promise<unknown>
>;

/**
 * Build the session `call` handlers methods.ts publishes. Each handler takes the raw
 * `args` array and returns JSON-safe values; throws carry typed
 * invalid_request/unavailable messages to the caller (duplicate call ids
 * replay the recorded answer via the existing dedup window — no new
 * transport here).
 */
export function createResumeHandlers(ctx: ResumeContext): ResumeHandlers {
	const heldListings: HeldListings = new Map();
	function manageDeps(entry?: SessionEntry): ResumeManageDeps {
		if (ctx.sessionsRoot === undefined) {
			throw new Error("Session management requires the agent sessions root");
		}
		return {
			sessionsRoot: ctx.sessionsRoot,
			...(entry !== undefined ? { attached: entry } : {}),
			...(ctx.lifecycleMirror !== undefined ? { mirror: ctx.lifecycleMirror } : {}),
			unpin: async (sessionId) => {
				await unpinSession(sessionId, ctx.agentDir);
			},
		};
	}
	return {
		getResumeCapabilities: async () => ({
			resolve: { available: true } satisfies ResumeCapability,
			manage: { available: true } satisfies ResumeCapability,
		}),
		resumeResolve: async (args) => {
			const obj = argAt(args, 0);
			const arg = strField(obj, "arg") ?? (typeof args[0] === "string" ? args[0] : "");
			return resolveResumeTarget(arg, {
				cwd: ctx.cwd,
				sessionDir: ctx.sessionDir,
				allowGlobalFallback: ctx.allowGlobalFallback,
				agentDir: ctx.agentDir,
			});
		},
		resumeList: async (args, entry) => {
			const obj = argAt(args, 0);
			const query = strField(obj, "query");
			const limit = typeof obj.limit === "number" ? obj.limit : undefined;
			const openFamilies = Array.isArray(obj.openFamilies)
				? obj.openFamilies.filter((value): value is string => typeof value === "string")
				: undefined;
			const currentSessionFile = entry?.session.sessionManager.getSessionFile() ?? undefined;
			return listResumeCandidates({
				cwd: ctx.cwd,
				sessionDir: ctx.sessionDir,
				sessionsRoot: ctx.sessionsRoot,
				agentDir: ctx.agentDir,
				allProjects: obj.allProjects === true,
				phase: obj.phase === "preliminary" ? "preliminary" : "complete",
				heldListings,
				...(query !== undefined ? { query } : {}),
				...(limit !== undefined ? { limit } : {}),
				...(openFamilies !== undefined ? { openFamilies } : {}),
				...(currentSessionFile !== undefined ? { currentSessionFile } : {}),
			});
		},
		resumeRename: async (args, entry) => {
			const obj = argAt(args, 0);
			return renameResumeSession(
				{ sessionFile: strField(obj, "sessionFile") ?? "", title: strField(obj, "title") ?? "" },
				manageDeps(entry),
			);
		},
		resumeDelete: async (args, entry) => {
			const obj = argAt(args, 0);
			return deleteResumeSession(
				{
					sessionFile: strField(obj, "sessionFile") ?? "",
					sessionId: strField(obj, "sessionId") ?? "",
				},
				manageDeps(entry),
			);
		},
	};
}

/** Realpath-jail probe (exported for tests): null when `candidate` is absent. */
export async function probeRealpath(candidate: string): Promise<string | null> {
	try {
		await stat(candidate);
		return await realpath(candidate);
	} catch {
		return null;
	}
}
