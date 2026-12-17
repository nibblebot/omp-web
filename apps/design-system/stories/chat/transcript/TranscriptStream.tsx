import { TranscriptStream } from "../../../../web/components/chat/transcript/TranscriptStream";
import { noteCallElapsed } from "../../../../web/chat/tool-concise";
import type { DisplayPrefs } from "../../../../web/prefs/display";
import { applyEvent, setState, state, type ChatItem } from "../../../../web/state";
import { assistantBlocks } from "../../../../web/store/chat";
import { answerCalls } from "../../../session";
import {
	embedFailureItems,
	embedItems,
	embedSettings,
	embedStreamingBlocks,
} from "../../../fixtures/embeds";
import { notifyTranscriptItems } from "../../../fixtures/custom-messages";
import { presentedTranscriptItems } from "../../../fixtures/presented";
import { screenItems, screenSessionSeed } from "../../../fixtures/screen";
import { subagentTranscriptItems } from "../../../fixtures/subagents";
import {
	bashDoneTool,
	bashErrorTool,
	bashRunningTool,
	editToolItem,
	globDoneTool,
	grepDoneTool,
	readDoneTool,
	taskDoneTool,
	todoArgsTool,
	waitJobDetail,
	waitRunItems,
} from "../../../fixtures/tools";
import { defineStory } from "../../../registry";
import { closeDock } from "../../../../web/store/dock";
import { openActivities } from "../../../../web/store/activities";

const idleLive = { active: false, blocks: [] };

const settlingThinking =
	"The user wants the rename done everywhere, so I list the callers first, then rename the export and each import.";

/** The live turn of the thinking-settling variants: a reasoning block still streaming, nothing else yet. */
function seedThinkingStreaming(display: Record<string, boolean>): void {
	setState({
		...screenSessionSeed,
		items: [{ kind: "user", id: 1, text: "Rename `fetchUser` to `loadUser` across the app." }],
		live: { active: true, blocks: [{ kind: "thinking", text: settlingThinking }] },
		streaming: true,
		settingValues: display,
	});
}

/** The message ending through the store's `message_end`: the live thinking block hands off to the settled card. */
function settleThinking(): void {
	applyEvent({
		type: "message_end",
		message: {
			role: "assistant",
			content: [
				{ type: "thinking", thinking: settlingThinking, duration: 800 },
				{ type: "text", text: "Renamed `fetchUser` to `loadUser` in all 4 callers." },
			],
		},
	} as unknown as Parameters<typeof applyEvent>[0]);
}

/** Built through the store's mapping so the story exercises it: one reasoning block, one narration block. */
const narrationItems: ChatItem[] = [
	{
		kind: "user",
		id: 1,
		text: "Rename `fetchUser` to `loadUser` across the app.",
	},
	{
		kind: "assistant",
		id: 2,
		blocks: assistantBlocks([
			{
				type: "thinking",
				thinking: "A rename touches every caller. I should list them before editing.",
				thinkingSignature: "sig-reasoning",
			},
			{
				type: "thinking",
				thinking: "Found 4 callers in `apps/web`. Renaming the export first, then each import.",
				thinkingSignature: "sig-narration",
				narration: true,
			},
			{ type: "text", text: "Renamed `fetchUser` to `loadUser` in all 4 callers." },
		]),
	},
];

/**
 * One turn mixing visible cards (a short bash call, assistant replies) with every card the open
 * Activities panel hides: a task, a todo update, a backgrounded bash call and a wait run.
 */
