import { createMemo, createSignal, For, Show, type Component } from "solid-js";
import type { RosterEntry, SessionStatus, LifecycleStage } from "#lib/wire/protocol";
import { rowActivity, rowSelected } from "../../../fleet-ui/row-activity";
import { canStartRow, sessionChip } from "../../../fleet-ui/workspace-status";
import {
	closeDrawers,
	fetchCloneIntoProject,
	openSessionDetails,
	sendWorktreeDeleteInfo,
	setState,
	spawnResume,
	state,
	stopSessionById,
	stopTurn,
	wakeAndAttach,
} from "../../../state";
import { deletePendingIds } from "../../../store/projects";
import { switchToSession, toggleWorkspaceSessions } from "../../../store/roster";
import { isInSplitPane, isSplitClick } from "../../../store/split-pane";
import { openSplitPane } from "../../../store/split-view";
import { PAUSED_TOOLTIP } from "../../app/ConnectionBar";
import { pushToast, reportError } from "../../../store/toasts";
import { isUserStopped } from "../../../store/user-stopped";
import { ConfirmButton } from "../../ui/ConfirmButton";
import { KebabMenu } from "../../ui/KebabMenu";
import { useClickableRow } from "../../ui/PickerRow";
import { rowTitle } from "../../../fleet-ui/row-title";
import { ACTIVITY_TITLE, RowSignal } from "./RowSignal";
import { WorkspaceSessionList } from "./WorkspaceSessionList";
import {
	activatingIds,
	beginActivating,
	endActivating,
	newSessionStarts,
	newWorkspaceSession,
	openWorkspaceSession,
} from "../../../store/worktree-sessions";
import {
	ArrowDownIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	FileIcon,
	InfoIcon,
	LockIcon,
	PackageIcon,
	PlusIcon,
	StopIcon,
	TrashIcon,
	WorktreeIcon,
} from "../../ui/icons";

// ---------------------------------------------------------------------------
// One workspace of the fleet roster, sized to its content: its primary row
// (the first roster row on the workspace's folder; further session processes
// there are secondary rows that show only as items of its session list). The
// top line holds the kind icon and the branch (or detached sha) as the primary
// text, then on the right the session chevron and "+" (new session), revealed
// on row hover/focus, and the corner slot: the state signal (RowSignal: spinner
// or dot, nothing for an idle ready row) that crossfades to the "⋯" actions
// menu on hover/focus (details, Start/Restart, two-click stop, delete worktree;
// its tooltip names the state). Under the top line, flush left with the kind
// icon: the last session's title (clamped to one line, or two with the
// sidebarSessionTitleLines setting; a muted "New session" / "Untitled session"
// stands in when it has no title: fleet-ui/row-title.ts), the clone profile
// chip, clone lifecycle progress, and the git diffstat when there is one (muted
// on an asleep row). A ready row carries a rail on its right edge instead of a
// dot. Ready rows attach on click, asleep rows wake-then-attach. The group
// header names the project; the full path lives in the hover tooltip. Touch
// keeps the chevron, "+" and "⋯" visible at 44px. With the title-first setting
// (sidebarTitleFirst) the two swap: the session title (or its muted
// placeholder) leads the top line, flush left, and the kind icon + branch move
// in small gray text to the head of the diffstat line. A row of a non-git
// project (a plain folder) has no branch, kind icon or diffstat and always
// leads with the title; it offers every action but "Delete worktree".
//
// The chevron shows or hides the workspace's session list
// (WorkspaceSessionList) under the row, persisted per workspace; the list also
// shows, whatever the chevron says, while two or more of the workspace's
// session processes run. While the list shows, the row is its header: the
// items carry the session titles and state signals, so the row drops its title
// line and its signal and leads with the branch (a plain folder with its
// name); branch, diffstat, chevron, "+" and "⋯" stay. "+" never replaces a
// running session: it reuses an empty one, wakes an asleep row, or starts
// another session process on the folder (store/worktree-sessions.ts).
// ---------------------------------------------------------------------------

