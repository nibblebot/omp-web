import { createMemo, For, Show, type Component } from "solid-js";
import { jumpToToolCard } from "../../../../chat/tool-jump";
import { capRows } from "../../../../chat/tool-rows";
import { state, type ToolItem } from "../../../../state";
import { tabsToSpaces } from "../../../../store/chat";
import type { JobNotifyItem, JobNotifyReport } from "../../../../store/slices/job-notify";
import { Card } from "../../../ui/Card";
import { ArrowUpIcon, ServerIcon, TerminalIcon } from "../../../ui/icons";
import { createRowToggle, toolRowCap } from "../../tools/ToolCardShell";

/**
 * One source of the notice: what it is (a background job or a daemon), its id,
 * how many lines matched which pattern, whether it still ran when it reported,
 * the command of the card that started a job (with a jump to that card while the
 * transcript draws it), then the lines under the tool output's row cap.
 */
const JobNotifySource: Component<{
	report: JobNotifyReport;
	origin?: ToolItem;
	canJump: boolean;
}> = (props) => {
	const daemon = () => props.report.type === "service";
	const noun = () => (daemon() ? "daemon" : "background job");
	const total = () => props.report.lines.length + props.report.omitted;
	// A job's command, from the card that started it when the transcript holds that card.
	const command = () => {
		const text = (props.origin?.args as { command?: unknown } | null | undefined)?.command;
		return typeof text === "string" && text.trim() !== "" ? text : undefined;
	};
	const rows = createRowToggle(() => state.toolsExpanded);
	const capped = createMemo(() => capRows(props.report.lines, toolRowCap(), "head"));
	const shown = () => (rows.expanded() ? props.report.lines : capped().shown);
	return (
		<section class="job-notify-source" aria-label={`Output of ${noun()} ${props.report.id}`}>
			<div class="job-notify-head">
				<span class="job-notify-kind">
					<Show when={daemon()} fallback={<TerminalIcon />}>
						<ServerIcon />
					</Show>
					{daemon() ? "Daemon" : "Background job"}
				</span>
				<span class="job-notify-id">{props.report.id}</span>
				<span class="job-notify-match">
					{total()} {total() === 1 ? "line" : "lines"} matching{" "}
					<code>/{props.report.pattern}/</code>
				</span>
				<span class="job-notify-state" data-running={props.report.running ? "" : undefined}>
					{props.report.running ? "still running" : "ended"}
				</span>
				<Show when={props.canJump && props.origin}>
					{(origin) => (
						<button
							type="button"
							class="job-notify-jump"
							title={`Jump to the card that started this ${noun()}`}
							aria-label={`Jump to the card that started ${props.report.id}`}
							onClick={() => void jumpToToolCard(origin().toolCallId)}
						>
							<ArrowUpIcon />
						</button>
					)}
				</Show>
			</div>
			<Show when={command()}>
				{(text) => (
					<div class="job-notify-command" title={text()}>
						$ {text().split("\n", 1)[0]}
					</div>
				)}
			</Show>
			<Show when={shown().length > 0}>
				<pre class="terminal job-notify-lines">{tabsToSpaces(shown().join("\n"))}</pre>
			</Show>
			<Show when={rows.noteLabel(capped().hidden)}>
				{(label) => (
					<button
						type="button"
						class="tool-collapsed-note"
						title="Ctrl+O expands every tool output"
						aria-expanded={rows.userExpanded()}
						onClick={rows.toggle}
					>
						{label()}
					</button>
				)}
			</Show>
			<Show when={props.report.omitted > 0}>
				<div class="job-notify-note">
					{props.report.omitted} more {props.report.omitted === 1 ? "line" : "lines"} matched and
					went unreported.
				</div>
			</Show>
			<Show when={props.report.stopped}>
				<div class="job-notify-note" data-tone="warning">
					It matched too often: notify is off for this {noun()}.
				</div>
			</Show>
		</section>
	);
};

/**
 * Job notify card: output lines a running background job or daemon was asked to
 * report (`notify` on `bash`, SDK 19.0.0), grouped by source like the TUI's
 * transcript block. Live as each notice arrives and after reload. `originOf`
 * finds the card that started a job, for its command and a jump to it; `drawn`
 * says whether the transcript draws that card now (the open Activities panel
 * takes a parked call's card away), and without it the jump is offered.
 */
export const JobNotifyCard: Component<{
	item: JobNotifyItem;
	originOf?: (jobId: string) => ToolItem | undefined;
	drawn?: (card: ToolItem) => boolean;
}> = (props) => (
	<Card class="job-notify-card">
		<For each={props.item.reports}>
			{(report) => {
				const origin = () => (report.type === "service" ? undefined : props.originOf?.(report.id));
				return (
					<JobNotifySource
						report={report}
						origin={origin()}
						canJump={origin() !== undefined && (props.drawn?.(origin()!) ?? true)}
					/>
				);
			}}
		</For>
	</Card>
);
