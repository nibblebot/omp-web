import { createEffect, createMemo, For, on, onCleanup, Show, type Component } from "solid-js";
import type { RosterEntry } from "#lib/wire/protocol";
import { createNow } from "../../../activities/clock";
import {
	liveSessionFile,
	mergeWorkspaceSessions,
	type LiveSession,
	type WorkspaceSessionItem,
} from "../../../fleet-ui/workspace-sessions";
import { pageVisible } from "../../../page-visibility";
import { openWorktreeSessions, state } from "../../../state";
import {
	newSessionStarts,
	refreshWorkspaceRecentSessions,
	releaseWorkspaceRecentSessions,
} from "../../../store/worktree-sessions";
import { WorkspaceSessionRow } from "./WorkspaceSessionRow";

// ---------------------------------------------------------------------------
// A workspace's inline session list, under its row (WorkspaceRow) while the
// user expanded it or while two or more of its session processes run. First
// the new session its "+" is starting, if any (a placeholder with the starting
// spinner, from the click until the new session runs, so a woken row never
// shows on a session it had open), then one item per running session process
// of the workspace, then its newest sessions
// no process has open, up to WORKSPACE_RECENT_SESSIONS items (running ones are
// never cut; fleet-ui/workspace-sessions.ts mergeWorkspaceSessions), then "All
// sessions", which opens the worktree sessions dialog. The recent sessions are
// fetched only while the list is mounted: when it appears, and again (debounced)
// when a row of the workspace changes status, session file or title
// (refreshWorkspaceRecentSessions). Items are keyed so a roster frame never
// remounts them.
// ---------------------------------------------------------------------------

/** Two live lists name the same rows on the same files. */
function sameLive(a: readonly LiveSession[], b: readonly LiveSession[]): boolean {
	return (
		a.length === b.length &&
		a.every((row, i) => row.workspaceId === b[i]!.workspaceId && row.file === b[i]!.file)
	);
}

export const WorkspaceSessionList: Component<{
	/** The workspace's rows in roster order, its primary row first. */
	rows: readonly RosterEntry[];
	/** What the list is called for assistive tech (the branch or folder name). */
	label: string;
}> = (props) => {
	const primaryId = () => props.rows[0]?.workspaceId ?? "";
	/** The rows whose process is not asleep, with the file each has open, the
	 *  attached one first: of the sessions the listing lacks (and so lists first),
	 *  it is the newest, as a session "+" just started is, and it must not drop
	 *  below an older one while the listing loads. */
	const live = createMemo(
		() => {
			const attached = { workspaceId: state.currentWorkspaceId, sessionFile: state.sessionFile };
			const sessions = props.rows
				.filter((row) => row.status !== "asleep")
				.map((row) => ({ workspaceId: row.workspaceId, file: liveSessionFile(row, attached) }));
			const at = sessions.findIndex((row) => row.workspaceId === attached.workspaceId);
			if (at > 0) sessions.unshift(...sessions.splice(at, 1));
			return sessions;
		},
		[],
		{ equals: sameLive },
	);
	const listing = () => state.workspaceRecentSessions[primaryId()];
	const items = createMemo(() =>
		mergeWorkspaceSessions(live(), listing() ?? [], newSessionStarts().get(primaryId())),
	);
	const keys = createMemo(() => items().map((item) => item.key), [], {
		equals: (a, b) => a.length === b.length && a.every((key, i) => key === b[i]),
	});
	const itemsByKey = createMemo(
		() => new Map<string, WorkspaceSessionItem>(items().map((item) => [item.key, item])),
	);
	const rowsById = createMemo(() => new Map(props.rows.map((row) => [row.workspaceId, row])));
	const now = createNow(60_000);

	// What the recent sessions depend on: every row's status, open file and title.
	const signature = createMemo(() =>
		props.rows
			.map(
				(row) =>
					`${row.workspaceId}\u0000${row.status}\u0000${row.lastSessionFile ?? ""}\u0000${row.sessionTitle ?? ""}`,
			)
			.join("\n"),
	);
	let fetched = false;
	createEffect(
		on([signature, () => state.connected, pageVisible], ([sig]) => {
			// The first run is the list appearing: always ask.
			refreshWorkspaceRecentSessions(primaryId(), sig, !fetched);
			fetched = true;
		}),
	);
	onCleanup(() => releaseWorkspaceRecentSessions(primaryId()));

	return (
		<div class="workspace-session-list" role="group" aria-label={`Sessions in ${props.label}`}>
			<For each={keys()}>
				{(key) => {
					const first = itemsByKey().get(key)!;
					const item = () => itemsByKey().get(key) ?? first;
					const row = () => {
						const it = item();
						return it.kind === "live" ? rowsById().get(it.workspaceId) : undefined;
					};
					return (
						<WorkspaceSessionRow item={item()} row={row()} primaryId={primaryId()} now={now} />
					);
				}}
			</For>
			<Show when={listing() !== undefined && items().length === 0}>
				<div class="workspace-session-empty">No sessions yet</div>
			</Show>
			<button
				type="button"
				class="workspace-session-all"
				data-roster-item
				tabindex={-1}
				onClick={() => openWorktreeSessions(primaryId())}
			>
				All sessions
			</button>
		</div>
	);
};