/** Roster entries may carry a template name, the last-session title, and
 *  per-repo git facts (branch + porcelain counts + numstat line counts)
 *  that the fleet edge may serialize; protocol.ts RosterEntry is frozen so
 *  read all of them tolerantly. */
export type DetailedRosterEntry = RosterEntry & {
	template?: string;
	/** Title of the session's last session file (probed by the fleet edge's
	 *  git-state poll from the lastSessionFile JSONL title slot; absent until
	 *  there is a title to probe). */
	sessionTitle?: string;
	/** Current branch of the session cwd; absent for detached/non-git/unprobed. */
	branch?: string;
	/** Porcelain file counts, plus numstat line counts when the edge probed
	 *  them (`git diff --numstat HEAD --`); absent when unknown. */
	git?: {
		added: number;
		modified: number;
		deleted: number;
		untracked: number;
		linesAdded?: number;
		linesDeleted?: number;
	};
};

const STATUS_TITLE: Record<SessionStatus, string> = {
	spawning: "starting the session process…",
	connecting: "connecting to the session process…",
	ready: "ready, click to attach",
	asleep: "asleep, click to wake and attach",
	reconnecting: "reconnecting…",
	error: "error, see details",
};

/** Provider lifecycle stage copy for clone rows (only stages that need
 *  row presence render; "ready" is implied by the row's ready rail). */
const LIFECYCLE_LABEL: Record<NonNullable<DetailedRosterEntry["lifecycleStage"]>, string> = {
	preparation: "preparing workspace",
	runtime: "starting runtime",
	callback: "connecting channel",
	ready: "ready",
	failed: "failed",
};

/** Which row's "⋯" actions menu is open, if any. Module-level so there is
 *  one open menu total across all rows (opening one closes another) and the
 *  state is readable outside a row (ProjectGroups headers share it). Rows no
 *  longer remount on roster frames (the roster reconciles by workspaceId), but a
 *  row that leaves the roster still releases its menu through this one
 *  signal. Session rows key on the workspaceId, project-group headers
 *  (ProjectGroups) on `project:<id>`. */
export const [menuOpenId, setMenuOpenId] = createSignal<string | null>(null);

