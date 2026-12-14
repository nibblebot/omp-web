import type { SessionForkTrigger } from "@oh-my-pi/pi-coding-agent/session/session-entries";
import type { SessionListEntry } from "#lib/wire/protocol";
import { createDebouncer } from "./search-debounce";
import { call, state, setState } from "../state";
import { requestWorkspaceSessions } from "./roster";
import { openWorkspaceSession, spawnWorkspaceSession } from "./worktree-sessions";
import {
	type SessionRow,
	type SessionStatus,
	normalizeSessionTitle,
	projectLabelFromCwd,
	resolveSessionOwner,
	sessionForkTrigger,
	sessionStatus,
	trimTrailingSlashes,
	validateSessionDelete,
} from "./session-list";

// ---------------------------------------------------------------------------
// Local DTOs (P0 moves the canonical shapes into protocol.ts).
// Every normalizer treats the payload as untrusted: wrong shapes yield
// explicit errors / empty mirrors, never throws out of the store.
// ---------------------------------------------------------------------------

/** A newer copy of a conversation opened in place of the file a resume key asked for. */
export interface ResumeContinuedFrom {
	id: string;
	sessionFile: string;
	copies: number;
}

/** One resumable session for the picker. Identity is `id` + `sessionFile`. */
export interface ResumeCandidate {
	id: string;
	sessionFile: string;
	cwd: string;
	title?: string;
	createdMs?: number;
	modifiedMs: number;
	messageCount: number;
	status?: SessionStatus;
	/** `provider/model` of the last persisted assistant reply, when the session knew it. */
	model?: string;
	firstMessage?: string;
	recentText?: string;
	/** What created this session from its parent (rewind/edit/retry copies fold). */
	forkTrigger?: SessionForkTrigger;
	parentSessionFile?: string;
	branchOf?: string;
	/** Id of the session whose conversation this file continues. */
	continuationOf?: string;
	/** A newer file continues this conversation; resuming opens that copy. */
	continuedInFile?: string;
	/** Root session file of the automatic-fork family this row belongs to. */
	familyRoot?: string;
	/** Older rewind/edit/retry copies this row folds; the picker toggle opens them. */
	foldedCount?: number;
	/** The row is one of an opened family's copies. */
	familyOpen?: boolean;
	/** Side-lane nesting in an opened family (0 for the line the conversation took). */
	familyDepth?: number;
	/** Set when a newer copy was opened instead of the file that was asked for. */
	continuedFrom?: ResumeContinuedFrom;
	pinned: boolean;
	/** From the session's indexed title alone: no cwd, first prompt, message count or status yet. */
	partial?: true;
	scope: "local" | "global";
}

export type ResumeResolveOutcome =
	| { kind: "unique"; session: ResumeCandidate }
	| { kind: "ambiguous"; candidates: ResumeCandidate[] }
	| { kind: "missing"; searched: number }
	| { kind: "refused"; message: string }
	| { kind: "unknown"; message: string };

function errText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
	return typeof value === "boolean" ? value : undefined;
}

/** A non-negative integer field; fractional, negative or non-numeric values are ignored. */
function asCount(value: unknown): number | undefined {
	const n = asNumber(value);
	return n !== undefined && Number.isInteger(n) && n >= 0 ? n : undefined;
}

/** Pinned-id sets arrive as string arrays; anything else degrades to empty. */
function asIdList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.filter((v): v is string => typeof v === "string" && v.length > 0);
}

