import type { RosterEntry, SessionListEntry } from "#lib/wire/protocol";
import { WorkspaceSessionRow } from "../../../../web/components/fleet/sidebar/WorkspaceSessionRow";
import type { WorkspaceSessionItem } from "../../../../web/fleet-ui/workspace-sessions";
import { rosterEntry } from "../../../fixtures/roster";
import { seedRosterFleet } from "../../../fixtures/roster-seed";
import { mainCheckoutSessions } from "../../../fixtures/worktree-sessions";
import { defineStory } from "../../../registry";

/** One item in a sidebar column at the docked width. */
const Item = (props: { item: WorkspaceSessionItem; row?: RosterEntry }) => (
	<div class="ds-frame-sidebar">
		<div class="sidebar-list">
			<div class="workspace-session-list">
				<WorkspaceSessionRow
					item={props.item}
					row={props.row}
					primaryId={rosterEntry.main.workspaceId}
					now={() => Date.now()}
				/>
			</div>
		</div>
	</div>
);

/** A live item for `row`, on its last session file. */
const live = (row: RosterEntry): WorkspaceSessionItem => ({
	kind: "live",
	key: `live:${row.workspaceId}`,
	workspaceId: row.workspaceId,
	file: row.lastSessionFile,
});

/** A recent item for a listing entry. */
const recent = (entry: SessionListEntry): WorkspaceSessionItem => ({
	kind: "recent",
	key: `file:${entry.path}`,
	file: entry.path,
	entry,
});

/** The main checkout's listing; [2] is titled, [3] untitled, [5] empty. */
const listing = () => mainCheckoutSessions(Date.now());

export default defineStory({
	id: "fleet-sidebar-workspace-session-row",
	title: "WorkspaceSessionRow",
	component: {
		file: "apps/web/components/fleet/sidebar/WorkspaceSessionRow.tsx",
		export: "WorkspaceSessionRow",
	},
	seed: () => seedRosterFleet(),
	variants: [
		{
			name: "Running, idle (rail, no dot)",
			description:
				"A session a process runs: its title, the ready rail, and on hover the stop control in the corner. The first click arms it, the second stops.",
			render: () => <Item item={live(rosterEntry.mainResearch)} row={rosterEntry.mainResearch} />,
		},
		{
			name: "Running, working (spinner)",
			render: () => <Item item={live(rosterEntry.main)} row={rosterEntry.main} />,
		},
		{
			name: "Running, blocked (dot)",
			render: () => <Item item={live(rosterEntry.blocked)} row={rosterEntry.blocked} />,
		},
		{
			name: "Selected (the attached session)",
			render: () => <Item item={live(rosterEntry.worktree)} row={rosterEntry.worktree} />,
		},
		{
			name: "Running, new session (placeholder)",
			render: () => {
				const row = {
					...rosterEntry.mainResearch,
					lastSessionFile: undefined,
					sessionTitle: undefined,
				};
				return <Item item={live(row)} row={row} />;
			},
		},
		{
			name: "Starting a new session",
			description:
				"The new session the workspace's + is starting, first in the list from the click until it runs: highlighted, with the starting spinner; a click does nothing.",
			render: () => <Item item={{ kind: "starting", key: "starting" }} />,
		},
		{
			name: "Recent session",
			description: "No process has it open: its title and age; a click opens it.",
			render: () => <Item item={recent(listing()[2]!)} />,
		},
		{
			name: "Recent, untitled (placeholder)",
			render: () => <Item item={recent(listing()[3]!)} />,
		},
		{
			name: "Recent, no messages (placeholder)",
			render: () => <Item item={recent(listing()[5]!)} />,
		},
		{
			name: "Long title",
			description: "The title fades out at the column's edge instead of wrapping.",
			render: () => (
				<Item
					item={recent({
						...listing()[2]!,
						name: "DEMO: Migrate the roster sidebar rows to content height and move the session controls onto the top line",
					})}
				/>
			),
		},
	],
});
