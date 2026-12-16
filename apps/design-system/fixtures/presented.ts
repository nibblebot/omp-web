// Blocks an extension transcript presenter (`registerTranscriptPresenter`) draws other than in
// full: the todo reminder, presented `!`/`$` runs, advisor and job output cards, and tool calls.
import type { WireTranscriptPresentation } from "#lib/wire/protocol";
import type { BashItem, ChatItem, TodoReminderItem, ToolItem } from "../../web/state";
import type { AdvisorItem } from "../../web/store/slices/advisor";
import type { JobNotifyItem } from "../../web/store/slices/job-notify";
import { chatAdvisorItem, chatBashItems } from "./chat";
import { jobNotifyItem } from "./custom-messages";

/** What the kata plugin answers for its todo reminder: its plan as the label, one row per open task. */
export const kataPresentation: WireTranscriptPresentation = {
	compact: {
		label: "Kata plan OMP-412",
		rows: ["[~] Draw presented blocks in the web", "[ ] Story every variant", "[ ] Ship it"],
	},
};

const reminder = (id: number, presentation?: WireTranscriptPresentation): TodoReminderItem => ({
	kind: "todoReminder",
	id,
	todos: [
		{ content: "Draw presented blocks in the web", status: "in_progress" },
		{ content: "Story every variant", status: "pending" },
		{ content: "Ship it", status: "pending" },
	],
	attempt: 1,
	maxAttempts: 3,
	...(presentation !== undefined ? { presentation } : {}),
});

/** TodoReminderCard: drawn in full (no presenter answered). */
export const todoReminderItem = reminder(9801);
/** TodoReminderCard: a presenter answered `compact`, the web's own summary row. */
export const todoReminderCompactItem = reminder(9802, "compact");
/** TodoReminderCard: the kata plugin's label and rows. */
export const todoReminderKataItem = reminder(9803, kataPresentation);
/** TodoReminderCard: the last reminder, a single todo. */
export const todoReminderLastItem: TodoReminderItem = {
	kind: "todoReminder",
	id: 9804,
	todos: [{ content: "Run the release gate", status: "pending" }],
	attempt: 3,
	maxAttempts: 3,
};

const bashDone = chatBashItems[0]!;

/** PresentedCard: a `!` run drawn as the web's compact row. */
export const presentedRunItem: BashItem = { ...bashDone, id: 9811, presentation: "compact" };
/** PresentedCard: a `!` run that exited non-zero, labelled with rows by a presenter. */
export const presentedRunLabelledItem: BashItem = {
	...bashDone,
	id: 9812,
	command: "bun run lint",
	output: "apps/web/state.ts:12:1 unused import\n",
	exitCode: 1,
	presentation: { compact: { label: "Lint failed", rows: ["1 problem in apps/web/state.ts"] } },
};
/** PresentedCard: advisor notes as one compact row. */
export const presentedAdvisorItem: AdvisorItem = {
	...chatAdvisorItem,
	id: 9813,
	presentation: "compact",
};
/** PresentedCard: job notify output as one compact row. */
export const presentedJobNotifyItem: JobNotifyItem = {
	...jobNotifyItem,
	id: 9814,
	presentation: "compact",
};

const call = (
	id: number,
	name: string,
	args: Record<string, unknown>,
	output: string,
	presentation?: WireTranscriptPresentation,
): ToolItem => ({
	kind: "tool",
	id,
	toolCallId: `call_presented_${id}`,
	name,
	args,
	status: "done",
	startedAt: Date.UTC(2026, 11, 16, 9, 30, 0),
	output,
	...(presentation !== undefined ? { presentation } : {}),
});

/** ToolCardShell: a call a presenter draws `compact` (the web's concise row). */
export const presentedCompactTool = call(
	9821,
	"bash",
	{ command: "git status --short", i: "Checking the tree" },
	" M apps/web/state.ts\n",
	"compact",
);
/** ToolCardShell: a call a presenter labels, with rows. */
export const presentedLabelledTool = call(
	9822,
	"bash",
	{ command: "kata show OMP-412" },
	"OMP-412 Draw presented blocks in the web\n",
	{ compact: { label: "Kata OMP-412", rows: ["status: in progress", "2 of 3 tasks open"] } },
);

/** TranscriptStream: a turn whose tool calls and reminder extension presenters draw. */
export const presentedTranscriptItems: ChatItem[] = [
	{ kind: "user", id: 9830, text: "Wire the presenter answers into the web transcript." },
	{
		kind: "assistant",
		id: 9831,
		blocks: [{ kind: "text", text: "Checking the tree and the plan first." }],
	},
	{ ...presentedCompactTool, id: 9832, toolCallId: "call_presented_9832" },
	// A presenter hid this call: it draws nothing.
	call(9833, "read", { path: "apps/web/state.ts" }, "export type ChatItem =", "hidden"),
	{ ...presentedLabelledTool, id: 9834, toolCallId: "call_presented_9834" },
	{
		kind: "assistant",
		id: 9835,
		blocks: [{ kind: "text", text: "The plan has open tasks; stopping here for review." }],
	},
	{ ...todoReminderKataItem, id: 9836 },
];
