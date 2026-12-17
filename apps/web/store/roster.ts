import {
	workspaceSessionsLimit,
	type ClientCommand,
	type SessionListEntry,
} from "#lib/wire/protocol";
import {
	SIDEBAR_EXPANDED_WORKSPACES_KEY,
	SIDEBAR_KEY,
	SIDEBAR_RUNNING_ONLY_KEY,
	SIDEBAR_TITLE_FIRST_KEY,
	SIDEBAR_TITLE_LINES_KEY,
	TX_SIDEBAR_KEY,
	setState,
	state,
} from "../state";
import { startNewSession } from "./chat";
import { spawnResume } from "./projects";
import { parseRoute } from "./route";
import {
	attachSession,
	call,
	claimAttachIntent,
	currentAttachIntent,
	isConnected,
	isLatestAttachIntent,
	isSessionSwitchSupersession,
	sendCommand,
	watchAttachment,
} from "./transport";
import { NOTIFY_SETTING_PATH, notifyKindEnabled, type NotifyKind } from "./notify";
import { settingValue } from "./settings";
import { isSplitPane } from "./split-pane";
import { reportError } from "./toasts";
import { showWorkerNotification } from "./service-worker";
import { displayTitle } from "../components/ui/title-icons";

/**
 * Fleet-roster domain (Phase 3 store facade split): session/file listing
 * (latest-wins pulls answered by unicast frames) and the persisted roster
 * sidebar visibility toggle. The roster mirror itself
 * (sessionsByProject, roster frame handling, session status announcements)
 * stays in state.ts alongside the mux.
 */

/** localStorage key for the persisted Chat/Analysis top-level view. */
const VIEW_KEY = "omp.view";

// list_sessions / list_files are latest-wins: a newer request resolves the older one
// empty. The answer frame echoes the command id, and only the waiter that owns that
// id settles, so a late answer to a superseded request never lands on the newer one.
let pendingSessions: { id: string; resolve: (sessions: SessionListEntry[]) => void } | null = null;
let pendingFiles: { id: string; resolve: (files: string[]) => void } | null = null;

/**
 * Settle the list_sessions waiter that sent `id` (mux "sessions" frame); other ids are stale.
 * A session started before the frame carried an id answers without one: that answer settles
 * the latest pending request (the old latest-wins behavior).
 */
export function settleSessions(id: string | undefined, sessions: SessionListEntry[]): void {
	if (pendingSessions === null || (id !== undefined && pendingSessions.id !== id)) return;
	pendingSessions.resolve(sessions);
	pendingSessions = null;
}

/** Settle the list_files waiter that sent `id` (mux "files" frame); an id-less answer settles the latest (see settleSessions). */
export function settleFiles(id: string | undefined, files: string[]): void {
	if (pendingFiles === null || (id !== undefined && pendingFiles.id !== id)) return;
	pendingFiles.resolve(files);
	pendingFiles = null;
}

/** Resolve both waiters empty (stream teardown in state.ts). */
export function resetPendingSessionsFiles(): void {
	pendingSessions?.resolve([]);
	pendingSessions = null;
	pendingFiles?.resolve([]);
	pendingFiles = null;
	for (const resolve of pendingWorkspaceSessions.values()) resolve([]);
	pendingWorkspaceSessions.clear();
}

/**
 * Latest-wins waiters for list_workspace_sessions (answer: unicast
 * `workspace_sessions` frame echoing the effective limit). Keyed by workspaceId and
 * effective limit so a 200-row dialog request never supersedes the
 * default-limit empty-screen request for the same session; a superseded
 * request resolves empty.
 */
const pendingWorkspaceSessions = new Map<string, (sessions: SessionListEntry[]) => void>();

function workspaceSessionsKey(workspaceId: string, limit: number | undefined): string {
	return `${workspaceId}\u0000${workspaceSessionsLimit(limit)}`;
}

/**
 * Settle the list_workspace_sessions waiter for `workspaceId` at `limit` (the
 * answer frame's effective limit; omitted = the default size).
 */
