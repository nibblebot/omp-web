import type { Component } from "solid-js";
import { UrlPreviewPane } from "../../../web/components/app/UrlPreviewPane";
import { TerminalPanel } from "../../../web/components/terminal/TerminalPanel";
import { DockPane } from "../../../web/components/ui/DockPane";
import { openUrlPreviewPane } from "../../../web/store/split-pane";
import { setState } from "../../../web/state";
import { answerCalls } from "../../session";
import { linkedTerminalSnapshot, terminalCalls } from "../../fixtures/terminal";
import { defineStory } from "../../registry";

/**
 * The URL preview pane inside an `.app-body` row beside a stand-in main pane.
 * In the app it mounts after the dock, so a terminal link opens to the right of
 * the terminal pane.
 */
const PreviewStage: Component = () => (
	<div class="ds-frame app-body">
		<div class="main-pane">
			<main class="app-main">
				<p class="picker-note">
					The URL preview pane mounts at the right end of the row, after the dock, so a terminal
					link opens to the right of the terminal pane.
				</p>
			</main>
		</div>
		<UrlPreviewPane />
	</div>
);

const TerminalLinkStage: Component = () => (
	<div class="ds-frame ds-frame-dock-wide app-body">
		<div class="main-pane">
			<main class="app-main">
				<p class="picker-note">
					Ctrl/Cmd+click the URL printed in the terminal dock: its preview opens to the right of the
					terminal, not to its left.
				</p>
			</main>
		</div>
		<DockPane
			title="Terminal"
			width={480}
			minWidth={320}
			maxWidth={720}
			onWidth={() => {}}
			onClose={() => {}}
			flush
		>
			<TerminalPanel />
		</DockPane>
		<UrlPreviewPane />
	</div>
);

export default defineStory({
	id: "app-url-preview-pane",
	title: "UrlPreviewPane",
	component: {
		file: "apps/web/components/app/UrlPreviewPane.tsx",
		export: "UrlPreviewPane",
	},
	variants: [
		{
			name: "URL preview",
			description:
				"An http(s) terminal link opens in a sandboxed iframe pane with a toolbar showing its full address and buttons to open it in a new tab or dismiss it; the fixture dashboard stands in for a dev server page.",
			seed: () => {
				openUrlPreviewPane(
					`${location.origin}/ctl/sessions/story/download?path=fixtures%2Fembeds%2Fdashboard.html&inline=1`,
				);
			},
			render: () => <PreviewStage />,
		},
		{
			name: "Terminal link",
			description:
				"A terminal printing an http(s) URL: Ctrl/Cmd+click the URL to open the host's URL preview to its right, which then shows the fixture dashboard.",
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
