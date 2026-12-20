/**
 * Folding consecutive `wait` calls into one card. An agent that waits again
 * and again (each call returns when one job settles) would stack a card per
 * call; a run is a maximal sequence of such calls with nothing visible in
 * between, and the transcript draws it as one merged card. The job output that
 * woke a wait (an `async-notify` notice, `jobNotify`) joins the run as the SDK
 * joins it to the wait's card (19.6.1), so a run of waits on jobs that report
 * output reads as one card with all their lines. Everything derives from item
 * fields, so a live stream and a history reload fold the same way. Pure, so the
 * folding stays testable without a DOM.
 */
import type { UsageItem } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/usage-row";
import type { WireJobWidgetView, WireWaitJob } from "#lib/wire/protocol";
import { isRecord } from "#lib/wire/type-guards";
import type { ChatItem, ToolItem } from "../state";
import type { JobNotifyItem, JobNotifyReport } from "../store/slices/job-notify";
import { formatDuration } from "../subagents/format";
import { formatThinkingForDisplay, hasDisplayableThinking } from "./thinking";
import { callElapsedMs } from "./tool-concise";
import { formatTurnUsage, usageRowText, type TurnMeta } from "./turn-usage";
import { waitCallOf, type WaitAgent } from "./wait-details";

/** The calls of one run, oldest first; the card renders at the first. */
export interface WaitRun {
	items: ToolItem[];
	/** The job output notices that landed while the run's latest call was open, oldest first: the card shows their lines and they draw nothing themselves. */
	notices: JobNotifyItem[];
	/** Indexes into `items` of the calls a notice landed after, ascending: such a call that was cut short was cut short by that output. */
	woken: number[];
}

/** The display settings that decide whether an assistant item draws anything. */
export interface WaitFoldOptions {
	/** `hideThinkingBlock`: thinking blocks are omitted. */
	hideThinking: boolean;
	/** `proseOnlyThinking`: fenced code in thinking is elided (may leave a block with nothing to show). */
	proseOnlyThinking: boolean;
	/** `display.usage.items` (none while `display.usage.enabled` is off): an assistant item whose usage row shows a selected fact draws it. */
	usageItems: ReadonlySet<UsageItem>;
	/** Per-assistant display metadata; an item with a cache-miss marker draws it, its turn time feeds the usage row. */
	turnMeta: ReadonlyMap<number, TurnMeta>;
}

/** Whether an assistant item draws anything: text, thinking that shows under `options`, a usage row, a cache-miss marker, a turn tally, or an interruption footer. */
export function assistantShowsContent(
	item: Extract<ChatItem, { kind: "assistant" }>,
	options: WaitFoldOptions,
): boolean {
	if (item.interrupted) return true;
	if (item.error !== undefined) return true;
	const meta = options.turnMeta.get(item.id);
	// Whether the row draws, not its text: any clock does.
	if (usageRowText(item, options.usageItems, meta?.turnMs, 0) !== undefined) return true;
	// The same gate the card renders with: a tally with no selected fact draws nothing.
	if (meta?.turnSummary && formatTurnUsage(meta.turnSummary, options.usageItems)) return true;
	if (meta?.cacheMissTokens) return true;
	for (const block of item.blocks) {
		if (block.kind === "text") {
			if (block.text.trim() !== "") return true;
			continue;
		}
		if (options.hideThinking) continue;
		const formatted = formatThinkingForDisplay(block.text, options.proseOnlyThinking);
		if (hasDisplayableThinking(block.text, formatted)) return true;
	}
	return false;
}

/** A call that can join a run: it is running or settled, and did not return a peer message (`details.waited`, its own card). */
function foldable(item: ToolItem): boolean {
	// A running call has no result yet, so no message: its live frames never change the fold.
	if (item.status === "running") return true;
	return item.status === "done" && !waitCallOf(item).message;
}