export function settleWorkspaceSessions(
	workspaceId: string,
	sessions: SessionListEntry[],
	limit?: number,
): void {
	const key = workspaceSessionsKey(workspaceId, limit);
	const resolve = pendingWorkspaceSessions.get(key);
	if (resolve !== undefined) {
		pendingWorkspaceSessions.delete(key);
		resolve(sessions);
	}
}

/**
 * Fetch a workspace's last sessions, newest-first. `limit` omitted = the fleet
 * default (10); the fleet clamps to 1..200.
 */
export function requestWorkspaceSessions(
	workspaceId: string,
	limit?: number,
): Promise<SessionListEntry[]> {
	const { promise, resolve } = Promise.withResolvers<SessionListEntry[]>();
	if (!isConnected()) {
		resolve([]);
		return promise;
	}
	const key = workspaceSessionsKey(workspaceId, limit);
	pendingWorkspaceSessions.get(key)?.([]); // supersede an older same-size request
	pendingWorkspaceSessions.set(key, resolve);
	sendCommand({
		type: "list_workspace_sessions",
		id: crypto.randomUUID(),
		workspaceId,
		...(limit !== undefined && { limit }),
	}).catch(() => {
		// Latest-wins: only clear the slot if a newer request hasn't claimed it.
		if (pendingWorkspaceSessions.get(key) === resolve) {
			pendingWorkspaceSessions.delete(key);
			resolve([]);
		}
	});
	return promise;
}

/**
 * Attach `workspaceId`, first waiting for its wake when `woke` is given (the
 * spawn_resume command, see spawnResume). The browser posts the two as independent
 * fetches whose arrival order at the edge is not guaranteed; an attach that
 * overtakes the wake would wake the row on lastSessionFile and fail the pick, so
 * the attach waits for the accept (the edge registers its pending resume
 * before answering). Resolves null with no attach posted when the wake was
 * refused or failed (spawnResume already reported it). An attach requested
 * meanwhile (another row click, another wake) supersedes this one: no attach
 * is posted and it resolves with whichever session is current, like a
 * superseded attachSession. Otherwise settles like attachSession.
 *
 * This is the one writer of the transcript's switch phases (`waking`,
 * `attaching`, `failed`), each only while its attach intent is still the
 * latest: a superseded switch never touches the pane the newer one owns.
 * Re-attaching the session the view is already on is no transition and writes
 * nothing (the caller reports its failure). `loaded` comes from the history
 * frame (loadHistory), never from here.
 */
export function wakeAndAttach(
	workspaceId: string,
	woke: Promise<boolean> | null = null,
): Promise<string | null> {
	const quiet = state.currentWorkspaceId === workspaceId;
	let intent = claimAttachIntent();
	const writePhase = (phase: "waking" | "attaching" | "failed", error: string | null = null) => {
		if (quiet || !isLatestAttachIntent(intent)) return;
		setState({ transcriptPhase: phase, transcriptTarget: workspaceId, transcriptError: error });
	};
	const attach = (): Promise<string> => {
		// The attach request claims its own intent; the phase writes ride it. They
		// hang off a side branch so the caller's chain keeps its microtask timing.
		const attached = attachSession(workspaceId);
		intent = currentAttachIntent();
		attached.then(
			() => {
				// The wake is done once the edge answers; the history is what remains.
				if (state.transcriptPhase === "waking") writePhase("attaching");
			},
			(err: unknown) => writePhase("failed", err instanceof Error ? err.message : String(err)),
		);
		return attached;
	};
	if (woke === null) {
		writePhase("attaching");
		return attach();
	}
	writePhase("waking");
	return woke.then((ok) => {
		if (!ok) {
			writePhase("failed", "The session could not be started.");
			return null;
		}
		if (!isLatestAttachIntent(intent)) return state.currentWorkspaceId;
		return attach();
	});
}