function normalizeCandidate(
	value: unknown,
	pinnedIds: ReadonlySet<string>,
): ResumeCandidate | null {
	const r = asRecord(value);
	if (r === null) return null;
	// Accept both the adapter shape (id/sessionFile) and the existing
	// SessionListEntry shape (id/path) for explicit roster-owned picks.
	const id = asString(r.id);
	const sessionFile = asString(r.sessionFile) ?? asString(r.path);
	if (!id || !sessionFile) return null; // stable IDs only: no text/row identity
	const modifiedMs = asNumber(r.modifiedMs) ?? asNumber(r.modifiedAt) ?? 0;
	const model = asString(r.model);
	const forkTrigger = sessionForkTrigger(r.forkTrigger);
	const foldedCount = asCount(r.foldedCount);
	const familyDepth = asCount(r.familyDepth);
	// A newer-copy descriptor: all three fields must be present to say anything.
	const continued = asRecord(r.continuedFrom);
	const continuedId = continued === null ? undefined : asString(continued.id);
	const continuedFile = continued === null ? undefined : asString(continued.sessionFile);
	const continuedCopies = continued === null ? undefined : asCount(continued.copies);
	return {
		id,
		sessionFile,
		cwd: asString(r.cwd) ?? "",
		...((asString(r.title) ?? asString(r.name) !== undefined)
			? { title: (asString(r.title) ?? asString(r.name)) as string }
			: {}),
		...(asNumber(r.createdMs) !== undefined ? { createdMs: asNumber(r.createdMs) } : {}),
		modifiedMs,
		messageCount: asNumber(r.messageCount) ?? 0,
		...(sessionStatus(r.status) !== undefined ? { status: sessionStatus(r.status) } : {}),
		...(model !== undefined ? { model } : {}),
		...(asString(r.firstMessage) !== undefined ? { firstMessage: asString(r.firstMessage) } : {}),
		...(asString(r.recentText) !== undefined ? { recentText: asString(r.recentText) } : {}),
		...(forkTrigger !== undefined ? { forkTrigger } : {}),
		...(asString(r.parentSessionFile) !== undefined
			? { parentSessionFile: asString(r.parentSessionFile) }
			: {}),
		...(asString(r.branchOf) !== undefined ? { branchOf: asString(r.branchOf) } : {}),
		...(asString(r.continuationOf) !== undefined
			? { continuationOf: asString(r.continuationOf) }
			: {}),
		...(asString(r.continuedInFile) !== undefined
			? { continuedInFile: asString(r.continuedInFile) }
			: {}),
		...(asString(r.familyRoot) !== undefined ? { familyRoot: asString(r.familyRoot) } : {}),
		...(foldedCount !== undefined && foldedCount > 0 ? { foldedCount } : {}),
		...(r.familyOpen === true ? { familyOpen: true as const } : {}),
		...(familyDepth !== undefined ? { familyDepth } : {}),
		...(continuedId !== undefined && continuedFile !== undefined && continuedCopies !== undefined
			? { continuedFrom: { id: continuedId, sessionFile: continuedFile, copies: continuedCopies } }
			: {}),
		...(r.partial === true ? { partial: true as const } : {}),
		pinned: asBoolean(r.pinned) ?? pinnedIds.has(id),
		scope: r.scope === "global" ? "global" : "local",
	};
}

function normalizeCandidates(data: unknown, pinnedIds: ReadonlySet<string>): ResumeCandidate[] {
	const root = asRecord(data);
	const list = root !== null && "candidates" in root ? root.candidates : data;
	if (!Array.isArray(list)) return [];
	const out: ResumeCandidate[] = [];
	for (const item of list) {
		const c = normalizeCandidate(item, pinnedIds);
		if (c !== null) out.push(c);
	}
	return out;
}

// ---------------------------------------------------------------------------
// Mirrors in the application's one Solid store.
// ---------------------------------------------------------------------------

export interface ResumeState {
	candidates: ResumeCandidate[];
	pinnedIds: string[];
	query: string;
	total: number;
	allProjects: boolean;
	ambiguous: ResumeCandidate[] | null;
	loading: boolean;
	error: string | null;
	notice: string | null;
	capabilities: Record<string, boolean> | null;
	unavailable: string | null;
	/** The list shows only rows from the titles the session indexes; its full scan has not answered. */
	partial: boolean;
	/** Root session files of automatic-fork families (rewind/edit/retry copies) the picker opened. */
	openFamilies: string[];
}

