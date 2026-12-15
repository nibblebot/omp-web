import { JobNotifySource } from "../../../../../web/components/chat/transcript/cards/JobNotifySource";
import { mergeNoticeReports } from "../../../../../web/chat/wait-runs";
import type { JobNotifyItem } from "../../../../../web/store/slices/job-notify";
import {
	jobNotifyItem,
	jobNotifyMixedItem,
	notifyOriginOf,
} from "../../../../fixtures/custom-messages";
import { defineStory } from "../../../../registry";

/** Three bursts of lint warnings past a wait run's 200-line limit: the run keeps the latest 200. */
const lintBursts: JobNotifyItem[] = [0, 1, 2].map((burst) => ({
	kind: "jobNotify",
	id: 9720 + burst,
	reports: [
		{
			id: "bg_lint",
			type: "bash",
			pattern: "warning",
			lines: Array.from(
				{ length: 90 },
				(_, i) =>
					`apps/web/components/chat/file${burst * 90 + i + 1}.tsx:${10 + i}:3 warning  no-unused-vars`,
			),
			omitted: 0,
			running: burst < 2,
			stopped: false,
		},
	],
}));
const lintRun = mergeNoticeReports(lintBursts)[0]!;

export default defineStory({
	id: "chat-transcript-cards-job-notify-source",
	title: "JobNotifySource",
	component: {
		file: "apps/web/components/chat/transcript/cards/JobNotifySource.tsx",
		export: "JobNotifySource",
	},
	variants: [
		{
			name: "One notice's job",
			description:
				"The dev server's matching lines as a notice reported them: kind, id, how many lines matched which pattern, whether it still runs, and the command of the card that started it, with a jump to that card.",
			render: () => (
				<div class="card">
					<JobNotifySource report={jobNotifyItem.reports[0]!} originOf={notifyOriginOf} />
				</div>
			),
		},
		{
			name: "Daemon that matched too often",
			description:
				"A daemon is named by its name, with no command; lines the session counted but did not report are noted, and so is notify switching off for it.",
			render: () => (
				<div class="card">
					<JobNotifySource report={jobNotifyMixedItem.reports[1]!} />
				</div>
			),
		},
		{
			name: "A wait run's merged output",
			description:
				"Three notices that woke a wait run, merged (SDK 19.6.1): the run keeps the job's latest 200 lines and notes the earlier ones it dropped; under the row cap the latest lines show, the rest behind Show hidden lines.",
			render: () => (
				<div class="card">
					<JobNotifySource report={lintRun} dropped={lintRun.dropped} keep="tail" />
				</div>
			),
		},
	],
});
