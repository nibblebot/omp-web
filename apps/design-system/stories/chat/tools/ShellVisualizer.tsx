import { ShellVisualizer } from "../../../../web/components/chat/tools/ShellVisualizer";
import { forgetShellVizUnavailable } from "../../../../web/store/shell-viz";
import { answerCalls } from "../../../session";
import {
	shellVizAnswers,
	shellVizCalls,
	shellVizDoneTool,
	shellVizFailedTool,
	shellVizNoTraceTool,
	shellVizRunningTool,
	shellVizStreamingTool,
	shellVizTruncatedTool,
	shellVizUnmarkedTool,
} from "../../../fixtures/shell-viz";
import { defineStory } from "../../../registry";
import type { ToolItem } from "../../../../web/state";

const frame = (item: ToolItem) => (
	<div class="ds-frame">
		<ShellVisualizer item={item} />
	</div>
);

const seed = () => {
	forgetShellVizUnavailable();
	answerCalls(shellVizCalls(shellVizAnswers));
};

export default defineStory({
	id: "chat-tools-shell-visualizer",
	title: "ShellVisualizer",
	component: {
		file: "apps/web/components/chat/tools/ShellVisualizer.tsx",
		export: "ShellVisualizer",
	},
	variants: [
		{
			name: "Pseudo",
			description:
				"The command's place in a bash card: the command as written until the card nears the viewport, then the session's Pseudo rendering of the call, asked for once. Nothing is fetched or mounted before.",
			seed,
			render: () => frame(shellVizDoneTool),
		},
		{
			name: "Failure",
			description: "A failed build: failed commands carry the × mark and their exit status.",
			seed,
			render: () => frame(shellVizFailedTool),
		},
		{
			name: "Truncated",
			description:
				"The session cut a huge script to fit the answer and says how many rows it left out.",
			seed,
			render: () => frame(shellVizTruncatedTool),
		},
		{
			name: "Running",
			description:
				"A call still running: the view refreshes while the call runs, with the executing statement marked.",
			seed,
			render: () => frame(shellVizRunningTool),
		},
		{
			name: "Command being written",
			description:
				"The model is still writing the call's command: the card is pending and the view draws the script so far as it will continue, refreshed as the command grows.",
			seed,
			render: () => frame(shellVizStreamingTool),
		},
		{
			name: "Unavailable",
			description:
				"A marked result the session can no longer answer for: the command as written stays, and the card stops asking for good.",
			seed,
			render: () => frame(shellVizNoTraceTool),
		},
		{
			name: "No shell trace marker",
			description:
				"A settled result without the session's `details.shellTrace` marker (a session from before SDK 18.17.0): the command as written, nothing to ask for.",
			seed,
			render: () => frame(shellVizUnmarkedTool),
		},
		{
			name: "Load failure",
			description:
				"The call could not be made: the command as written stays, with a note and a retry.",
			seed: () => {
				forgetShellVizUnavailable();
				answerCalls({
					getShellVisualization: () => {
						throw new Error("Connection lost");
					},
				});
			},
			render: () => frame(shellVizDoneTool),
		},
	],
});