/** A waiting poll (the SDK's `isWaitingPollDetails`): every job the call lists still runs and it delivered no output. */
function waitingPoll(details: unknown): boolean {
	if (!isRecord(details) || !Array.isArray(details.jobs) || details.jobs.length === 0) return false;
	if (details.hasNewOutput === true) return false;
	if (Array.isArray(details.cancelled) && details.cancelled.length > 0) return false;
	return details.jobs.every((job) => isRecord(job) && job.status === "running");
}

/**
 * Whether job output landing after a run's latest call joins the run (the
 * SDK's `isOpenWaitDetails`): the call still runs, was cut short, timed out
 * with nothing to report, or is a waiting poll. Output after a wait that
 * settled on its own draws alone.
 */
function openForOutput(item: ToolItem): boolean {
	if (item.status === "running") return true;
	if (item.status !== "done") return false;
	const call = waitCallOf(item);
	return call.interrupted || call.expired || waitingPoll(item.details);
}

/**
 * Every wait item of the transcript, and every job output notice a run
 * absorbed, mapped to its run, in one pass. A run grows over consecutive waits
 * separated only by assistant items that draw nothing and by the job output
 * that lands while its latest call is open (`openForOutput`); a user item, any
 * other item (output after a wait that settled on its own included) or visible
 * assistant content ends it. A wait that consumed a message, failed or was
 * stopped is a run of its own and ends the one before it. Each item of a run
 * maps to the same `WaitRun`, so the caller renders the card at
 * `run.items[0]` and nothing for the rest.
 */
export function buildWaitRuns(
	items: readonly ChatItem[],
	options: WaitFoldOptions,
): Map<number, WaitRun> {
	const runs = new Map<number, WaitRun>();
	let open: WaitRun | undefined;
	for (const item of items) {
		if (item.kind === "tool" && item.name === "wait") {
			if (foldable(item)) {
				if (open) open.items.push(item);
				else open = { items: [item], notices: [], woken: [] };
				runs.set(item.id, open);
			} else {
				runs.set(item.id, { items: [item], notices: [], woken: [] });
				open = undefined;
			}
			continue;
		}
		if (item.kind === "jobNotify" && open) {
			const latest = open.items.length - 1;
			if (openForOutput(open.items[latest]!)) {
				open.notices.push(item);
				if (open.woken.at(-1) !== latest) open.woken.push(latest);
				runs.set(item.id, open);
				continue;
			}
		}
		// An assistant item that draws nothing leaves a run open; it is only read while one is.
		if (item.kind === "assistant" && (!open || !assistantShowsContent(item, options))) continue;
		open = undefined;
	}
	return runs;
}

/** One job of a run: its latest state, the widget it last showed, and when it settled. */
export interface RunJob {
	job: WireWaitJob;
	/** The widget the latest settled wait that listed the job kept. */
	widget?: WireJobWidgetView;
	/** Index (0 is the first wait of the run) of the wait that first listed the job as settled; absent while it runs. */
	settledAt?: number;
	/** Epoch ms that wait started (its `ToolItem.startedAt`); absent while the job runs or when the call has no start time. */
	waitStartedAt?: number;
	/** Epoch ms of the live frame the job's state comes from; its clock advances from it while it runs. */
	at?: number;
}

/** A run's merged card input. */
export interface WaitRunView {
	/** Every job any wait of the run listed, in display order. */
	jobs: RunJob[];
	/** Running agents with no job row, as the latest wait reported them. */
	agents: WaitAgent[];
	/** Waits in the run. */
	waits: number;
	/** Waits cut short by the job output the run shows. */
	outputWakes: number;
	/** Waits cut short by anything else: a message or a completion notice. */
	interruptions: number;
	/** Waits that timed out with nothing to report (`WaitCall.expired`). */
	expired: number;
	/** Waits that found nothing to wait for. */
	empties: number;
}

const STATUS_ORDER: Record<WireWaitJob["status"], number> = {
	running: 0,
	failed: 1,
	cancelled: 2,
	completed: 3,
};

