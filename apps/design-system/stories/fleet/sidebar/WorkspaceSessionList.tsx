import type { RosterEntry } from "#lib/wire/protocol";
import { WorkspaceSessionList } from "../../../../web/components/fleet/sidebar/WorkspaceSessionList";
import { setNewSessionStarts } from "../../../../web/store/worktree-sessions";
import { rosterEntry } from "../../../fixtures/roster";
import { seedRosterFleet, seedRosterSessions } from "../../../fixtures/roster-seed";
import { defineStory } from "../../../registry";

/** The list in a sidebar column at the docked width, under no row (WorkspaceRow places it under its header). */
const List = (props: { rows: RosterEntry[] }) => (
	<div class="ds-frame-sidebar">
		<div class="sidebar-list">
			<WorkspaceSessionList rows={props.rows} label="main" />
		</div>
	</div>
);

const mainRows = [rosterEntry.main, rosterEntry.mainResearch];

export default defineStory({
	id: "fleet-sidebar-workspace-session-list",
	title: "WorkspaceSessionList",
	component: {
		file: "apps/web/components/fleet/sidebar/WorkspaceSessionList.tsx",
		export: "WorkspaceSessionList",
	},
	seed: () => seedRosterFleet(),
	variants: [
		{
			name: "Two running, three recent",
			description:
				"Both running sessions of the main checkout (the working one with its spinner), then the newest sessions no process has open, five items in all, then All sessions. Hover a running item for its stop control.",
			render: () => <List rows={mainRows} />,
		},
		{
			name: "A running session not written yet",
			description:
				"A process that just started a session has no listing entry yet: it goes first, as New session.",
			render: () => (
				<List
					rows={[
						rosterEntry.main,
						{ ...rosterEntry.mainResearch, lastSessionFile: undefined, sessionTitle: undefined },
					]}
				/>
			),
		},
		{
			name: "Live sessions are never cut",
			description:
				"More running sessions than the cap: every one stays listed, and no recent session is added.",
			render: () => (
				<List
					rows={[
						rosterEntry.main,
						rosterEntry.mainResearch,
						...[1, 2, 3, 4].map((n): RosterEntry => ({
							...rosterEntry.mainResearch,
							workspaceId: `dmn_story_research${n}`,
							lastSessionFile: `/home/joshua/.omp/sessions/omp-web/research-${n}.jsonl`,
							sessionTitle: `DEMO: Research thread ${n}`,
						})),
					]}
				/>
			),
		},
		{
			name: "Starting a new session",
			description:
				"The + woke the asleep main checkout into a new session: it leads the list with the starting spinner, and the session that row had open stays a recent item.",
			seed: () =>
				setNewSessionStarts(
					new Map([[rosterEntry.main.workspaceId, { workspaceId: rosterEntry.main.workspaceId }]]),
				),
			render: () => <List rows={[{ ...rosterEntry.main, status: "spawning" }]} />,
		},
		{
			name: "Loading",
			description: "The list request is still in flight: the running sessions show at once.",
			seed: () => seedRosterSessions(() => null),
			render: () => <List rows={mainRows} />,
		},
		{
			name: "No sessions yet",
			description: "An asleep workspace whose folder has no session at all.",
			seed: () => seedRosterSessions(() => []),
			render: () => <List rows={[rosterEntry.registeredWorktree]} />,
		},
		{
			name: "Asleep, recent only",
			description: "Nothing runs: the five newest sessions, each with its age.",
			render: () => <List rows={[{ ...rosterEntry.main, status: "asleep" }]} />,
		},
	],
});