/**
 * Switch the transcript to `workspaceId` (a row click, the new-workspace attach, the
 * palette, a deep link): asleep/stopped sessions wake then attach, everything else
 * attaches. Claims the attach intent, so a later click supersedes this one and
 * only the latest writes `transcriptPhase`. Never rejects: a failure lands in
 * phase `failed` with `transcriptError` (the transcript shows it with Retry).
 * Resolves when the switch settled or was superseded; the history frame, not
 * this promise, marks the transcript loaded. Clicking the attached session is a
 * no-op, except that it dismisses a failed attempt at another session.
 */
export async function switchToSession(workspaceId: string): Promise<void> {
	const asleep =
		state.sessionRoster.find((d) => d.workspaceId === workspaceId)?.status === "asleep";
	if (!asleep && state.currentWorkspaceId === workspaceId) {
		if (state.transcriptPhase === "failed")
			setState({ transcriptPhase: "loaded", transcriptError: null, transcriptTarget: null });
		return;
	}
	const quiet = state.currentWorkspaceId === workspaceId;
	try {
		await wakeAndAttach(workspaceId, asleep ? spawnResume(workspaceId) : null);
	} catch (err) {
		// A quiet re-attach has no pane to show the failure in.
		if (quiet) reportError(err);
	}
}

/**
 * Browser notification for a session other than the attached one. Gated by the
 * local permission toggle, Notification support + granted permission, and the
 * SDK setting for `kind`. Not gated on tab visibility: the user is looking at
 * a different session. The title is what the sidebar row shows: the session
 * title, else the branch, else the roster name; `tag` makes a
 * session's repeats replace each other. Delivery prefers the service worker
 * registration (the only path Android Chrome supports; a tap there is
 * routed back through registerServiceWorker's handler) and falls back to the
 * page-level Notification, whose click focuses the window, switches to the
 * session and closes the notification. Non-secure contexts (`Notification`
 * undefined) and revoked permission are silent no-ops.
 */
export function notifySession(workspaceId: string, kind: NotifyKind, body: string): void {
	// A split pane is one transcript pane with no sidebar; the host owns
	// notifications for the fleet, including sessions shown in split panes.
	if (isSplitPane) return;
	if (!state.notifyEnabled) return;
	if (!notifyKindEnabled(kind, settingValue(NOTIFY_SETTING_PATH[kind]))) return;
	if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
	const entry = state.sessionRoster.find((d) => d.workspaceId === workspaceId);
	const title = displayTitle(entry?.sessionTitle) ?? entry?.branch ?? entry?.name ?? workspaceId;
	const options = { body, tag: `omp-session-${workspaceId}` };
	const viaWorker = showWorkerNotification(workspaceId, title, options);
	if (viaWorker !== null) {
		viaWorker.catch(() => showPageNotification(workspaceId, title, options));
		return;
	}
	showPageNotification(workspaceId, title, options);
}

function showPageNotification(
	workspaceId: string,
	title: string,
	options: NotificationOptions,
): void {
	try {
		const notification = new Notification(title, options);
		notification.onclick = () => {
			window.focus();
			void switchToSession(workspaceId);
			notification.close();
		};
	} catch {
		// Permission revoked between checks, or a browser without the constructor (Android Chrome): silent no-op.
	}
}

/**
 * Resume a specific session of a workspace from the worktree sessions dialog.
 *
 * Asleep sessions wake with spawn_resume carrying the chosen session file
 * (the edge validates it belongs to the worktree) and then attach, even when
 * the view is already on that session: a UI stop keeps currentWorkspaceId on the
 * stopped session while the edge closes its browser pipe, so only a fresh
 * attach rebinds the stream (the edge closes any previous pipe first, so
 * re-attaching the same session never double-primes). Ready sessions attach
 * (when not already attached) and switch to the session if it is not the one
 * currently live. Resolves when the attach settles / the command is issued,
 * so the caller can end its waking pulse. NEVER surfaces a "session
 * switched" supersession as an error; see switchSessionRetry.
 */