/** Running first (longest-running first), then failed, cancelled, completed; the most recently settled first within a status. */
export function sortRunJobs(jobs: readonly RunJob[]): RunJob[] {
	return [...jobs].sort(
		(a, b) =>
			STATUS_ORDER[a.job.status] - STATUS_ORDER[b.job.status] ||
			(b.settledAt ?? 0) - (a.settledAt ?? 0) ||
			b.job.durationMs - a.job.durationMs,
	);
}

/**
 * Merge a run's calls. A job takes its latest state from the latest wait that
 * listed it, so one that settled in an early wait stays listed after later
 * waits stop mentioning it; a running last wait overrides from its live frame.
 * Agents are the latest wait's alone. `woken` is the run's `WaitRun.woken`: a
 * call among them that was cut short counts as woken by job output.
 */
export function mergeWaitRun(
	items: readonly ToolItem[],
	woken: readonly number[] = [],
): WaitRunView {
	const merged = new Map<string, RunJob>();
	let agents: WaitAgent[] = [];
	let outputWakes = 0;
	let interruptions = 0;
	let expired = 0;
	let empties = 0;
	let nextWoken = 0;
	items.forEach((item, index) => {
		const call = waitCallOf(item);
		while (nextWoken < woken.length && woken[nextWoken]! < index) nextWoken++;
		if (call.interrupted) {
			if (woken[nextWoken] === index) outputWakes++;
			else interruptions++;
		} else if (call.expired) expired++;
		else if (item.status !== "running" && call.jobs.length === 0 && call.agents.length === 0)
			empties++;
		agents = call.agents;
		for (const job of call.jobs) {
			const prev = merged.get(job.id);
			const widget = call.widgets.get(job.id) ?? prev?.widget;
			const settledAt = job.status === "running" ? undefined : (prev?.settledAt ?? index);
			const waitStartedAt =
				settledAt === undefined
					? undefined
					: prev?.settledAt !== undefined
						? prev.waitStartedAt
						: item.startedAt;
			merged.set(job.id, {
				job,
				...(widget ? { widget } : {}),
				...(settledAt !== undefined ? { settledAt } : {}),
				...(waitStartedAt !== undefined ? { waitStartedAt } : {}),
				...(call.live && job.status === "running" && call.at !== undefined ? { at: call.at } : {}),
			});
		}
	});
	return {
		jobs: sortRunJobs([...merged.values()]),
		agents,
		waits: items.length,
		outputWakes,
		interruptions,
		expired,
		empties,
	};
}

/** Output lines a run keeps per job or daemon (the SDK's `RUN_MAX_LINES`); older ones only count. */
export const RUN_MAX_LINES = 200;

/** One job's or daemon's output across a run's notices: the latest report's state with every notice's lines. */
export type RunReport = JobNotifyReport & {
	/** Earlier lines the notices reported that the run no longer keeps (past `RUN_MAX_LINES`). */
	dropped: number;
};

/**
 * The output a run's notices reported, one report per job or daemon in the
 * order each first reported (the SDK's `mergeReports`): its lines added up
 * oldest first, keeping the latest `RUN_MAX_LINES`, the lines the notices left
 * out summed, and `stopped` once any notice said so. Pattern and running state
 * are the latest notice's.
 */
export function mergeNoticeReports(notices: readonly JobNotifyItem[]): RunReport[] {
	const merged = new Map<string, RunReport>();
	for (const notice of notices) {
		for (const report of notice.reports) {
			const key = `${report.type}:${report.id}`;
			const known = merged.get(key);
			const lines = known ? [...known.lines, ...report.lines] : report.lines;
			const dropped = Math.max(0, lines.length - RUN_MAX_LINES);
			merged.set(key, {
				...report,
				lines: dropped > 0 ? lines.slice(dropped) : lines,
				omitted: (known?.omitted ?? 0) + report.omitted,
				stopped: known?.stopped === true || report.stopped,
				dropped: (known?.dropped ?? 0) + dropped,
			});
		}
	}
	return [...merged.values()];
}

/**
 * A run's total wait time: each settled call's run time plus the running
 * call's time so far (the SDK's wait run clock counts the earlier waits).
 * Undefined while a call's time is unknown: a settled call the transcript
 * never saw run, or a running call with no start time.
 */