export function createResumeState(): ResumeState {
	return {
		candidates: [] as ResumeCandidate[],
		pinnedIds: [] as string[],
		query: "",
		total: 0,
		allProjects: readAllProjects(),
		ambiguous: null as ResumeCandidate[] | null,
		loading: false,
		error: null as string | null,
		notice: null as string | null,
		capabilities: null as Record<string, boolean> | null,
		unavailable: null as string | null,
		partial: false,
		openFamilies: [] as string[],
	};
}

/** Persisted "All projects" scope: only a stored "true" widens the list. */
function readAllProjects(): boolean {
	if (typeof localStorage === "undefined") return false;
	return localStorage.getItem("omp.resumeAllProjects") === "true";
}

// Accessors retain the existing component API while all mirrors live in the
// application's one Solid store. Functional updates read that same snapshot.
function resumeField<K extends keyof ResumeState>(
	key: K,
): [
	() => ResumeState[K],
	(value: ResumeState[K] | ((previous: ResumeState[K]) => ResumeState[K])) => void,
] {
	return [
		() => state.resume[key],
		(value) => {
			const next =
				typeof value === "function"
					? (value as (previous: ResumeState[K]) => ResumeState[K])(state.resume[key])
					: value;
			setState("resume", key, next);
		},
	];
}

const [resumeCandidates, setResumeCandidates] = resumeField("candidates");
const [resumePinnedIds, setResumePinnedIds] = resumeField("pinnedIds");
const [resumeQuery, setResumeQuery] = resumeField("query");
const [resumeAmbiguous, setResumeAmbiguous] = resumeField("ambiguous");
const [resumeLoading, setResumeLoading] = resumeField("loading");
const [resumeError, setResumeError] = resumeField("error");
const [resumeNotice, setResumeNotice] = resumeField("notice");
const [resumeCapabilities, setResumeCapabilities] = resumeField("capabilities");
const [resumeUnavailable, setResumeUnavailable] = resumeField("unavailable");
const [resumePartial, setResumePartial] = resumeField("partial");
const [resumeOpenFamilies, setResumeOpenFamilies] = resumeField("openFamilies");
export const [resumeAllProjects, setAllProjectsFlag] = resumeField("allProjects");
export const [resumeTotal, setResumeTotal] = resumeField("total");

export {
	resumeCandidates,
	resumePinnedIds,
	resumeQuery,
	resumeAmbiguous,
	resumeLoading,
	resumeError,
	resumeNotice,
	resumeCapabilities,
	resumeUnavailable,
	resumePartial,
	resumeOpenFamilies,
};

// ---------------------------------------------------------------------------
// Resume actions
// ---------------------------------------------------------------------------

/** Capability probe: the server's resume-surface verdicts (resolve, manage). */
export function refreshResumeCapabilities(): void {
	void call("getResumeCapabilities")
		.then((data) => {
			const root = asRecord(data);
			if (root === null) {
				setResumeCapabilities(null);
				return;
			}
			const caps: Record<string, boolean> = {};
			for (const key of ["resolve", "manage"] as const) {
				const entry = asRecord(root[key]);
				const available = entry !== null ? asBoolean(entry.available) : asBoolean(root[key]);
				caps[key] = available ?? false;
			}
			setResumeCapabilities(caps);
			setResumeUnavailable(null);
		})
		.catch((err) => {
			setResumeCapabilities(null);
			setResumeUnavailable(`Targeted resume unavailable: ${errText(err)}`);
		});
}

/**
 * Open the resume picker (bare /resume). The mounted SessionPicker loads the
 * capabilities and candidates (one list request per open); failures are
 * explicit; never emulate capabilities or unverified lineage.
 */
export function openResumePicker(): void {
	setState("modal", "sessions");
	setResumeAmbiguous(null);
	setResumeNotice(null);
	setResumeError(null);
	setResumeQuery("");
	setResumeOpenFamilies([]);
}

