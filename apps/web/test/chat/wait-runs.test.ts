/**
 * Folding consecutive wait calls, and the job output that woke them, into one
 * card (`buildWaitRuns`) and merging a run's calls and output (`mergeWaitRun`,
 * `mergeNoticeReports`, `runWaitMs`), plus the per-call parsing they build on
 * (`waitCallOf`, `jobTitle`, widgets).
 */
import { describe, expect, test } from "bun:test";
import type { WireWaitJob } from "#lib/wire/protocol";
import type { ChatItem, ToolItem } from "../../state";
import type { JobNotifyItem, JobNotifyReport } from "../../store/slices/job-notify";
import { noteCallElapsed } from "../../chat/tool-concise";
import { jobLabel, jobTitle, waitCallOf, waitCounts } from "../../chat/wait-details";
import {
	assistantShowsContent,
	buildWaitRuns,
	jobElapsedMs,
	mergeNoticeReports,
	mergeWaitRun,
	RUN_MAX_LINES,
	runWaitMs,
	settledTiming,
	settledTimingText,
	waitMarksText,
	waitSummary,
	type WaitFoldOptions,
} from "../../chat/wait-runs";

const SHOWN: WaitFoldOptions = {
	hideThinking: false,
	proseOnlyThinking: true,
	// The SDK default: turn facts, which draw the tally under the turn-ending reply.
	usageItems: new Set(["turn.time", "turn.tokens", "turn.cost"]),
	turnMeta: new Map(),
};

