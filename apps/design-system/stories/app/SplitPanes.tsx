import type { Component } from "solid-js";
import { SplitPanes } from "../../../web/components/split/SplitPanes";
import { addSplitPane } from "../../../web/store/split-pane";
import { defineStory } from "../../registry";

/**
 * The split pane host inside an `.app-body` row with a stand-in main pane, so
 * the equal-width split is visible. Each pane is a real same-origin iframe of
 * the app in pane mode (`?split-pane=1#/w/<workspaceId>`).
 */
const SplitStage: Component = () => (
	<div class="ds-frame app-body">
		<div class="main-pane">
			<main class="app-main">
				<p class="picker-note">
					Split panes render to the right of the main pane, sharing the row evenly. Each pane is an
					iframe of the app in pane mode attached to its own session; closing it from its header
					posts to the host.
				</p>
			</main>
		</div>
		<SplitPanes />
	</div>
);

export default defineStory({
	id: "app-split-panes",
	title: "SplitPanes",
	component: { file: "apps/web/components/split/SplitPanes.tsx", export: "SplitPanes" },
	variants: [
		{
			name: "No panes",
			description: "No sessions are open in a split pane, so the host renders nothing.",
			render: () => <SplitStage />,
		},
		{
			name: "One pane",
			description:
				"One session is open in a split pane. The pane is a same-origin iframe of the app in pane mode; in the component showcase it loads the showcase page itself.",
			seed: () => {
				addSplitPane("dmn_a001");
			},
			render: () => <SplitStage />,
		},
	],
});
