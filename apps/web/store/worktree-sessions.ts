import { createSignal } from "solid-js";
import type { RosterEntry } from "#lib/wire/protocol";
import {
	chooseNewSessionTarget,
	chooseOpenTarget,
	liveSessionFile,
	workspaceKey,
	WORKSPACE_RECENT_SESSIONS,
	type NewSessionStart,
	type TargetRow,
} from "../fleet-ui/workspace-sessions";
import { isPageVisible } from "../page-visibility";
import { setState, state } from "../state";
import { removeSessionById, stopSessionById } from "./projects";
import {
	closeDrawers,
	requestWorkspaceSessions,
	resumeSession,
	spawnWorkspace,
	startWorkspaceNewSession,
	switchToSession,
	wakeAndAttach,
} from "./roster";
import { createDebouncer, type Debouncer } from "./search-debounce";
import { reportError } from "./toasts";
import { isConnected } from "./transport";

/**
 * Workspace session domain: the roster row's waking pulse, the inline session
 * list of a workspace (its recent-sessions cache) and the open, new-session and
 * stop actions of the sidebar and the worktree sessions dialog. A workspace may
 * run several session processes (roster rows sharing its folder); the actions
 * pick the row (fleet-ui/workspace-sessions.ts) so a pick never switches a busy
 * process away from its session.
 */

/** WorkspaceIds with a wake-attach in flight (asleep-row click or resume → attach
 *  settles). Module-level so it survives a row unmounting mid-wake (the row
 *  leaving the roster, or a reconnect resetting the sidebar); per-row
 *  component signals would not survive that. */
export const [activatingIds, setActivatingIds] = createSignal<ReadonlySet<string>>(new Set());

/** Mark a row as waking until its wake/attach/new-session settles. */
export function beginActivating(id: string): void {
	setActivatingIds((prev) => new Set(prev).add(id));
}

/** Clear a row's activating mark once its wake/attach/new-session settles. */
export function endActivating(id: string): void {
	setActivatingIds((prev) => {
		const next = new Set(prev);
		next.delete(id);
		return next;
	});
}

/** Workspaces, by primary row id, where "+" is starting a new session, with
 *  the row that runs it. From the click until the new session runs, the
 *  workspace's session list shows it as its first item (never on a session
 *  that row had open) and the workspace's row pulses. Module-level like
 *  activatingIds. */
export const [newSessionStarts, setNewSessionStarts] = createSignal<
	ReadonlyMap<string, NewSessionStart>
>(new Map());

function markNewSessionStart(primaryId: string, workspaceId: string | null): void {
	setNewSessionStarts((prev) => new Map(prev).set(primaryId, { workspaceId }));
}

function endNewSessionStart(primaryId: string): void {
	setNewSessionStarts((prev) => {
		const next = new Map(prev);
		next.delete(primaryId);
		return next;
	});
}

/**
 * Resume one session of a worktree: asleep rows wake with spawn_resume
 * carrying the file, ready rows attach (if not already) and switchSession to
 * it. An asleep row pulses until the attach settles (mirrors the row-click
 * wake), and the sidebar drawers close so the transcript is visible. The
 * caller closes its own surface.
 */
export function resumeWorktreeSession(workspaceId: string, sessionFile: string): Promise<void> {
	const wasAsleep =
		state.sessionRoster.find((d) => d.workspaceId === workspaceId)?.status === "asleep";
	if (wasAsleep) beginActivating(workspaceId);
	const pending = resumeSession(workspaceId, sessionFile);
	closeDrawers();
	if (!wasAsleep) return pending;
	return pending.catch(() => {}).finally(() => endActivating(workspaceId));
}

/** Every roster row of the workspace `workspaceId` belongs to, in roster order (primary first). */
export function workspaceRows(workspaceId: string): RosterEntry[] {
	const anchor = state.sessionRoster.find((d) => d.workspaceId === workspaceId);
	if (anchor === undefined) return [];
	const key = workspaceKey(anchor);
	return state.sessionRoster.filter((d) => workspaceKey(d) === key);
}