const activityCardItems: ChatItem[] = [
	{ kind: "user", id: 9300, text: "Plan the migration, build in the background and wait for it." },
	{
		kind: "assistant",
		id: 9301,
		blocks: [{ kind: "text", text: "Checking the tree, then splitting the work." }],
	},
	{ ...bashDoneTool, id: 9302, toolCallId: "call_ac_status" },
	{ ...todoArgsTool, id: 9303, toolCallId: "call_ac_todo" },
	{ ...taskDoneTool, id: 9304, toolCallId: "call_ac_task" },
	{
		kind: "assistant",
		id: 9305,
		blocks: [{ kind: "text", text: "Agents finished; starting the build in the background." }],
	},
	{
		kind: "tool",
		id: 9306,
		toolCallId: "call_ac_bash_bg",
		name: "bash",
		args: { command: "bun run build:web", async: true },
		status: "done",
		output: "Started background job bg_build.",
		details: { async: { state: "running", jobId: "bg_build", type: "bash" } },
		background: {
			jobId: "bg_build",
			type: "bash",
			state: "running",
			jobIds: ["bg_build"],
			startedAt: Date.now() - 90_000,
		},
	},
	...waitRunItems.slice(3).map((item, index) => ({ ...item, id: 9310 + index })),
];

/**
 * One turn of tool calls for the tool card modes: reasoning and a note, five calls (one failing; a
 * message of reasoning only sits between two of them), a closing message, a second run that ends on a call still running, then the user's next message.
 */
const toolRunItems: ChatItem[] = [
	{
		kind: "user",
		id: 9400,
		text: "Find where COPY_FEEDBACK_MS is used and tighten the copy button.",
	},
	{
		kind: "assistant",
		id: 9401,
		duration: 4200,
		blocks: [
			{
				kind: "thinking",
				text: "I should grep for the constant, list the tool cards, then read the button before editing.",
			},
			{ kind: "text", text: "Searching the tree first." },
		],
	},
	{ ...readDoneTool, id: 9402, toolCallId: "call_tr_read" },
	{
		kind: "assistant",
		id: 9410,
		duration: 1800,
		blocks: [{ kind: "thinking", text: "Now the usages of the constant." }],
	},
	{ ...grepDoneTool, id: 9403, toolCallId: "call_tr_grep" },
	{ ...globDoneTool, id: 9404, toolCallId: "call_tr_glob" },
	{ ...editToolItem, id: 9405, toolCallId: "call_tr_edit" },
	{ ...bashErrorTool, id: 9406, toolCallId: "call_tr_bash_err" },
	{
		kind: "assistant",
		id: 9407,
		blocks: [
			{ kind: "text", text: "The type check failed; checking git state and re-running it." },
		],
	},
	{ ...bashDoneTool, id: 9408, toolCallId: "call_tr_bash" },
	{ ...bashRunningTool, id: 9409, toolCallId: "call_tr_bash_run" },
];

/**
 * A turn still in progress, between calls: reasoning, two settled calls with a message of
 * reasoning between them, and the model about to answer. The tail is what the Collapsed density
 * keeps open until the reply starts.
 */
const activeToolRunItems: ChatItem[] = [
	{ kind: "user", id: 9450, text: "Find where COPY_FEEDBACK_MS is used." },
	{
		kind: "assistant",
		id: 9451,
		duration: 2400,
		blocks: [{ kind: "thinking", text: "Read the button first, then grep for the constant." }],
	},
	{ ...readDoneTool, id: 9452, toolCallId: "call_ar_read" },
	{
		kind: "assistant",
		id: 9453,
		duration: 1200,
		blocks: [{ kind: "thinking", text: "Now the usages." }],
	},
	{ ...grepDoneTool, id: 9454, toolCallId: "call_ar_grep" },
];

/** The session seed mid-turn over `activeToolRunItems`: streaming, no reply yet. */
function seedActiveToolRun(display: Partial<DisplayPrefs>): void {
	setState({ ...screenSessionSeed, items: activeToolRunItems, live: idleLive, streaming: true });
	setState("display", display);
}

/** The steps of {@link toolRunItems} by assistant item id: the `timestamp` their captions are keyed by. */
const stepTimestamps: Readonly<Record<number, number>> = { 9401: 1000, 9410: 2000, 9407: 3000 };

