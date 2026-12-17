import type { Component } from "solid-js";
import { SplitPanes } from "../../../web/components/app/SplitPanes";
import { TerminalPanel } from "../../../web/components/terminal/TerminalPanel";
import { addSplitPane, openUrlPreviewPane } from "../../../web/store/split-pane";
import { setState } from "../../../web/state";
import { answerCalls } from "../../session";
import { linkedTerminalSnapshot, terminalCalls } from "../../fixtures/terminal";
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

const TerminalLinkStage: Component = () => (
	<div class="ds-frame app-body">
		<div class="main-pane">
			<TerminalPanel />
		</div>
		<SplitPanes />
	</div>
);

export default defineStory({
	id: "app-split-panes",
	title: "SplitPanes",
	component: { file: "apps/web/components/app/SplitPanes.tsx", export: "SplitPanes" },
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
		{
			name: "URL preview",
			description:
				"An http(s) terminal link opens in a sandboxed iframe pane with a toolbar showing its full address and buttons to open it in a new tab or dismiss it; the fixture dashboard stands in for a dev server page.",
			seed: () => {
				openUrlPreviewPane(
					`${location.origin}/ctl/sessions/story/download?path=fixtures%2Fembeds%2Fdashboard.html&inline=1`,
				);
			},
			render: () => <SplitStage />,
		},
		{
			name: "Terminal link",
			description:
				"A terminal printing an http(s) URL: Ctrl/Cmd+click the URL to open the host's URL preview beside it, which then shows the fixture dashboard.",
			seed: () => {
				const previewUrl = `${location.origin}/ctl/sessions/story/download?path=fixtures%2Fembeds%2Fdashboard.html&inline=1`;
				answerCalls(
					terminalCalls((args) =>
						linkedTerminalSnapshot(
							typeof args[0] === "number" ? args[0] : 80,
							typeof args[1] === "number" ? args[1] : 24,
							previewUrl,
						),
					),
				);
				setState({
					connected: true,
					currentWorkspaceId: "ws_terminal",
					sessionScope: {
						workspaceId: "ws_terminal",
						sessionId: "sess_terminal",
						generation: "1",
					},
				});
			},
			render: () => <TerminalLinkStage />,
		},
	],
});
