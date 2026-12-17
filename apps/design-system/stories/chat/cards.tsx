import { createSignal, Show } from "solid-js";
import { AdvisorCard } from "../../../web/components/chat/transcript/cards/AdvisorCard";
import { AssistantCard } from "../../../web/components/chat/transcript/cards/AssistantCard";
import { CompactionCard } from "../../../web/components/chat/transcript/cards/CompactionCard";
import { NoticeCard } from "../../../web/components/chat/transcript/cards/NoticeCard";
import { UserCard } from "../../../web/components/chat/transcript/cards/UserCard";
import { UserCommandCard } from "../../../web/components/chat/transcript/cards/UserCommandCard";
import { ToolCard } from "../../../web/components/chat/tools/ToolCard";
import { ToolRunRow } from "../../../web/components/chat/transcript/cards/ToolRunRow";
import { groupToolRuns } from "../../../web/chat/tool-runs";
import { StreamingBlock } from "../../../web/components/chat/transcript/StreamingBlock";
import { StatusSegment } from "../../../web/components/chat/status/StatusSegment";
import type { ImageArg } from "#lib/wire/protocol";
import { setState } from "../../../web/state";
import type { ChatItem } from "../../../web/state";
import {
	chatAdvisorBlockerItem,
	chatAdvisorItem,
	chatAssistantCitationsItem,
	chatAssistantEndsTurnItem,
	chatAssistantErrorItem,
	chatAssistantItem,
	chatAssistantRecoveredItem,
	chatAssistantRichBlocksItem,
	chatAssistantStampedItem,
	chatCitationRefs,
	chatAssistantStreamingItem,
	chatAssistantThinkingItem,
	chatBashItems,
	chatCompactionItems,
	chatFailedBashTool,
	chatEditTool,
	chatNoticeItems,
	chatReadTool,
	chatRichBlocksWorkspace,
	chatRunningBashTool,
	chatStreamingBlock,
	chatStreamingRichBlock,
	chatThinking,
	chatUserImagesItem,
	chatUserRichTextItem,
	chatUserFollowUpItem,
	chatUserItem,
	chatUserLongItem,
	chatTokenUsageSettingsModel,
	chatTurnSummary,
	chatUsageOffSettingsModel,
} from "../../fixtures/chat";
import { sessionGraphBranches, sessionGraphPage } from "../../fixtures/dialogs";
import { genericDoneTool } from "../../fixtures/tools";
import { defineStory } from "../../registry";
import type { Story } from "../../registry";
import { answerCalls, answerRoutes } from "../../session";

/**
 * The session behind a card's turn actions: a ready, connected session that rewinds past the
 * prompt (one turn, so the toast offers Undo), undoes it, resolves the turn for Rewind to here…
 * and Fork from here, and accepts the resent prompt of a Retry.
 */
const answerTurnActions = () => {
	setState({ connected: true, readyAt: Date.now() });
	answerCalls({
		rewindTurn: () => ({
			revision: sessionGraphPage.revision,
			editorText: chatUserItem.text,
			entryId: "n06",
			previousLeafId: "n07",
			rewoundTurns: 1,
			moved: true,
		}),
		findTurnEntry: () => ({ entryId: "n06" }),
		getSessionGraph: () => sessionGraphPage,
		getSessionBranches: () => sessionGraphBranches,
		navigateTree: () => ({
			revision: sessionGraphPage.revision,
			previousLeafId: "n07",
			rewoundTurns: 1,
			moved: true,
		}),
		fork: () => ({
			cancelled: false,
			sessionFile: "/tmp/omp/sessions/omp-web/2026-10-09T10-12-40.jsonl",
			previousSessionFile: "/tmp/omp/sessions/omp-web/2026-10-09T08-12-40.jsonl",
		}),
		prompt: () => undefined,
	});
};

/**
 * Host for UserCard: the real card reports thumbnail clicks through onZoom, so
 * this shows what the transcript host receives for the clicked attachment.
 */
const UserWithZoom = (props: {
	user: Extract<ChatItem, { kind: "user" }>;
	branchable?: boolean;
	fold?: boolean;
}) => {
	const [zoomed, setZoomed] = createSignal<ImageArg | null>(null);
	return (
		<>
			<UserCard
				user={props.user}
				onZoom={setZoomed}
				branchable={props.branchable}
				fold={props.fold}
			/>
			<Show when={zoomed()}>
				{(img) => <div class="msg-notice">Zoom requested: {img().mimeType}</div>}
			</Show>
		</>
	);
};