/** The rows as the target choices see them: status, open file, emptiness. */
function targetRows(rows: readonly RosterEntry[]): TargetRow[] {
	const attached = { workspaceId: state.currentWorkspaceId, sessionFile: state.sessionFile };
	return rows.map((row) => ({
		workspaceId: row.workspaceId,
		status: row.status,
		file: liveSessionFile(row, attached),
		...(row.sessionEmpty !== undefined ? { sessionEmpty: row.sessionEmpty } : {}),
	}));
}

/**
 * Start another session process on `cwd` (a new roster row; `sessionFile`
 * resumes that session in it, else it starts fresh), then attach it. `pulseId`
 * (the workspace's primary row) pulses until the fleet answers, the new row
 * until its attach settles. Rejects when the fleet refuses the spawn (the
 * caller reports it); an attach failure shows in the transcript pane.
 */
export async function spawnWorkspaceSession(
	cwd: string,
	sessionFile?: string,
	pulseId?: string,
): Promise<void> {
	if (pulseId !== undefined) beginActivating(pulseId);
	let workspaceId: string;
	try {
		workspaceId = await spawnWorkspace(cwd, sessionFile);
	} finally {
		if (pulseId !== undefined) endActivating(pulseId);
	}
	await attachSpawned(workspaceId);
}

/** Attach a row a spawn just created; it pulses until the attach settles. Never
 *  rejects: wakeAndAttach writes a failure to the transcript pane. */
async function attachSpawned(workspaceId: string): Promise<void> {
	beginActivating(workspaceId);
	try {
		await wakeAndAttach(workspaceId);
	} catch {
		// wakeAndAttach wrote the failure to the transcript pane.
	} finally {
		endActivating(workspaceId);
	}
}

/**
 * Open session `file` of the workspace `workspaceId` belongs to (an item of
 * its inline session list, a pick in the worktree sessions dialog): attach the
 * row that has it open, else wake an asleep row on it, else start another
 * session process that resumes it. A clone resumes it in its one row. Also
 * the path of /resume, so it never switches a busy session process away from
 * its session. Resolves once the open settled; never rejects.
 */
export async function openWorkspaceSession(workspaceId: string, file: string): Promise<void> {
	const rows = workspaceRows(workspaceId);
	const primary = rows[0];
	if (primary === undefined) return;
	closeDrawers();
	const target = chooseOpenTarget(targetRows(rows), file, primary.workspaceKind === "clone");
	switch (target.kind) {
		case "switch":
			await switchToSession(target.workspaceId);
			return;
		case "resume":
			await resumeWorktreeSession(target.workspaceId, file);
			return;
		case "spawn":
			await spawnWorkspaceSession(primary.cwd, file, primary.workspaceId).catch(reportError);
	}
}

/**
 * Resume `file` from the attached session's empty screen: a sibling row of the
 * workspace that already has it open is switched to; else it replaces the
 * attached (still empty) session in its own process.
 */
export function resumeFromEmptySession(file: string): void {
	const id = state.currentWorkspaceId;
	const sibling = siblingWithSessionOpen(id, file);
	if (sibling !== undefined) {
		void switchToSession(sibling);
		return;
	}
	resumeSession(id, file).catch(reportError);
}

/** The other live row of `workspaceId`'s workspace that has `file` open, if any. */
export function siblingWithSessionOpen(workspaceId: string, file: string): string | undefined {
	return targetRows(workspaceRows(workspaceId)).find(
		(row) => row.workspaceId !== workspaceId && row.status !== "asleep" && row.file === file,
	)?.workspaceId;
}

/**
 * Start a fresh session in the workspace `workspaceId` belongs to (the row's
 * "+"): switch to a live row whose session is still empty, else wake an asleep
 * row and start one there, else start another session process. A running
 * session is never replaced. A clone starts it in its one row. Unless a live
 * empty session is reused, the workspace's session list shows the new session
 * as its first item from the click on (newSessionStarts). Resolves once the new
 * session is attached or the attempt settled.
 */