/**
 * ID/prefix search, pinned-first. The session owns ordering (the pins file
 * is server-owned); this mirror only renders what the server returns.
 */
let resumeSearchSequence = 0;
const typedQuery = createDebouncer();
export function searchResume(query: string): Promise<void> {
	typedQuery.cancel();
	const sequence = ++resumeSearchSequence;
	setResumeQuery(query);
	setResumeAmbiguous(null);
	setResumeLoading(true);
	setResumePartial(false);
	setResumeError(null);
	const allProjects = resumeAllProjects();
	const openFamilies = resumeOpenFamilies();
	const request = {
		query,
		limit: 200,
		allProjects,
		// Omitted when nothing is opened, so an older session answers the same request.
		...(openFamilies.length > 0 ? { openFamilies } : {}),
	};
	const apply = (data: unknown) => {
		const root = asRecord(data);
		const pinned = new Set(asIdList(root !== null ? root.pinnedIds : undefined));
		setResumePinnedIds([...pinned]);
		setResumeCandidates(normalizeCandidates(data, pinned));
		setResumeTotal(asNumber(root?.total) ?? 0);
	};
	// Two phases: the session answers the first from the titles it already indexes, the second
	// when its full scan ends. A newer search supersedes both: neither answer is applied.
	return call("resumeList", [{ ...request, phase: "preliminary" }])
		.then((data) => {
			if (sequence !== resumeSearchSequence) return;
			apply(data);
			// A session started before the phases existed answers its whole list, without the field.
			if (asBoolean(asRecord(data)?.complete) !== false) return;
			setResumePartial(true);
			setResumeLoading(false);
			return call("resumeList", [request]).then((full) => {
				if (sequence === resumeSearchSequence) apply(full);
			});
		})
		.catch((err) => {
			if (sequence === resumeSearchSequence) setResumeError(errText(err));
		})
		.finally(() => {
			if (sequence !== resumeSearchSequence) return;
			setResumeLoading(false);
			setResumePartial(false);
		});
}

/**
 * The picker's search box: the query shows at once, the server search follows
 * the typing pause (each one scans every transcript in the session process).
 */
export function typeResumeQuery(query: string): void {
	setResumeQuery(query);
	typedQuery.schedule(() => void searchResume(query));
}

/** Drop a typed query's pending search (the picker closed before the pause ended). */
export function cancelTypedResumeSearch(): void {
	typedQuery.cancel();
}

/**
 * Sessions across every project, for the command palette. Unlike `searchResume`
 * it leaves the picker's query, list and scope alone. The palette shows a
 * handful, so `limit` keeps the answer palette-sized.
 */
export async function searchAllProjectSessions(
	query: string,
	limit: number,
): Promise<ResumeCandidate[]> {
	const data = await call("resumeList", [{ query, limit, allProjects: true }]);
	const root = asRecord(data);
	const pinned = new Set(asIdList(root !== null ? root.pinnedIds : undefined));
	return normalizeCandidates(data, pinned);
}

/**
 * Toggle the "All projects" scope. The choice persists in localStorage and the
 * current query re-runs at once so the list reflects it.
 */
export function setResumeAllProjects(on: boolean): Promise<void> {
	setAllProjectsFlag(on);
	if (typeof localStorage !== "undefined")
		localStorage.setItem("omp.resumeAllProjects", String(on));
	return searchResume(resumeQuery());
}

/**
 * Open or fold one automatic-fork family (a conversation's rewind, edit and
 * retry copies). The session does the folding; the picker only names the
 * family root files it has opened, and the list re-runs so the copies appear
 * or fold away.
 */
export function toggleResumeFamily(root: string): Promise<void> {
	const open = resumeOpenFamilies();
	setResumeOpenFamilies(
		open.includes(root) ? open.filter((file) => file !== root) : [...open, root],
	);
	return searchResume(resumeQuery());
}

/** Close the picker; in-flight work keeps its own deadline, never forced. */
export function closeResumePicker(): void {
	setResumeAmbiguous(null);
	setResumeOpenFamilies([]);
}

