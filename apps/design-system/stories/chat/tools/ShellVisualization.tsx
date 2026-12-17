import { ShellVisualization } from "../../../../web/components/chat/tools/ShellVisualization";
import {
	shellVizBuild,
	shellVizPrograms,
	shellVizProgramsOmitted,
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
			name: "Programs",
			description:
				"The Work Tape's breakdown under the rows, folded: the summary names the programs the run started in the order they first ran (rg · sed · bun · python3), and a count. A call that is running (or Ctrl+O) starts it open: each row shows its command, how often it ran, its time and where it started, and how it went: exit status, a loop body's failed runs, a command word that expands at run time (no name), a program that is not installed, and the one still running.",
			render: () => frame(shellVizPrograms, true),
		},
		{
			name: "Programs cut",
			description:
				"A call that started more programs than the answer lists: the rows keep the first ones and a note counts the rest.",
			render: () => frame(shellVizProgramsOmitted, true),
		},
		{
			name: "Truncated",
			description:
				"A huge script cut to the answer budget: past the card's row cap the last rows show behind the hidden-lines note, and a note counts the rows the session left out.",
			render: () => frame(shellVizTruncated),
		},
	],
});