export const WorkspaceRow: Component<{
	session: RosterEntry;
	/** Rendered inside a registered-project group (ProjectGroups ProjectGroup):
	 *  the group header carries the project name, so an untagged row here is
	 *  the main worktree and distills to the root profile. */
	inProjectGroup?: boolean;
	/** The project's main checkout is missing on disk: rows cannot start. */
	projectMissing?: boolean;
	/** The project is a git repository. `false` marks a plain folder project
	 *  (RegisteredProject.git === false); absent reads as git. */
	projectGit?: boolean;
	/** Every roster row of the workspace in roster order, `session` (its primary
	 *  row) first; absent = the row alone. Secondary rows show only as items of
	 *  the session list. */
	rows?: readonly RosterEntry[];
}> = (props) => {
	const d = () => props.session as DetailedRosterEntry;
	// Row actions go to the fleet, not to the attached session: only a dropped
	// browser socket pauses them. A dead attached session ("offline") must not,
	// since starting, stopping or switching rows is the way out of it.
	const paused = () => !state.connected;

	// Per-row id-scoped reads: the module signals (menuOpenId/activatingIds)
	// change on ANY row's interaction, so a plain read would re-render every
	// row. Each derived memo re-runs when the module signal changes but only
	// notifies the row when ITS OWN membership flips, so one row's menu-open
	// wake no longer re-renders the whole roster.
	/** A wake, attach or "+" new session of the row (or, "+", of its workspace) is in flight. */
	const activating = createMemo(
		() => activatingIds().has(d().workspaceId) || newSessionStarts().has(d().workspaceId),
	);
	/** The delete was submitted; the row dims now and collapses when the roster drops it. */
	const deleting = createMemo(() => deletePendingIds().has(d().workspaceId));
	const menuOpen = createMemo(() => menuOpenId() === d().workspaceId);
	/** The session-title text, or its "New session" / "Untitled session" placeholder. */
	const title = createMemo(() => rowTitle(d()), undefined, {
		equals: (a, b) => a.text === b.text && a.placeholder === b.placeholder,
	});
	/** The workspace's rows, primary first. */
	const rows = (): readonly RosterEntry[] => props.rows ?? [props.session];
	/** Rows whose session process is not asleep. Two or more force the session list open. */
	const liveCount = createMemo(() => rows().filter((row) => row.status !== "asleep").length);
	const expanded = () => state.sidebarExpandedWorkspaces[d().workspaceId] === true;
	/** The list shows even when collapsed while 2+ processes run: running sessions are never hidden. */
	const listForced = () => liveCount() >= 2;
	/** The inline session list shows: the row is its header. */
	const header = createMemo(() => listForced() || expanded());
	/** The title leads the top line (the branch moves to the diffstat line) for a
	 *  non-git row, and for a git row with the title-first setting, placeholder
	 *  titles included so every row keeps one layout. A header row has no title
	 *  line: its list items carry the titles. */
	const titleOnTop = () => !header() && (nonGit() || state.sidebarTitleFirst);

	// Worktree sessions belong to a main checkout and read as branches, not
	// dirs. The branch (or name fallback) becomes the title and the project
	// chip + cwd path are dropped so the row never shows the directory.
	const isWorktree = () => d().worktreeOf !== undefined;
	// Provider-run clone workspaces: independent checkouts that must
	// NOT read as the project's main checkout (which would put a root glyph
	// on them and hide the group's Start action).
	const isClone = () => d().workspaceKind === "clone";
	/** The clone's fleet profile record, when the catalog still has it. */
	const cloneProfile = () =>
		isClone() && d().providerProfileId !== undefined
			? state.providerProfiles.find((p) => p.id === d().providerProfileId)
			: undefined;
	// Root rows are a project group's MAIN worktree: the header already names
	// the project, so the row distills to branch-as-title (the worktree
	// profile) and drops the project chip + cwd line.
	// Clones are siblings of the main checkout, never root rows.
	const isRoot = () => props.inProjectGroup === true && !isWorktree() && !isClone();
	/** Project folder missing on disk: the group shows it, rows cannot start. */
	const blocked = () => props.projectMissing === true;
	/** The project is a plain folder (no .git): its rows have no worktree,
	 *  branch or diffstat, and lead with the session title. A clone is never
	 *  one, whatever its project. */
	const nonGit = () => props.projectGit === false && !isClone();
	/** Kind text for the left icon's aria-label and tooltip. */
	const kindLabel = (): string => {
		if (!isClone()) return isWorktree() ? "worktree" : "main checkout";
		const profile = d().providerProfileId;
		return profile !== undefined ? `clone · ${profile}` : "clone";
	};
	/** Primary row text: branch, detached sha for detached checkouts, clone name. */
	const primaryText = (): string => {
		if (isClone()) return d().name;
		if (d().detachedAt !== undefined) return `detached @ ${d().detachedAt}`;
		return d().branch ?? d().name;
	};
	/** Kind icon + primary text (+ lock): the top line in the branch-first layout,
	 *  the head of the diffstat line in the title-first one. */
	const branchLabel = () => (
		<>
			<span class="session-kind-icon" role="img" aria-label={kindLabel()} title={kindLabel()}>
				<Show when={isClone()} fallback={<WorktreeIcon />}>
					<PackageIcon />
				</Show>
			</span>
			<span class="roster-row-branch">{primaryText()}</span>
			<Show when={d().worktreeLocked === true}>
				<span
					class="session-lock-icon"
					role="img"
					aria-label="locked worktree"
					title="locked worktree"
				>
					<LockIcon />
				</span>
			</Show>
		</>
	);
	/** Non-ready provider lifecycle stage for clone rows, else undefined;
	 *  Show narrows the child callback to the stage STRING (never `true`). */
	const activeStage = (): Exclude<LifecycleStage, "ready"> | undefined => {
		const st = d().lifecycleStage;
		return isClone() && st !== undefined && st !== "ready" ? st : undefined;
	};
	const isAttached = () => d().workspaceId === state.currentWorkspaceId;
	/** Selected row: the switch target while its switch is in flight or failed, else the attached session (rowSelected). */
	const selected = createMemo(() => rowSelected(d().workspaceId));
	/** Activity for THIS row (blocked, in progress, unreviewed, unread, idle),
	 *  shared with the collapsed group summary through rowActivity so the two
	 *  always agree. Git dirtiness deliberately does NOT feed it; uncommitted
	 *  changes are the diffstat chips, a separate display. Memoized so only
	 *  signal flips re-render the row. Only ready rows have activity
	 *  (rowActivity returns null otherwise). */
	const activity = createMemo(() => rowActivity(d()));
	/** Only the non-idle activity states paint a signal. */
	const activityDot = createMemo(() => {
		const a = activity();
		return a && a !== "idle" ? a : undefined;
	});

	const clickable = () =>
		!blocked() && !deleting() && (d().status === "ready" || d().status === "asleep");
	/** Loading phase: activating but the session isn't ready yet. Renders with
	 *  the row signal's web-only `waking` spinner. */
	const waking = () => activating() && d().status !== "ready";
	/** Process state behind the status announcer, the "⋯" tooltip and the kebab's
	 *  Start/Restart item. Both read the user-stopped mark so a stopped
	 *  process reads Stopped, not Asleep. */
	const chip = createMemo(() =>
		sessionChip(d().status, {
			waking: activating(),
			stoppedByUser: isUserStopped(d().workspaceId),
		}),
	);
	/** Status label: the process state, plus the activity when non-idle. */
	const statusLabel = createMemo(() => {
		const a = activityDot();
		return a ? `${chip().label}, ${ACTIVITY_TITLE[a]}` : chip().label;
	});

	const startable = createMemo(() => canStartRow(d().status, { waking: activating() }));
	/** Total files with uncommitted changes (nonzero porcelain counts),
	 *  or 0 when git facts are absent. */
	const filesChanged = (): number => {
		const g = d().git;
		if (!g) return 0;
		return g.added + g.modified + g.deleted + g.untracked;
	};
	/** Lines added/deleted per `git diff --numstat HEAD --`; undefined when
	 *  the edge did not probe numstat (fresh repo, spawn error, binary-only). */
	const linesAdded = (): number | undefined => d().git?.linesAdded;
	const linesDeleted = (): number | undefined => d().git?.linesDeleted;
	/** True when any diffstat group will render. */
	const hasGitStats = () =>
		filesChanged() > 0 || (linesAdded() ?? 0) > 0 || (linesDeleted() ?? 0) > 0;
	/** "1 file" / "3 files", English plural for the diffstat titles. */
	const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

	/** Start a row's session process, then attach so the pane follows it.
	 *  The row pulses until the attach settles. */
	const activateRow = (id: string, wake: () => Promise<boolean>) => {
		beginActivating(id);
		// The attach is posted only once the wake command is acked (see wakeAndAttach).
		wakeAndAttach(id, wake())
			.catch(reportError)
			.finally(() => endActivating(id));
	};

	// Clicking the row CARD (anything but the chevron, "+" and kebab buttons,
	// title line included) resumes the session's current session: a ready session
	// process attaches; a stopped (asleep) one wakes then attaches (switchToSession
	// covers both, and owns the transcript phase). The whole card is the resume
	// target, leaving no dead space. The row highlights at once (rowSelected);
	// the pane follows when the switch settles. The chevron shows or hides the
	// workspace's session list (sessionsToggleClick below).
	const rowClick = (event?: MouseEvent | KeyboardEvent) => {
		if (activating() || deleting()) return;
		// A pick changes the main pane: a drawer sidebar gets out of the way now
		// instead of when the attach lands.
		closeDrawers();
		const session = d();
		if (paused()) {
			pushToast(PAUSED_TOOLTIP.reconnecting);
			return;
		}
		if (session.status !== "ready" && session.status !== "asleep") return;
		// Ctrl+click (Cmd+click on macOS) opens the session in a pane beside the
		// current one instead of switching the main pane.
		if (isSplitClick(event)) {
			openSplitPane(session.workspaceId);
			return;
		}
		// Already the attached session: clicking its card is a no-op (a
		// redundant attach round-trip would also reset the chat view). A failed
		// switch to this row leaves the old session attached, so it still retries.
		if (
			session.status === "ready" &&
			session.workspaceId === state.currentWorkspaceId &&
			state.transcriptPhase === "loaded"
		)
			return;
		const id = session.workspaceId;
		const file = session.lastSessionFile;
		if (session.status === "asleep" && rows().length > 1 && file !== undefined) {
			// Another session process of the workspace may have this session open:
			// attach that one instead of waking a second process on it.
			void openWorkspaceSession(id, file);
			return;
		}
		// Asleep rows keep the waking pulse until the switch settles.
		if (session.status === "asleep") beginActivating(id);
		void switchToSession(id).finally(() => endActivating(id));
	};

	/** The kebab's Start item: spawn the session process, then attach so the
	 *  pane follows it. */
	const startRow = () => {
		if (activating() || blocked()) return;
		closeDrawers();
		setMenuOpenId(null);
		const id = d().workspaceId;
		activateRow(id, () => spawnResume(id));
	};

	/** The chevron: shows or hides the workspace's session list. */
	const sessionsToggleClick = () => {
		// The kebab menu closes so a list never opens under it; the card's
		// resume handler is suppressed by the chevron's stopPropagation.
		setMenuOpenId(null);
		toggleWorkspaceSessions(d().workspaceId);
	};

	/** The "+" beside the session chevron: start a fresh session in this
	 *  workspace without replacing a running one (newWorkspaceSession picks the
	 *  row, or starts another session process); this row pulses and the session
	 *  list leads with the new session until it settles. */
	const newSessionClick = () => {
		if (activating()) return;
		if (paused()) {
			pushToast(PAUSED_TOOLTIP.reconnecting);
			return;
		}
		setMenuOpenId(null);
		void newWorkspaceSession(d().workspaceId);
	};

	const doStop = () => {
		stopSessionById(d().workspaceId);
		setMenuOpenId(null);
	};

	return (
		<>
			<div
				class="sidebar-row roster-row"
				data-roster-item
				aria-busy={deleting() ? "true" : undefined}
				classList={{
					active: (!header() && selected()) || activating(),
					clickable: clickable() && !activating(),
					"roster-row--deleting": deleting(),
					"roster-row--worktree": isWorktree(),
					"roster-row--root": isRoot(),
					"roster-row--clone": isClone(),
					"roster-row--title-first": titleOnTop(),
					"roster-row--split": isInSplitPane(d().workspaceId),
					// Ready rows wear the right-edge rail; asleep ones dim their title
					// (until a wake is in flight). A header row is the branch, not a
					// session: its listed sessions wear the rails, and it dims while all sleep.
					"roster-row--ready": !header() && d().status === "ready",
					"roster-row--asleep":
						(header() ? liveCount() === 0 : d().status === "asleep") && !activating(),
				}}
				{...useClickableRow(rowClick, clickable())}
				title={
					waking()
						? "waking, session starting…"
						: isAttached()
							? isInSplitPane(d().workspaceId)
								? "active session, also open in a split pane"
								: "active session"
							: isInSplitPane(d().workspaceId)
								? "open in a split pane"
								: (STATUS_TITLE[d().status] ?? d().status)
				}
			>
				<div class="sidebar-row-main">
					<div class="sidebar-row-top">
						<span class="sidebar-row-title roster-row-title" title={d().cwd}>
							<Show
								when={titleOnTop()}
								fallback={
									nonGit() ? <span class="roster-row-branch">{d().name}</span> : branchLabel()
								}
							>
								<span
									class="roster-row-session"
									classList={{
										"roster-session-title--two-line": state.sidebarSessionTitleLines === 2,
										"roster-title--placeholder": title().placeholder,
									}}
									title={title().text}
								>
									{title().text}
								</span>
							</Show>
						</span>
						{/* Session chevron and "+" (clickable rows and session-list
						    headers), beside the corner on the top line. Hidden at rest;
						    row hover/focus (or an open menu) reveals them with the "⋯"
						    (always visible on touch). The chevron shows or hides the
						    workspace's session list (held open while 2+ of its sessions
						    run); the "+" starts a fresh session in this workspace. */}
						<Show when={clickable() || (header() && !blocked() && !deleting())}>
							<span class="roster-row-actions">
								<button
									type="button"
									class="roster-session-toggle"
									aria-expanded={header()}
									aria-label={header() ? "Hide sessions" : "Show sessions"}
									title={
										listForced()
											? "Sessions stay listed while more than one is running"
											: header()
												? "Hide sessions"
												: "Show sessions"
									}
									disabled={listForced()}
									onClick={(e) => {
										// The card's resume must NOT fire as well.
										e.stopPropagation();
										sessionsToggleClick();
									}}
								>
									<ChevronDownIcon class="roster-session-chevron" />
								</button>
								<button
									type="button"
									class="roster-session-new"
									aria-label={
										nonGit() ? "New session in this folder" : "New session in this worktree"
									}
									title={nonGit() ? "New session in this folder" : "New session in this worktree"}
									onClick={(e) => {
										// The card's resume must NOT fire as well.
										e.stopPropagation();
										newSessionClick();
									}}
								>
									<PlusIcon class="roster-session-new-icon" />
								</button>
							</span>
						</Show>
						{/* Corner slot at the top-right. At rest it shows the state
						    signal (spinner or dot; nothing for an idle ready or asleep
						    row); on row hover/focus (or an open menu) the signal
						    fades out and the "⋯" row-actions menu fades in over the same
						    spot, its tooltip naming the state. On touch the menu is always
						    shown and the signal rides on it as a badge (fleet.css). The
						    status announcer always names the state, signal or not. Stop
						    keeps the two-click confirm inside the menu; the first click
						    arms (menu stays open), the second executes and closes. */}
						<span class="roster-row-corner">
							<span
								class="roster-row-status"
								role="status"
								aria-label={`${statusLabel()}. ${chip().title}`}
							>
								{/* A session-list header leaves the signals to its items. */}
								<Show when={!header()}>
									<RowSignal status={waking() ? "waking" : d().status} activity={activityDot()} />
								</Show>
							</span>
							<KebabMenu
								label="Row actions"
								title={`Row actions\n${statusLabel()}\n${chip().title}`}
								open={menuOpen()}
								onOpenChange={(v) => setMenuOpenId(v ? d().workspaceId : null)}
							>
								{/* The row's state in words: on touch the signal is a colour-only badge
								    on this trigger and there is no tooltip, so the menu leads with it. */}
								<div class="sidebar-menu-state" role="presentation">
									{statusLabel()}
								</div>
								{/* Lifecycle first (start, stop), then details, destructive
								    last. Stop keeps the two-click confirm inside the menu.
								    Asleep clones start through "Start workspace" below. */}
								<Show when={!(isClone() && d().status === "asleep") && startable()}>
									<button
										type="button"
										role="menuitem"
										class="sidebar-menu-item"
										disabled={paused() || blocked()}
										title={
											paused()
												? PAUSED_TOOLTIP.reconnecting
												: blocked()
													? "Project folder is missing; this checkout cannot start"
													: "Starts the session process and attaches to it"
										}
										onClick={startRow}
									>
										<ChevronRightIcon />
										Start {isClone() ? "workspace" : "session"}
									</button>
								</Show>
								<Show when={isClone() && d().status === "asleep"}>
									<button
										type="button"
										role="menuitem"
										class="sidebar-menu-item"
										title={
											paused()
												? PAUSED_TOOLTIP.reconnecting
												: "Starts the clone workspace (checkout and session logs are preserved)"
										}
										disabled={paused()}
										onClick={() => {
											setMenuOpenId(null);
											void spawnResume(d().workspaceId);
										}}
									>
										<ChevronRightIcon />
										Start workspace
									</button>
								</Show>
								<Show when={d().status !== "asleep"}>
									<ConfirmButton
										role="menuitem"
										class="sidebar-menu-item"
										label={isClone() ? "Stop workspace" : "Stop session"}
										confirmLabel="Confirm stop"
										title={
											isClone()
												? "Stops the clone's compute; checkout and session logs are preserved"
												: "Stops the session process; the transcript is kept"
										}
										onConfirm={() => doStop()}
									>
										<StopIcon />
									</ConfirmButton>
								</Show>
								<Show when={isClone() && isAttached()}>
									<button
										type="button"
										role="menuitem"
										class="sidebar-menu-item"
										title={
											paused()
												? PAUSED_TOOLTIP.reconnecting
												: "Interrupts the running turn; the workspace keeps running"
										}
										disabled={paused()}
										onClick={() => {
											setMenuOpenId(null);
											void stopTurn();
										}}
									>
										<StopIcon />
										Stop current work
									</button>
								</Show>
								<button
									type="button"
									role="menuitem"
									class="sidebar-menu-item"
									onClick={() => {
										setMenuOpenId(null);
										openSessionDetails(d().workspaceId);
									}}
								>
									<InfoIcon />
									Process details
								</button>
								<Show when={isWorktree() && !isClone() && !nonGit()}>
									<button
										type="button"
										role="menuitem"
										class="sidebar-menu-item sidebar-menu-item--danger"
										title="Stops the session process and removes the worktree (guard checks first)"
										disabled={deleting()}
										onClick={() => {
											setMenuOpenId(null);
											sendWorktreeDeleteInfo(d().workspaceId);
											setState("deleteWorkspaceTarget", d().workspaceId);
										}}
									>
										<TrashIcon />
										Delete worktree…
									</button>
								</Show>
								{/* Only a clone cut from the project's local path has a branch the
							    project lacks; a remote-source clone pushes upstream from inside. */}
								<Show when={isClone() && d().localSource === true}>
									<button
										type="button"
										role="menuitem"
										class="sidebar-menu-item"
										title={
											paused()
												? PAUSED_TOOLTIP.reconnecting
												: "Fetches the clone's committed branch into the project (creates it or fast-forwards; never overwrites)"
										}
										disabled={paused()}
										onClick={() => {
											setMenuOpenId(null);
											void fetchCloneIntoProject(d().workspaceId);
										}}
									>
										<ArrowDownIcon />
										Fetch into project
									</button>
								</Show>
								<Show when={isClone()}>
									<button
										type="button"
										role="menuitem"
										class="sidebar-menu-item sidebar-menu-item--danger"
										title={
											paused()
												? PAUSED_TOOLTIP.reconnecting
												: "Verified delete: refuses active work, verifies the fleet transcript store, then removes compute, storage, and the checkout"
										}
										disabled={paused() || deleting()}
										onClick={() => {
											setMenuOpenId(null);
											setState("deleteWorkspaceTarget", d().workspaceId);
										}}
									>
										<TrashIcon />
										Delete workspace…
									</button>
								</Show>
							</KebabMenu>
						</span>
					</div>
					{/* The last session's title (the real title probed by the fleet
					    edge from the session file's JSONL title slot, or the "New
					    session" / "Untitled session" placeholder, muted), under the
					    top line, flush left with the kind icon. Part of the card
					    (click resumes). Clamped to one line, or two with the setting
					    on, taking only the lines it needs; the tooltip carries the
					    full string. The title-first layout and non-git rows put it on
					    the top line instead; a session-list header has none (its items
					    carry the titles). */}
					<Show when={!titleOnTop() && !header()}>
						<div
							class="roster-session-title"
							classList={{
								"roster-session-title--two-line": state.sidebarSessionTitleLines === 2,
								"roster-title--placeholder": title().placeholder,
							}}
							title={title().text}
						>
							{title().text}
						</div>
					</Show>
					<Show when={cloneProfile()}>
						{(p) => (
							<div class="session-chips">
								<span
									class="session-chip session-chip--profile"
									title={`profile ${p().id} (${p().provider})`}
								>
									{p().id}
								</span>
							</div>
						)}
					</Show>
					{/* Provider lifecycle progress: preparation → runtime →
					    callback → ready, shown while a clone workspace is being
					    created/recovered; "ready" renders nothing extra (the status
					    rail already says it). A failed stage is actionable: the
					    lifecycle error text plus a Retry that re-issues the wake
					    command the backend routes to the lifecycle service.
					    activeStage() gates the Show, so the callback narrows to
					    the stage string, not `true`. */}
					<Show when={activeStage()}>
						{(stage) => (
							<div
								class="session-stage"
								classList={{ "session-stage--failed": stage() === "failed" }}
								role="status"
							>
								<Show when={stage() === "failed"}>
									<span class="session-stage-error">
										{d().lifecycleError ?? "workspace lifecycle failed"}
									</span>
									<button
										type="button"
										class="session-stage-retry"
										title={
											paused()
												? PAUSED_TOOLTIP.reconnecting
												: "Retry the workspace start (backend admission applies)"
										}
										disabled={paused()}
										onClick={(e) => {
											e.stopPropagation();
											void spawnResume(d().workspaceId);
										}}
									>
										Retry
									</button>
								</Show>
								<Show when={stage() !== "failed"}>
									<span class="session-stage-label">{LIFECYCLE_LABEL[stage()]}…</span>
								</Show>
							</div>
						)}
					</Show>
					{/* Bottom meta row: the diffstat cluster (changed-file count +
					    numstat +/- line counts when probed), led by the small gray
					    branch in the title-first layout. Row actions live in the
					    "⋯" menu on the top row. Rendered only when there is
					    something to show; a non-git row has no branch and no diffstat. */}
					<Show when={!nonGit() && (titleOnTop() || hasGitStats())}>
						<div class="session-git">
							<Show when={titleOnTop()}>
								<span class="session-git-branch">{branchLabel()}</span>
							</Show>
							<Show when={filesChanged()}>
								{(n) => (
									<span
										class="session-git-dirty"
										data-kind="files"
										title={`${plural(n(), "file")} changed`}
									>
										<FileIcon />
										{n()}
									</span>
								)}
							</Show>
							<Show when={linesAdded()}>
								{(n) => (
									<span
										class="session-git-dirty"
										data-kind="added"
										title={`${plural(n(), "line")} added`}
									>
										+{n()}
									</span>
								)}
							</Show>
							<Show when={linesDeleted()}>
								{(n) => (
									<span
										class="session-git-dirty"
										data-kind="deleted"
										title={`${plural(n(), "line")} deleted`}
									>
										-{n()}
									</span>
								)}
							</Show>
						</div>
					</Show>
				</div>
			</div>
			<Show when={header() && !deleting()}>
				<WorkspaceSessionList rows={rows()} label={nonGit() ? d().name : primaryText()} />
			</Show>
		</>
	);
};