/** {@link toolRunItems} with each tool-calling step's assistant message stamped. */
const stepCaptionItems: ChatItem[] = toolRunItems.map((item) =>
	item.kind === "assistant" && stepTimestamps[item.id] !== undefined
		? { ...item, timestamp: stepTimestamps[item.id] }
		: item,
);

/**
 * The captions the session wrote (`display.stepSummaries`), as the store keeps them: by step timestamp.
 * The last step is still running, so it has none yet.
 */
const stepCaptions: Record<string, string> = {
	"1000": "COPY_FEEDBACK_MS defined in copy-button.ts, used by 3 files",
	"2000": "Edit applied; tsc reports 2 type errors in CopyButton.tsx",
};

/** The session seed over the tool call turn, with the Appearance sheet's tool card choices applied. */
function seedToolRuns(display: Partial<DisplayPrefs>): void {
	setState({ ...screenSessionSeed, items: toolRunItems, live: idleLive, streaming: false });
	setState("display", display);
}

export default defineStory({
	id: "chat-transcript-transcript-stream",
	title: "TranscriptStream",
	component: {
		file: "apps/web/components/chat/transcript/TranscriptStream.tsx",
		export: "TranscriptStream",
	},
	variants: [
		{
			name: "Agent: running",
			description:
				"`variant` agent over a subagent's items: the first user message (the assignment) folds behind Show all, calls pair with their results, and a call without a result shows as running. No branch-from-here.",
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream
						items={subagentTranscriptItems("FixtureBuilder")}
						variant="agent"
						class="subagent-transcript"
					/>
				</div>
			),
		},
		{
			name: "Agent: short assignment",
			description: "An assignment that fits in a few lines is not folded, so there is no Show all.",
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream
						items={subagentTranscriptItems("FixtureBuilder.ChatMap")}
						variant="agent"
						class="subagent-transcript"
					/>
				</div>
			),
		},
		{
			name: "Session",
			description:
				"`variant` session over the main transcript: branch-from-here on user cards, nothing folded, and the live turn and working shimmer when streaming.",
			seed: { ...screenSessionSeed, items: screenItems, live: idleLive, streaming: false },
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: extension presenters",
			description:
				"Blocks extension transcript presenters draw other than in full: a `compact` call as its concise row, a `hidden` call not at all, a labelled call with its rows, and the kata plugin's todo reminder as `Kata plan <ref>` with one row per open task. Each row unfolds into the full card.",
			seed: {
				...screenSessionSeed,
				items: presentedTranscriptItems,
				live: idleLive,
				streaming: false,
			},
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: narration",
			description:
				"An assistant message whose second thinking block carries `narration: true` (Anthropic prose between tool calls). Blocks come from the store's `assistantBlocks`: the reasoning block folds under thinking, the narration reads as reply text, as in the TUI.",
			seed: {
				...screenSessionSeed,
				items: narrationItems,
				live: idleLive,
				streaming: false,
			},
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: thinking settling",
			description:
				"A reply whose reasoning is still streaming, with Expand Thinking Blocks off: the block is folded under a `thinking…` summary, as the settled card will draw it, so a quick block never flashes its text. Open it by hand before Finish message and it stays open on the settled card; Finish message settles the reply through `message_end`.",
			seed: () => seedThinkingStreaming({}),
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<div class="review-actions">
						<button type="button" onClick={settleThinking}>
							Finish message
						</button>
						<button type="button" onClick={() => seedThinkingStreaming({})}>
							Restart
						</button>
					</div>
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: thinking settling, expanded",
			description:
				"The same reply with Expand Thinking Blocks on: the streaming block is open and streams its text, and stays open through Finish message (`message_end`). Fold it by hand first and it stays folded on the settled card.",
			seed: () => seedThinkingStreaming({ expandThinkingBlocks: true }),
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<div class="review-actions">
						<button type="button" onClick={settleThinking}>
							Finish message
						</button>
						<button
							type="button"
							onClick={() => seedThinkingStreaming({ expandThinkingBlocks: true })}
						>
							Restart
						</button>
					</div>
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: embeds",
			description:
				"An assistant reply with embeds, each an `<img>` or `<iframe>` alone on its line: an image from a session file, a `data:` image at half width, a local page in a sandboxed frame (it runs its own script but has an opaque origin), and a remote page that waits for Load page. Each keeps a link that opens it in a new tab (a page's link downloads the file); a tag inside a sentence stays plain sanitized HTML.",
			seed: {
				...screenSessionSeed,
				items: embedItems,
				live: idleLive,
				streaming: false,
				settingValues: embedSettings,
			},
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream
						items={state.items}
						variant="session"
						embedSession={state.currentWorkspaceId}
					/>
				</div>
			),
		},
		{
			name: "Session: embeds that fail",
			description:
				"A missing image file, a `javascript:` source and a `file:` page. None loads: each shows its alt or title text (a link when the source can be opened) in a dashed box, and the layout holds.",
			seed: {
				...screenSessionSeed,
				items: embedFailureItems,
				live: idleLive,
				streaming: false,
				settingValues: embedSettings,
			},
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream
						items={state.items}
						variant="session"
						embedSession={state.currentWorkspaceId}
					/>
				</div>
			),
		},
		{
			name: "Session: embeds streaming",
			description:
				"A reply still streaming past an image embed: the image line draws once its block is settled and stays mounted as the text after it grows, while a tag still being typed at the end shows nothing, not a half tag.",
			seed: {
				...screenSessionSeed,
				items: [{ kind: "user", id: 1, text: "Show the coverage picture." }],
				live: { active: true, blocks: embedStreamingBlocks },
				streaming: true,
				settingValues: embedSettings,
			},
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream
						items={state.items}
						variant="session"
						embedSession={state.currentWorkspaceId}
					/>
				</div>
			),
		},
		{
			name: "Session: folded wait run",
			description:
				"The turn starts a build in the background and then waits four times, with assistant turns that draw nothing between the waits. The four calls fold into one wait card at the first (the build row's arrow jumps to the bash card that started it); the closing message ends the run.",
			seed: () => answerCalls({ getJobDetail: () => structuredClone(waitJobDetail) }),
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream items={waitRunItems} variant="session" />
				</div>
			),
		},
		{
			name: "Session: Activities panel open",
			description:
				"With the Activities panel open the main transcript hides the cards it shows as sections: the task call, the todo update, the backgrounded bash call and the whole wait run. The short bash call and the messages stay. Close restores them in place; the stream keeps its scroll position.",
			seed: () => {
				answerCalls({ getJobDetail: () => structuredClone(waitJobDetail) });
				openActivities();
			},
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<div class="review-actions">
						<button type="button" onClick={() => openActivities()}>
							Open Activities
						</button>
						<button type="button" onClick={closeDock}>
							Close
						</button>
					</div>
					<TranscriptStream items={activityCardItems} variant="session" />
				</div>
			),
		},
		{
			name: "Session: tool cards collapsed",
			description:
				"Tool Cards Collapsed in the Full layout: every call is a header-only card, specialised ones included. A click opens one; the running call stays open.",
			seed: () => seedToolRuns({ toolCards: "collapsed" }),
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: tool activity concise",
			description:
				"The SDK's Tool Activity set to Concise: one status row per call (clock, status, tool, intent, elapsed), as the TUI draws it. A click or Ctrl+O unfolds a row into the call's full card; a running call stays a row whose elapsed ticks.",
			seed: () => {
				seedToolRuns({ toolCards: "expanded" });
				// The transcript saw each settled call run: its row's elapsed.
				for (const item of state.items)
					if (item.kind === "tool" && item.status !== "running") noteCallElapsed(item, 4_200);
				setState("settingValues", { "display.toolActivity": "concise" });
			},
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: tool cards consolidated",
			description:
				"Tool Layout Consolidated with Tool Cards Expanded: each run of consecutive calls starts open with expanded cards, and a click on its summary row folds it. The first run folds the reasoning of the message before it (its text stays); the second run's running call stays visible until it finishes.",
			seed: () => seedToolRuns({ toolLayout: "consolidated" }),
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: tool cards consolidated, collapsed",
			description:
				"Tool Layout Consolidated with Tool Cards Collapsed: each run starts closed as one summary row; a click opens it to header-only cards that open on their own click, and the running call stays open.",
			seed: () => seedToolRuns({ toolCards: "collapsed", toolLayout: "consolidated" }),
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: active tool run, consolidated, collapsed",
			description:
				"A turn in progress with Tool Cards Collapsed in the Consolidated layout: the run stays open while its calls execute (new calls appear inside it) and across the reasoning between them; it folds to its summary row only once the reply starts. A click on the row keeps the user's choice.",
			seed: () => seedActiveToolRun({ toolCards: "collapsed", toolLayout: "consolidated" }),
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: step captions",
			description:
				"`display.stepSummaries` in the Full layout: the tiny model's one-line caption of each tool-calling step draws under the step's last call (the read, then the failing bash call that ends the second step). The last step is still running and has none yet; the caption arrives as a `step_summary` frame and a reload primes it from history.",
			seed: () => {
				setState({
					...screenSessionSeed,
					items: stepCaptionItems,
					live: idleLive,
					streaming: false,
					stepSummaries: stepCaptions,
				});
			},
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: active tool run, full, collapsed",
			description:
				"A turn in progress with Tool Cards Collapsed in the Full layout: every card is header-only except the most recent call, which stays open after it settles and folds when the assistant's next message starts.",
			seed: () => seedActiveToolRun({ toolCards: "collapsed", toolLayout: "full" }),
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: step captions, consolidated",
			description:
				"The same captions in the Consolidated layout: each caption follows its step's last call inside the open run, and a run that Tool Cards Collapsed leaves closed shows none until it is opened.",
			seed: () => {
				setState({
					...screenSessionSeed,
					items: stepCaptionItems,
					live: idleLive,
					streaming: false,
					stepSummaries: stepCaptions,
				});
				setState("display", { toolLayout: "consolidated" });
			},
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: tool cards expanded, 10 rows",
			description:
				"Tool cards Expanded with the Rows choice at 10: output past 10 rows hides behind a Show hidden lines button (the tail for bash and eval, the head for read; Ctrl+O shows all).",
			seed: () => seedToolRuns({ toolCards: "expanded", toolRows: "10" }),
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: job notify output and extension messages",
			description:
				"A `bash` call starts the dev server with `notify`; the lines it reported draw as a job notify card (its command comes from the call's card, and the arrow jumps there). Two extension messages follow, the second kept out of the model's context.",
			seed: {
				...screenSessionSeed,
				items: notifyTranscriptItems,
				live: idleLive,
				streaming: false,
			},
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
		{
			name: "Session: job notify output, Activities panel open",
			description:
				"The open Activities panel shows the backgrounded dev server as a section, so the transcript hides its bash card: the notify card keeps the job's command but offers no jump. Close brings the card and the arrow back.",
			seed: () => {
				setState({
					...screenSessionSeed,
					items: notifyTranscriptItems,
					live: idleLive,
					streaming: false,
				});
				openActivities();
			},
			render: () => (
				<div class="ds-frame ds-frame-tall ds-frame-column">
					<div class="review-actions">
						<button type="button" onClick={() => openActivities()}>
							Open Activities
						</button>
						<button type="button" onClick={closeDock}>
							Close
						</button>
					</div>
					<TranscriptStream items={state.items} variant="session" />
				</div>
			),
		},
	],
});