export function resumeSession(workspaceId: string, sessionFile: string): Promise<void> {
	const back = state.sessionRoster.find((d) => d.workspaceId === workspaceId);
	const currentFile =
		state.currentWorkspaceId === workspaceId ? state.sessionFile : back?.lastSessionFile;
	if (back?.status === "asleep") {
		// Wake then attach (mirrors the old asleep-row click): the edge wakes
		// first and answers the attach once the session is ready.
		const woke = spawnResume(workspaceId, sessionFile);
		return wakeAndAttach(workspaceId, woke).then(
			() => undefined,
			(err) => {
				reportError(err);
			},
		);
	}
	// Ready session. Attach FIRST when not already attached; a switchSession
	// dispatched before the attach settles routes to the wrong/no session and
	// is swept by the attach's "session switched" supersession. The switch
	// only ever runs once the current session is (or is already) attached.
	const attach =
		state.currentWorkspaceId === workspaceId
			? Promise.resolve()
			: wakeAndAttach(workspaceId).then(
					() => undefined,
					(err) => {
						reportError(err);
					},
				);
	// Picking the live file on a ready session is a pure attach (no switch).
	if (sessionFile === currentFile) return attach;
	return attach.then(() => switchSessionRetry(workspaceId, sessionFile));
}

/**
 * Start a fresh session in a workspace's worktree (the roster row's "+" under
 * its session switcher). Asleep sessions wake first (respawn --resume
 * lastSessionFile, as a row click does); the session attaches when it is not
 * already the live attached session; then, once THIS attach's `attached` frame
 * has installed it and the attachment's first `state` frame has set the new
 * scope (see watchAttachment), the session runs the same newSession path /new
 * uses (collab-share confirm included). A wake keeps the view on a stopped
 * current row, so currentWorkspaceId alone never proves the new attachment is
 * live: posting earlier would carry the previous generation's scope and be
 * rejected as stale. Never retried: a duplicate would start two sessions.
 * When the user moves to another session meanwhile, the attempt is dropped
 * silently, never banners.
 */
export async function startWorkspaceNewSession(workspaceId: string): Promise<void> {
	const asleep =
		state.sessionRoster.find((d) => d.workspaceId === workspaceId)?.status === "asleep";
	if (asleep || state.currentWorkspaceId !== workspaceId) {
		// Registered before the attach is posted: a fast frame is never missed.
		const watch = watchAttachment(workspaceId);
		try {
			// A superseded attach resolves with whichever session is current; a
			// refused wake resolves null (already reported): nothing to start on.
			const attach = wakeAndAttach(workspaceId, asleep ? spawnResume(workspaceId) : null);
			if ((await attach) !== workspaceId) {
				watch.cancel();
				return;
			}
		} catch (err) {
			watch.cancel();
			reportError(err);
			return;
		}
		if (!(await watch.done())) return;
	}
	await startNewSession().catch(reportError);
}

/**
 * Attach `workspaceId` for a panel that opens once the session is live (Open
 * review). Resolves true when the panel should open, which is only once the
 * attachment's first `state` frame has set the new scope (see watchAttachment):
 * the panel's reads would otherwise carry the previous attachment's scope and
 * be rejected as stale. A superseded attach is never an error: when another
 * session took over meanwhile, the attach only still counts if THIS session is
 * now the attached session (the same rule as switchSessionRetry); otherwise the
 * user has moved on and the panel stays closed.
 */
export async function attachForPanel(workspaceId: string): Promise<boolean> {
	const watch = watchAttachment(workspaceId);
	let attached: string | null;
	try {
		attached = await wakeAndAttach(workspaceId);
	} catch (err) {
		watch.cancel();
		if (!isSessionSwitchSupersession(err)) {
			reportError(err);
			return false;
		}
		return state.currentWorkspaceId === workspaceId;
	}
	if (attached !== workspaceId) {
		watch.cancel();
		return state.currentWorkspaceId === workspaceId;
	}
	return watch.done();
}

/**
 * Waiters for `spawn` (answer: the unicast `spawned` frame echoing the command
 * id), keyed by that id. Rejected on stream teardown, like the other create
 * waiters: after a reconnect the roster shows whether the row came up.
 */
const pendingSpawns = new Map<
	string,
	{ resolve: (id: string) => void; reject: (err: Error) => void }