export async function newWorkspaceSession(workspaceId: string): Promise<void> {
	const rows = workspaceRows(workspaceId);
	const primary = rows[0];
	if (primary === undefined) return;
	closeDrawers();
	const target = chooseNewSessionTarget(targetRows(rows), primary.workspaceKind === "clone");
	switch (target.kind) {
		case "switch":
			await switchToSession(target.workspaceId);
			return;
		case "new": {
			const id = target.workspaceId;
			beginActivating(id);
			markNewSessionStart(primary.workspaceId, id);
			await startWorkspaceNewSession(id).finally(() => {
				endActivating(id);
				endNewSessionStart(primary.workspaceId);
			});
			return;
		}
		case "spawn":
			markNewSessionStart(primary.workspaceId, null);
			try {
				const id = await spawnWorkspace(primary.cwd);
				markNewSessionStart(primary.workspaceId, id);
				await attachSpawned(id);
			} catch (err) {
				reportError(err);
			} finally {
				endNewSessionStart(primary.workspaceId);
			}
	}
}

/**
 * Stop one live session of a workspace (an item's stop control). The primary
 * row stops and stays (asleep); a secondary row stops and leaves the roster
 * (the transcript stays, so its session remains in the list as a recent one).
 */
export function stopWorkspaceSession(workspaceId: string): void {
	const primary = workspaceRows(workspaceId)[0];
	if (primary === undefined || primary.workspaceId === workspaceId) stopSessionById(workspaceId);
	else removeSessionById(workspaceId);
}

/** Pause before a changed workspace refetches its recent sessions: one request per burst of roster frames. */
export const WORKSPACE_SESSIONS_REFRESH_MS = 300;

/** Per primary row: the signature of the rows behind the last request, the latest request's number, and the pending debounce. */
const recentFetches = new Map<
	string,
	{ signature: string | null; request: number; debounce: Debouncer }
>();

/**
 * Keep the recent sessions of a workspace whose inline list is visible current
 * (`state.workspaceRecentSessions[primaryId]`). `signature` names what the list
 * depends on (its rows' status, session file and title); a request goes out,
 * debounced, only when it changed since the last one, or on `force` (the list
 * just became visible). Nothing is requested while the tab is hidden or the
 * socket is down; the caller calls again when either returns. Only the latest
 * request's answer is written: a superseded or failed one writes nothing.
 */
export function refreshWorkspaceRecentSessions(
	primaryId: string,
	signature: string,
	force = false,
): void {
	let fetch = recentFetches.get(primaryId);
	if (fetch === undefined) {
		fetch = {
			signature: null,
			request: 0,
			debounce: createDebouncer(WORKSPACE_SESSIONS_REFRESH_MS),
		};
		recentFetches.set(primaryId, fetch);
	}
	if (!isPageVisible() || !isConnected()) {
		fetch.debounce.cancel();
		fetch.signature = null;
		return;
	}
	if (!force && fetch.signature === signature) return;
	fetch.signature = signature;
	const current = fetch;
	current.debounce.schedule(() => {
		const request = ++current.request;
		void requestWorkspaceSessions(primaryId, WORKSPACE_RECENT_SESSIONS).then((sessions) => {
			if (current.request !== request) return;
			// Resolved empty by a teardown or a failed send, not answered: ask again once back.
			if (!isConnected()) {
				current.signature = null;
				return;
			}
			setState("workspaceRecentSessions", primaryId, sessions);
		});
	});
}

/** Stop keeping a workspace's recent sessions current (its list was hidden); the cached answer stays. */
export function releaseWorkspaceRecentSessions(primaryId: string): void {
	const fetch = recentFetches.get(primaryId);
	if (fetch === undefined) return;
	fetch.debounce.cancel();
	fetch.request++;
	recentFetches.delete(primaryId);
}