const settledRun = groupToolRuns([
	chatAssistantThinkingItem,
	chatReadTool,
	chatEditTool,
	chatFailedBashTool,
])[0]!;
const runningRun = groupToolRuns([chatReadTool, chatRunningBashTool])[0]!;
const noWaitRuns = new Map();

const stories: Story[] = [
	defineStory({
		id: "chat-transcript-cards-user-card",
		title: "UserCard",
		component: {
			file: "apps/web/components/chat/transcript/cards/UserCard.tsx",
			export: "UserCard",
		},
		seed: answerTurnActions,
		variants: [
			{
				name: "Text prompt",
				description:
					"Hover (or long press on touch) shows Copy, Edit & resend, Retry turn, Rewind to here… and Fork from here: the prompt's message timestamp names its turn. Edit and Retry stop a running response and drop its queue before rewinding.",
				render: () => <UserWithZoom user={chatUserItem} />,
			},
			{
				name: "Prompt with two images",
				description: "Click a thumbnail to see the zoom request the host receives.",
				render: () => <UserWithZoom user={chatUserImagesItem} />,
			},
			{
				name: "Rich-text prompt chips",
				description:
					"A prompt written in the TUI keeps its chips: `image #1` opens the zoom host, `paste #1` expands in place, and the model tag shows the name. The image drawn inline is not repeated in the thumbnail row.",
				render: () => <UserWithZoom user={chatUserRichTextItem} />,
			},
			{
				name: "Agent follow-up, no turn",
				description:
					"An agent-attributed follow-up carries no turn stamp: only Copy and Fork from here (which opens the session tree filtered by the text) show.",
				render: () => <UserWithZoom user={chatUserFollowUpItem} />,
			},
			{
				name: "Long brief, folded",
				description:
					"The agent view's assignment: `fold` clamps the text to about eight lines behind a Show all toggle. The session actions are hidden (`branchable` false), since a subagent transcript is not a branchable session.",
				render: () => <UserWithZoom user={chatUserLongItem} fold branchable={false} />,
			},
			{
				name: "Long brief, not folded",
				description: "The main session's card: the same text in full, with its actions on hover.",
				render: () => <UserWithZoom user={chatUserLongItem} />,
			},
		],
	}),
	defineStory({
		id: "chat-transcript-cards-assistant-card",
		title: "AssistantCard",
		component: {
			file: "apps/web/components/chat/transcript/cards/AssistantCard.tsx",
			export: "AssistantCard",
		},
		seed: answerTurnActions,
		variants: [
			{
				name: "Settled answer with markdown",
				render: () => <AssistantCard assistant={chatAssistantItem} thinking={false} />,
			},
			{
				name: "Attachment citations",
				description:
					"A reply citing `$$IMG1$$`, `$$ATT1$$` and `$$MDL1$$` draws chips after sanitizing: hover previews the image or the kept paste, the image chip opens the lightbox, and an unresolved token (`$$IMG9$$`) stays text. A token inside a code span stays source.",
				render: () => <AssistantCard assistant={chatAssistantCitationsItem} thinking={false} />,
			},
			{
				name: "Rich reply blocks",
				description:
					"Steps, a diff fence, stat tiles, a callout and an inference badge, as the SDK's prompt invites them. A `path:line` chip downloads its file from the attached session through the jailed download route and reports by toast.",
				seed: () => {
					setState({ currentWorkspaceId: chatRichBlocksWorkspace });
					answerRoutes({
						[`GET /ctl/sessions/${chatRichBlocksWorkspace}/download`]: () =>
							new Response("export function QueueBar() {}\n", {
								headers: { "content-type": "application/octet-stream" },
							}),
					});
				},
				render: () => <AssistantCard assistant={chatAssistantRichBlocksItem} thinking={false} />,
			},
			{
				name: "Turn actions",
				description:
					"In the session's own transcript (`turnActions`), an answer with a message timestamp offers Retry turn (stops the response, resends the last prompt before it), Rewind to here… and Fork from here (a new session file) beside Copy.",
				render: () => (
					<AssistantCard
						assistant={{ ...chatAssistantItem, timestamp: Date.parse("2026-10-09T09:41:30Z") }}
						thinking={false}
						turnActions
					/>
				),
			},
			{
				name: "Thinking with measured time",
				description:
					"A finished thinking block shows how long the model spent on it, live while the turn streams and again when the reply is reloaded from history (`ThinkingContent.duration`). A block the SDK did not time keeps the plain label.",
				render: () => <AssistantCard assistant={chatAssistantThinkingItem} thinking />,
			},
			{
				name: "Thinking folded in",
				render: () => <AssistantCard assistant={chatAssistantThinkingItem} thinking={false} />,
			},
			{
				name: "Still streaming",
				render: () => <AssistantCard assistant={chatAssistantStreamingItem} thinking />,
			},
			{
				name: "Interrupted by Stop",
				description: "A turn the user stopped ends with an Interrupted footer.",
				render: () => (
					<AssistantCard assistant={{ ...chatAssistantItem, interrupted: true }} thinking={false} />
				),
			},
			{
				name: "Provider request failed",
				description:
					"An errored turn names the failure layer and shows the provider message plus the support facts: HTTP status, request id, provider retries and the longest stream stall.",
				render: () => <AssistantCard assistant={chatAssistantErrorItem} thinking={false} />,
			},
			{
				name: "Recovered after retry",
				description:
					"An attempt an automatic retry recovered keeps its row as a note: the failure layer, how the retry recovered it and the model it moved to.",
				render: () => <AssistantCard assistant={chatAssistantRecoveredItem} thinking={false} />,
			},
			{
				name: "Turn usage line, default items",
				description:
					"The SDK default items (turn time, tokens and cost) draw one line under the reply that ends the turn: 9.2s · 22k tok · $0.04 this turn. Hover shows the exact prompt and output counts.",
				render: () => (
					<AssistantCard
						assistant={chatAssistantEndsTurnItem}
						thinking={false}
						meta={{ turnSummary: chatTurnSummary }}
					/>
				),
			},
			{
				name: "All usage items",
				description:
					"With every item selected, the request row draws under the answer (completion stamp, prompt-to-request time, request duration, tokens, cache, TTFT, cost and speed) and the turn totals draw below it.",
				seed: { settingsModel: chatTokenUsageSettingsModel },
				render: () => (
					<AssistantCard
						assistant={chatAssistantEndsTurnItem}
						thinking={false}
						meta={{ turnMs: 9200, turnSummary: chatTurnSummary }}
					/>
				),
			},
			{
				name: "Usage lines off",
				description:
					"With display.usage.enabled off, neither the request row nor the turn line draws.",
				seed: { settingsModel: chatUsageOffSettingsModel },
				render: () => (
					<AssistantCard
						assistant={chatAssistantEndsTurnItem}
						thinking={false}
						meta={{ turnMs: 9200, turnSummary: chatTurnSummary }}
					/>
				),
			},
		],
	}),
	defineStory({
		id: "chat-transcript-cards-user-command-card",
		title: "UserCommandCard",
		component: {
			file: "apps/web/components/chat/transcript/cards/UserCommandCard.tsx",
			export: "UserCommandCard",
		},
		variants: [
			{
				name: "Done, exit 0",
				render: () => <UserCommandCard item={chatBashItems[0]!} />,
			},
			{
				name: "Running, output streaming",
				render: () => <UserCommandCard item={chatBashItems[1]!} />,
			},
			{
				name: "Python $$, dimmed",
				render: () => <UserCommandCard item={chatBashItems[2]!} />,
			},
			{
				name: "Non-zero exit, truncated",
				render: () => <UserCommandCard item={chatBashItems[3]!} />,
			},
		],
	}),
	defineStory({
		id: "chat-transcript-cards-compaction-card",
		title: "CompactionCard",
		component: {
			file: "apps/web/components/chat/transcript/cards/CompactionCard.tsx",
			export: "CompactionCard",
		},
		variants: [
			{
				name: "Completed with summary",
				render: () => <CompactionCard item={chatCompactionItems[0]!} />,
			},
			{
				name: "Aborted, will retry",
				render: () => <CompactionCard item={chatCompactionItems[1]!} />,
			},
		],
	}),
	defineStory({
		id: "chat-transcript-cards-notice-card",
		title: "NoticeCard",
		component: {
			file: "apps/web/components/chat/transcript/cards/NoticeCard.tsx",
			export: "NoticeCard",
		},
		variants: [
			...chatNoticeItems.map((item) => ({
				name: `Level ${item.level}`,
				render: () => <NoticeCard item={item} />,
			})),
			{
				name: "Forwarded command reply",
				description: "The reply is headed by the command it answers, so it reads as its result.",
				render: () => (
					<NoticeCard
						item={{
							kind: "notice",
							id: 54,
							level: "info",
							command: "/add-dir",
							message: "Added /home/joshua/shared to the workspace.",
						}}
					/>
				),
			},
			{
				name: "Long forwarded reply collapses",
				description:
					"A reply over 6 lines or 400 characters collapses behind its first line; the command header stays visible.",
				render: () => (
					<NoticeCard
						item={{
							kind: "notice",
							id: 55,
							level: "info",
							command: "/security",
							message: Array.from(
								{ length: 9 },
								(_, n) => `Scan ${n + 1}: 0 findings in apps/web/module-${n + 1}.ts`,
							).join("\n"),
						}}
					/>
				),
			},
			{
				name: "Saved /handoff --local brief",
				description:
					"The SDK's saved continuation brief: the notice names the host path, and the download action asks the session for that file through the jailed download route.",
				render: () => (
					<NoticeCard
						item={{
							kind: "notice",
							id: 56,
							level: "info",
							command: "/handoff",
							download: "handoff-brief",
							message:
								"Local handoff: /home/joshua/.omp/sessions/-home-joshua-src-omp-web/2026-08-14T09-12-04/brief.md\nReview it, then use /new in the same workspace and attach that file. No model was called; the original session is unchanged.",
						}}
					/>
				),
			},
		],
	}),
	defineStory({
		id: "chat-transcript-cards-advisor-card",
		title: "AdvisorCard",
		component: {
			file: "apps/web/components/chat/transcript/cards/AdvisorCard.tsx",
			export: "AdvisorCard",
		},
		variants: [
			{
				name: "Expanded, mixed severity",
				description: "Expanded (the default): every note shows under the header.",
				seed: () => setState("display", "advisor", "expanded"),
				render: () => <AdvisorCard item={chatAdvisorItem} />,
			},
			{
				name: "Expanded, blocker from a named advisor",
				seed: () => setState("display", "advisor", "expanded"),
				render: () => <AdvisorCard item={chatAdvisorBlockerItem} />,
			},
			{
				name: "Collapsed, mixed severity",
				description:
					"Collapsed: the one-line header alone. Click it to open this card; the card closes again with another click, and a preference change resets it.",
				seed: () => setState("display", "advisor", "collapsed"),
				render: () => <AdvisorCard item={chatAdvisorItem} />,
			},
			{
				name: "Collapsed, blocker count in the header",
				description: "Ctrl+O (tool output expanded) does not open an advisor card.",
				seed: () => {
					setState("toolsExpanded", true);
					setState("display", "advisor", "collapsed");
				},
				render: () => <AdvisorCard item={chatAdvisorBlockerItem} />,
			},
		],
	}),
	defineStory({
		id: "chat-tools-tool-card",
		title: "ToolCard",
		component: { file: "apps/web/components/chat/tools/ToolCard.tsx", export: "ToolCard" },
		variants: [
			{ name: "read (dedicated renderer)", render: () => <ToolCard item={chatReadTool} /> },
			{ name: "bash running", render: () => <ToolCard item={chatRunningBashTool} /> },
			{ name: "edit (diff renderer)", render: () => <ToolCard item={chatEditTool} /> },
			{ name: "bash failed", render: () => <ToolCard item={chatFailedBashTool} /> },
			{
				name: "Collapsed mode (read)",
				description:
					"Tool cards Collapsed: even the dedicated renderers draw header-only and open on click.",
				seed: () => setState("display", { toolCards: "collapsed" }),
				render: () => <ToolCard item={chatReadTool} />,
			},
			{
				name: "Collapsed mode (bash running)",
				description: "A running call stays open.",
				seed: () => setState("display", { toolCards: "collapsed" }),
				render: () => <ToolCard item={chatRunningBashTool} />,
			},
			{
				name: "Unknown tool (generic fallback)",
				render: () => <ToolCard item={genericDoneTool} />,
			},
		],
	}),
	defineStory({
		id: "chat-transcript-cards-tool-run-row",
		title: "ToolRunRow",
		component: {
			file: "apps/web/components/chat/transcript/cards/ToolRunRow.tsx",
			export: "ToolRunRow",
		},
		variants: [
			{
				name: "Expanded cards (open by default)",
				description:
					"Consolidated tool layout with Tool Cards Expanded: the run starts open, with the thinking folded from the message before it, expanded cards, and the err/req/duration/turns meta. Clicking the summary row folds it.",
				render: () => <ToolRunRow run={settledRun} waitRuns={noWaitRuns} />,
			},
			{
				name: "Closed (collapsed cards)",
				description:
					"Tool Cards Collapsed starts the run closed: one row per run, counted by tool, with the thinking and meta folded. Clicking the row opens it to header-only cards.",
				seed: () => setState("display", { toolCards: "collapsed", toolLayout: "consolidated" }),
				render: () => <ToolRunRow run={settledRun} waitRuns={noWaitRuns} />,
			},
			{
				name: "Active run (collapsed cards)",
				description:
					"The transcript's active run with Tool Cards Collapsed: it stays open, its settled calls as header-only cards, until the run ends and the assistant's reply starts. A click on the row folds it and keeps that choice.",
				seed: () => setState("display", { toolCards: "collapsed", toolLayout: "consolidated" }),
				render: () => <ToolRunRow run={settledRun} waitRuns={noWaitRuns} active />,
			},
			{
				name: "Running call under a closed run",
				description:
					"With Tool Cards Collapsed the run stays closed, but a call that is still running shows open under its row, and folds back in when it finishes.",
				seed: () => setState("display", { toolCards: "collapsed", toolLayout: "consolidated" }),
				render: () => <ToolRunRow run={runningRun} waitRuns={noWaitRuns} />,
			},
			{
				name: "Open (Ctrl+O), collapsed cards",
				description:
					"Show-everything with Tool Cards Collapsed in the Consolidated layout: Ctrl+O opens the run and its cards, so every body shows as in the Expanded density.",
				seed: () => {
					setState("display", { toolCards: "collapsed", toolLayout: "consolidated" });
					setState("toolsExpanded", true);
				},
				render: () => <ToolRunRow run={settledRun} waitRuns={noWaitRuns} />,
			},
		],
	}),
	defineStory({
		id: "chat-transcript-streaming-block",
		title: "StreamingBlock",
		component: {
			file: "apps/web/components/chat/transcript/StreamingBlock.tsx",
			export: "StreamingBlock",
		},
		variants: [
			{ name: "Streaming answer", render: () => <StreamingBlock block={chatStreamingBlock} /> },
			{ name: "Streaming thinking", render: () => <StreamingBlock block={chatThinking} /> },
			{
				name: "Rich blocks while streaming",
				description:
					"The settled callout is a frozen segment; the tab group still being written is the tail, drawn whole every frame with each panel under its label, and becomes a tab strip once it settles. Its chip is a label here: the host passes no `onFileChip`.",
				render: () => <StreamingBlock block={chatStreamingRichBlock} />,
			},
			{
				name: "Citation while streaming",
				description:
					"A live tail with the session citation table: `$$IMG1$$` and `$$ATT1$$` are chipped after each sanitized render, and a token still being written stays text until it closes.",
				render: () => (
					<StreamingBlock
						block={{
							text: "The type error in $$IMG1$$ is the one from $$ATT1$$, and $$IMG",
						}}
						refs={chatCitationRefs}
					/>
				),
			},
		],
	}),
	defineStory({
		id: "chat-status-segment",
		title: "StatusSegment",
		component: {
			file: "apps/web/components/chat/status/StatusSegment.tsx",
			export: "StatusSegment",
		},
		variants: [
			{
				name: "Plain segment",
				render: () => <StatusSegment title="Switch model">claude-opus-5.5</StatusSegment>,
			},
			{
				name: "Active segment",
				render: () => (
					<StatusSegment active title="Queued follow-ups" ariaLabel="Queued follow-ups">
						2 queued
					</StatusSegment>
				),
			},
			{
				name: "Badge variant",
				render: () => (
					<StatusSegment class="badge goal-badge" title="Goal progress">
						goal 2/5
					</StatusSegment>
				),
			},
			{
				name: "Session name",
				render: () => (
					<StatusSegment class="session-name" title="Rename session">
						retry-badge-queue
					</StatusSegment>
				),
			},
		],
	}),
];

export default stories;