const USAGE = {
	input: 10,
	output: 5,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 15,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

let nextId = 1;

function tool(name: string, over: Partial<ToolItem> = {}): ToolItem {
	const id = nextId++;
	return {
		kind: "tool",
		id,
		toolCallId: `c${id}`,
		name,
		args: {},
		status: "done",
		output: "",
		...over,
	};
}

const job = (
	id: string,
	status: WireWaitJob["status"],
	over: Partial<WireWaitJob> = {},
): WireWaitJob => ({
	id,
	type: "bash",
	status,
	label: `run ${id}`,
	durationMs: 1_000,
	...over,
});

/** A settled wait over `jobs`, as the SDK's details carry them. */
const wait = (jobs: unknown[], details: Record<string, unknown> = {}): ToolItem =>
	tool("wait", { details: { op: "wait", jobs, ...details } });

const user = (): ChatItem => ({ kind: "user", id: nextId++, text: "go" });
const assistant = (blocks: { kind: "text" | "thinking"; text: string }[] = []): ChatItem => ({
	kind: "assistant",
	id: nextId++,
	blocks,
});

const report = (
	id: string,
	lines: string[],
	over: Partial<JobNotifyReport> = {},
): JobNotifyReport => ({
	id,
	type: "bash",
	pattern: "error",
	lines,
	omitted: 0,
	running: true,
	stopped: false,
	...over,
});

/** A job output notice (`async-notify`) with `reports`. */
const notify = (...reports: JobNotifyReport[]): JobNotifyItem => ({
	kind: "jobNotify",
	id: nextId++,
	reports: reports.length > 0 ? reports : [report("bg_1", ["error: boom"])],
});

/** The ids of the notices the run of `item` absorbed, or undefined when no run holds it. */
function noticesOf(items: readonly ChatItem[], item: ChatItem): number[] | undefined {
	return buildWaitRuns(items, SHOWN)
		.get(item.id)
		?.notices.map((notice) => notice.id);
}

/** Groups of tool ids the fold produced, in transcript order. */
function groups(items: readonly ChatItem[], options = SHOWN): number[][] {
	const runs = buildWaitRuns(items, options);
	const seen = new Set<unknown>();
	const out: number[][] = [];
	for (const item of items) {
		const run = runs.get(item.id);
		if (!run || seen.has(run)) continue;
		seen.add(run);
		out.push(run.items.map((call) => call.id));
	}
	return out;
}

describe("run boundaries", () => {
	test("consecutive waits fold into one run keyed by every member", () => {
		const [a, b, c] = [wait([]), wait([]), wait([])];
		const runs = buildWaitRuns([a, b, c], SHOWN);
		expect(runs.get(a.id)).toBe(runs.get(b.id)!);
		expect(runs.get(b.id)).toBe(runs.get(c.id)!);
		expect(runs.get(a.id)?.items.map((call) => call.id)).toEqual([a.id, b.id, c.id]);
	});

	test("an assistant item that draws nothing does not end a run", () => {
		const [a, b, c] = [wait([]), wait([]), wait([])];
		const items = [
			a,
			assistant(),
			b,
			assistant([{ kind: "text", text: "  \n" }]),
			// Thinking that formats to nothing (a bare placeholder) draws nothing either.
			assistant([{ kind: "thinking", text: "..." }]),
			c,
		];
		expect(groups(items)).toEqual([[a.id, b.id, c.id]]);
	});

	test("visible assistant text ends the run", () => {
		const [a, b] = [wait([]), wait([])];
		expect(groups([a, assistant([{ kind: "text", text: "Still waiting." }]), b])).toEqual([
			[a.id],
			[b.id],
		]);
	});

	test("thinking ends the run unless thinking is hidden", () => {
		const [a, b] = [wait([]), wait([])];
		const items = [a, assistant([{ kind: "thinking", text: "Let me check the build." }]), b];
		expect(groups(items)).toEqual([[a.id], [b.id]]);
		expect(groups(items, { ...SHOWN, hideThinking: true })).toEqual([[a.id, b.id]]);
	});

	test("an interrupted assistant item draws a footer, so it ends the run", () => {
		const [a, b] = [wait([]), wait([])];
		const stopped: ChatItem = { kind: "assistant", id: nextId++, blocks: [], interrupted: true };
		expect(groups([a, stopped, b])).toEqual([[a.id], [b.id]]);
	});

	test("a user item ends the run", () => {
		const [a, b] = [wait([]), wait([])];
		expect(groups([a, user(), b])).toEqual([[a.id], [b.id]]);
	});

	test("any other tool item ends the run, even one that starts a job", () => {
		const [a, b] = [wait([]), wait([])];
		const bash = tool("bash", {
			details: { async: { state: "running", jobId: "bg_1", type: "bash" } },
		});
		expect(groups([a, assistant(), bash, b])).toEqual([[a.id], [b.id]]);
	});

	test("a notice or compaction ends the run", () => {
		const [a, b, c] = [wait([]), wait([]), wait([])];
		const notice: ChatItem = { kind: "notice", id: nextId++, level: "info", message: "x" };
		const compaction: ChatItem = {
			kind: "compaction",
			id: nextId++,
			action: "compact",
			skipped: false,
			aborted: false,
			willRetry: false,
		};
		expect(groups([a, notice, b, compaction, c])).toEqual([[a.id], [b.id], [c.id]]);
	});

	test("a wait that returned a peer message is its own card and ends the run around it", () => {
		const [a, message, c, d] = [
			wait([job("x", "running")]),
			wait([], { waited: { from: "Peer", ts: 1, body: "hi" } }),
			wait([job("x", "running")]),
			wait([job("x", "completed")]),
		];
		expect(groups([a, assistant(), message, assistant(), c, d])).toEqual([
			[a.id],
			[message.id],
			[c.id, d.id],
		]);
	});

	test("a failed or stopped wait stays its own card", () => {
		const [a, failed, c] = [wait([]), tool("wait", { status: "error", output: "boom" }), wait([])];
		const stopped = tool("wait", { status: "interrupted" });
		expect(groups([a, failed, c, stopped])).toEqual([[a.id], [failed.id], [c.id], [stopped.id]]);
	});

	test("interrupted and empty waits fold in as marks", () => {
		const [a, interrupted, empty, d] = [
			wait([job("x", "running")]),
			wait([job("x", "running")], { interrupted: true }),
			wait([]),
			wait([job("x", "completed")]),
		];
		expect(groups([a, interrupted, empty, d])).toEqual([[a.id, interrupted.id, empty.id, d.id]]);
	});

	test("job output that woke a wait joins its run, and the next wait carries the run on", () => {
		const [a, b, c] = [
			wait([job("x", "running")], { interrupted: true }),
			wait([job("x", "running")], { interrupted: true }),
			wait([job("x", "completed")]),
		];
		const [first, second] = [notify(), notify()];
		const items = [a, first, assistant(), b, second, assistant(), c];
		expect(groups(items)).toEqual([[a.id, b.id, c.id]]);
		const runs = buildWaitRuns(items, SHOWN);
		const run = runs.get(a.id)!;
		expect(runs.get(first.id)).toBe(run);
		expect(runs.get(second.id)).toBe(run);
		expect(run.notices).toEqual([first, second]);
		expect(run.woken).toEqual([0, 1]);
	});

	test("output joins a running wait and a waiting poll, but draws alone after a wait that settled on its own", () => {
		const running = tool("wait", { status: "running" });
		const afterRunning = notify();
		expect(noticesOf([running, afterRunning], afterRunning)).toEqual([afterRunning.id]);

		const poll = wait([job("x", "running")]);
		const afterPoll = notify();
		expect(noticesOf([poll, afterPoll], afterPoll)).toEqual([afterPoll.id]);

		// A poll that delivered output is final, as the SDK's `isWaitingPollDetails` reads it.
		const delivered = wait([job("x", "running")], { hasNewOutput: true });
		const afterDelivered = notify();
		expect(noticesOf([delivered, afterDelivered], afterDelivered)).toBeUndefined();

		const [settled, next] = [wait([job("x", "completed")]), wait([job("y", "running")])];
		const alone = notify();
		expect(noticesOf([settled, alone, next], alone)).toBeUndefined();
		expect(groups([settled, alone, next])).toEqual([[settled.id], [next.id]]);
	});

	test("output after visible content, a failed wait or no wait at all draws alone", () => {
		const cut = wait([job("x", "running")], { interrupted: true });
		const afterProse = notify();
		const items = [cut, assistant([{ kind: "text", text: "Checking." }]), afterProse];
		expect(noticesOf(items, afterProse)).toBeUndefined();

		const failed = tool("wait", { status: "error", output: "boom" });
		const afterFailed = notify();
		expect(noticesOf([failed, afterFailed], afterFailed)).toBeUndefined();

		const lone = notify();
		expect(noticesOf([user(), lone], lone)).toBeUndefined();
	});

	test("notices in a row after one wait all join and mark it once", () => {
		const [cut, next] = [wait([job("x", "running")], { interrupted: true }), wait([])];
		const [first, second] = [notify(), notify()];
		const run = buildWaitRuns([cut, first, second, next], SHOWN).get(next.id)!;
		expect(run.notices).toEqual([first, second]);
		expect(run.woken).toEqual([0]);
	});

	test("a stream and its history reload fold the output that woke a wait alike", () => {
		const output = notify();
		const streaming = tool("wait", {
			status: "running",
			live: { kind: "wait", jobs: [job("x", "running")], at: 5 },
		});
		const settled = { ...streaming, status: "done" as const };
		delete settled.live;
		settled.details = { op: "wait", interrupted: true, jobs: [job("x", "running")] };
		const live = buildWaitRuns([streaming, output], SHOWN).get(output.id);
		const reloaded = buildWaitRuns([settled, output], SHOWN).get(output.id);
		expect(live?.notices).toEqual([output]);
		expect(reloaded?.notices).toEqual([output]);
		expect(reloaded?.woken).toEqual(live?.woken ?? []);
	});

	test("a stream (running last wait with a live frame) and its history reload fold alike", () => {
		const lead = [user(), wait([job("x", "running")]), assistant()];
		const streaming = tool("wait", {
			status: "running",
			live: { kind: "wait", jobs: [job("x", "running")], at: 5 },
		});
		// History: the same last call, settled with its details and no live frame.
		const settled = { ...streaming, status: "done" as const };
		delete settled.live;
		settled.details = { op: "wait", jobs: [job("x", "completed")] };
		expect(groups([...lead, streaming])).toEqual(groups([...lead, settled]));
		expect(groups([...lead, settled])).toEqual([[lead[1]!.id, streaming.id]]);
	});

	test("assistantShowsContent reads text, displayable thinking and the interrupted footer", () => {
		const plain = (blocks: { kind: "text" | "thinking"; text: string }[]) =>
			assistant(blocks) as Extract<ChatItem, { kind: "assistant" }>;
		expect(assistantShowsContent(plain([]), SHOWN)).toBe(false);
		expect(assistantShowsContent(plain([{ kind: "text", text: "hi" }]), SHOWN)).toBe(true);
		const thought = plain([{ kind: "thinking", text: "Considering the retry path." }]);
		expect(assistantShowsContent(thought, SHOWN)).toBe(true);
		expect(assistantShowsContent(thought, { ...SHOWN, hideThinking: true })).toBe(false);
	});

	test("a turn that draws a usage row ends the run only while a request fact it has is selected", () => {
		const [a, b] = [wait([job("x", "running")]), wait([job("x", "completed")])];
		const metered = { ...assistant(), usage: USAGE } as ChatItem;
		expect(groups([a, metered, b])).toEqual([[a.id, b.id]]);
		expect(groups([a, metered, b], { ...SHOWN, usageItems: new Set() })).toEqual([[a.id, b.id]]);
		// A delta without a measured turn time draws nothing.
		expect(groups([a, metered, b], { ...SHOWN, usageItems: new Set(["request.delta"]) })).toEqual([
			[a.id, b.id],
		]);
		expect(groups([a, metered, b], { ...SHOWN, usageItems: new Set(["request.input"]) })).toEqual([
			[a.id],
			[b.id],
		]);
	});

	test("a turn that draws a cache-miss marker ends the run", () => {
		const [a, b] = [wait([job("x", "running")]), wait([job("x", "completed")])];
		const cold = assistant();
		const turnMeta = new Map([[cold.id, { cacheMissTokens: 4000 }]]);
		expect(groups([a, cold, b])).toEqual([[a.id, b.id]]);
		expect(groups([a, cold, b], { ...SHOWN, turnMeta })).toEqual([[a.id], [b.id]]);
	});

	test("a turn-ending reply that draws its tally ends the run, and one with no shown fact does not", () => {
		const [a, b] = [wait([job("x", "running")]), wait([job("x", "completed")])];
		const ended = assistant();
		const turnSummary = { elapsedMs: 12_400, input: 20_480, output: 1_206, cost: 0.04 };
		const turnMeta = new Map([[ended.id, { turnSummary }]]);
		// Without the metadata nothing draws: the run stays open.
		expect(groups([a, ended, b])).toEqual([[a.id, b.id]]);
		// The default items (turn time, tokens, cost) draw the line.
		expect(groups([a, ended, b], { ...SHOWN, turnMeta })).toEqual([[a.id], [b.id]]);
		// No turn fact selected: the summary draws nothing.
		expect(groups([a, ended, b], { ...SHOWN, turnMeta, usageItems: new Set() })).toEqual([
			[a.id, b.id],
		]);
		// Time selected with no clock: still nothing.
		const clockless = new Map([
			[ended.id, { turnSummary: { ...turnSummary, elapsedMs: undefined } }],
		]);
		expect(
			groups([a, ended, b], {
				...SHOWN,
				turnMeta: clockless,
				usageItems: new Set(["turn.time"]),
			}),
		).toEqual([[a.id, b.id]]);
	});
});

describe("merging a run", () => {
	test("each job takes its latest status and earlier-settled jobs stay listed", () => {
		const run = [
			wait([job("build", "completed"), job("test", "running"), job("lint", "running")]),
			wait([job("test", "running", { durationMs: 5_000 }), job("lint", "running")]),
			wait([job("test", "failed", { exitCode: 1 }), job("lint", "completed")]),
		];
		const view = mergeWaitRun(run);
		expect(view.waits).toBe(3);
		const byId = new Map(view.jobs.map((entry) => [entry.job.id, entry]));
		expect([...byId.keys()].sort()).toEqual(["build", "lint", "test"]);
		expect(byId.get("build")?.job.status).toBe("completed");
		expect(byId.get("test")?.job).toMatchObject({ status: "failed", exitCode: 1 });
		expect(byId.get("lint")?.job.status).toBe("completed");
	});

	test("a job records the wait it settled in, not later waits that list it again", () => {
		const view = mergeWaitRun([
			wait([job("a", "running"), job("b", "running")]),
			wait([job("a", "completed"), job("b", "running")]),
			wait([job("a", "completed"), job("b", "failed")]),
		]);
		const settled = Object.fromEntries(view.jobs.map((entry) => [entry.job.id, entry.settledAt]));
		expect(settled).toEqual({ a: 1, b: 2 });
	});

	test("sorts running, failed, cancelled, then completed with the most recently settled first", () => {
		const view = mergeWaitRun([
			wait([job("early", "completed"), job("slow", "running", { durationMs: 9_000 })]),
			wait([job("quick", "running", { durationMs: 1_000 })]),
			wait([job("late", "completed"), job("gone", "cancelled"), job("bad", "failed")]),
		]);
		expect(view.jobs.map((entry) => entry.job.id)).toEqual([
			"slow",
			"quick",
			"bad",
			"gone",
			"late",
			"early",
		]);
	});

	test("a running last wait overrides from its live frame and its clock advances from arrival", () => {
		const settled = wait([
			job("build", "completed"),
			job("test", "running", { durationMs: 2_000 }),
		]);
		const running = tool("wait", {
			status: "running",
			live: {
				kind: "wait",
				jobs: [job("test", "running", { durationMs: 4_000 }), job("lint", "running")],
				at: 1_000,
			},
		});
		const view = mergeWaitRun([settled, running]);
		const byId = new Map(view.jobs.map((entry) => [entry.job.id, entry]));
		expect(byId.get("build")?.job.status).toBe("completed");
		const test = byId.get("test")!;
		expect(test.job.durationMs).toBe(4_000);
		expect(test.at).toBe(1_000);
		expect(jobElapsedMs(test, 3_500)).toBe(4_000 + 2_500);
		// Only a job of the live frame counts up; a settled one keeps its run time.
		expect(byId.get("build")?.at).toBeUndefined();
		expect(jobElapsedMs(byId.get("build")!, 3_500)).toBe(1_000);
		expect(waitSummary(view)).toBe("waiting on 2 of 3 jobs");
	});

	test("a running wait before its first frame lists nothing and is no mark", () => {
		const view = mergeWaitRun([tool("wait", { status: "running" })]);
		expect(view).toMatchObject({ jobs: [], agents: [], waits: 1, interruptions: 0, empties: 0 });
	});

	test("agents are the latest wait's alone", () => {
		const agent = (id: string) => ({ id, ageMs: 5, live: true });
		const view = mergeWaitRun([
			wait([], { agents: [agent("First")] }),
			wait([], { agents: [agent("Second")] }),
		]);
		expect(view.agents.map((entry) => entry.id)).toEqual(["Second"]);
		expect(waitSummary(view)).toBe("1 running agent, no jobs");
	});

	test("interrupted and empty waits count as marks and their jobs still merge", () => {
		const view = mergeWaitRun([
			wait([job("a", "running")], { interrupted: true }),
			wait([]),
			wait([]),
			wait([job("a", "completed")]),
		]);
		expect(view).toMatchObject({ waits: 4, outputWakes: 0, interruptions: 1, empties: 2 });
		expect(view.jobs.map((entry) => entry.job.status)).toEqual(["completed"]);
		expect(waitMarksText(view)).toBe("interrupted by a message \u00b7 nothing to wait for 2 times");
		expect(
			waitMarksText({ outputWakes: 0, interruptions: 0, expired: 0, empties: 0 }),
		).toBeUndefined();
		expect(waitMarksText({ outputWakes: 0, interruptions: 2, expired: 0, empties: 1 })).toBe(
			"interrupted by a message 2 times \u00b7 nothing to wait for",
		);
	});

	test("a wait that timed out is a mark of its own, not an empty", () => {
		const view = mergeWaitRun([
			wait([job("a", "running")]),
			wait([], { expired: true }),
			wait([], { expired: true }),
			wait([]),
		]);
		expect(view).toMatchObject({ waits: 4, interruptions: 0, expired: 2, empties: 1 });
		expect(waitMarksText(view)).toBe("timed out 2 times \u00b7 nothing to wait for");
		expect(mergeWaitRun([wait([], { expired: true })])).toMatchObject({ expired: 1, empties: 0 });
		expect(waitMarksText(mergeWaitRun([wait([], { expired: true })]))).toBe("timed out");
		expect(waitCallOf(wait([], { expired: true })).expired).toBe(true);
		expect(waitCallOf(wait([])).expired).toBe(false);
	});

	test("a wait that timed out with nothing to report stays open: the next wait and job output join it", () => {
		const [expired, next] = [wait([], { expired: true }), wait([job("x", "completed")])];
		expect(groups([expired, next])).toEqual([[expired.id, next.id]]);
		const output = notify();
		expect(noticesOf([expired, output], output)).toEqual([output.id]);
		const items = [expired, output, next];
		expect(buildWaitRuns(items, SHOWN).get(expired.id)?.woken).toEqual([0]);
	});

	test("a wait the run's output woke reads apart from one a message cut short", () => {
		const calls = [
			wait([job("a", "running")], { interrupted: true }),
			wait([job("a", "running")], { interrupted: true }),
			wait([job("a", "running")], { interrupted: true }),
			wait([job("a", "running")]),
		];
		// Output landed after the first and third calls, and after the last (a poll, no mark).
		const view = mergeWaitRun(calls, [0, 2, 3]);
		expect(view).toMatchObject({ waits: 4, outputWakes: 2, interruptions: 1, empties: 0 });
		expect(waitMarksText(view)).toBe(
			"interrupted by job output 2 times \u00b7 interrupted by a message",
		);
		expect(waitMarksText(mergeWaitRun(calls.slice(0, 1), [0]))).toBe("interrupted by job output");
	});

	test("the widget of the latest settled wait that kept one rides with its job", () => {
		const widget = {
			title: "bench \u001b[1mrun\u001b[0m",
			state: "live",
			updatedAt: 5,
			blocks: [{ kind: "meter", label: "trials", value: 3, text: "7/9", tone: "bogus" }],
		};
		const view = mergeWaitRun([
			wait([
				{ ...job("bench", "running"), widget },
				{ ...job("bad", "running"), widget: "nope" },
			]),
			wait([job("bench", "completed"), job("bad", "completed")]),
		]);
		const byId = new Map(view.jobs.map((entry) => [entry.job.id, entry]));
		expect(byId.get("bench")?.widget).toEqual({
			title: "bench run",
			blocks: [{ kind: "meter", label: "trials", value: 1, text: "7/9" }],
			state: "live",
			updatedAt: 5,
		});
		expect(byId.get("bad")?.widget).toBeUndefined();
	});
});

describe("when a settled job finished (SDK 18.18.6 settledAtMs)", () => {
	const START = 1_780_000_000_000;

	test("a job settled after its wait started finished during it; one settled earlier, before it by the gap", () => {
		const during = settledTiming({
			job: job("build", "completed", { settledAtMs: START + 12_000 }),
			waitStartedAt: START,
		});
		expect(during).toEqual({ during: true });
		expect(settledTimingText(during!)).toBe("finished during this wait");
		const before = settledTiming({
			job: job("lint", "completed", { settledAtMs: START - 125_000 }),
			waitStartedAt: START,
		});
		expect(before).toEqual({ during: false, beforeMs: 125_000 });
		expect(settledTimingText(before!)).toBe("finished 2m05s before this wait");
	});

	test("says nothing without a settle time or a wait start, for a running job, or within clock skew", () => {
		expect(settledTiming({ job: job("old", "completed"), waitStartedAt: START })).toBeUndefined();
		expect(
			settledTiming({ job: job("noStart", "completed", { settledAtMs: START - 60_000 }) }),
		).toBeUndefined();
		expect(
			settledTiming({
				job: job("run", "running", { settledAtMs: START - 60_000 }),
				waitStartedAt: START,
			}),
		).toBeUndefined();
		expect(
			settledTiming({
				job: job("edge", "completed", { settledAtMs: START - 400 }),
				waitStartedAt: START,
			}),
		).toBeUndefined();
	});

	test("a merged job is timed against the wait that first listed it settled", () => {
		const view = mergeWaitRun([
			tool("wait", {
				startedAt: START,
				details: {
					op: "wait",
					jobs: [
						job("early", "completed", { settledAtMs: START - 30_000 }),
						job("late", "running"),
					],
				},
			}),
			tool("wait", {
				startedAt: START + 60_000,
				details: {
					op: "wait",
					jobs: [
						job("early", "completed", { settledAtMs: START - 30_000 }),
						job("late", "completed", { settledAtMs: START + 90_000 }),
					],
				},
			}),
		]);
		const byId = new Map(view.jobs.map((entry) => [entry.job.id, entry]));
		expect(byId.get("early")?.waitStartedAt).toBe(START);
		expect(settledTiming(byId.get("early")!)).toEqual({ during: false, beforeMs: 30_000 });
		expect(byId.get("late")?.waitStartedAt).toBe(START + 60_000);
		expect(settledTiming(byId.get("late")!)).toEqual({ during: true });
	});

	test("a wait without a start time (an older transcript) leaves its jobs untimed", () => {
		const view = mergeWaitRun([wait([job("build", "completed", { settledAtMs: START - 30_000 })])]);
		expect(view.jobs[0]).not.toHaveProperty("waitStartedAt");
		expect(settledTiming(view.jobs[0]!)).toBeUndefined();
	});
});

describe("one call", () => {
	const jobs = [
		{ id: "bg_done", type: "bash", status: "completed", label: "build", durationMs: 9_000 },
		{ id: "Trace", type: "task", status: "running", label: "Trace it", durationMs: 4_000 },
		{
			id: "bg_fail",
			type: "bash",
			status: "failed",
			label: "test\nsecond line",
			durationMs: 2_000,
			exitCode: 1,
		},
	];

	test("a subagent goes by its id, any other job by the first line of its label", () => {
		const call = waitCallOf(wait(jobs));
		const byId = (id: string) => call.jobs.find((entry) => entry.id === id)!;
		expect(jobTitle(byId("bg_done"))).toBe("build");
		expect(jobTitle(byId("Trace"))).toBe("Trace");
		expect(jobTitle(byId("bg_fail"))).toBe("test");
	});

	test("a job's intent names its row; the label stays as the raw secondary text", () => {
		const call = waitCallOf(
			wait([
				{ ...jobs[0], intent: "Build before the benchmark" },
				{ ...jobs[1], intent: "Find the retry path\nmore" },
				{ ...jobs[2], intent: "   " },
			]),
		);
		const [bash, task, blank] = call.jobs;
		expect(bash?.intent).toBe("Build before the benchmark");
		expect(jobTitle(bash!)).toBe("Build before the benchmark");
		expect(jobLabel(bash!)).toBe("build");
		expect(jobTitle(task!)).toBe("Find the retry path");
		expect(jobLabel(task!)).toBe("Trace it");
		// A blank intent is no intent: the label (first line) names the row.
		expect(blank).not.toHaveProperty("intent");
		expect(jobTitle(blank!)).toBe("test");
	});

	test("an old session's job without intent parses as before", () => {
		const [plain] = waitCallOf(wait(jobs)).jobs;
		expect(plain).not.toHaveProperty("intent");
		expect(jobTitle(plain!)).toBe("build");
	});

	test("a settled call reads details; a running call reads its live frame and carries no widgets", () => {
		const settled = waitCallOf(wait(jobs, { interrupted: true }));
		expect(settled).toMatchObject({ live: false, interrupted: true, message: false });
		expect(settled.jobs).toHaveLength(3);
		const live = {
			kind: "wait" as const,
			jobs: [job("a", "running")],
			at: 1,
		};
		const running = waitCallOf(tool("wait", { status: "running", live, details: { jobs } }));
		expect(running).toMatchObject({ live: true, at: 1 });
		expect(running.jobs.map((entry) => entry.id)).toEqual(["a"]);
		expect(running.widgets.size).toBe(0);
		expect(waitCallOf(wait([], { waited: { from: "P" } })).message).toBe(true);
		expect(waitCallOf(wait([], { waited: [{ from: "P" }, { from: "Q" }] })).message).toBe(true);
		expect(waitCallOf(wait([], { waited: [] })).message).toBe(false);
	});

	test("counts and summary say what is left", () => {
		const view = mergeWaitRun([wait(jobs)]);
		expect(waitCounts(view.jobs.map((entry) => entry.job))).toEqual({
			running: 1,
			completed: 1,
			failed: 1,
			cancelled: 0,
		});
		expect(waitSummary(view)).toBe("waiting on 1 of 3 jobs");
		expect(waitSummary(mergeWaitRun([wait([job("a", "completed")])]))).toBe("1 job settled");
	});
});

describe("a run's job output", () => {
	test("reports merge per source in the order each first reported, the latest state winning", () => {
		const merged = mergeNoticeReports([
			notify(report("bg_1", ["error: one"]), report("api", ["WARN a"], { type: "service" })),
			notify(report("bg_1", ["error: two"], { omitted: 3, running: false, pattern: "error|fail" })),
			notify(report("api", ["WARN b"], { type: "service", stopped: true })),
			notify(report("api", ["WARN c"], { type: "service" })),
		]);
		expect(merged).toEqual([
			{
				id: "bg_1",
				type: "bash",
				pattern: "error|fail",
				lines: ["error: one", "error: two"],
				omitted: 3,
				running: false,
				stopped: false,
				dropped: 0,
			},
			{
				id: "api",
				type: "service",
				pattern: "error",
				lines: ["WARN a", "WARN b", "WARN c"],
				omitted: 0,
				running: true,
				// Once a notice says notify is off, it stays off.
				stopped: true,
				dropped: 0,
			},
		]);
	});

	test("a job and a daemon of the same name stay apart", () => {
		const merged = mergeNoticeReports([
			notify(report("dev", ["error: a"]), report("dev", ["error: b"], { type: "service" })),
		]);
		expect(merged.map((entry) => `${entry.type}:${entry.lines.join()}`)).toEqual([
			"bash:error: a",
			"service:error: b",
		]);
	});

	test("a source keeps its latest lines and counts the earlier ones it drops", () => {
		const lines = (from: number, count: number) =>
			Array.from({ length: count }, (_, i) => `line ${from + i}`);
		const merged = mergeNoticeReports([
			notify(report("bg_1", lines(0, 150))),
			notify(report("bg_1", lines(150, 120), { omitted: 4 })),
		]);
		expect(merged).toHaveLength(1);
		const [entry] = merged;
		expect(entry!.lines).toHaveLength(RUN_MAX_LINES);
		expect(entry!.lines[0]).toBe("line 70");
		expect(entry!.lines.at(-1)).toBe("line 269");
		expect(entry!.dropped).toBe(70);
		expect(entry!.omitted).toBe(4);
	});

	test("total wait time adds each settled call's run time and the running call's time so far", () => {
		const first = tool("wait", { startedAt: 1_000 });
		const second = tool("wait", { startedAt: 60_000 });
		const running = tool("wait", { status: "running", startedAt: 100_000 });
		noteCallElapsed(first, 30_000);
		noteCallElapsed(second, 25_000);
		expect(runWaitMs([first, second], 0)).toBe(55_000);
		expect(runWaitMs([first, second, running], 112_000)).toBe(67_000);
		// A call the transcript never saw run, or one with no start, makes the total unknown.
		expect(runWaitMs([first, tool("wait")], 0)).toBeUndefined();
		expect(runWaitMs([first, tool("wait", { status: "running" })], 5)).toBeUndefined();
	});
});