/**
 * Resolve `arg` then wake/switch via the EXISTING roster path (never a
 * parallel attachment): unique -> openWorkspaceSession;
 * ambiguous -> show the choice list; refused/missing -> show the reason.
 * Bare/empty input opens the picker (G20.1).
 */
export function chooseResumeTarget(
	arg: string,
	workspaceId?: string,
): Promise<ResumeResolveOutcome> {
	const trimmed = arg.trim();
	if (trimmed.length === 0) {
		openResumePicker();
		return Promise.resolve({ kind: "unknown", message: "Opened the resume picker." });
	}
	if (workspaceId) {
		return requestWorkspaceSessions(workspaceId)
			.then(async (rows) => {
				const q = trimmed.toLowerCase();
				const matches = rows.filter((row) => {
					const filename =
						row.path
							.split(/[\\/]/)
							.pop()
							?.replace(/\.jsonl$/i, "")
							.toLowerCase() ?? "";
					return (
						row.id.toLowerCase().startsWith(q) ||
						filename.startsWith(q) ||
						filename.slice(filename.lastIndexOf("_") + 1).startsWith(q) ||
						row.path === trimmed
					);
				});
				const candidates = normalizeCandidates(matches, new Set(resumePinnedIds()));
				if (candidates.length === 1 && candidates[0]) {
					await resumeViaRoster(candidates[0], workspaceId);
					return { kind: "unique", session: candidates[0] } as ResumeResolveOutcome;
				}
				if (candidates.length > 1) {
					setResumeAmbiguous(candidates);
					setState("modal", "sessions");
					return { kind: "ambiguous", candidates } as ResumeResolveOutcome;
				}
				throw new Error(
					"No authorized session matches in the selected profile/workspace/directory.",
				);
			})
			.catch((err) => {
				const message = errText(err);
				setResumeError(message);
				return { kind: "refused", message } as ResumeResolveOutcome;
			});
	}
	// resumeResolve runs inside an attached session. With none attached the edge answers
	// "not attached" and the call parks until its 30 s deadline, so fail at once with the cause.
	if (state.currentWorkspaceId === "") {
		const message =
			"No workspace is open. Open a workspace in Chat first, then resume this session.";
		setResumeError(message);
		return Promise.resolve({ kind: "refused", message });
	}
	return call("resumeResolve", [{ arg: trimmed }])
		.then(async (data) => {
			const root = asRecord(data);
			const kind = root !== null ? asString(root.kind) : undefined;
			const pinned = new Set<string>(asIdList(root?.pinnedIds));
			if (kind === "unique") {
				const session = normalizeCandidate(root?.session, pinned);
				if (session === null) {
					const outcome: ResumeResolveOutcome = {
						kind: "unknown",
						message: "The server returned an unusable resume target.",
					};
					setResumeError(outcome.message);
					return outcome;
				}
				setResumeAmbiguous(null);
				await resumeViaRoster(session, workspaceId);
				const outcome: ResumeResolveOutcome = { kind: "unique", session };
				return outcome;
			}
			if (kind === "ambiguous") {
				const raw = root !== null && Array.isArray(root.candidates) ? root.candidates : [];
				const candidates = normalizeCandidates(raw, pinned);
				setResumeAmbiguous(candidates);
				setState("modal", "sessions");
				const outcome: ResumeResolveOutcome = { kind: "ambiguous", candidates };
				return outcome;
			}
			if (kind === "missing") {
				const searched = root !== null ? (asNumber(root.searched) ?? 0) : 0;
				const outcome: ResumeResolveOutcome = {
					kind: "missing",
					searched,
				};
				setResumeError(`No session matches "${trimmed}" (${searched} searched).`);
				return outcome;
			}
			if (kind === "refused") {
				const message = asString(root?.message) ?? `Resume of "${trimmed}" was refused.`;
				const outcome: ResumeResolveOutcome = { kind: "refused", message };
				setResumeError(message);
				return outcome;
			}
			const outcome: ResumeResolveOutcome = {
				kind: "unknown",
				message: "Unexpected resume response.",
			};
			setResumeError(outcome.message);
			return outcome;
		})
		.catch((err) => {
			const outcome: ResumeResolveOutcome = { kind: "refused", message: errText(err) };
			setResumeError(outcome.message);
			return outcome;
		});
}

