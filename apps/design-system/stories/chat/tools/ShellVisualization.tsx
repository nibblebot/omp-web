import { ShellVisualization } from "../../../../web/components/chat/tools/ShellVisualization";
import {
	shellVizBuild,
	shellVizRetry,
	shellVizRunning,
	shellVizTruncated,
	type ShellVizFixture,
} from "../../../fixtures/shell-viz";
import { defineStory } from "../../../registry";

/** The rows as a bash card draws them in its command's place. */
const frame = (view: ShellVizFixture, open = false) => (
	<div class="ds-frame">
		<ShellVisualization view={view} open={open} />
	</div>
);

export default defineStory({
	id: "chat-tools-shell-visualization",
	title: "ShellVisualization",
	component: {
		file: "apps/web/components/chat/tools/ShellVisualization.tsx",
		export: "ShellVisualization",
	},
	variants: [
		{
			name: "Pseudo",
			description:
				"The SDK's Python-like rendering of a finished loop, as the TUI draws it: toned tokens, the loop's last variable values after the statement that set them, and a failed command marked in the error tone with its exit status.",
			render: () => frame(shellVizRetry),
		},
		{
			name: "Failure",
			description:
				"A build whose commands exit 1: each failed command carries a × mark before it and its exit status after.",
			render: () => frame(shellVizBuild),
		},
		{
			name: "Running",
			description:
				"A call still executing: the running statement carries the ▶ gutter and every other row is faint.",
			render: () => frame(shellVizRunning, true),
		},
		{
			name: "Truncated",
			description:
				"A huge script cut to the answer budget: past the card's row cap the last rows show behind the hidden-lines note, and a note counts the rows the session left out.",
			render: () => frame(shellVizTruncated),
		},
	],
});
