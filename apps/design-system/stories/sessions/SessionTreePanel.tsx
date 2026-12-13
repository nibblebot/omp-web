import { SessionTreePanel } from "../../../web/components/sessions/SessionTreePanel";
import {
	sessionGraphAskProbe,
	sessionGraphPage,
	sessionGraphPageAsk,
	sessionGraphPageMore,
} from "../../fixtures/dialogs";
import { answerCalls } from "../../session";
import { defineStory } from "../../registry";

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
			name: "Tree with fork points",
			description:
				"Select a node: Rewind here keeps the old path as a branch (a running response is stopped first) and toasts an Undo; Fork to new session moves the session onto a new file.",
			seed: () => {
				answerCalls({
					getSessionGraph: () => sessionGraphPage,
					navigateTree: () => ({
						revision: sessionGraphPage.revision,
						previousLeafId: sessionGraphPage.leafId,
						rewoundTurns: 1,
						moved: true,
					}),
					fork: () => ({
						cancelled: false,
						sessionFile: "/tmp/omp/sessions/omp-web/2026-10-09T10-12-40.jsonl",
						previousSessionFile: "/tmp/omp/sessions/omp-web/2026-10-09T08-12-40.jsonl",
					}),
				});
			},
			render: () => <SessionTreePanel />,
		},
		{
			name: "Paged tree",
			seed: () => {
				answerCalls({ getSessionGraph: () => sessionGraphPageMore });
			},
			render: () => <SessionTreePanel />,
		},
		{
			name: "Re-answering an ask",
			description:
				"Select the ask answer and choose Rewind here: the session probes, then asks in the composer, so the panel shows a pending note. The demo cancels the question after a few seconds.",
			seed: () => {
				answerCalls({
					getSessionGraph: () => sessionGraphPageAsk,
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
				answerCalls({
					getSessionGraph: () => {
						throw new Error("revision mismatch: the session changed while the graph loaded");
					},
				});
			},
			render: () => <SessionTreePanel />,
		},
	],
});
