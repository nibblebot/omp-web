import { JobNotifyCard } from "../../../../../web/components/chat/transcript/cards/JobNotifyCard";
import { ToolCard } from "../../../../../web/components/chat/tools/ToolCard";
import {
	bashNotifyTool,
	jobNotifyItem,
	jobNotifyLongItem,
	jobNotifyMixedItem,
	notifyOriginOf,
} from "../../../../fixtures/custom-messages";
import { defineStory } from "../../../../registry";

export default defineStory({
	id: "chat-transcript-cards-job-notify-card",
	title: "JobNotifyCard",
	component: {
		file: "apps/web/components/chat/transcript/cards/JobNotifyCard.tsx",
		export: "JobNotifyCard",
	},
	variants: [
		{
			name: "Background job, still running",
			description:
				'A `bash` call started the dev server with `notify: "error|ready in"`; the session reported the two lines that matched. The card names the job, the pattern and whether the job still ran, with the command of the card that started it. The arrow jumps to that card.',
			render: () => (
				<div class="chat-transcript-content">
					<ToolCard item={bashNotifyTool} />
					<JobNotifyCard item={jobNotifyItem} originOf={notifyOriginOf} />
				</div>
			),
		},
		{
			name: "Job and daemon in one notice",
			description:
				"Matches from two sources that queued between two injections: a test job that has since ended, and a daemon that matched too often (its further matches were counted, not reported, and notify is off for it). A daemon is named by its name, with no command.",
			render: () => <JobNotifyCard item={jobNotifyMixedItem} originOf={notifyOriginOf} />,
		},
		{
			name: "Past the row cap",
			description:
				"Matching lines follow the tool output's row cap (the Appearance sheet's Rows choice): the rest wait behind Show hidden lines, and Ctrl+O shows every line.",
			render: () => <JobNotifyCard item={jobNotifyLongItem} originOf={notifyOriginOf} />,
		},
		{
			name: "Starting card not in the transcript",
			description:
				"The card that started the job is gone (compacted away, or another session started it): the job is named by its id alone, with no command and no jump.",
			render: () => <JobNotifyCard item={jobNotifyItem} />,
		},
	],
});
