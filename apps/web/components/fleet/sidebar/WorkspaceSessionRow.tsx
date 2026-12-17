import { createMemo, Match, Switch, type Component } from "solid-js";
import type { RosterEntry } from "#lib/wire/protocol";
import { rowActivity, rowSelected } from "../../../fleet-ui/row-activity";
import { listEntryTitle, rowTitle, type RowTitle } from "../../../fleet-ui/row-title";
import { sessionChip } from "../../../fleet-ui/workspace-status";
import type { WorkspaceSessionItem } from "../../../fleet-ui/workspace-sessions";
import { closeDrawers, state } from "../../../state";
import { switchToSession } from "../../../store/roster";
import { formatRelativeSessionAge } from "../../../store/session-list";
import { isInSplitPane, isSplitClick } from "../../../store/split-pane";
import { openSplitPane } from "../../../store/split-view";
import { pushToast } from "../../../store/toasts";
import { isUserStopped } from "../../../store/user-stopped";
import {
	activatingIds,
	openWorkspaceSession,
	stopWorkspaceSession,
} from "../../../store/worktree-sessions";
import { PAUSED_TOOLTIP } from "../../app/ConnectionBar";
import { useConfirmArm } from "../../ui/ConfirmButton";
import { StopIcon } from "../../ui/icons";
import { useClickableRow } from "../../ui/PickerRow";
import { ACTIVITY_TITLE, RowSignal } from "./RowSignal";

// ---------------------------------------------------------------------------
// One item of a workspace's inline session list (WorkspaceSessionList): the
// session title (or its muted "New session" / "Untitled session" placeholder,
// fleet-ui/row-title.ts), then on the right either the session's age (a recent
// session no process has open: relative only, "now" to "2y ago", the full date
// on the tooltip) or, for a session a process runs (a live item),
// the same state signal a workspace row shows (RowSignal over rowActivity) that
// crossfades to a two-click stop control on hover/focus (always shown on
// touch, at 44px). The attached item's title comes from its own session state,
// current at once, where the roster's title waits for the fleet's next probe
// of the file (a session just started would show the previous one's title).
// The new session "+" is starting is a placeholder item: "New session" and the
// starting spinner, highlighted, inert. Selected while its process is the
// attached session or the switch target. A click opens the session: a live item attaches its process,
// a recent one goes through openWorkspaceSession, which never switches a busy
// process away from its session. Items are roster items (`data-roster-item`):
// the sidebar's arrow keys reach them, they are not tab stops of their own.
// ---------------------------------------------------------------------------

/** A live row's title: the attached row's from its session state, any other's from the roster. */
function liveTitle(row: RosterEntry): RowTitle {
	if (row.workspaceId !== state.currentWorkspaceId || state.sessionFile === undefined)
		return rowTitle(row);
	return rowTitle({
		sessionTitle: state.sessionName,
		lastSessionFile: state.sessionFile,
		sessionEmpty: state.messageCount === 0,
	});
}