>();

/**
 * Add a roster row on `cwd` (several rows may share one workspace folder) and
 * resolve its workspaceId once the fleet created it, before it is ready. With
 * `sessionFile` the row resumes that exact session (the fleet refuses a file
 * outside the folder's listing or one another live row has open); without it
 * the row starts a fresh session. Rejects with the fleet's refusal; callers
 * report it.
 */
export function spawnWorkspace(cwd: string, sessionFile?: string): Promise<string> {
	const { promise, resolve, reject } = Promise.withResolvers<string>();
	if (!isConnected()) {
		reject(new Error("Not connected"));
		return promise;
	}
	const id = crypto.randomUUID();
	pendingSpawns.set(id, { resolve, reject });
	sendCommand({
		type: "spawn",
		id,
		cwd,
		...(sessionFile !== undefined && { sessionFile }),
	} satisfies ClientCommand).catch((err: unknown) => {
		if (pendingSpawns.delete(id)) reject(err instanceof Error ? err : new Error(String(err)));
	});
	return promise;
}

/** Settle the spawn waiter that sent `frame.id` (mux "spawned" frame); other ids are stale. */
export function settleSpawned(frame: { id: string; workspaceId?: string; error?: string }): void {
	const waiter = pendingSpawns.get(frame.id);
	if (waiter === undefined) return;
	pendingSpawns.delete(frame.id);
	if (frame.workspaceId !== undefined) waiter.resolve(frame.workspaceId);
	else waiter.reject(new Error(frame.error ?? "The session could not be started."));
}

/** Reject every in-flight spawn waiter (stream teardown in state.ts). */
export function resetPendingSpawns(): void {
	const err = new Error("Disconnected");
	for (const waiter of pendingSpawns.values()) waiter.reject(err);
	pendingSpawns.clear();
}

/**
 * Switch to `sessionFile`, retrying once when the attach's own supersession
 * swept the first call. The rejection means the session JUST became attached
 * (our own pick), so the retry posts to the now-current session and settles
 * cleanly. A superseded switch is never an error banner.
 */
function switchSessionRetry(workspaceId: string, sessionFile: string): Promise<void> {
	return call("switchSession", [sessionFile])
		.then(() => undefined)
		.catch((err: unknown) => {
			if (!isSessionSwitchSupersession(err)) {
				reportError(err);
				return undefined;
			}
			// The switch was swept by a session switch. Retry only while THIS
			// session is still the attached session (the rejection means it just
			// became attached, our own pick); a superseded resume is dropped
			// silently, never applied to a different session.
			if (state.currentWorkspaceId !== workspaceId) return undefined;
			return call("switchSession", [sessionFile]).then(
				() => undefined,
				(err2: unknown) => reportError(err2),
			);
		});
}

export function listSessions(): Promise<SessionListEntry[]> {
	const { promise, resolve, reject } = Promise.withResolvers<SessionListEntry[]>();
	if (!isConnected()) {
		reject(new Error("Not connected"));
		return promise;
	}
	const id = crypto.randomUUID();
	pendingSessions?.resolve([]);
	pendingSessions = { id, resolve };
	sendCommand({ type: "list_sessions", id } satisfies ClientCommand).catch((err) => {
		// Latest-wins: only clear the slot if a newer request hasn't claimed it.
		if (pendingSessions?.id === id) pendingSessions = null;
		reject(err instanceof Error ? err : new Error(String(err)));
	});
	return promise;
}

export function listFiles(query: string, limit?: number): Promise<string[]> {
	const { promise, resolve, reject } = Promise.withResolvers<string[]>();
	if (!isConnected()) {
		reject(new Error("Not connected"));
		return promise;
	}
	const id = crypto.randomUUID();
	pendingFiles?.resolve([]);
	pendingFiles = { id, resolve };
	sendCommand({
		type: "list_files",
		id,
		query,
		limit,
	} satisfies ClientCommand).catch((err) => {
		// Latest-wins: only clear the slot if a newer request hasn't claimed it.
		if (pendingFiles?.id === id) pendingFiles = null;
		reject(err instanceof Error ? err : new Error(String(err)));
	});
	return promise;
}

