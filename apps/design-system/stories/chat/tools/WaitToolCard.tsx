import type { WireWaitJob } from "#lib/wire/protocol";
import { noteCallElapsed } from "../../../../web/chat/tool-concise";
import type { ToolItem } from "../../../../web/state";
import type { JobNotifyItem } from "../../../../web/store/slices/job-notify";
import { WaitToolCard } from "../../../../web/components/chat/tools/WaitToolCard";
import { answerCalls } from "../../../session";
import { notifyOriginOf } from "../../../fixtures/custom-messages";
import { seedJobWidgets, benchEntry } from "../../../fixtures/job-widget-entries";
import { waitWidgetsTool } from "../../../fixtures/job-widgets";
import {
	waitAgentsTool,
	waitExpiredTool,
	waitIdleTool,
	waitJobDetail,
	waitLiveRunTools,
	waitManyTool,
	waitRunTools,
	waitRunningTool,
	waitSettledTool,
	waitTimingTool,
} from "../../../fixtures/tools";
import { defineStory } from "../../../registry";

/** The settled wait with SDK 18.17.0 intents: the first three jobs say what they are for, the cancelled subagent has none. */
const INTENTS: Record<string, string> = {
	bg_3: "Build the web bundle before the benchmark",
	bg_4: "Run the store tests after the outbox change",
	TraceRetry: "Find where a failed send is retried",
};
const waitIntentTool: ToolItem = {
	...waitSettledTool,
	details: {
		...(waitSettledTool.details as Record<string, unknown>),
		jobs: (waitSettledTool.details as { jobs: { id: string }[] }).jobs.map((job) => ({
			...job,
			...(INTENTS[job.id] ? { intent: INTENTS[job.id] } : {}),
		})),
	},
};

/** Opening a row asks the session for the job's output tail; the story answers it. */
function answerJobDetail(): void {
	answerCalls({ getJobDetail: () => structuredClone(waitJobDetail) });
}

/** The dev server (started with `notify: "error|ready in"`) and the test run the run below waits on. */
const devJob = (durationMs: number): WireWaitJob => ({
	id: "bg_dev",
	type: "bash",
	status: "running",
	label: "bun run dev",
	durationMs,
});
const notifyTestJob = (status: "running" | "failed", durationMs: number): WireWaitJob => ({
	id: "bg_test",
	type: "bash",
	status,
	label: "bun scripts/test.ts apps/web/test/chat",
	durationMs,
	...(status === "failed" ? { exitCode: 1 } : {}),
});
const notifyWait = (id: number, details: Record<string, unknown>, ranMs: number): ToolItem => {
	const call: ToolItem = {
		kind: "tool",
		id,
		toolCallId: `call_wait_notify_${id}`,
		name: "wait",
		args: {},
		status: "done",
		startedAt: Date.now() - 120_000,
		output: "",
		details: { op: "wait", ...details },
	};
	// The run's total wait time adds each call's run time, as a live session records it.
	noteCallElapsed(call, ranMs);
	return call;
};
/** Three waits of one run: the first two cut short by the output their jobs reported, the last settled by the failed tests. */
const notifyRunTools: ToolItem[] = [
	notifyWait(
		9711,
		{ interrupted: true, jobs: [devJob(4_000), notifyTestJob("running", 3_000)] },
		4_100,
	),
	notifyWait(
		9713,
		{ interrupted: true, jobs: [devJob(21_000), notifyTestJob("running", 20_000)] },
		16_800,
	),
	notifyWait(9715, { jobs: [devJob(48_000), notifyTestJob("failed", 46_000)] }, 26_500),
];
/** The output that woke the first two waits: the dev server's lines, then a test failure the test run reported. */
const notifyRunNotices: JobNotifyItem[] = [
	{
		kind: "jobNotify",
		id: 9712,
		reports: [
			{
				id: "bg_dev",
				type: "bash",
				pattern: "error|ready in",
				lines: ["  VITE v7.1.2  ready in 412 ms"],
				omitted: 0,
				running: true,
				stopped: false,
			},
		],
	},
	{
		kind: "jobNotify",
		id: 9714,
		reports: [
			{
				id: "bg_dev",
				type: "bash",
				pattern: "error|ready in",
				lines: [
					'[vite] error: Failed to resolve import "./ModalHost" from "apps/web/App.tsx". Does the file exist?',
				],
				omitted: 0,
				running: true,
				stopped: false,
			},
			{
				id: "bg_test",
				type: "bash",
				pattern: "FAIL",
				lines: ["FAIL apps/web/test/chat/reconnect.test.ts > redials after a dropped socket"],
				omitted: 0,
				running: true,
				stopped: false,
			},
		],
	},
];