export function runWaitMs(items: readonly ToolItem[], now: number): number | undefined {
	let total = 0;
	for (const item of items) {
		const ms =
			item.status === "running"
				? item.startedAt === undefined
					? undefined
					: Math.max(0, now - item.startedAt)
				: callElapsedMs(item);
		if (ms === undefined) return undefined;
		total += ms;
	}
	return total;
}

/** Run time to show for a job: a running job of a live frame keeps counting from the frame's arrival. */
export function jobElapsedMs(entry: Pick<RunJob, "job" | "at">, now: number): number {
	return entry.job.status === "running" && entry.at !== undefined
		? entry.job.durationMs + Math.max(0, now - entry.at)
		: entry.job.durationMs;
}

/**
 * Gap under which a settled job's timing says nothing: the wait's start is its
 * turn's `completedAt` and the settle time the job's end, both on the session's
 * clock but taken at different points of the call's dispatch.
 */
const SETTLED_TIMING_SLACK_MS = 1000;

/** When a settled job finished relative to the wait that first listed it settled. */
export type SettledTiming = { during: true } | { during: false; beforeMs: number };

/**
 * Whether a settled job finished while its wait ran or had already finished
 * before the call (and how long before). Undefined for a running job, when the
 * job has no `settledAtMs` (before SDK 18.18.6) or the wait no start time, and
 * when the gap is within clock skew.
 */
export function settledTiming(
	entry: Pick<RunJob, "job" | "waitStartedAt">,
): SettledTiming | undefined {
	const settled = entry.job.settledAtMs;
	const started = entry.waitStartedAt;
	if (entry.job.status === "running" || settled === undefined || started === undefined)
		return undefined;
	const gap = started - settled;
	if (Math.abs(gap) < SETTLED_TIMING_SLACK_MS) return undefined;
	return gap > 0 ? { during: false, beforeMs: gap } : { during: true };
}

/** A settled job's timing as row text: `finished during this wait` or `finished 2m05s before this wait`. */
export function settledTimingText(timing: SettledTiming): string {
	return timing.during
		? "finished during this wait"
		: `finished ${formatDuration(timing.beforeMs)} before this wait`;
}

/** The header summary the SDK shows: `waiting on 2 of 3 jobs`, `3 jobs settled`, or the agents when no job. */
export function waitSummary(view: Pick<WaitRunView, "jobs" | "agents">): string {
	const { jobs, agents } = view;
	const noun = jobs.length === 1 ? "job" : "jobs";
	if (jobs.length === 0) {
		return `${agents.length} running agent${agents.length === 1 ? "" : "s"}, no jobs`;
	}
	const running = jobs.filter((entry) => entry.job.status === "running").length;
	if (running === 0) return `${jobs.length} ${noun} settled`;
	return running === jobs.length
		? `waiting on ${jobs.length} ${noun}`
		: `waiting on ${running} of ${jobs.length} ${noun}`;
}

/** The muted footer line of a run's marks: interruptions (by job output, then by a message), waits that timed out and waits that found nothing; undefined without any. */
export function waitMarksText(
	view: Pick<WaitRunView, "outputWakes" | "interruptions" | "expired" | "empties">,
): string | undefined {
	const parts: string[] = [];
	if (view.outputWakes > 0)
		parts.push(
			view.outputWakes === 1
				? "interrupted by job output"
				: `interrupted by job output ${view.outputWakes} times`,
		);
	if (view.interruptions > 0)
		parts.push(
			view.interruptions === 1
				? "interrupted by a message"
				: `interrupted by a message ${view.interruptions} times`,
		);
	if (view.expired > 0)
		parts.push(view.expired === 1 ? "timed out" : `timed out ${view.expired} times`);
	if (view.empties > 0)
		parts.push(
			view.empties === 1 ? "nothing to wait for" : `nothing to wait for ${view.empties} times`,
		);
	return parts.length > 0 ? parts.join(" \u00b7 ") : undefined;
}