/**
 * Open through the workspace path (openWorkspaceSession): the row that has the
 * session open attaches, an asleep row wakes on it, else another session
 * process resumes it, so a busy process keeps its session. A folder that
 * only a registered project owns starts a session on it that resumes the file
 * (spawnWorkspaceSession). A folder no registered project owns is refused with a
 * pointer to Add project. No new attachment mechanism, no parallel session.
 */
async function resumeViaRoster(session: ResumeCandidate, workspaceId?: string): Promise<void> {
	if (workspaceId) {
		const chosen = state.sessionRoster.find((entry) => entry.workspaceId === workspaceId);
		if (!chosen || (session.cwd && chosen.cwd !== session.cwd)) {
			throw new Error(
				"Select the owning profile/workspace/directory in the roster before resuming this session.",
			);
		}
		await openWorkspaceSession(chosen.workspaceId, session.sessionFile);
	} else if (session.cwd) {
		const owner = resolveSessionOwner(
			session.cwd,
			{
				roster: state.sessionRoster,
				projects: state.registeredProjects,
				attached: { workspaceId: state.currentWorkspaceId, sessionFile: state.sessionFile },
			},
			session.sessionFile,
		);
		switch (owner.kind) {
			case "workspace":
				await openWorkspaceSession(owner.workspaceId, session.sessionFile);
				break;
			case "project":
				await spawnWorkspaceSession(session.cwd, session.sessionFile);
				break;
			case "ambiguous":
				throw new Error(
					"Select the owning profile/workspace/directory in the roster before resuming this session.",
				);
			case "none":
				throw new Error(
					`No registered project owns ${session.cwd}. Use Add project to register it before resuming this session.`,
				);
		}
	} else {
		const result = await call("switchSession", [session.sessionFile]);
		if (asRecord(result)?.cancelled === true)
			throw new Error("Session switch cancelled by extension");
	}
	closeResumePicker();
}

/** Request a workspace's last sessions for disambiguating cross-session picks. */
export function requestResumeWorkspaceSessions(workspaceId: string): Promise<SessionListEntry[]> {
	return requestWorkspaceSessions(workspaceId);
}

/** Picker rows from the mirrored candidates; `current` marks the attached session. */
export function sessionRowsFromResume(
	candidates: readonly ResumeCandidate[],
	attachedFile: string | undefined,
): SessionRow[] {
	// An opened family stays together in the Pinned/Today/Earlier groups and keeps
	// the adapter's root-first order: every copy dates itself to the newest member.
	const familyTimes = new Map<string, number>();
	for (const candidate of candidates) {
		if (candidate.familyRoot === undefined) continue;
		const known = familyTimes.get(candidate.familyRoot);
		if (known === undefined || candidate.modifiedMs > known)
			familyTimes.set(candidate.familyRoot, candidate.modifiedMs);
	}
	return candidates.map((c) => {
		const blocked = unownedFolderBlock(c.cwd);
		return {
			id: c.id,
			file: c.sessionFile,
			...(c.title !== undefined ? { title: c.title } : {}),
			cwd: c.cwd,
			projectLabel: projectLabelFromCwd(c.cwd),
			...(c.createdMs !== undefined ? { createdMs: c.createdMs } : {}),
			modifiedMs: c.modifiedMs,
			messageCount: c.messageCount,
			...(c.status !== undefined ? { status: c.status } : {}),
			...(c.model !== undefined ? { model: c.model } : {}),
			...(c.firstMessage !== undefined ? { firstMessage: c.firstMessage } : {}),
			...(c.recentText !== undefined ? { recentText: c.recentText } : {}),
			...(c.forkTrigger !== undefined ? { forkTrigger: c.forkTrigger } : {}),
			...(c.parentSessionFile !== undefined ? { parentSessionFile: c.parentSessionFile } : {}),
			...(c.continuedInFile !== undefined ? { continuedInFile: c.continuedInFile } : {}),
			...(c.familyRoot !== undefined ? { familyRoot: c.familyRoot } : {}),
			...(c.foldedCount !== undefined ? { foldedCount: c.foldedCount } : {}),
			...(c.familyOpen === true ? { familyOpen: true } : {}),
			...(c.familyDepth !== undefined ? { familyDepth: c.familyDepth } : {}),
			...(c.familyRoot !== undefined && familyTimes.get(c.familyRoot) !== undefined
				? { groupModifiedMs: familyTimes.get(c.familyRoot) }
				: {}),
			...(c.partial === true ? { partial: true } : {}),
			pinned: c.pinned,
			scope: c.scope,
			current: c.sessionFile === attachedFile,
			...(blocked ? { blocked } : {}),
		};
	});
}