/**
 * Roster-sidebar visibility. A docked column persists its choice; a drawer
 * (viewport below 1024px) is session-only and never written to storage.
 */
export function setSidebarVisible(visible: boolean): void {
	if (!state.drawerViewport && typeof localStorage !== "undefined")
		localStorage.setItem(SIDEBAR_KEY, String(visible));
	setState("sidebarVisible", visible);
}

export function toggleSidebar(): void {
	setSidebarVisible(!state.sidebarVisible);
}

/** Persist + apply the roster-sidebar "running only" filter. */
export function setSidebarRunningOnly(enabled: boolean): void {
	if (typeof localStorage !== "undefined")
		localStorage.setItem(SIDEBAR_RUNNING_ONLY_KEY, String(enabled));
	setState("sidebarRunningOnly", enabled);
}

/** Persist + apply how many lines a roster row's session title may take. */
export function setSidebarSessionTitleLines(lines: 1 | 2): void {
	if (typeof localStorage !== "undefined")
		localStorage.setItem(SIDEBAR_TITLE_LINES_KEY, String(lines));
	setState("sidebarSessionTitleLines", lines);
}

/** Persist + apply the title-first roster row layout. */
export function setSidebarTitleFirst(enabled: boolean): void {
	if (typeof localStorage !== "undefined")
		localStorage.setItem(SIDEBAR_TITLE_FIRST_KEY, String(enabled));
	setState("sidebarTitleFirst", enabled);
}

/**
 * Show or hide a workspace's inline session list (the row's chevron), keyed by
 * its primary row's id, and persist the expanded set. Ids no longer on the
 * roster drop out of the saved set (workspace ids are never reused).
 */
export function toggleWorkspaceSessions(workspaceId: string): void {
	const expanded = state.sidebarExpandedWorkspaces[workspaceId] !== true;
	// `undefined` deletes the key from the store record.
	setState("sidebarExpandedWorkspaces", workspaceId, expanded ? true : undefined!);
	if (typeof localStorage === "undefined") return;
	const known = new Set(state.sessionRoster.map((d) => d.workspaceId));
	const saved = Object.keys(state.sidebarExpandedWorkspaces).filter(
		(id) => state.sidebarExpandedWorkspaces[id] === true && known.has(id),
	);
	localStorage.setItem(SIDEBAR_EXPANDED_WORKSPACES_KEY, JSON.stringify(saved));
}

/** Closes both sidebar drawers. A no-op when docked, since docked visibility is a choice, not a drawer state. */
export function closeDrawers(): void {
	if (state.drawerViewport) setState({ sidebarVisible: false, txSidebarVisible: false });
}

/**
 * Top-level Chat/Analysis view. Persists omp.view; entering Chat also
 * clears an Analysis hash (#/s/<file>, #/stored/...; Analysis owns it while
 * active).
 */
export function setView(view: "chat" | "analysis"): void {
	// A split pane stays on its transcript: Analysis is a host-view feature.
	if (isSplitPane && view !== "chat") return;
	closeDrawers();
	if (!isSplitPane && typeof localStorage !== "undefined") localStorage.setItem(VIEW_KEY, view);
	setState("view", view);
	if (view === "chat") {
		// Clear an Analysis deep-link hash without firing a hashchange event;
		// Analysis re-owns the hash on its next selection. Session routes
		// (#/w/...) stay: the URL mirrors the attached session.
		if (
			typeof history !== "undefined" &&
			typeof location !== "undefined" &&
			parseRoute(location.hash).kind === "analysis"
		)
			history.replaceState(null, "", location.pathname + location.search);
	}
}

/** Transcripts-sidebar visibility (Analysis mode's own toggle). Persists only when docked. */
export function setTxSidebarVisible(visible: boolean): void {
	if (!state.drawerViewport && typeof localStorage !== "undefined")
		localStorage.setItem(TX_SIDEBAR_KEY, String(visible));
	setState("txSidebarVisible", visible);
}
