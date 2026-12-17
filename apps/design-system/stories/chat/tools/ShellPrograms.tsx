import { ShellPrograms } from "../../../../web/components/chat/tools/ShellPrograms";
import {
	shellVizBuild,
	shellVizPrograms,
	shellVizProgramsOmitted,
} from "../../../fixtures/shell-viz";
import { defineStory } from "../../../registry";

export default defineStory({
	id: "chat-tools-shell-programs",
	title: "ShellPrograms",
	component: {
		file: "apps/web/components/chat/tools/ShellPrograms.tsx",
		export: "ShellPrograms",
	},
	variants: [
		{
			name: "Folded",
			description:
				"A finished build as a bash card and a job's detail show it: closed, the summary names the programs the run started in the order they first ran (bun · tail · test) with their count. The rows mount on the first open.",
			render: () => (
				<div class="ds-frame">
					<ShellPrograms view={shellVizBuild} />
				</div>
			),
		},
		{
			name: "Open",
			description:
				"The Work Tape's breakdown while a call runs (it starts open): each program with its command, how often it ran, its total time and where it started, and how it went. Covers a failed program (exit status), a loop body that ran three times, a command word that expands at run time (no name), a program that is not installed, and the one still running.",
			render: () => (
				<div class="ds-frame">
					<ShellPrograms view={shellVizPrograms} open />
				</div>
			),
		},
		{
			name: "Cut to the answer's budget",
			description:
				"A call that started more programs than the answer lists: the first rows and a note counting the rest.",
			render: () => (
				<div class="ds-frame">
					<ShellPrograms view={shellVizProgramsOmitted} open />
				</div>
			),
		},
	],
});
