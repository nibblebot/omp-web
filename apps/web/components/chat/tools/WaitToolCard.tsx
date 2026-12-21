import { createEffect, createMemo, createSignal, For, Index, Show, type Component } from "solid-js";
import type { WireWaitJob } from "#lib/wire/protocol";
import { jumpToToolCard } from "../../../chat/tool-jump";
import { waitCounts, type WaitAgent } from "../../../chat/wait-details";
import {
	mergeNoticeReports,
	mergeWaitRun,
	runWaitMs,
	waitMarksText,
	waitSummary,
} from "../../../chat/wait-runs";
import { createVisibleInterval } from "../../../page-visibility";
import type { ToolItem } from "../../../state";
import { openActivities } from "../../../store/activities";
import type { JobNotifyItem } from "../../../store/slices/job-notify";
import { formatDuration } from "../../../subagents/format";
import { JobNotifySource } from "../transcript/cards/JobNotifySource";
import { CollapsibleOutput, ToolCallIdContext, ToolCardShell } from "./ToolCardShell";
import { WaitJobRow } from "./WaitJobRow";

/** Job rows a card shows before it counts the rest; rows the reader opened stay visible regardless. */
const ROWS_SHOWN = 8;

/** Progress bar segments, in the order they fill from the left. */
const BAR_ORDER: readonly WireWaitJob["status"][] = ["completed", "failed", "cancelled", "running"];

const BAR_WIDTH = 100;

const WaitAgentRow: Component<{ agent: WaitAgent }> = (props) => (
	<li class="wait-agent">
		<span class="wait-agent-badge" data-live={props.agent.live ? "" : undefined}>
			{props.agent.live ? "agent" : "agent \u00b7 no turn"}
		</span>
		<span class="wait-agent-id">{props.agent.id}</span>
		<Show when={props.agent.activity}>
			<span class="wait-agent-activity">{props.agent.activity}</span>
		</Show>
		<Show when={props.agent.parentId}>
			<span class="wait-agent-parent">{`\u2190 ${props.agent.parentId}`}</span>
		</Show>
		<span class="wait-job-clock">{formatDuration(props.agent.ageMs)}</span>
	</li>
);

/** The jobs' outcome as one slim bar: done, failed, cancelled and running in proportion to the job count. */
const WaitProgressBar: Component<{ counts: Record<WireWaitJob["status"], number> }> = (props) => {
	const total = () => BAR_ORDER.reduce((sum, status) => sum + props.counts[status], 0);
	const segments = () => {
		let x = 0;
		return BAR_ORDER.flatMap((status) => {
			const count = props.counts[status];
			if (count === 0) return [];
			const width = (count / total()) * BAR_WIDTH;
			const segment = { status, x, width };
			x += width;
			return [segment];
		});
	};
	return (
		<svg
			class="wait-bar"
			viewBox={`0 0 ${BAR_WIDTH} 4`}
			preserveAspectRatio="none"
			role="img"
			aria-label={`${props.counts.completed} done, ${props.counts.failed} failed, ${props.counts.cancelled} cancelled, ${props.counts.running} running of ${total()} jobs`}
		>
			<rect class="wait-bar-track" width={BAR_WIDTH} height="4" />
			<For each={segments()}>
				{(segment) => (
					<rect
						class="wait-bar-segment"
						data-status={segment.status}
						x={segment.x}
						width={segment.width}
						height="4"
					/>
				)}
			</For>
		</svg>
	);
};

/**
 * Clock of a running call's rows: ticks each second while a job of the live
 * frame runs, so a row's clock advances between frames.
 */
function createRowClock(ticking: () => boolean): () => number {
	const [now, setNow] = createSignal(Date.now());
	createEffect(() => {
		if (!ticking()) return;
		setNow(Date.now());
		createVisibleInterval(() => setNow(Date.now()), 1000);
	});
	return now;
}

/**
 * wait tool: every job the agent waited on across consecutive wait calls, one
 * compact row each (status, kind, title, glance, ring, clock), under a header
 * with the summary, a segmented progress bar and the counts. A row opens in
 * place to its widget, output tail and actions. The calls of a run are folded
 * by `chat/wait-runs.ts`; the card renders at the first and stays mounted as
 * the run grows. The job output that woke its waits (`notices`, SDK 19.6.1)
 * leads the body, one box per job or daemon with its latest lines, and a card
 * standing for more than one wait or holding output counts the run's total
 * wait time. A wait that returned a peer message (`details.waited`, only in
 * transcripts before SDK 18.18.9; since then the message is its own
 * `AgentMessageCard` and the wait just reads interrupted), or found nothing to
 * wait for, shows its result text. A lone wait that timed out with nothing to
 * report (SDK 19.7.0 `details.expired`) has no body and a struck-through icon;
 * inside a run it reads `timed out` in the marks. `originOf` lets a row or an
 * output box find the card that started its job.
 */
