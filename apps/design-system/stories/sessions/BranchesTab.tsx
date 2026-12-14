import { BranchesTab } from "../../../web/features/branches";
import type { SessionBranchesPage } from "../../../web/store/branches";
import { sessionBranchesPage } from "../../fixtures/dialogs";
import { defineStory } from "../../registry";
import { answerCalls } from "../../session";

/** A session that never branched: its one row ends where the leaf is. */
const linearPage: SessionBranchesPage = {
	sessionId: "sess_9d2c",
	revision: "rev_25",
	leafId: "l1",
	rows: [
		{
			kind: "leaf",
			at: "l1",
			keys: ["l1"],
			shape: { depth: 0, top: false, parent: false, cells: ["node"], below: [] },
			label: "Explain the build",
			detail: "→ The build compiles the app",
			current: true,
		},
	],
};

/**
 * The tab as the session tree pane mounts it, outside the pane: the pane owns the search
 * text, the switch and the action block under the selected row (SessionTreePanel's Branches
 * variant shows them), so here they are inert.
 */
const Tab = (props: { query?: string }) => (
	<div class="picker-list graph-list">
		<BranchesTab
			query={props.query ?? ""}
			treeVersion={0}
			initialEntry={null}
			onSelect={() => {}}
			onLoad={() => {}}
			onSwitch={() => {}}
			actions={() => null}
		/>
	</div>
);

export default defineStory({
	id: "sessions-branches-tab",
	title: "BranchesTab",
	component: {
		file: "apps/web/features/branches.tsx",
		export: "BranchesTab",
	},
	variants: [
		{
			name: "Branched session",
			description:
				"A real getSessionBranches answer: the count of branches and split points, the legend, and the graph with the current branch's row selected.",
			seed: () => answerCalls({ getSessionBranches: () => sessionBranchesPage }),
			render: () => <Tab />,
		},
		{
			name: "Searched",
			description:
				"The pane's search text filters the loaded rows in the browser: every word must occur in a row's label, detail or entry label.",
			seed: () => answerCalls({ getSessionBranches: () => sessionBranchesPage }),
			render: () => <Tab query="minimal" />,
		},
		{
			name: "No branches yet",
			description:
				"A session that never branched has one leaf row; opened by hand, the tab says so instead of drawing a one-branch graph.",
			seed: () => answerCalls({ getSessionBranches: () => linearPage }),
			render: () => <Tab />,
		},
		{
			name: "Load failed",
			seed: () => {
				answerCalls({
					getSessionBranches: () => {
						throw new Error("revision mismatch: the session changed while branches loaded");
					},
				});
			},
			render: () => <Tab />,
		},
	],
});
