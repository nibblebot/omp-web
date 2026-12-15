import { createMemo, Show, type Component } from "solid-js";
import { jumpToToolCard } from "../../../../chat/tool-jump";
import { capRows } from "../../../../chat/tool-rows";
import { state, type ToolItem } from "../../../../state";
import { tabsToSpaces } from "../../../../store/chat";
import type { JobNotifyReport } from "../../../../store/slices/job-notify";
import { ArrowUpIcon, ServerIcon, TerminalIcon } from "../../../ui/icons";
import { createRowToggle, toolRowCap } from "../../tools/ToolCardShell";

/**
 * One source of job notify output (`notify` on `bash`, SDK 19.0.0): what it is
 * (a background job or a daemon), its id, how many lines matched which pattern,
 * whether it still ran when it reported, the command of the card that started a
 * job (with a jump to that card while the transcript draws it), then the lines
 * under the tool output's row cap. A notice's card (`JobNotifyCard`) shows the
 * lines of one notice from their start; a wait run's card (`WaitToolCard`)
 * shows the lines of every notice that woke its waits from their end, and the
 * earlier lines it no longer keeps (`dropped`). `originOf` finds the card that
 * started a job; `drawn` says whether the transcript draws that card now (the
 * open Activities panel takes a parked call's card away), and without it the
 * jump is offered.
 */
export const JobNotifySource: Component<{
	report: JobNotifyReport;
	/** Earlier reported lines the card no longer keeps (a wait run's `RUN_MAX_LINES`). */
	dropped?: number;
	/** Which lines show under the row cap: the first (a notice) or the latest (a wait run). */
	keep?: "head" | "tail";
	originOf?: (jobId: string) => ToolItem | undefined;
	drawn?: (card: ToolItem) => boolean;
}> = (props) => {
	const daemon = () => props.report.type === "service";
	const noun = () => (daemon() ? "daemon" : "background job");
	const dropped = () => props.dropped ?? 0;
	const total = () => props.report.lines.length + props.report.omitted + dropped();
	const origin = () => (daemon() ? undefined : props.originOf?.(props.report.id));
	const canJump = () => {
		const card = origin();
		return card !== undefined && (props.drawn?.(card) ?? true);
	};
	// A job's command, from the card that started it when the transcript holds that card.
	const command = () => {
		const text = (origin()?.args as { command?: unknown } | null | undefined)?.command;
		return typeof text === "string" && text.trim() !== "" ? text : undefined;
	};
	const rows = createRowToggle(() => state.toolsExpanded);
	const capped = createMemo(() => capRows(props.report.lines, toolRowCap(), props.keep ?? "head"));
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
				<Show when={canJump() && origin()}>
					{(card) => (
						<button
							type="button"
							class="job-notify-jump"
							title={`Jump to the card that started this ${noun()}`}
							aria-label={`Jump to the card that started ${props.report.id}`}
							onClick={() => void jumpToToolCard(card().toolCallId)}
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
			<Show when={dropped() > 0}>
				<div class="job-notify-note">
					{dropped()} earlier {dropped() === 1 ? "line" : "lines"} no longer kept.
				</div>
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