export const WorkspaceSessionRow: Component<{
	item: WorkspaceSessionItem;
	/** The roster row of a live item (absent for a recent one). */
	row?: RosterEntry;
	/** The workspace's primary row: where a recent session is opened. */
	primaryId: string;
	/** Clock for the recent items' age. */
	now: () => number;
}> = (props) => {
	const live = () => (props.item.kind === "live" ? props.row : undefined);
	/** The new session "+" is starting, before it runs. */
	const starting = () => props.item.kind === "starting";
	/** The listing entry of the item's session, when the listing has it. */
	const entry = () => (props.item.kind === "starting" ? undefined : props.item.entry);
	const title = createMemo(
		() => {
			const row = live();
			if (row !== undefined) return liveTitle(row);
			const listed = entry();
			return listed !== undefined ? listEntryTitle(listed) : rowTitle({});
		},
		undefined,
		{ equals: (a, b) => a.text === b.text && a.placeholder === b.placeholder },
	);
	const age = () => {
		const listed = entry();
		return listed !== undefined ? formatRelativeSessionAge(listed.modifiedAt, props.now()) : "";
	};
	const modified = () => {
		const listed = entry();
		return listed !== undefined ? new Date(listed.modifiedAt).toLocaleString() : "";
	};
	const selected = createMemo(() => {
		const row = live();
		return row !== undefined && rowSelected(row.workspaceId);
	});
	const activating = createMemo(() => {
		const row = live();
		return row !== undefined && activatingIds().has(row.workspaceId);
	});
	const waking = () => activating() && live()?.status !== "ready";
	const activity = createMemo(() => {
		const row = live();
		const a = row !== undefined ? rowActivity(row) : null;
		return a && a !== "idle" ? a : undefined;
	});
	const statusLabel = createMemo(() => {
		const row = live();
		if (row === undefined) return "";
		const chip = sessionChip(row.status, {
			waking: activating(),
			stoppedByUser: isUserStopped(row.workspaceId),
		});
		const a = activity();
		return a ? `${chip.label}, ${ACTIVITY_TITLE[a]}` : chip.label;
	});
	const stopArm = useConfirmArm();

	const open = (event?: MouseEvent | KeyboardEvent) => {
		const item = props.item;
		if (item.kind === "starting" || activating()) return;
		if (!state.connected) {
			pushToast(PAUSED_TOOLTIP.reconnecting);
			return;
		}
		const row = live();
		if (row !== undefined) {
			// Ctrl+click (Cmd+click on macOS) opens the session in a split pane
			// instead of switching the main pane.
			if (isSplitClick(event)) {
				openSplitPane(row.workspaceId);
				return;
			}
			closeDrawers();
			void switchToSession(row.workspaceId);
			return;
		}
		if (item.file !== undefined) void openWorkspaceSession(props.primaryId, item.file);
	};

	const stop = () => {
		const row = live();
		if (row === undefined) return;
		if (!stopArm.armed()) {
			stopArm.arm();
			return;
		}
		stopArm.disarm();
		stopWorkspaceSession(row.workspaceId);
	};

	return (
		<div
			class="workspace-session-row"
			data-roster-item
			{...useClickableRow(open)}
			tabindex={-1}
			aria-current={selected() ? "true" : undefined}
			classList={{
				active: selected() || activating() || starting(),
				"workspace-session-row--live": live() !== undefined,
				"workspace-session-row--ready": live()?.status === "ready",
				"workspace-session-row--split": live() !== undefined && isInSplitPane(live()!.workspaceId),
			}}
			title={
				starting()
					? "Starting a new session"
					: live() !== undefined
						? isInSplitPane(live()!.workspaceId)
							? `${title().text}\nopen in a split pane`
							: title().text
						: `${title().text}\n${modified()}`
			}
		>
			<span
				class="workspace-session-title"
				classList={{ "roster-title--placeholder": title().placeholder }}
			>
				{title().text}
			</span>
			<Switch fallback={<span class="workspace-session-age">{age()}</span>}>
				<Match when={starting()}>
					<span class="workspace-session-corner">
						<span class="roster-row-status" role="status" aria-label="Starting">
							<RowSignal status="waking" />
						</span>
					</span>
				</Match>
				<Match when={live()}>
					{(row) => (
						<span class="workspace-session-corner">
							<span class="roster-row-status" role="status" aria-label={statusLabel()}>
								<RowSignal status={waking() ? "waking" : row().status} activity={activity()} />
							</span>
							<button
								type="button"
								class="workspace-session-stop"
								classList={{ armed: stopArm.armed() }}
								aria-label={stopArm.armed() ? "Confirm stop" : "Stop session"}
								title={
									stopArm.armed()
										? "Click again to stop this session's process"
										: `Stop session\n${statusLabel()}`
								}
								disabled={!state.connected}
								onClick={(e) => {
									// The item's open must NOT fire as well.
									e.stopPropagation();
									stop();
								}}
							>
								<StopIcon />
							</button>
						</span>
					)}
				</Match>
			</Switch>
		</div>
	);
};
