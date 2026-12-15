import { For, type Component } from "solid-js";
import type { ToolItem } from "../../../../state";
import type { JobNotifyItem } from "../../../../store/slices/job-notify";
import { JobNotifySource } from "../../../jobs/JobNotifySource";
import { Card } from "../../../ui/Card";

/**
 * Job notify card: output lines a running background job or daemon was asked to
 * report (`notify` on `bash`, SDK 19.0.0), grouped by source like the TUI's
 * transcript block. Live as each notice arrives and after reload. The output
 * that woke an open wait draws in that wait run's card instead (SDK 19.6.1,
 * `chat/wait-runs.ts`). `originOf` finds the card that started a job, for its
 * command and a jump to it; `drawn` says whether the transcript draws that card
 * now (the open Activities panel takes a parked call's card away), and without
 * it the jump is offered.
 */
export const JobNotifyCard: Component<{
	item: JobNotifyItem;
	originOf?: (jobId: string) => ToolItem | undefined;
	drawn?: (card: ToolItem) => boolean;
}> = (props) => (
	<Card class="job-notify-card">
		<For each={props.item.reports}>
			{(report) => (
				<JobNotifySource report={report} originOf={props.originOf} drawn={props.drawn} />
			)}
		</For>
	</Card>
);