/** A folder no registered project owns cannot resume until it is added as a project. */
function unownedFolderBlock(cwd: string): SessionRow["blocked"] | undefined {
	if (!cwd) return undefined;
	const owner = resolveSessionOwner(cwd, {
		roster: state.sessionRoster,
		projects: state.registeredProjects,
	});
	if (owner.kind !== "none") return undefined;
	return {
		reason: "No registered project owns this folder. Add it as a project to resume.",
		addProjectPath: trimTrailingSlashes(cwd),
	};
}

/**
 * Delete one session the user confirmed. The attached session goes through
 * `deleteSession` (the session replaces it); any other session goes through
 * `resumeDelete`, which the session validates (jail, listing, header id, writer
 * lease). Client refusals and session errors surface as the picker error.
 */
export function deleteResumeSession(
	row: Pick<SessionRow, "id" | "file" | "current">,
): Promise<boolean> {
	const check = validateSessionDelete(row, {
		attachedFile: state.sessionFile ?? null,
		manageAvailable: resumeCapabilities()?.manage === true,
	});
	if (!check.ok) {
		setResumeError(check.reason);
		return Promise.resolve(false);
	}
	setResumeLoading(true);
	setResumeError(null);
	const request = check.current
		? call("deleteSession")
		: call("resumeDelete", [{ sessionFile: row.file, sessionId: row.id }]);
	return request
		.then(() => {
			setResumeCandidates((prev) => prev.filter((c) => c.id !== row.id));
			setResumePinnedIds((prev) => prev.filter((id) => id !== row.id));
			if (!check.current) setResumeTotal((prev) => Math.max(0, prev - 1));
			setResumeNotice("Session deleted.");
			if (check.current) void searchResume(resumeQuery());
			return true;
		})
		.catch((err) => {
			setResumeError(errText(err));
			return false;
		})
		.finally(() => setResumeLoading(false));
}

/**
 * Rename one session. The session trims and validates the title and handles the
 * attached session and every other session alike.
 */
export function renameResumeSession(
	row: Pick<SessionRow, "id" | "file">,
	rawTitle: string,
): Promise<boolean> {
	const title = normalizeSessionTitle(rawTitle);
	if (title === null) {
		setResumeError("Session names must be 1 to 200 characters on one line.");
		return Promise.resolve(false);
	}
	setResumeLoading(true);
	setResumeError(null);
	return call("resumeRename", [{ sessionFile: row.file, title }])
		.then((data) => {
			const saved = asString(asRecord(data)?.title) ?? title;
			setResumeCandidates((prev) =>
				prev.map((c) => (c.id === row.id ? { ...c, title: saved } : c)),
			);
			return true;
		})
		.catch((err) => {
			setResumeError(errText(err));
			return false;
		})
		.finally(() => setResumeLoading(false));
}