export const WaitToolCard: Component<{
	calls: readonly ToolItem[];
	/** The job output notices the run absorbed (`WaitRun.notices`). */
	notices?: readonly JobNotifyItem[];
	/** The calls that output landed after (`WaitRun.woken`): the ones it cut short read so in the marks. */
	woken?: readonly number[];
	originOf?: (jobId: string) => ToolItem | undefined;
	/** Whether the transcript draws an origin card (an extension presenter or the Activities panel may take it away); a jump is offered only to a drawn card. */
	drawn?: (card: ToolItem) => boolean;
}> = (props) => {
	const view = createMemo(() => mergeWaitRun(props.calls, props.woken));
	const reports = createMemo(() => mergeNoticeReports(props.notices ?? []));
	const counts = createMemo(() => waitCounts(view().jobs.map((entry) => entry.job)));
	const last = () => props.calls[props.calls.length - 1];
	// The card stands for a run: more than one wait, or the output that woke one.
	const isRun = () => view().waits > 1 || reports().length > 0;
	const now = createRowClock(
		() =>
			view().jobs.some((entry) => entry.job.status === "running" && entry.at !== undefined) ||
			(isRun() && last()?.status === "running"),
	);
	const totalMs = createMemo(() => (isRun() ? runWaitMs(props.calls, now()) : undefined));
	const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
	const toggle = (id: string) =>
		setExpanded((open) => {
			const next = new Set(open);
			if (!next.delete(id)) next.add(id);
			return next;
		});
	const shown = createMemo(() =>
		view()
			.jobs.filter((entry, index) => index < ROWS_SHOWN || expanded().has(entry.job.id))
			.map((entry) => entry.job.id),
	);
	const hidden = () => view().jobs.length - shown().length;
	const entryOf = (id: string) => view().jobs.find((entry) => entry.job.id === id);
	const origins = createMemo(() => {
		const found = new Map<string, string>();
		for (const id of shown()) {
			const card = props.originOf?.(id);
			if (card && (props.drawn?.(card) ?? true)) found.set(id, card.toolCallId);
		}
		return found;
	});
	const hasRows = () => view().jobs.length > 0 || view().agents.length > 0;
	// The call a card stands for alone: no run, no output. Its result text is the body.
	const lone = () =>
		props.calls.length === 1 && reports().length === 0 ? props.calls[0] : undefined;
	// A lone wait that timed out with nothing to list: no body, and the head icon is struck through (the SDK card does the same).
	const expiredOnly = () => lone() !== undefined && view().expired > 0 && !hasRows();
	const marks = () => waitMarksText(view());
	return (
		<ToolCallIdContext.Provider value={props.calls[0]?.toolCallId}>
			<ToolCardShell
				name="wait"
				item={props.calls[0]}
				arg={hasRows() ? waitSummary(view()) : undefined}
				status={last()?.status}
				elapsedMs={totalMs()}
				class={expiredOnly() ? "wait-tool wait-expired" : "wait-tool"}
				meta={
					<>
						<Show when={view().jobs.length > 0}>
							<WaitProgressBar counts={counts()} />
						</Show>
						<Show when={view().jobs.length > 0 || view().waits > 1 || totalMs() !== undefined}>
							<span class="wait-counts">
								<Show when={counts().running > 0}>
									<span
										class="wait-count"
										data-status="running"
									>{`${counts().running} running`}</span>
								</Show>
								<Show when={counts().completed > 0}>
									<span
										class="wait-count"
										data-status="completed"
									>{`${counts().completed} done`}</span>
								</Show>
								<Show when={counts().failed > 0}>
									<span class="wait-count" data-status="failed">{`${counts().failed} failed`}</span>
								</Show>
								<Show when={counts().cancelled > 0}>
									<span
										class="wait-count"
										data-status="cancelled"
									>{`${counts().cancelled} cancelled`}</span>
								</Show>
								<Show when={view().waits > 1}>
									<span class="wait-count" data-status="waits">{`${view().waits} waits`}</span>
								</Show>
								<Show when={totalMs() !== undefined}>
									<span
										class="wait-count"
										data-status="waits"
										title="Total wait time of the run"
									>{`waited ${formatDuration(totalMs()!)}`}</span>
								</Show>
							</span>
						</Show>
					</>
				}
			>
				<Show when={reports().length > 0}>
					<div class="wait-notify">
						<Index each={reports()}>
							{(report) => (
								<JobNotifySource
									report={report()}
									dropped={report().dropped}
									keep="tail"
									originOf={props.originOf}
									drawn={props.drawn}
								/>
							)}
						</Index>
					</div>
				</Show>
				<Show
					when={hasRows()}
					fallback={
						<Show when={!expiredOnly()}>
							<Show
								when={lone()}
								fallback={
									<Show when={marks()}>{(text) => <div class="wait-marks">{text()}</div>}</Show>
								}
							>
								{(call) => <CollapsibleOutput item={call()} output={call().output} />}
							</Show>
						</Show>
					}
				>
					<Show when={view().jobs.length > 0}>
						<ul class="wait-jobs">
							<For each={shown()}>
								{(id) => (
									<Show when={entryOf(id)}>
										{(entry) => (
											<WaitJobRow
												entry={entry()}
												now={now()}
												expanded={expanded().has(id)}
												onToggle={() => toggle(id)}
												onJump={
													origins().has(id)
														? () => {
																const callId = origins().get(id);
																if (callId !== undefined) jumpToToolCard(callId);
															}
														: undefined
												}
											/>
										)}
									</Show>
								)}
							</For>
						</ul>
						<Show when={hidden() > 0}>
							<button
								type="button"
								class="wait-more"
								onClick={() => openActivities({ section: "jobs" })}
							>
								{`+${hidden()} more ${hidden() === 1 ? "job" : "jobs"}, open Activities`}
							</button>
						</Show>
					</Show>
					<Show when={view().agents.length > 0}>
						<ul class="wait-agents">
							<For each={view().agents}>{(agent) => <WaitAgentRow agent={agent} />}</For>
						</ul>
					</Show>
					<Show when={marks()}>{(text) => <div class="wait-marks">{text()}</div>}</Show>
				</Show>
			</ToolCardShell>
		</ToolCallIdContext.Provider>
	);
};