export default defineStory({
	id: "chat-tools-wait-tool-card",
	title: "WaitToolCard",
	component: { file: "apps/web/components/chat/tools/WaitToolCard.tsx", export: "WaitToolCard" },
	variants: [
		{
			name: "Running, live rows",
			description:
				"One call in flight: a subagent with its stage and completion ring, a bash job and an eval job. The dots pulse and the clocks tick; the eval job's row glances its live widget.",
			seed: () => {
				seedJobWidgets(1, [benchEntry()]);
				answerJobDetail();
			},
			render: () => <WaitToolCard calls={[waitRunningTool]} />,
		},
		{
			name: "Live run of two waits",
			description:
				"A run still going: the first wait settled with the build done, the last is in flight. The build keeps its earlier outcome while the other jobs run; the header counts all of them and the bar fills in proportion. Rows open on click (the output tail loads once).",
			seed: answerJobDetail,
			render: () => <WaitToolCard calls={waitLiveRunTools} />,
		},
		{
			name: "Settled run of four waits",
			description:
				"Four consecutive waits, one card. Each job shows the state of the latest wait that listed it: the build settled in the first wait and later waits stop listing it; the tests failed (exit 1) in the third; the second wait was interrupted by a message, which the muted footer notes. Failed sorts first, then the most recently settled.",
			seed: answerJobDetail,
			render: () => <WaitToolCard calls={waitRunTools} />,
		},
		{
			name: "Run woken by job output",
			description:
				"SDK 19.6.1: the output the jobs reported woke the first two waits, so those notices fold into the run's card instead of drawing between its waits. Each job's lines merge into one box above the job rows (its latest lines past the row cap), the header counts the waits and their total wait time, and the footer says the waits were cut short by that output.",
			seed: answerJobDetail,
			render: () => (
				<WaitToolCard
					calls={notifyRunTools}
					notices={notifyRunNotices}
					woken={[0, 1]}
					originOf={notifyOriginOf}
				/>
			),
		},
		{
			name: "Settled, mixed outcomes",
			description:
				"One wait: done, failed (with its exit code) and cancelled jobs sort after the running ones; subagents with no job row list below the rows.",
			render: () => <WaitToolCard calls={[waitSettledTool]} />,
		},
		{
			name: "Settled, with intents",
			description:
				"The same wait when the model gave its jobs a purpose: the row is named by it, with the command (or a subagent's task) as muted secondary text. A job with no intent keeps its label as before.",
			seed: answerJobDetail,
			render: () => <WaitToolCard calls={[waitIntentTool]} />,
		},
		{
			name: "Settled, during and before the call",
			description:
				"SDK 18.18.6 stamps when each job settled. The build finished while the wait ran (its clock says so on hover); the lint had already finished before the call, which the row notes in muted text by the clock. Older sessions without the stamp show neither.",
			seed: answerJobDetail,
			render: () => <WaitToolCard calls={[waitTimingTool]} />,
		},
		{
			name: "Settled, with job widgets",
			description:
				"Each row glances its job's widget as the settled result kept it: a benchmark's headline and chart, a subagent's figure, a failed run's headline. A running job with a basic widget shows its stage; a settled basic widget and a job with no widget draw only the line. Open a row for the whole widget.",
			seed: answerJobDetail,
			render: () => <WaitToolCard calls={[waitWidgetsTool]} />,
		},
		{
			name: "Many jobs, eight rows",
			description:
				"Eleven watched jobs: eight rows, then a +3 more control that opens the Jobs section of the Activities panel. A row you open stays visible.",
			render: () => <WaitToolCard calls={[waitManyTool]} />,
		},
		{
			name: "Agents only",
			description: "No job, but two running agents: each keeps a compact row.",
			render: () => <WaitToolCard calls={[waitAgentsTool]} />,
		},
		{
			name: "Nothing to wait for",
			description: "No job to show: the result text stands in.",
			render: () => <WaitToolCard calls={[waitIdleTool]} />,
		},
		{
			name: "Timed out",
			description:
				"A wait that ran out with nothing to report (SDK 19.7.0): no body, the head icon struck through.",
			render: () => <WaitToolCard calls={[waitExpiredTool]} />,
		},
	],
});
