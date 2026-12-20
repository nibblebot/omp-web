import type { ChatItem, ToolItem } from "../../web/state";
import type { CustomMessageItem } from "../../web/store/slices/custom-message";
import type { JobNotifyItem, JobNotifyReport } from "../../web/store/slices/job-notify";
import { bashBackgroundRunningTool } from "./background-tools";

/**
 * Transcript items of displayable custom messages: job notify output (`notify`
 * on `bash`, SDK 19.0.0) and the generic card of an extension's displayable
 * message.
 */

/** BashToolCard: a dev server started in the background with a `notify` regex; its matching lines arrive as job notify cards. */
export const bashNotifyTool: ToolItem = {
	...bashBackgroundRunningTool,
	id: 9701,
	toolCallId: "call_notify_dev",
	args: { command: "bun run dev", notify: "error|ready in" },
	output:
		"Started background job bg_dev. Output lines matching /error|ready in/ arrive as follow-ups while it runs.",
	details: { async: { state: "running", jobId: "bg_dev", type: "bash" } },
};

/** The card that started each job, as the transcript index answers it. */
export const notifyOriginOf = (jobId: string): ToolItem | undefined =>
	jobId === "bg_dev" ? bashNotifyTool : undefined;

const devReport: JobNotifyReport = {
	id: "bg_dev",
	type: "bash",
	pattern: "error|ready in",
	lines: [
		"  VITE v7.1.2  ready in 412 ms",
		'[vite] error: Failed to resolve import "./ModalHost" from "apps/web/App.tsx". Does the file exist?',
	],
	omitted: 0,
	running: true,
	stopped: false,
};

/** JobNotifyCard: the dev server reported two matching lines and still runs. */
export const jobNotifyItem: JobNotifyItem = { kind: "jobNotify", id: 9702, reports: [devReport] };

/** JobNotifyCard: one notice from two sources, a test job that ended and a daemon that matched too often. */
export const jobNotifyMixedItem: JobNotifyItem = {
	kind: "jobNotify",
	id: 9703,
	reports: [
		{
			id: "bg_tests",
			type: "bash",
			pattern: "FAIL",
			lines: ["FAIL apps/web/test/reconnect.test.ts > redials after a dropped socket"],
			omitted: 0,
			running: false,
			stopped: false,
		},
		{
			id: "api",
			type: "service",
			pattern: "WARN",
			lines: [
				"WARN slow query: SELECT * FROM sessions WHERE workspace_id = ? (812 ms)",
				"WARN slow query: SELECT * FROM roster ORDER BY updated_at DESC (640 ms)",
				"WARN pool exhausted, queueing request",
			],
			omitted: 12,
			running: true,
			stopped: true,
		},
	],
};

/** JobNotifyCard: a burst of matches past the 20-row cap. */
export const jobNotifyLongItem: JobNotifyItem = {
	kind: "jobNotify",
	id: 9704,
	reports: [
		{
			id: "bg_lint",
			type: "bash",
			pattern: "warning",
			lines: Array.from(
				{ length: 28 },
				(_, i) => `apps/web/components/chat/file${i + 1}.tsx:${10 + i}:3 warning  no-unused-vars`,
			),
			omitted: 0,
			running: true,
			stopped: false,
		},
	],
};

/** CustomMessageCard: an extension's displayable message, Markdown with a list and a link. */
export const customMessageItem: CustomMessageItem = {
	kind: "customMessage",
	id: 9705,
	customType: "deploy-status",
	text: [
		"**Staging** deployed `a1b2c3d` in 42 s.",
		"",
		"- api: healthy",
		"- web: healthy",
		"",
		"[Open the deploy log](https://example.com/deploys/412)",
	].join("\n"),
	excludedFromContext: false,
};

/** CustomMessageCard: a message the extension kept out of the model's context (`excludeFromContext`). */
export const customMessageExcludedItem: CustomMessageItem = {
	kind: "customMessage",
	id: 9706,
	customType: "turn-timer",
	text: "Turn took **4.2 s**: model 3.1 s, tools 1.1 s.",
	excludedFromContext: true,
};

/** CustomMessageCard: the session's own displayable notice, which has no card of its own. */
export const customMessageTransferItem: CustomMessageItem = {
	kind: "customMessage",
	id: 9707,
	customType: "session-transfer",
	text: "This session was moved here from another machine. It ran in `/home/ana/src/omp-web` there; its working directory is now `/workspace/omp-web`. Running processes, shell state, and files outside the working directory did not move with it.",
	excludedFromContext: false,
};

/** CustomMessageCard: a /btw side answer's steering prompt sent to the main session, labelled `btw → main` rather than with its type. */
export const customMessageBtwItem: CustomMessageItem = {
	kind: "customMessage",
	id: 9711,
	customType: "btw-inject",
	text: "Pause the refactor and fix the failing build first.",
	excludedFromContext: false,
};

/** CustomMessageCard: a long report that folds behind its header until opened. */
export const customMessageLongItem: CustomMessageItem = {
	kind: "customMessage",
	id: 9710,
	customType: "audit-report",
	text: [
		"## Dependency audit",
		"",
		...Array.from(
			{ length: 24 },
			(_, i) => `- \`package-${i + 1}\`: ${i % 5 === 0 ? "**update available**" : "up to date"}`,
		),
		"",
		"Run `bun update` to take the updates.",
	].join("\n"),
	excludedFromContext: false,
};

/** CustomMessageCard: a message whose extension sent no text (it draws its own view in the TUI). */
export const customMessageLabelOnlyItem: CustomMessageItem = {
	kind: "customMessage",
	id: 9708,
	customType: "coverage-chart",
	text: "",
	excludedFromContext: false,
};

/** TranscriptStream: a turn that starts a dev server with `notify`, the output it reports, and two extension messages. */
export const notifyTranscriptItems: ChatItem[] = [
	{ kind: "user", id: 9700, text: "Start the dev server and tell me when it is up or errors." },
	bashNotifyTool,
	jobNotifyItem,
	{
		kind: "assistant",
		id: 9709,
		blocks: [
			{
				kind: "text",
				text: "The server is up, but `App.tsx` imports `./ModalHost`, which no longer resolves. I will fix the import.",
			},
		],
	},
	customMessageItem,
	customMessageExcludedItem,
];
