import { SessionTreePanel } from "../../../web/components/sessions/SessionTreePanel";
import type { SessionBranchesPage } from "../../../web/store/branches";
import { setState } from "../../../web/state";
import {
	sessionBranchesPage,
	sessionGraphAskProbe,
	sessionGraphBranches,
	sessionGraphPage,
	sessionGraphPageAsk,
	sessionGraphPageBranched,
	sessionGraphPageMore,
} from "../../fixtures/dialogs";
import { answerCalls } from "../../session";
import { defineStory } from "../../registry";

/** Open on the entry list, as `treeFilterMode: default` does; the branches button still swaps to Branches. */
const openOnEntries = (): void => {
	setState("settingValues", "treeFilterMode", "default");
};

/** The ask session never branched: one row, so a pane left to pick opens on its entries. */
const askBranches: SessionBranchesPage = {
	sessionId: sessionGraphPageAsk.sessionId,
	revision: sessionGraphPageAsk.revision,
	leafId: "n05",
	rows: [
		{
			kind: "leaf",
			at: "n05",
			keys: ["n05"],
			shape: { depth: 0, top: false, parent: false, cells: ["node"], below: [] },
			label: "Pick a store for the sessions",
			detail: "Thanks, go ahead",
			current: true,
		},
	],
};

const forkAnswer = () => ({
	cancelled: false,
	sessionFile: "/tmp/omp/sessions/omp-web/2026-10-09T10-12-40.jsonl",
	previousSessionFile: "/tmp/omp/sessions/omp-web/2026-10-09T08-12-40.jsonl",
});

export default defineStory({
	id: "sessions-session-tree-panel",
	title: "SessionTreePanel",
	component: {
		file: "apps/web/components/sessions/SessionTreePanel.tsx",
		export: "SessionTreePanel",
	},
	tabs: true,
	variants: [
		{
			name: "Branches",
			description:
				"The default Session Tree Filter (branches) opens a branched session on its Branches tab with the current branch's row selected. Select a row: Switch here moves the leaf there in the same file (a running response is stopped first) and toasts an Undo, and the summarize option first summarizes the branch you leave. As in the terminal's Branches tab there is no Fork on a row; the entry list keeps it. Enter switches, Shift+Enter switches with a summary; the search filters the rows as you type.",
			seed: () => {
				answerCalls({
					getSessionGraph: () => sessionGraphPageBranched,
					getSessionBranches: () => sessionBranchesPage,
					navigateTree: () => ({
						revision: sessionBranchesPage.revision,
						previousLeafId: sessionBranchesPage.leafId,
						rewoundTurns: 1,
						moved: true,
					}),
				});
			},
			render: () => <SessionTreePanel />,
		},
		{
			name: "Tree with fork points",
			description:
				"Opened with the Session Tree Filter set to default: the entry list. Select a node: Rewind here keeps the old path as a branch (a running response is stopped first) and toasts an Undo; Fork to new session moves the session onto a new file. The branches button swaps to the Branches tab on the same entry's row.",
			seed: () => {
				openOnEntries();
				answerCalls({
					getSessionGraph: () => sessionGraphPage,
					getSessionBranches: () => sessionGraphBranches,
					navigateTree: () => ({
						revision: sessionGraphPage.revision,
						previousLeafId: sessionGraphPage.leafId,
						rewoundTurns: 1,
						moved: true,
					}),
					fork: forkAnswer,
				});
			},
			render: () => <SessionTreePanel />,
		},
		{
			name: "Paged tree",
			seed: () => {
				openOnEntries();
				answerCalls({
					getSessionGraph: () => sessionGraphPageMore,
					getSessionBranches: () => ({
						...sessionGraphBranches,
						revision: sessionGraphPageMore.revision,
					}),
				});
			},
			render: () => <SessionTreePanel />,
		},
		{
			name: "Re-answering an ask",
			description:
				"This session never branched, so the pane opens on its entries rather than a one-row graph. Select the ask answer and choose Rewind here: the session probes, then asks in the composer, so the panel shows a pending note. The demo cancels the question after a few seconds.",
			seed: () => {
				answerCalls({
					getSessionGraph: () => sessionGraphPageAsk,
					getSessionBranches: () => askBranches,
					navigateTree: () => sessionGraphAskProbe,
					reanswerAsk: () => {
						const { promise, resolve } = Promise.withResolvers<unknown>();
						setTimeout(
							() => resolve({ cancelled: true, revision: sessionGraphAskProbe.revision }),
							6000,
						);
						return promise;
					},
				});
			},
			render: () => <SessionTreePanel />,
		},
		{
			name: "Load failed",
			seed: () => {
				openOnEntries();
				answerCalls({
					getSessionGraph: () => {
						throw new Error("revision mismatch: the session changed while the graph loaded");
					},
					getSessionBranches: () => sessionGraphBranches,
				});
			},
			render: () => <SessionTreePanel />,
		},
	],
});
