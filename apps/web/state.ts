import type { BackgroundJob } from "./chat/background-job";
import type { TurnErrorDetail } from "./chat/turn-error";
import { reconcileBackgroundCards } from "./store/background-cards";
import { type ActivitiesSlice, createActivitiesState } from "./store/slices/activities";
import { restoreDockLayout } from "./store/dock";
import { readDockWidth } from "./prefs/dock";
import { reloadThemes } from "./store/themes";
import { loadDisplayPrefs } from "./prefs/display";
import { currentThemeSelection, type ThemeSelection } from "./prefs/theme";
import type { ThemesPayload } from "#lib/themes/types";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { AdvisorCatchupState, AdvisorItem } from "./store/slices/advisor";
import type { RichTextPart } from "@oh-my-pi/pi-wire";
import type { AgentMessageItem } from "./store/slices/agent-message";
import type { CustomMessageItem } from "./store/slices/custom-message";
import type { JobNotifyItem } from "./store/slices/job-notify";
import type { UsageReport } from "@oh-my-pi/pi-ai";
import type { AudioAttachment } from "./prompt/audio";
import type { TextAttachment } from "./prompt/attachments";
import { batch } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import {
	OMP_PROTO,
	DELTA_SEQ_START,
	CLIENT_RING_CAP,
	CLIENT_KEEPALIVE_MS,
	CLIENT_SILENCE_DEADLINE_MS,
	daemonsKey,
	isRingedFrameType,
	isSessionScopedFrameType,
	stepSummaryKey,
} from "#lib/wire/protocol";
import type {
	AvailableSlashCommand,
	RosterEntry,
	DaemonInfo,
	SessionStatus,
	SessionListEntry,
	ImageArg,
	ModelBrowserEntry,
	ModelPresetDetail,
	ModelPresetEdits,
	PublicProviderProfile,
	RegisteredProject,
	ServerFrame,
	SettingsModel,
	WebSessionState,
	WebSessionStats,
	WireGithubWatch,
	WireNoticeDownload,
	WireToolLive,
	WireTranscriptPresentation,
} from "#lib/wire/protocol";
import {
	BROWSER_REDIAL_CLOSE,
	browserCloseFromCode,
	browserSocketUrl,
	parseServerMessage,
	reconnectDelayMs,
} from "#lib/wire/browser-socket";
import {
	LOOPBACK_RECONNECT_BACKOFF_MAX_MS,
	RECONNECT_BACKOFF_MAX_MS,
} from "#lib/wire/callback-protocol";
import { isLoopbackHostname } from "#lib/runtime/browser-guard";
import { featurePreferences } from "./features/preferences";
import { clearUnread, markUnread, pruneUnread } from "./fleet-ui/unread";
import { isInSplitPane, isSplitPane } from "./store/split-pane";
import type { UsageLike } from "./usage/usage";
import { createHistoryBuilder } from "./chat/history-items";
import { createWireRefTable, type WireRefTable } from "./chat/wire-refs";
import { keepUnchangedPrefix } from "./chat/history-reconcile";
import { SeqWindow } from "./store/seq-window";
import { COLLAB_OFF } from "./store/slices/collab";
import {
	announce,
	appendBashChunk,
	applyEvent,
	clearPendingDeltas,
	nextChatId,
	pendingEphemeral,
	resetChatIds,
	settleRunningTools,
	scheduleFlush,
	pushNotice,
} from "./store/chat";
import {
	cancelUiRequest,
	clearWaitingUiRequests,
	closeUiRequest,
	dropUiGiven,
	queueUiRequest,
	showUiRequest,
} from "./store/modals";
import {
	resetPendingProjects,
	deletePendingIds,
	resumeRestartedSessions,
	settleAddProject,
	settleProjectBranches,
	settleWorkspaceCreate,
} from "./store/projects";
import { clearUserStopped, isUserStopped, reconcileUserStopped } from "./store/user-stopped";
import {
	checkSession,
	expireSession,
	subscribeAuth,
	type AuthSnapshot,
	type AuthStatus,
} from "./store/auth";
import { applySettingsModel, settingsAttached } from "./store/settings";
import { groupWorkspaces, type WorkspaceGroups } from "./fleet-ui/workspace-sessions";
import {
	resetPendingSessionsFiles,
	settleWorkspaceSessions,
	settleFiles,
	resetPendingSpawns,
	settleSessions,
	settleSpawned,
	notifySession,
	switchToSession,
} from "./store/roster";
import { currentNotifyPermission, outcomeNotice } from "./store/notify";
import { pushToast, type ToastAction } from "./store/toasts";
import { parseRoute } from "./store/route";
import {
	attachSession,
	call,
	clientId,
	pendingAttachTarget,
	pushDebug,
	rejectPendingAttach,
	rejectPendingCalls,
	rejectPendingDaemons,
	resumeParkedMutations,
	retryNotAttachedCalls,
	settleAttachedFrame,
	setConnected,
	acknowledgeCommand,
	refuseCommand,
	rejectOutbound,
	resendUnsettled,
	resetUplink,
	setUplink,
	settleAttachResult,
	settleDaemonControl,
	settleDaemonLogs,
	settleAttachmentState,
	settleCallResult,
} from "./store/transport";
import { createReviewState, resetReviewState } from "./store/slices/review";
import {
	applyBtwEphemeralDelta,
	createBtwNotesState,
	createBtwState,
	type BtwNoteItem,
} from "./store/slices/btw";
import { applyAsideHandBack } from "./store/aside";
import {
	applyBtwNoteDelta,
	applyBtwRecordFrame,
	clearBtwNotes,
	loadBtwNotes,
	withBtwNotes,
} from "./store/btw-notes";
import { createGoalState } from "./store/slices/goals";
import { createIntegrationState, skillsPatch } from "./store/slices/integrations";
import { createResumeState } from "./store/resume";
import { createCompactionState } from "./store/compaction";
import {
	applySubagentLifecycle,
	applySubagentProgress,
	clearSubagentTranscripts,
	createWorkersState,
	requestRosterRefresh,
} from "./store/subagents";
import { ReactiveMap } from "./subagents/reactive-map";
import { applyJobWidgets, clearJobWidgets } from "./store/job-widgets";
import {
	createTerminalState,
	notifyTerminalExit,
	notifyTerminalOutput,
	terminalOutputOf,
} from "./store/terminal";
import { createJobWidgetsState } from "./store/slices/job-widgets";
import {
	createBrowserUiState,
	endBrowserUiRequest,
	receiveBrowserUiRequest,
	resetBrowserUiRequests,
} from "./store/browser-ui";

// ---------------------------------------------------------------------------
// Shared model vocabulary (types stay here so the store init and every
// caller keep importing them from "../state"). The ~50 exported ACTIONS live
// in apps/web/store/<domain>.ts and are re-exported at the bottom of this file, so
// call sites are byte-identical.
// ---------------------------------------------------------------------------
export type Block = {
	kind: "text" | "thinking";
	text: string;
	/** Thinking only: how long the model spent on the block (ms, `ThinkingContent.duration`), when the SDK measured it. */
	duration?: number;
	/**
	 * Thinking only: the user's own open/closed choice for the block, made while it streamed and
	 * carried onto the settled block. Absent follows `display.expandThinkingBlocks`.
	 */
	open?: boolean;
};
/** What the transcript pane shows for a session switch (see `state.transcriptPhase`). */
export type TranscriptPhase = "idle" | "waking" | "attaching" | "loaded" | "failed";
export type ToolStatus = "running" | "done" | "error" | "interrupted";
export type BashItem = {
	kind: "bash";
	id: number;
	command: string;
	dimmed: boolean;
	/** "python" for $/$$ items; the same card/streaming path as bang-shell. */
	lang: "bash" | "python";
	status: "running" | "done";
	output: string;
	exitCode: number | null;
	truncated: boolean;
	/** How an extension transcript presenter draws the run (`chat/presentation.ts`); absent = in full. A change replaces the item. */
	presentation?: WireTranscriptPresentation;
};
/** One open todo of a reminder (the SDK's `TodoItem` as the event carries it). */
export interface ReminderTodo {
	content: string;
	status: string;
}
/**
 * The agent stopped with open todos and the session reminded it (`todo_reminder`). Live only: the
 * session keeps no entry for it, so a history load drops it, as the TUI's reminder.
 */
export type TodoReminderItem = {
	kind: "todoReminder";
	id: number;
	todos: ReminderTodo[];
	attempt: number;
	maxAttempts: number;
	/** How an extension transcript presenter draws the reminder (`chat/presentation.ts`); absent = in full. */
	presentation?: WireTranscriptPresentation;
};
export type CompactionItem = {
	kind: "compaction";
	id: number;
	action: string;
	summary?: string;
	tokensBefore?: number;
	tokensAfter?: number;
	method?: string;
	warning?: string;
	timestamp?: number;
	skipped: boolean;
	aborted: boolean;
	willRetry: boolean;
	errorMessage?: string;
};
export type ChatItem =
	| {
			kind: "user";
			id: number;
			text: string;
			images?: ImageArg[];
			/** Authored prompt atoms (image, paste, model tag, skill, mention, secret); absent for a plain text prompt. */
			richText?: readonly RichTextPart[];
			timestamp?: number;
	  }
	| {
			kind: "assistant";
			id: number;
			blocks: Block[];
			usage?: UsageLike;
			ttft?: number;
			duration?: number;
			/** Epoch ms the session stamped at message_end; the usage row's `request.stamp` and the end of its `request.delta`. */
			completedAt?: number;
			/** The message's own `timestamp` (epoch ms): with the role, it names the turn a turn action acts on. */
			timestamp?: number;
			/** Stop aborted this turn; the card shows an Interrupted footer. */
			interrupted?: boolean;
			/** The turn ended in an error: the card shows the failure layer, message and support facts (chat/turn-error.ts). */
			error?: TurnErrorDetail;
			/** How the message stopped (AssistantMessage.stopReason); any value but `toolUse` ends the turn and draws its tally (chat/turn-usage.ts). */
			stopReason?: string;
			/** `provider/model` that answered; a change of it explains the next turn's cold cache (chat/turn-usage.ts). */
			model?: string;
			/** The session's citation table at the time this reply arrived (`chat/wire-refs.ts`); a subagent transcript carries its own. */
			wireRefs?: WireRefTable;
	  }
	| {
			kind: "tool";
			id: number;
			toolCallId: string;
			name: string;
			args: unknown;
			status: ToolStatus;
			/** Epoch ms the call started, on the session's clock: the `completedAt` of the assistant message that made the call, live and on a history load (absent before the SDK stamped it). */
			startedAt?: number;
			output: string;
			images?: ImageArg[];
			/** Settled result details (edit diff, todo phase snapshot, file counts), so the card shows the call as it was; absent until settled. */
			details?: unknown;
			/** Live status of a running eval/wait call (frame `live`), with the arrival time so clocks can advance; dropped once the call settles. */
			live?: WireToolLive & { at: number };
			/** Actions run watch a `github` call reported last (frame `watch`): the running card's, and the settled card's when the call ended with no `details.watch` (an aborted watch). A settled call otherwise reads `details.watch` (chat/github-watch.ts). */
			watch?: WireGithubWatch;
			/** The background job a returned bash/eval/task call stays parked on (chat/background-job.ts); absent for every other call. */
			background?: BackgroundJob;
			/** A bash or ask call the model is still writing, or has finished writing and the loop has not started: `args.command`/`args.html` is the head the wire carried so far, and `tool_execution_start` makes the card the real one in place. */
			pending?: true;
			/** How an extension transcript presenter draws the call (`chat/presentation.ts`): set at `tool_execution_start`, replaced at `tool_execution_end`; absent = as `display.toolActivity` says. */
			presentation?: WireTranscriptPresentation;
	  }
	| BashItem
	| TodoReminderItem
	| CompactionItem
	| AdvisorItem
	| { kind: "guestPrompt"; id: number; from: string; text: string }
	| AgentMessageItem
	| JobNotifyItem
	| CustomMessageItem
	| {
			kind: "notice";
			id: number;
			level: string;
			message: string;
			command?: string;
			/** The session saved a file this notice names (`downloadHandoffBrief`); the card offers it as a download. */
			download?: WireNoticeDownload;
	  }
	| BtwNoteItem;

export type ToolItem = Extract<ChatItem, { kind: "tool" }>;

export interface BashResultLike {
	output: string;
	exitCode: number;
	cancelled?: boolean;
	timedOut?: boolean;
	truncated?: boolean;
}

export type DebugLevel = "info" | "warn" | "error";

/** One client-side transport lifecycle event for the Debug panel. */
export interface DebugEntry {
	ts: number;
	level: DebugLevel;
	source: "transport" | "command" | "roster";
	message: string;
}

/** Tracked subagent, maintained from subagent_lifecycle/subagent_progress frames. */
export interface SubagentInfo {
	id: string;
	index: number;
	agent: string;
	description?: string;
	task?: string;
	status: string;
	lastUpdate: number;
	/** toolCallId of the task call that spawned this subagent (SDK payload field). */
	parentToolCallId?: string;
	/** Raw SDK AgentProgress record, merged across delta frames (U02 coalescing). */
	progress?: Record<string, unknown>;
	startedAt?: number;
	endedAt?: number;
}

const ACTIVE_SUBAGENT_STATUSES = new Set(["pending", "started", "running"]);

/** True while the subagent is in flight; terminal statuses collapse the strip. */
export function isActiveSubagent(sub: SubagentInfo): boolean {
	return ACTIVE_SUBAGENT_STATUSES.has(sub.status);
}

const LIVE_DAEMON_STATES = new Set(["starting", "running", "ready", "restarting", "stopping"]);

/** Daemon still supervised (not exited/failed); drives the processes strip's visibility. */
export function isLiveDaemon(d: DaemonInfo): boolean {
	return LIVE_DAEMON_STATES.has(d.state);
}

/** Tabs of the Models dialog (`ModalName` "model"). */
export type ModelDialogTab = "presets" | "roles" | "all";

/** Names of the modals the store can summon; components render on match. */
export type ModalName =
	| "help"
	| "hotkeys"
	| "model"
	| "stats"
	| "settings"
	// Appearance sheet (display settings), separate from Settings.
	| "appearance"
	| "sessions"
	| "advisor"
	| "login"
	| "goal"
	| "usage"
	| "debug"
	// Phase 5: project onboarding. Opens the Add project folder chooser.
	| "add-project"
	// Browser-auth sign-in surface (opened by the auth subscription on
	// signedOut, exactly like the store/modals contract wires it).
	| "sign-in"
	| "integrations"
	| "plan-review"
	| "annotations"
	| "todos"
	| "compaction"
	| "btw"
	| "share"
	// `/schedule` lists and cancels prompts the terminal scheduled; `/secrets`
	// lists, adds and removes named secrets without echoing values.
	| "schedule"
	| "secrets"
	// Worktree session list (chevron on a roster row): the
	// session it lists comes from state.worktreeSessionsId.
	| "worktree-sessions"
	| "palette";

/** Unicast answer to sendWorktreeDeleteInfo: guard evidence for the
 *  delete-worktree confirm dialog (linked identity, dirty counts, branch state). */
export type WorktreeDeleteInfo = Extract<ServerFrame, { type: "worktree_delete_info" }>;

/** A provider's login prompt as the login dialog shows it (the `login_code_request` frame). */
export type LoginPrompt = Omit<Extract<ServerFrame, { type: "login_code_request" }>, "type">;

/** localStorage key for the roster sidebar visibility toggle (docked viewports only). */
export const SIDEBAR_KEY = "omp.sidebarVisible";

/** localStorage key for the Phase 11 desktop-notifications toggle. */
const NOTIFY_KEY = "omp.notifyEnabled";

/** localStorage key for the Phase 12 roster-sidebar usage widget toggle. */
const USAGE_SIDEBAR_KEY = "omp.sidebarUsage";

/** localStorage key for the roster-sidebar session-title line count ("1" or "2"). */
export const SIDEBAR_TITLE_LINES_KEY = "omp.sidebarSessionTitleLines";

/** localStorage key for the title-first roster row layout ("true" when on). */
export const SIDEBAR_TITLE_FIRST_KEY = "omp.sidebarTitleFirst";

/** localStorage key for the roster-sidebar "running only" filter ("true" when on). */
export const SIDEBAR_RUNNING_ONLY_KEY = "omp.sidebarRunningOnly";

/** localStorage key for the roster-sidebar workspaces whose session list is expanded (JSON array of primary row ids). */
export const SIDEBAR_EXPANDED_WORKSPACES_KEY = "omp.sidebarExpandedWorkspaces";

/** The saved expanded-workspace set; malformed or unavailable storage yields none expanded. */
function readExpandedWorkspaces(): Record<string, true> {
	if (typeof localStorage === "undefined") return {};
	try {
		const parsed: unknown = JSON.parse(
			localStorage.getItem(SIDEBAR_EXPANDED_WORKSPACES_KEY) ?? "[]",
		);
		if (!Array.isArray(parsed)) return {};
		const expanded: Record<string, true> = {};
		for (const id of parsed) if (typeof id === "string") expanded[id] = true;
		return expanded;
	} catch {
		return {};
	}
}

/** localStorage key for the persisted Chat/Analysis top-level view. */
const VIEW_KEY = "omp.view";

/** localStorage key for the transcripts (Analysis) sidebar visibility toggle (docked viewports only). */
export const TX_SIDEBAR_KEY = "omp.txSidebarVisible";

/**
 * Resolve the initial Chat/Analysis view (exported pure helper, unit-tested
 * in apps/web/test/state.test.ts). A #/s/<file> hash deep-links into Analysis at that
 * transcript regardless of the persisted value; otherwise the persisted
 * value migrates silently to the current vocabulary (legacy "work" maps to
 * "chat", legacy "transcripts" maps to "analysis"), with anything unknown or
 * absent defaulting to Chat. When the analysis feature is disabled, every
 * route into Analysis (deep link, persisted value, legacy value) falls back
 * to Chat.
 */
export function initialView(
	persisted: string | null,
	hash: string,
	analysisEnabled: boolean,
): "chat" | "analysis" {
	if (!analysisEnabled) return "chat";
	// Analysis deep links (#/s/<file>, #/stored/<workspaceId>/<sessionId>) boot
	// into Analysis; session routes (#/w/<workspaceId>[/s/<sessionId>]) boot into
	// Chat. Both override the persisted Chat/Analysis choice.
	const route = parseRoute(hash);
	if (route.kind === "analysis") return "analysis";
	if (route.kind !== "none") return "chat";
	if (persisted === "analysis" || persisted === "transcripts") return "analysis";
	return "chat";
}

/** Below 1024px both sidebars are slide-out drawers; at 1024px and up they dock. shell.css mirrors this breakpoint. */
const drawerMedia = typeof matchMedia !== "undefined" ? matchMedia("(max-width: 1023px)") : null;
const drawerViewport = drawerMedia?.matches ?? false;

/** Visibility restored for a viewport: drawers always start closed; docked columns keep the persisted choice, open by default. */
function restoredVisibility(key: string, drawer: boolean): boolean {
	if (drawer) return false;
	return typeof localStorage === "undefined" || localStorage.getItem(key) !== "false";
}

export const [state, setState] = createStore({
	review: createReviewState(),
	integrations: createIntegrationState(),
	resume: createResumeState(),
	compaction: createCompactionState(),
	workers: createWorkersState(),
	browserUi: createBrowserUiState(),
	items: [] as ChatItem[],
	/** Citation lookup of the attached session's branch (`chat/wire-refs.ts`); replaced by each history load. */
	wireRefs: createWireRefTable(),
	/** One-line captions of tool-calling steps (`display.stepSummaries`), by the step's assistant message `timestamp` (`stepSummaryKey`): the history load's, then `step_summary` frames; replaced by each history load. */
	stepSummaries: {} as Record<string, string>,
	live: { active: false, blocks: [] as Block[] },
	/** Bash calls of the assistant message being written, drawn under its text as `pending` cards; they move into `items` when the message ends. */
	liveCalls: [] as ToolItem[],
	// --- WebSessionState mirror (verbatim; see protocol state frames) ---
	streaming: false,
	// Transcript scroll pin, mirrored from useStickyScroll: true while the
	// viewport sits at the live edge. Read at turn end to decide
	// answerUnviewed. Defaults true (a fresh attach lands pinned at the
	// bottom); the hook keeps it in sync from its pin mutations.
	chatPinned: true,
	// A turn ENDED while the transcript was scrolled away from the live edge
	// (agent_end, apps/web/store/chat.ts). The finished answer sits below the
	// viewport, unviewed. Cleared when the user re-pins (scrolls to the
	// bottom / jump button), when a new turn starts, or on session switch
	// (all in useStickyScroll / applyEvent). Feeds the attached roster row's
	// yellow "unreviewed" dot (apps/web/fleet-ui/session-activity.ts).
	answerUnviewed: false,
	// TUI-parity dynamic working label (interactive-mode's setWorkingMessage):
	// the latest tool-call intent ("Reading config files…"), undefined = the
	// default phrase. Session-scoped; cleared on turn end and transcript resets.
	workingIntent: undefined as string | undefined,
	// The live advisor catch-up wait (`advisor_catchup_start`, additive SDK
	// 19.4.10): named advisors the primary run is parked on at a turn boundary.
	// Undefined when none is open; an empty list means only the roster-less
	// default advisor is awaited. Cleared by `advisor_catchup_end`, a terminal
	// agent_end, and every history load or session switch.
	advisorCatchup: undefined as AdvisorCatchupState,
	// The run is paused with only outside work (a background job, a child agent, a
	// peer message) able to resume it: the wire's `agent_end` with `isTerminal: false`
	// and `awaitingAsyncWork` (apps/web/store/chat.ts). `streaming` is false meanwhile.
	// Cleared by the next agent_start, the run's terminal agent_end, a state frame of a
	// streaming session, a transcript reset or resync, a session switch and a user stop
	// of the attached process. Drives the activity bar's waiting text only.
	awaitingAsyncWork: false,
	// The attached session's state frames carry `runActive`: it speaks the run lifecycle
	// (SDK 18.21+), so an `agent_end` with `isTerminal: false` is a pause a terminal
	// `agent_end` ends. An older session's flag has the earlier meaning and may never be
	// followed by a terminal end, so it neither defers completion signals nor keeps the
	// row working. Dropped with every history load and session switch (the next state
	// frame re-reads it).
	runReported: false,
	compacting: false,
	model: undefined as WebSessionState["model"],
	modelRoles: undefined as WebSessionState["modelRoles"],
	modelRoleCatalog: undefined as WebSessionState["modelRoleCatalog"],
	modelRoleStorage: undefined as WebSessionState["modelRoleStorage"],
	// True once a state frame has landed for the transcript currently loaded.
	// Every history load (priming, newSession/switchSession resync) is followed
	// by a state frame carrying that session's model; until it arrives
	// state.model still belongs to the previous session (or is undefined on
	// first attach), so the empty-state character must not render from it.
	modelSynced: false,
	thinkingLevel: undefined as WebSessionState["thinkingLevel"],
	autoThinking: false,
	/** Models dialog: `modelBrowser` rows (`getModelBrowser`) feed the Roles and All models tabs. */
	modelBrowser: [] as ModelBrowserEntry[],
	/** All models tab Task toggle: pick the Task subagent model instead of switching the session. */
	modelPickerTask: false,
	/** Models dialog tab; every entry point opens it via `openModelDialog`. */
	modelDialogTab: "presets" as ModelDialogTab,
	/** Role selected in the Models dialog Roles tab. */
	modelDialogRole: undefined as string | undefined,
	/** Preset detail for the Presets tab (`getModelPresets`); undefined until loaded. */
	modelPresetDetails: undefined as ModelPresetDetail[] | undefined,
	/** The session's unsaved edits to its preset, loaded with `modelPresetDetails`; undefined when none. */
	modelPresetEdits: undefined as ModelPresetEdits | undefined,
	/** Server-owned thinking selectors the active model supports (no silent clamping). */
	thinkingSelectors: undefined as WebSessionState["thinkingSelectors"],
	modelPresets: undefined as WebSessionState["modelPresets"],
	taskModel: undefined as WebSessionState["taskModel"],
	sessionName: undefined as string | undefined,
	sessionId: "",
	sessionScope: undefined as WebSessionState["sessionScope"],
	capabilities: {} as NonNullable<WebSessionState["capabilities"]>,
	// R8 omp-session readiness: set by the `ready` broadcast (or a stamped state
	// frame) once the SDK session is live and provider/model/auth resolved.
	readyAt: undefined as WebSessionState["readyAt"],
	// Phase 2: server-assigned handle of the live session this tab is attached
	// to (distinct from sessionId above, the agent's own id, which changes on
	// switchSession). Session-scoped frames for any other handle are dropped.
	currentWorkspaceId: "",
	// What the transcript pane is doing for a session switch (C3). `waking` /
	// `attaching` / `failed` are written only by the switch in store/roster.ts
	// (switchToSession and the paths that share it), `loaded` only by loadHistory,
	// `idle` when no session is selected. The boot session is always "" (a
	// remembered route attaches through the switch once the roster lands).
	transcriptPhase: "idle" as TranscriptPhase,
	// Why the switch failed; null unless `transcriptPhase` is `failed`.
	transcriptError: null as string | null,
	// The session the in-flight (or failed) switch targets; null when the pane is
	// loaded/idle, and for a re-attach of the attached session (no transition).
	transcriptTarget: null as string | null,
	sessionFile: undefined as string | undefined,
	contextUsage: undefined as WebSessionState["contextUsage"],
	queuedMessageCount: 0,
	pausedQueueCount: 0,
	messageCount: 0,
	todoPhases: [] as WebSessionState["todoPhases"],
	autoCompactionEnabled: true,
	autoRetryEnabled: true,
	// --- Phase 9: modes & usage parity (WebSessionState mirror) ---
	...createGoalState(),
	planModeEnabled: false,
	planReviewPending: false,
	fastModeEnabled: false,
	ultrafastModeEnabled: false,
	preciseModeEnabled: false,
	sampling: undefined as WebSessionState["sampling"],
	computerToolEnabled: false,
	/** Extension autocomplete providers the session advertises; undefined = none, never ask. */
	extensionAutocomplete: undefined as WebSessionState["extensionAutocomplete"],
	// Live auto-retry countdown (auto_retry_start/auto_retry_end events).
	retryInfo: null as {
		attempt: number;
		maxAttempts: number;
		delayMs: number;
		until: number;
	} | null,
	// --- Server-pushed extras ---
	availableCommands: [] as AvailableSlashCommand[],
	stats: null as WebSessionStats | null,
	subagents: new ReactiveMap<string, SubagentInfo>() as Map<string, SubagentInfo>,
	// The attached session's running background jobs and their widget glances (`job_widgets` frames); see store/job-widgets.ts.
	jobWidgets: createJobWidgetsState(),
	// The optional terminal pane's status (`store/terminal.ts`); live bytes go through its listeners.
	terminal: createTerminalState(),
	connected: false,
	// True from page load until the first browser socket opens (or the
	// startup grace in connect() runs out): the strip stays hidden meanwhile,
	// since nothing has dropped yet.
	transportStartup: true,
	// The server speaks another OMP_PROTO (hello_ok or a 4426 close): the socket
	// stays down for good and the strip asks for a reload instead of reconnecting.
	protoMismatch: false,
	// Browser-auth state: mirrored from apps/web/store/auth.ts by
	// subscribeAuth. "unknown" until the first session probe; "disabled"
	// (fleet/session without browser auth) behaves exactly as before this
	// integration. signedOut opens the sign-in modal.
	authStatus: "unknown" as AuthStatus,
	authExpiresAt: undefined as number | undefined,
	modal: null as ModalName | null,
	// Right-hand dock (U18): which panel is open, null when closed. Written only
	// through store/dock.ts (openDock/closeDock) and store/activities.ts; the
	// route mirrors it. `item` is the Activities detail item, mirrored for the URL.
	dock: null as { kind: string; item?: { type: string; id: string } } | null,
	// The attached workspace's Activities panel layout, live here and saved per
	// workspace by store/dock.ts (see store/slices/activities.ts for the shape).
	activities: createActivitiesState() as ActivitiesSlice,
	// True once the attached session's subagent forest is fully pulled (the
	// live mirror and the worker roster); false from every attach until then.
	// A saved agent id is only judged missing once both are in.
	subagentsLoaded: { mirror: false, roster: false },
	dockWidth: readDockWidth(),
	// Project whose New workspace popover is open (anchored to its group "+").
	// Set by openNewWorkspace/closeNewWorkspace; the palette uses the same calls.
	newWorkspaceProjectId: null as string | null,
	// Project group the sidebar scrolls to and flashes after an add; cleared
	// by ProjectGroups when the flash animation ends.
	highlightProjectId: null as string | null,
	// Folder the Add-project dialog opens prefilled with (an unowned session's
	// folder); null when opened from elsewhere. Cleared when the dialog closes.
	addProjectPath: null as string | null,
	// Search text the Settings sheet opens with (`/settings <query>`); set
	// alongside modal "settings" on every open, so a bare open passes "".
	settingsQuery: "" as string,
	// Secret name `/secrets add <name>` prefills; set on every open of the
	// Secrets dialog, so plain `/secrets` passes "".
	secretsName: "" as string,
	// workspaceId the delete-workspace confirm dialog targets (worktree guard
	// evidence or clone verified-delete).
	deleteWorkspaceTarget: null as string | null,
	// projectId the remove-project confirm targets.
	removeProjectTarget: null as string | null,
	// workspaceId whose details dialog is open (fleet-scoped: survives session
	// switches; the dialog closes itself when the roster entry disappears).
	sessionDetailsId: null as string | null,
	// workspaceId whose worktree session list dialog is open (state.modal
	// "worktree-sessions"; ModalHost closes it when the roster entry disappears).
	worktreeSessionsId: null as string | null,
	// Image shown in the full-size lightbox (session content, so
	// resetSessionView clears it).
	lightboxImage: null as ImageArg | null,
	toolsExpanded: false,
	// Daemon roster (the per-user daemon's service units in this project's scope); project-scoped,
	// so resetSessionView must NOT clear it.
	daemons: new Map<string, DaemonInfo>(),
	// True once a `daemons` frame has been applied on this page, so a consumer never judges a saved
	// daemon key missing against the empty initial roster. Fleet-scoped like `daemons`.
	daemonsLoaded: false,
	// Settings model (getSettings/setSetting + settings_changed frames).
	settingsModel: null as SettingsModel | null,
	// Effective values of the boot paths (store/settings.ts BOOT_SETTING_PATHS), fetched on every
	// attach without the model; `settingValue` reads them before the model has loaded.
	settingValues: {} as Record<string, unknown>,
	settingsLoading: false,
	// Settings tab the next settings sheet opens on (set by "Configure providers");
	// the sheet clears it on mount. Null = the default tab.
	settingsTab: null as string | null,
	// Fleet edge roster (roster frame). Patched in place by
	// session_status frames; NOT cleared by resetSessionView (it is
	// fleet-scoped, not session-scoped). Entries carry projectId
	// (Phase 5: project-first grouping + linked-worktree eligibility).
	sessionRoster: [] as RosterEntry[],
	// True once the first roster frame landed (never reset: it survives session
	// resets and reconnects); lets the sidebar tell boot priming from a new row.
	rosterLoaded: false as boolean,
	// Per-session realtime activity (streaming / blocked) fed by the edge's
	// additive fleet-scoped `session_activity` frames (derived from each
	// session's tapped stream; primed for every known session whatever its
	// status). Survives resetSessionView / session switches
	// like sessionRoster; pruned on roster frames for ids that left the fleet.
	sessionActivity: {} as Record<string, { streaming: boolean; blocked: boolean }>,
	// Phase 5: first-class registered projects (registered_projects frame;
	// fleet-scoped like sessionRoster; it survives session resets, and
	// zero-session projects still render).
	registeredProjects: [] as RegisteredProject[],
	// Secret-free provider profile catalog (optional
	// registered_projects.providerProfiles; omitted when the fleet has none
	// → []). Fleet-scoped like registeredProjects and boot-static; a fleet
	// restart/reload re-sends it, so a session reset must not clear it.
	providerProfiles: [] as PublicProviderProfile[],
	// Phase 4: resolved fleet config path from the registered_projects frame
	// (null = defaults, no config file). Fleet-scoped like the projects
	// above; it survives session resets.
	fleetConfigPath: null as string | null,
	// Phase 5: delete-worktree guard evidence (worktree_delete_info unicast),
	// keyed by workspaceId.
	worktreeDeleteInfo: {} as Record<string, WorktreeDeleteInfo>,
	// Drawer/docked split (see drawerMedia above); drives drawer-only rules in the store.
	drawerViewport,
	sidebarVisible: restoredVisibility(SIDEBAR_KEY, drawerViewport),
	// Per-mode sidebar collapse for Analysis (the transcripts sidebar): same
	// rule as the roster toggle, separate key.
	txSidebarVisible: restoredVisibility(TX_SIDEBAR_KEY, drawerViewport),
	// Top-level view: "chat" (roster sidebar + live conversation) or
	// "analysis" (transcript sidebar + historical transcripts browser).
	// Persisted in omp.view with silent migration; a boot-time #/s/<file> hash
	// deep-links into Analysis (initialView above).
	// A split pane iframe is a single transcript pane: it always boots into Chat.
	view: isSplitPane
		? "chat"
		: initialView(
				typeof localStorage !== "undefined" ? localStorage.getItem(VIEW_KEY) : null,
				typeof location !== "undefined" ? location.hash : "",
				featurePreferences().analysis,
			),
	// Phase 6: in-flight OAuth login prompts (unicast frames).
	loginUrl: null as { url: string; launchUrl?: string; instructions?: string } | null,
	loginCodeRequest: null as LoginPrompt | null,
	// Phase 3: pending server-pushed ExtensionUIContext dialog (ui_request
	// frame); answered via sendUiResponse/cancelUiRequest.
	uiRequest: null as { id: string; method: string; params: unknown } | null,
	// Browser-local display preferences (omp.display.* in localStorage; prefs/display.ts
	// owns the table, setDisplayPref writes). Paced reveal is display.smoothStreaming,
	// read via chat/display-prefs.
	display: loadDisplayPrefs(),
	error: null as string | null,
	collabStatus: COLLAB_OFF,
	// Client-side debug ring (Debug panel): one entry per transport lifecycle
	// event, capped at DEBUG_RING_CAP (oldest dropped). Mirror of the fleet's
	// /ctl/debug log for the browser half of the connection loop.
	debugLog: [] as DebugEntry[],
	// Last browser socket downlink activity (any message) in ms epoch; 0 = never.
	// Drives the panel's "seconds since last frame" readout.
	lastFrameAt: 0,
	// Delay (ms) of the next scheduled manual reconnect; 0 = stream open (no
	// retry pending). Mirrors the module-level backoff ladder for the panel.
	reconnectDelay: 0,
	// The attached workspace id whose session process stopped or crashed (asleep/error:
	// the view was cleared by reconcileAttachedSession and Restart makes sense);
	// "" when nothing is down. A session REMOVED from the roster never sets it: the
	// view moves to a neighbouring session instead (see switchAwayFromRemoved).
	sessionDownId: "",
	// True once the attached session has stayed "reconnecting" past the grace
	// window: a routine renewal or brief re-dial never shows the strip.
	attachedReconnecting: false,
	// Browser notifications for sessions other than the attached one: the
	// persisted toggle, true only once the browser granted permission.
	notifyEnabled:
		typeof localStorage !== "undefined" && typeof Notification !== "undefined"
			? localStorage.getItem(NOTIFY_KEY) === "true"
			: false,
	// The browser's live notification permission ("unsupported" off a secure
	// context), refreshed by refreshNotifyPermission so the toggle can show it.
	notifyPermission: currentNotifyPermission(),
	// Phase 12: condensed usage panel pinned above the roster footer buttons
	// (persisted toggle; data comes from the fleet GET /ctl/usage via refreshUsageReports).
	sidebarUsage:
		typeof localStorage !== "undefined"
			? localStorage.getItem(USAGE_SIDEBAR_KEY) !== "false"
			: true,
	// Roster rows clamp the last-session title to this many lines (persisted;
	// anything but a saved "2" reads as the one-line default).
	sidebarSessionTitleLines: (typeof localStorage !== "undefined" &&
	localStorage.getItem(SIDEBAR_TITLE_LINES_KEY) === "2"
		? 2
		: 1) as 1 | 2,
	// Roster-sidebar "running only" filter (persisted toggle): hides asleep rows
	// and projects left with no shown row.
	sidebarRunningOnly:
		typeof localStorage !== "undefined" &&
		localStorage.getItem(SIDEBAR_RUNNING_ONLY_KEY) === "true",
	// Title-first roster rows: the last session title is the primary line and
	// the branch moves down beside the diffstat (persisted; default off).
	sidebarTitleFirst:
		typeof localStorage !== "undefined" && localStorage.getItem(SIDEBAR_TITLE_FIRST_KEY) === "true",
	// Workspaces whose inline session list the user expanded (the row chevron),
	// keyed by primary row id (persisted; toggleWorkspaceSessions writes it).
	sidebarExpandedWorkspaces: readExpandedWorkspaces(),
	// Newest sessions of each workspace whose inline session list is shown, keyed
	// by primary row id (list_workspace_sessions at WORKSPACE_RECENT_SESSIONS;
	// fetched only while a list is visible, see refreshWorkspaceRecentSessions).
	// Fleet-scoped: survives session resets like sessionRoster.
	workspaceRecentSessions: {} as Record<string, SessionListEntry[]>,
	// Phase 12: GET /ctl/usage mirror; null means never fetched, [] means
	// fetched but no reporting. Single-flight via usageLoading (refreshUsageReports).
	usageReports: null as UsageReport[] | null,
	usageLoading: false as boolean,
	usageError: null as string | null,
	// Epoch ms the last /ctl/usage fetch settled (success or failure); null
	// before the first. Anchors the sidebar widget's auto-refresh countdown.
	usageRefreshedAt: null as number | null,
	// Fleet-scoped theme list (GET /ctl/themes via reloadThemes); null until it first answers.
	// A failed reload keeps the previous list and sets themesError. themeSelection mirrors
	// the stored mode/theme selection (prefs/theme.ts) so pickers stay reactive.
	themes: null as ThemesPayload | null,
	themesError: null as string | null,
	themesLoading: false as boolean,
	themeSelection: currentThemeSelection() as ThemeSelection,
	// Phase 11: /btw side-panel session. streamId routes ephemeral_delta
	// frames to this panel; the panel never appears in the transcript.
	btw: createBtwState(),
	// The side questions the transcript shows as notes, by record id (see store/btw-notes.ts).
	btwNotes: createBtwNotesState(),
	// finding #P1: aria-live announcement text, rendered into the always-mounted
	// role="status" region in App.tsx. announce() dedupes identical consecutive
	// text so a burst of the same transition doesn't re-announce.
	announcement: "",
	// Fleet/app-scoped ephemeral notifications (worktree_removed on-disk
	// eviction toasts); survives session resets like sessionRoster.
	toasts: [] as { id: number; text: string; action?: ToastAction }[],
});

// A viewport crossing re-derives sidebar visibility: drawers close, docked
// columns restore their persisted choice.
drawerMedia?.addEventListener("change", (event) => {
	setState({
		drawerViewport: event.matches,
		sidebarVisible: restoredVisibility(SIDEBAR_KEY, event.matches),
		txSidebarVisible: restoredVisibility(TX_SIDEBAR_KEY, event.matches),
	});
});

/** Payload delivered into the PromptBox textarea (and image tray) by QueueBar/HistorySearch. */
export interface PromptInsert {
	text: string;
	images?: ImageArg[];
	/** Audio clips of the composer (never persisted); only an Undo or a stopped turn's merge carries them. */
	audios?: AudioAttachment[];
	files?: TextAttachment[];
	selection?: { start: number; end: number };
	/** Replace the composer's text, images and file chips instead of adding to them (a rewound turn's draft, its Undo). */
	replace?: boolean;
}

/** Result of requestDaemonLogs: tail/head text plus the broker log cursor. */
export type DaemonLogsResult = { text: string; cursor: number; state: string };

// Dev-only inspection handle (tests drive the UI through it).
if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__ompState = state;

/** finding #P1: announce a session's transition to a terminal rung (ready/error).
 *  First sighting (boot priming) and repeated identical statuses are silent.
 *  Deliberately NOT gated on session readiness; the roster is fleet-scoped,
 *  so a tab with no attached session still hears its sessions come
 *  up or fall over. */
function announceSessionStatus(
	prev: RosterEntry | undefined,
	name: string,
	status: SessionStatus,
): void {
	if (!prev || prev.status === status) return;
	if (status === "ready" || status === "error") announce(`${name} ${status}`);
}

/** Toast text for a poll-detected on-disk worktree removal: name + path,
 *  capped near 120 chars with a long path truncated from the left (an
 *  ellipsis keeps the informative basename tail). */
function worktreeRemovedToastText(name: string, path: string): string {
	const MAX_TOAST_TEXT = 120;
	const prefix = `Worktree removed on disk: ${name} (`;
	const maxPathLen = Math.max(1, MAX_TOAST_TEXT - prefix.length - 1); // -1: closing paren
	const shownPath =
		path.length <= maxPathLen ? path : `…${path.slice(-Math.max(0, maxPathLen - 1))}`;
	return `${prefix}${shownPath})`;
}

// ---------------------------------------------------------------------------
// Session mirror (kept here with the mux: applyState/loadHistory/resetSessionView
// are the cross-domain reset surface the tests drive through connect()).
// ---------------------------------------------------------------------------

/**
 * History chunks accumulate here while a chunked history series is in flight
 * (a >4 MiB transcript primes as byte-bounded `history` frames, the last
 * tagged `final: true`). A frame without `final` is a complete transcript on
 * its own and flushes immediately; the accumulator resets on every `attached`
 * (each attach starts a fresh priming series).
 */
let pendingHistory: AgentMessage[] | null = null;
/** The `presentations` maps of the chunks in `pendingHistory`, merged; undefined while none carried one. */
let pendingPresentations: HistoryPresentations | undefined;
/** The `stepSummaries` maps of the chunks in `pendingHistory`, merged; undefined while none carried one. */
let pendingStepSummaries: Record<string, string> | undefined;

/**
 * The dialogs open on the session as its attach priming reported them (the priming `state`
 * frame's `pendingUiRequestIds`, which precedes the `ui_request` frames re-sending them).
 * Undefined until that frame lands. A re-sent dialog is not a new one: it never supersedes
 * (cancels) the shown dialog, it waits its turn. Request ids count per session process (`ui1`
 * again after a restart) and never repeat within one, so the set holds until the next attach.
 */
let primedUiRequestIds: Set<string> | undefined;
/** Set by `attached`: the next `state` frame is the priming one. */
let awaitingPrimingState = false;

type HistoryPresentations = Record<string, WireTranscriptPresentation>;

/** One map of a chunked series' per-message answers (presentations, step captions): a chunk without a map adds nothing. */
function mergeHistoryMaps<V>(
	into: Record<string, V> | undefined,
	next: Record<string, V> | undefined,
): Record<string, V> | undefined {
	if (next === undefined) return into;
	return into === undefined ? { ...next } : Object.assign(into, next);
}

/**
 * Frame seqs already applied on THIS connection's prime window. A delta that
 * is live-delivered while the paced prime is in flight (the consumer attaches
 * before priming completes) is re-sent verbatim by the ring replay, so the
 * second copy must be dropped (finding #2; without the guard, a resume or a
 * fresh attach during activity double-applies every delta that arrived after
 * the final history chunk). Cleared on every attach and every loadHistory:
 * a frame wiped by the rebuild is legitimately re-applied by the replay, and
 * seqs restart per connection, so only the overlap within one prime is tracked.
 * Only ringed frames are recorded (only they are ever replayed), in a window of
 * the ring's own size: constant memory however long the connection lives.
 */
const seenFrameSeqs = new SeqWindow(CLIENT_RING_CAP);

/**
 * `presentations`: the history frame's extension presenter answers, keyed by `presentationKey`.
 * `stepSummaries`: its step captions, keyed by `stepSummaryKey`; they replace the ones the store holds.
 */
export function loadHistory(
	messages: AgentMessage[],
	presentations?: HistoryPresentations,
	stepSummaries?: Record<string, string>,
): void {
	clearPendingDeltas();
	// The rebuild wipes items pushed by any live-delivered delta since the
	// snapshot; the ring replay re-delivers those frames, so forget what was
	// seen before the rebuild (see seenFrameSeqs).
	seenFrameSeqs.clear();
	// Phase 5: reset id sequence so newly-switched sessions don't collide with
	// leftover ids from the prior transcript.
	resetChatIds();
	// Build the transcript as a plain array and commit it with ONE store write.
	// Appending per message (`[...items, item]`) copied the array and made the
	// store re-walk every prior item on each push: quadratic, ~400ms of main
	// thread on a 2 MB transcript before the chat could paint.
	const builder = createHistoryBuilder(nextChatId);
	const built = builder.append(messages, presentations);
	// The side questions asked in this session go back in where they were asked.
	const builtItems = withBtwNotes(built.items);
	// A re-attach of the session on screen (every reconnect that cannot resume,
	// a history resync) sends the transcript again: items that did not change
	// keep their objects, so their cards stay mounted (a switch emptied `items` first).
	const shown = unwrap(state.items);
	const items = shown.length === 0 ? builtItems : keepUnchangedPrefix(shown, builtItems);
	setState({
		items,
		wireRefs: builder.wireRefs,
		stepSummaries: stepSummaries ?? {},
		live: { active: false, blocks: [] },
		liveCalls: [],
		retryInfo: null,
		workingIntent: undefined,
		advisorCatchup: undefined,
		awaitingAsyncWork: false,
		runReported: false,
		modelSynced: false,
		// A reloaded transcript cannot know an interview was running; its next turn re-arms it.
		guidedGoalInterview: false,
		// A history frame of the OLD session landing while a switch to another
		// session is pending must not end that switch's wait.
		...(state.transcriptTarget === null || state.transcriptTarget === state.currentWorkspaceId
			? { transcriptPhase: "loaded" as const, transcriptError: null, transcriptTarget: null }
			: {}),
	});
	// Calls still parked on a running job learn their outcome from the session's job list.
	void reconcileBackgroundCards();
	// The session says which side questions its transcript shows.
	loadBtwNotes();
}

function applyState(s: WebSessionState, stats?: WebSessionStats): void {
	// Open the review sheet only on the false→true edge, so a re-broadcast does not reopen a dismissed sheet.
	// Only while the plan feature is on: its sheet is not mounted otherwise, so opening it would leave an empty modal layer.
	const reviewOpened =
		s.planReviewPending === true && !state.planReviewPending && featurePreferences().plan;
	// The first state frame after a history load: `modelSynced` drops with every load.
	const priming = !state.modelSynced;
	setState({
		sessionScope: s.sessionScope,
		capabilities: s.capabilities ?? {},
		model: s.model,
		modelSynced: true,
		modelRoles: s.modelRoles,
		modelRoleCatalog: s.modelRoleCatalog,
		modelRoleStorage: s.modelRoleStorage,
		thinkingLevel: s.thinkingLevel,
		autoThinking: s.autoThinking ?? false,
		thinkingSelectors: s.thinkingSelectors,
		modelPresets: s.modelPresets,
		taskModel: s.taskModel,
		streaming: s.isStreaming,
		compacting: s.isCompacting,
		sessionFile: s.sessionFile,
		sessionId: s.sessionId,
		sessionName: s.sessionName,
		autoCompactionEnabled: s.autoCompactionEnabled,
		autoRetryEnabled: s.autoRetryEnabled,
		messageCount: s.messageCount,
		queuedMessageCount: s.queuedMessageCount,
		pausedQueueCount: s.pausedQueueCount ?? 0,
		todoPhases: s.todoPhases,
		contextUsage: s.contextUsage,
		goalModeState: s.goalModeState,
		planModeEnabled: s.planModeEnabled,
		planReviewPending: s.planReviewPending === true,
		fastModeEnabled: s.fastModeEnabled,
		ultrafastModeEnabled: s.ultrafastModeEnabled === true,
		preciseModeEnabled: s.preciseModeEnabled === true,
		sampling: s.sampling,
		computerToolEnabled: s.computerToolEnabled,
		extensionAutocomplete: s.extensionAutocomplete,
		// R8: state snapshots carry readyAt once the gate clears. Only apply it
		// when present so a pre-gate snapshot can't clobber a `ready` broadcast.
		...(s.readyAt !== undefined ? { readyAt: s.readyAt } : {}),
		// A snapshot taken while idle means any intent from a pre-reconnect turn
		// is stale; an in-flight turn keeps it (the next tool_execution_start or
		// agent_end will refresh/clear).
		...(s.isStreaming ? { awaitingAsyncWork: false } : { workingIntent: undefined }),
		// A snapshot taken while a run is open and idle restores the paused state the lost
		// agent_end would have set, but only as the priming of a loaded transcript (an
		// attach after a reload, a resync): afterwards the loop-end events own the flag,
		// since every pause is followed by a state frame and one the session resumes by
		// itself must not flash "waiting". A closed run clears it at any time. A session
		// without the field leaves the flag to the events.
		...(typeof s.runActive === "boolean" ? { runReported: true } : {}),
		...(!s.isStreaming && s.runActive === false ? { awaitingAsyncWork: false } : {}),
		...(!s.isStreaming && s.runActive === true && priming ? { awaitingAsyncWork: true } : {}),
		...(stats !== undefined ? { stats } : {}),
	});
	// No tool is in flight once the turn is idle: settle what a replayed transcript left running.
	if (!s.isStreaming) settleRunningTools();
	if (reviewOpened) setState("modal", "plan-review");
}

// ---------------------------------------------------------------------------
// Browser socket lifecycle. The dial, the open/message/close handlers and the
// frame mux live in connect() below; the teardown (any close, the silence
// deadline, a malformed message, a proto mismatch) and the reconnect ladder
// are shared here. Pending slots across every domain are settled through the
// domain modules' exported resets.
// ---------------------------------------------------------------------------

/** The one browser socket this tab holds; null while down or between dials. */
let socket: WebSocket | null = null;

/**
 * Seq of the last sequenced frame received: the next dial's `after` (null =
 * fresh priming). The last one, not the highest: a restarted server numbers
 * from scratch, and a stale high mark would skip every delta of its new epoch.
 */
let lastSeq: number | null = null;

/** Consecutive failed dials, the reconnectDelayMs attempt; a socket's first message resets it. */
let reconnectAttempt = 0;

/** When the current socket last delivered anything (its open counts), the resume staleness clock. */
let lastDownlinkAt = 0;

/** A refused or incompatible server ends dialling for good: a page resume must not retry it. */
let dialHalted = false;

/** A socket silent for longer than this on resume is presumed dead (the server pings every CLIENT_KEEPALIVE_MS). */
const STALE_LINK_MS = 2 * CLIENT_KEEPALIVE_MS;

/** Messages the current socket has delivered (0 until its first). */
let socketMessages = 0;

let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

/** A 4401 close holds the reconnect until the sign-in succeeds (initAuth releases it). */
let awaitingSignIn = false;

/** What follows a teardown: dial at once, dial after the backoff delay, wait for a later connect(), or stop for good. */
type ReconnectPlan = "now" | "backoff" | "hold" | "never";

/** Silence deadline for the socket: any message re-arms it; a fire means the
 *  peer is dead. The socket is open but nothing is flowing (e.g. a hung
 *  middlebox), so tear down and reconnect. The server pings every
 *  CLIENT_KEEPALIVE_MS idle precisely so this browser-side consumer can
 *  observe liveness. */
let silenceTimer: ReturnType<typeof setTimeout> | null = null;

/** (Re)arm the silence deadline from any downlink activity. */
function armSilenceTimer(): void {
	if (silenceTimer !== null) clearTimeout(silenceTimer);
	silenceTimer = setTimeout(() => {
		silenceTimer = null;
		if (socket === null) return; // already torn down / no live socket
		pushDebug("warn", "transport", "silence deadline hit, forcing reconnect");
		// Reconnect immediately (no backoff delay): the server may be
		// perfectly healthy behind a hung middlebox. If the reconnect itself
		// fails, the backoff ladder takes over.
		teardownSocket(socket, "now", BROWSER_REDIAL_CLOSE, "silence deadline");
	}, CLIENT_SILENCE_DEADLINE_MS);
}

function clearSilenceTimer(): void {
	if (silenceTimer !== null) {
		clearTimeout(silenceTimer);
		silenceTimer = null;
	}
}

/**
 * The readiness the boot session held when the last socket dropped, kept for a
 * resumed attachment (see resumeAttachment): readiness is cleared per
 * connection, and a resume delivers no new `ready` frame.
 */
let readyAtBeforeDrop: number | undefined;

/**
 * The page came back (visible again, restored from the bfcache) or the network
 * returned: reconnect now instead of waiting on the backoff ladder or the
 * silence timer, neither of which a frozen or backgrounded tab runs on time.
 * A dead dial restarts at once with the ladder reset; an open socket that has
 * delivered nothing for more than twice the keepalive is torn down and
 * re-dialled with `after`. Commands re-send under their own ids on the next
 * open. A no-op while the browser reports offline (the `online` event dials),
 * on the sign-in hold, and after a terminal refusal.
 */
export function resumeConnection(): void {
	if (typeof navigator !== "undefined" && navigator.onLine === false) return;
	if (dialHalted || awaitingSignIn || state.protoMismatch) return;
	if (socket === null || !state.connected) {
		pushDebug("info", "transport", "page resumed, dialling now");
		reconnectAttempt = 0;
		setState("reconnectDelay", 0);
		connect();
		return;
	}
	if (Date.now() - lastDownlinkAt > STALE_LINK_MS) {
		pushDebug("warn", "transport", "page resumed on a silent socket, reconnecting");
		reconnectAttempt = 0;
		teardownSocket(socket, "now", BROWSER_REDIAL_CLOSE, "stale after resume");
	}
}

/**
 * The browser went offline: drop the socket and cancel any pending retry so no
 * dial is attempted without a network. The header strip shows the disconnected
 * state; the `online` event resumes through resumeConnection.
 */
export function suspendConnection(): void {
	if (dialHalted || awaitingSignIn) return;
	clearTimeout(reconnectTimer);
	reconnectTimer = undefined;
	if (socket !== null) teardownSocket(socket, "hold", BROWSER_REDIAL_CLOSE, "offline");
}

/** Open the socket, or schedule the retry when the browser refuses the dial outright (bad URL, mixed content). */
function dialSocket(url: string): WebSocket | null {
	try {
		return new WebSocket(url);
	} catch (err) {
		pushDebug("error", "transport", `socket dial failed: ${String(err)}`);
		scheduleReconnect();
		return null;
	}
}

/** Dial again after the jittered backoff delay; a loopback server is redialed within a second, so a restarted local fleet reaches an open page at once. */
function scheduleReconnect(): void {
	const maxMs = isLoopbackHostname(location.hostname)
		? LOOPBACK_RECONNECT_BACKOFF_MAX_MS
		: RECONNECT_BACKOFF_MAX_MS;
	const delay = reconnectDelayMs(reconnectAttempt++, Math.random, maxMs);
	setState("reconnectDelay", delay);
	pushDebug("warn", "transport", `connection lost, retrying in ${delay}ms`);
	reconnectTimer = setTimeout(() => {
		reconnectTimer = undefined;
		connect();
	}, delay);
}

/**
 * Teardown for a dead socket (a close, the silence deadline, a malformed
 * message): drop readiness, close it, and settle the pending slots that cannot
 * outlive it, then follow `plan`. Calls and unacked commands survive a drop
 * that will reconnect: they are re-sent under their own ids after the next
 * open (resendUnsettled). Only a drop with no reconnect to come ("never")
 * rejects them.
 */
function teardownSocket(ws: WebSocket, plan: ReconnectPlan, code?: number, reason?: string): void {
	if (socket !== ws) return; // a newer connect() already superseded this socket
	pushDebug("info", "transport", "stream closed");
	clearSilenceTimer();
	setConnected(false);
	setUplink(null);
	socket = null;
	ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null; // a late event of this socket is stale
	try {
		ws.close(code, reason);
	} catch {
		// Already closing or closed.
	}
	setState("connected", false);
	// Readiness is per-connection: the reconnecting socket's boot session
	// must clear its own gate before the composer un-gates again.
	if (state.readyAt !== undefined) readyAtBeforeDrop = state.readyAt;
	setState("readyAt", undefined);
	if (plan === "never") {
		dialHalted = true;
		rejectPendingCalls(new Error("Disconnected"));
		rejectOutbound(new Error("Disconnected"));
	}
	resetPendingSessionsFiles();
	resetPendingSpawns();
	resetPendingProjects();
	rejectPendingAttach(new Error("Disconnected"));
	rejectPendingDaemons(new Error("Disconnected"));
	if (plan === "now") connect();
	else if (plan === "backoff") scheduleReconnect();
}

/** The server speaks another OMP_PROTO (a hello_ok naming it, or a 4426 close): terminal, a reload picks up the matching build. */
function failProtoMismatch(ws: WebSocket, speaks: string): void {
	const message = `proto mismatch: ${speaks}, expected ${OMP_PROTO}`;
	setState("error", message);
	setState("protoMismatch", true);
	pushDebug("error", "transport", message);
	teardownSocket(ws, "never");
}

/**
 * Close the socket and forget every resume detail: the dial history, the last
 * seq, the reconnect and startup-grace timers, the sign-in hold. The test seam
 * that gives each test a fresh page's socket state (see web.testkit.ts).
 */
export function resetBrowserSocket(): void {
	clearTimeout(reconnectTimer);
	reconnectTimer = undefined;
	clearTimeout(startupGraceTimer);
	startupGraceTimer = undefined;
	clearSilenceTimer();
	if (socket !== null) {
		const ws = socket;
		socket = null;
		ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
		try {
			ws.close();
		} catch {
			// Already closing or closed.
		}
	}
	resetUplink();
	setConnected(false);
	lastSeq = null;
	readyAtBeforeDrop = undefined;
	reconnectAttempt = 0;
	lastDownlinkAt = 0;
	dialHalted = false;
	socketMessages = 0;
	awaitingSignIn = false;
	setState("protoMismatch", false);
}

/** The fleet roster with no session attached yet: settings go through the
 *  roster's /ctl relay until an attach lands. Once attached, settings go
 *  through the session RPC for per-session option lists and live side
 *  effects. */
export function fleetSettingsActive(): boolean {
	return state.currentWorkspaceId === "";
}

// ---------------------------------------------------------------------------
// Project-first sidebar grouping. Registered projects render in registry
// order (including zero-row projects). Each project's rows are ordered: the
// main checkout first, then worktrees by branch name, then clones (roster
// order breaks ties). Rows without a registered projectId are not shown.
// ---------------------------------------------------------------------------

/** The roster after one row-level delta: removed rows dropped, upserted rows replacing their id's row or appended in arrival order. */
function mergeRosterDelta(
	current: readonly RosterEntry[],
	delta: { upserted: RosterEntry[]; removed: string[] },
): RosterEntry[] {
	const removed = new Set(delta.removed);
	const upserted = new Map(delta.upserted.map((row) => [row.workspaceId, row]));
	const next: RosterEntry[] = [];
	for (const d of current) {
		if (removed.has(d.workspaceId)) continue;
		const row = upserted.get(d.workspaceId);
		if (row === undefined) next.push(d);
		else {
			next.push(row);
			upserted.delete(d.workspaceId);
		}
	}
	for (const row of upserted.values()) next.push(row);
	return next;
}

/** Whether two row fields hold the same value; the only nested field (`git`) is small and flat, so a JSON compare is exact. */
function sameRosterField(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	return JSON.stringify(a) === JSON.stringify(b);
}

/** The fields of `prev` that `row` changes, absent ones as `undefined` (a store set of `undefined` deletes the key); undefined when nothing differs. */
function rosterRowPatch(prev: RosterEntry, row: RosterEntry): Partial<RosterEntry> | undefined {
	const patch: Record<string, unknown> = {};
	let changed = false;
	const before = prev as unknown as Record<string, unknown>;
	const after = row as unknown as Record<string, unknown>;
	for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
		if (sameRosterField(before[key], after[key])) continue;
		patch[key] = after[key];
		changed = true;
	}
	return changed ? (patch as Partial<RosterEntry>) : undefined;
}

/**
 * Replace the roster with `next` while every surviving workspaceId keeps its
 * store object (same proxy, only changed fields notify), so keyed <For>
 * consumers (sidebar rows) stay mounted across roster frames. Rows with new
 * ids adopt the frame's object into the store; removed ids drop out; the
 * array is only replaced when membership or order changed.
 *
 * Hand-rolled instead of solid's `reconcile`: the SSR store build the tests
 * run on implements `reconcile` as an index-wise merge (no keying, holes on
 * shrink), so identity could neither be guaranteed nor tested there.
 */
function applyRoster(
	next: readonly RosterEntry[],
	current: readonly RosterEntry[],
	indexById: ReadonlyMap<string, number>,
): void {
	batch(() => {
		const rows = next.map((row) => {
			const at = indexById.get(row.workspaceId);
			if (at === undefined) return row;
			const prev = current[at]!;
			if (prev === row) return row;
			const patch = rosterRowPatch(prev, row);
			if (patch !== undefined) setState("sessionRoster", at, patch);
			return prev;
		});
		if (rows.length !== current.length || rows.some((r, i) => r !== current[i])) {
			setState("sessionRoster", rows);
		}
	});
}

/** Sort rank of a checkout row: main checkout, worktree, then clone. */
function checkoutRank(d: RosterEntry): number {
	if (d.workspaceKind === "clone") return 2;
	if (d.workspaceKind === "worktree" || d.worktreeOf !== undefined) return 1;
	return 0;
}

/** One registered project as the sidebar shows it. */
export interface ProjectSessions {
	project: RegisteredProject;
	/** Every row of the project: main checkout, worktrees by branch, then clones. */
	sessions: RosterEntry[];
	/** The project's workspaces (rows sharing a folder), grouped in roster order. */
	workspaces: WorkspaceGroups<RosterEntry>;
}

export function sessionsByProject(): ProjectSessions[] {
	const rowsByProject = state.registeredProjects.map(() => [] as RosterEntry[]);
	const byProjectId = new Map(state.registeredProjects.map((p, i) => [p.projectId, i]));
	for (const d of state.sessionRoster) {
		const index = d.projectId !== undefined ? byProjectId.get(d.projectId) : undefined;
		if (index !== undefined) rowsByProject[index].push(d);
	}
	return state.registeredProjects.map((project, i) => {
		const sessions = rowsByProject[i];
		// Grouped before the sort: a workspace's primary is its first row in roster order.
		const workspaces = groupWorkspaces(sessions);
		sessions.sort((a, b) => {
			const rank = checkoutRank(a) - checkoutRank(b);
			if (rank !== 0) return rank;
			if (checkoutRank(a) === 1) return (a.branch ?? "").localeCompare(b.branch ?? "");
			return 0;
		});
		return { project, sessions, workspaces };
	});
}

/** Roster statuses that mean the session is definitively not serving a
 *  session: the attached chat column must yield to the empty pane. */
const DEAD_SESSION_STATUSES = new Set<SessionStatus>(["asleep", "error"]);

/** True when the roster entry is missing or its status is terminal-dead.
 *  Transitional statuses ("spawning"/"connecting") and "ready"
 *  are NEVER dead; a waking session passes through them. */
export function isSessionDead(entry: RosterEntry | undefined): boolean {
	return entry === undefined || DEAD_SESSION_STATUSES.has(entry.status);
}

/** Transport state for the header strip and the session-bound action gate:
 *  the browser socket is up (connected); the stream is retrying, or the
 *  attached session is re-dialing (reconnecting); the attached session process
 *  is gone (offline). Session-bound actions run only when connected. */
export type ConnectionState = "connected" | "reconnecting" | "offline";

export function connectionState(): ConnectionState {
	if (!state.connected) return "reconnecting";
	if (state.sessionDownId !== "") return "offline";
	if (state.attachedReconnecting) return "reconnecting";
	return "connected";
}

/** Re-dials shorter than this never reach the strip: a renewal is routine. */
const RECONNECT_GRACE_MS = 1500;
let reconnectGraceTimer: ReturnType<typeof setTimeout> | undefined;

/** Track the attached session's "reconnecting" status through the grace window. */
function syncAttachedReconnecting(): void {
	const id = state.currentWorkspaceId;
	const current = state.sessionRoster.find((d) => d.workspaceId === id);
	if (current?.status !== "reconnecting") {
		clearTimeout(reconnectGraceTimer);
		reconnectGraceTimer = undefined;
		if (state.attachedReconnecting) setState("attachedReconnecting", false);
		return;
	}
	if (state.attachedReconnecting || reconnectGraceTimer !== undefined) return;
	reconnectGraceTimer = setTimeout(() => {
		reconnectGraceTimer = undefined;
		const still = state.sessionRoster.find((d) => d.workspaceId === state.currentWorkspaceId);
		if (still?.status === "reconnecting") setState("attachedReconnecting", true);
	}, RECONNECT_GRACE_MS);
}

/** True when this tab has a live attached session to render. The attached
 *  roster entry must exist and not be dead; a session with an attach in
 *  flight counts as live (the roster lags a wake). */
export function hasLiveSession(): boolean {
	if (state.currentWorkspaceId === "") return false;
	const entry = state.sessionRoster.find((d) => d.workspaceId === state.currentWorkspaceId);
	if (!isSessionDead(entry)) return true;
	// A user stop keeps the transcript behind the stopped strip (App.tsx); a removed entry still clears.
	if (entry !== undefined && isUserStopped(state.currentWorkspaceId)) return true;
	return pendingAttachTarget() === state.currentWorkspaceId;
}

/** True while the transcript is waking, attaching or showing a failed switch: the
 *  old session may still be attached underneath, so nothing may be sent to it. */
export function isSwitching(): boolean {
	const phase = state.transcriptPhase;
	return phase === "waking" || phase === "attaching" || phase === "failed";
}

/** Apply one `roster` / `roster_delta` frame to the fleet roster and reconcile the attached session against it. */
export function applyRosterFrame(
	frame: Extract<ServerFrame, { type: "roster" | "roster_delta" }>,
): void {
	// A delta patches the current roster; the reconciliation below runs on
	// the full list either way, so both frames settle identically. The
	// store applies it with a keyed reconcile (below), so rows keep identity.
	const before = unwrap(state.sessionRoster);
	const indexById = new Map(before.map((d, i) => [d.workspaceId, i]));
	const sessions = frame.type === "roster" ? frame.entries : mergeRosterDelta(before, frame);
	// finding #P1: diff the replacement roster against what we had.
	// First sighting is boot priming (silent); later transitions to
	// ready/error announce.
	for (const entry of sessions) {
		const at = indexById.get(entry.workspaceId);
		announceSessionStatus(at === undefined ? undefined : before[at], entry.name, entry.status);
	}
	// The fleet edge's session roster (sidebar swaps to the session
	// list).
	// Phase 5: entries carry projectId (project-first grouping and
	// linked-worktree eligibility). RosterEntry owns those fields, so they
	// flow through wholesale with the list.
	// Surviving workspaceIds keep their store object (fields patched, absent
	// ones deleted), so keyed rows stay mounted across roster frames.
	switchAwayFromRemoved(sessions);
	const attachedId = state.currentWorkspaceId;
	idleBeforeSessionDies(sessions.find((d) => d.workspaceId === attachedId));
	applyRoster(sessions, before, indexById);
	if (!state.rosterLoaded) setState("rosterLoaded", true);
	resumeRestartedSessions(sessions);
	// Removed sessions never reuse ids, but don't let the set grow unbounded.
	pruneUnread(new Set(sessions.map((d) => d.workspaceId)));
	// Same for sessionActivity: drop entries whose id left the roster.
	// setState MERGES plain-object values, so a shrunken record would
	// never delete keys. Reconcile diffs to the pruned record instead.
	// Skip it when nothing dropped (no useless store notification).
	{
		const kept = new Set(sessions.map((d) => d.workspaceId));
		const current = state.sessionActivity;
		let dropped = false;
		const next: Record<string, { streaming: boolean; blocked: boolean }> = {};
		for (const id of Object.keys(current)) {
			if (kept.has(id)) next[id] = current[id]!;
			else dropped = true;
		}
		if (dropped) setState("sessionActivity", reconcile(next));
	}
	// Persisted user-stop marks are confirmed (or dropped) against the roster first.
	reconcileUserStopped(sessions);
	// Roster truth wins over the attached chat: if the session we were
	// attached to vanished or went asleep, drop the session view (the
	// roster itself is fleet-scoped and survives).
	reconcileAttachedSession();
	pushDebug(
		"info",
		"roster",
		`roster frame: ${sessions.length} session process${sessions.length === 1 ? "" : "es"}`,
	);
}

/** Per-session UI state dropped when attaching to a different session. */
function resetSessionView(): void {
	setState("review", resetReviewState(state.review));
	resetBrowserUiRequests();
	// An ask form's report still waiting belongs to the session being left.
	dropUiGiven();
	clearWaitingUiRequests();
	setState({
		// Unknown until the new session's state frame lands; deep-link URL sync relies on it.
		sessionId: "",
		subagentsLoaded: { mirror: false, roster: false },
		sessionScope: undefined,
		capabilities: {},
		integrations: createIntegrationState(),
		resume: createResumeState(),
		compaction: createCompactionState(),
		workers: createWorkersState(),
		browserUi: createBrowserUiState(),
	});
	clearSubagentTranscripts();
	clearPendingDeltas();
	clearBtwNotes();
	// Same rationale as loadHistory: ids must not collide across transcripts.
	resetChatIds();
	setState({
		modelSynced: false,
		items: [],
		wireRefs: createWireRefTable(),
		stepSummaries: {},
		live: { active: false, blocks: [] },
		liveCalls: [],
		subagents: new ReactiveMap<string, SubagentInfo>() as Map<string, SubagentInfo>,
		jobWidgets: createJobWidgetsState(),
		terminal: createTerminalState(),
		stats: null,
		...createGoalState(),
		retryInfo: null,
		// The last state frame's flag belongs to the old process; the next frame re-reads it.
		compacting: false,
		workingIntent: undefined,
		advisorCatchup: undefined,
		awaitingAsyncWork: false,
		runReported: false,
		modal: null,
		loginUrl: null,
		loginCodeRequest: null,
		uiRequest: null,
		btw: createBtwState(),
		lightboxImage: null,
	});
}

/** Roster truth wins over the attached chat column: after a roster or
 *  session_status update, if the session we are attached to is missing or
 *  terminal-dead (asleep/error), drop the session view. Only asleep/error mark the
 *  session down (`sessionDownId`, the offline strip with Restart); a removed entry
 *  just clears the view to the no-session pane, after switchAwayFromRemoved had its
 *  chance to move to a neighbour. The roster itself is fleet-scoped and survives. Race guard: the clear MUST NOT fire while
 *  an attach to that session is in flight, since a freshly waking session reads
 *  as "asleep" in lagging roster frames right after wake-attach; the entry and
 *  in-flight state are re-checked against the POST-frame roster here. */
function reconcileAttachedSession(): void {
	syncAttachedReconnecting();
	const downId = state.sessionDownId;
	if (downId !== "" && !isSessionDead(state.sessionRoster.find((d) => d.workspaceId === downId)))
		setState("sessionDownId", "");
	const id = state.currentWorkspaceId;
	if (id === "") return;
	if (pendingAttachTarget() === id) return;
	const entry = state.sessionRoster.find((d) => d.workspaceId === id);
	if (!isSessionDead(entry)) return;
	// A removed entry is not a stop: drop its mark; the view clears without going offline.
	if (entry === undefined) clearUserStopped(id);
	// A user stop keeps the transcript behind the stopped strip; readiness drops,
	// and so do a compacting flag and a paused-run wait the dead process can no longer clear
	// (disposing it abandons an open run without an agent_end).
	else if (isUserStopped(id)) {
		setState({
			readyAt: undefined,
			compacting: false,
			awaitingAsyncWork: false,
			runReported: false,
		});
		return;
	}
	// Phase first: the transcript view is still mounted and reads it to fade
	// the session out before the writes below empty it. A switch in flight to
	// another session owns the phase (and still hides the old content).
	if (state.transcriptTarget === null)
		setState({ transcriptPhase: "idle", transcriptError: null, transcriptTarget: null });
	if (entry !== undefined) setState("sessionDownId", id);
	setState("currentWorkspaceId", "");
	setState("readyAt", undefined);
	resetSessionView();
	pushDebug(
		"info",
		"roster",
		`attached session process ${id.slice(0, 8)} is gone or asleep; session cleared`,
	);
}

/** Wire the browser-auth module into the store: mirror snapshots into the
 *  state fields and open the sign-in modal on signedOut. The module's
 *  statuses map 1:1, 'disabled' included (the server answered the probe
 *  `{ enabled: false }`; see bootAuth). */
export function initAuth(): () => void {
	const unsubscribe = subscribeAuth((snap: AuthSnapshot) => {
		setState("authStatus", snap.status);
		setState("authExpiresAt", snap.expiresAt);
		if (snap.status === "signedOut") setState("modal", "sign-in");
		// A 4401 close held the reconnect: the sign-in that just succeeded releases it.
		if (snap.status === "signedIn" && awaitingSignIn) connect();
		// The first /ctl/themes fetch may have been refused 401 before sign-in.
		if (snap.status === "signedIn" && state.themesError !== null) void reloadThemes();
	});
	return unsubscribe;
}

/** Boot-time probe. checkSession() answers 401 → the server HAS auth and the
 *  module moves to signedOut (modal opens); `{ enabled: false }` → auth is
 *  disabled and every existing path keeps behaving exactly as before. */
export function bootAuth(): void {
	void checkSession().catch((err: unknown) => {
		pushDebug(
			"error",
			"transport",
			`auth session probe failed: ${err instanceof Error ? err.message : String(err)}`,
		);
	});
}
/** The roster frame `next` is about to remove the attached session: open the nearest
 *  ACTIVE session before it in the sidebar order (`sessionsByProject`: groups, then
 *  rows), else the nearest after it. Active = `ready` or `reconnecting` (a live pair
 *  re-dialing) in `next`, so opening it is a plain attach: a session is never woken
 *  here. Skipped: asleep, error and transitional rows, rows of a missing project
 *  (WorkspaceRow `blocked`: the row cannot be opened), rows pending delete (they may
 *  be the next to vanish), and rows that vanish in this very frame (absent from
 *  `next`). With none, the view clears to the no-session state with no offline strip
 *  (reconcileAttachedSession). Must run BEFORE the roster write: the order is read
 *  from the pre-removal roster, and the switch's phase write keeps the transcript
 *  pane mounted so the removed session fades out. A user switch already in flight
 *  (phase target or pending attach) wins. */
function switchAwayFromRemoved(next: readonly RosterEntry[]): void {
	const id = state.currentWorkspaceId;
	if (id === "" || next.some((d) => d.workspaceId === id)) return;
	if (state.transcriptTarget !== null || pendingAttachTarget() !== null) return;
	const rows = sessionsByProject().flatMap((g) =>
		g.sessions.map((d) => ({ id: d.workspaceId, projectMissing: g.project.missing === true })),
	);
	const at = rows.findIndex((r) => r.id === id);
	if (at === -1) return;
	const byId = new Map(next.map((d) => [d.workspaceId, d]));
	const active = (r: { id: string; projectMissing: boolean }): boolean => {
		const status = byId.get(r.id)?.status;
		return (
			(status === "ready" || status === "reconnecting") &&
			!r.projectMissing &&
			!deletePendingIds().has(r.id)
		);
	};
	const target = rows.slice(0, at).reverse().find(active) ?? rows.slice(at + 1).find(active);
	if (target !== undefined) void switchToSession(target.id);
}

/** The roster is about to say the attached session is gone or dead (`next` is its entry
 *  after the frame): the chat pane unmounts as soon as hasLiveSession() flips, i.e. with
 *  the roster write itself, so the phase must already be idle by then for the
 *  transcript to fade the session out. reconcileAttachedSession clears the session
 *  right after. A switch in flight owns the phase and is left alone. */
function idleBeforeSessionDies(next: RosterEntry | undefined): void {
	const id = state.currentWorkspaceId;
	if (id === "" || state.transcriptTarget !== null || pendingAttachTarget() === id) return;
	if (!isSessionDead(next) || (next !== undefined && isUserStopped(id))) return;
	setState({ transcriptPhase: "idle", transcriptError: null, transcriptTarget: null });
}

/** A first connection still pending after this long shows the strip after all (the fleet is not answering). */
const STARTUP_CONNECT_GRACE_MS = 10_000;
let startupGraceTimer: ReturnType<typeof setTimeout> | undefined;

function armStartupGrace(): void {
	if (!state.transportStartup || startupGraceTimer !== undefined) return;
	startupGraceTimer = setTimeout(
		() => setState("transportStartup", false),
		STARTUP_CONNECT_GRACE_MS,
	);
}

/**
 * The edge continued the attachment this tab had before the socket dropped
 * (attach_result `resumed`): its ring replay delivered what was missed, and
 * no `attached`, `history`, `state` or `ready` frame follows. The transcript,
 * scope and session view are all still valid; only what the drop cleared
 * per-connection is restored: the boot session's readiness, and the calls
 * and mutations parked while no attachment was live.
 */
function resumeAttachment(workspaceId: string | undefined): void {
	if (workspaceId !== state.currentWorkspaceId) return;
	if (state.readyAt === undefined) setState("readyAt", readyAtBeforeDrop);
	retryNotAttachedCalls();
	resumeParkedMutations(state.sessionScope);
	// Watchers of this attachment need no frame that will not come: it is usable now.
	settleAttachedFrame(workspaceId);
	settleAttachmentState();
}

export function connect(): void {
	// Browser-only transport: without WebSocket and location there is nothing
	// to dial. (A bun test worker has no location; a timer armed by an earlier
	// suite in the same worker must no-op here, not crash on location.search.)
	if (typeof WebSocket === "undefined" || typeof location === "undefined") return;
	clearTimeout(reconnectTimer);
	reconnectTimer = undefined;
	awaitingSignIn = false;
	dialHalted = false;
	// A new connect() supersedes any live socket.
	if (socket !== null) teardownSocket(socket, "hold", BROWSER_REDIAL_CLOSE, "superseded");
	pushDebug("info", "transport", "connecting /ws");
	clearSilenceTimer(); // a new connect() supersedes any prior socket's deadline
	// One WebSocket per tab, same origin. It cannot carry headers, so the
	// off-loopback bearer token rides the query string when the page URL
	// carries one; loopback dev needs none. `after` resumes the server's ring
	// replay from the last seq this page received.
	const token = new URLSearchParams(location.search).get("token");
	const url = browserSocketUrl(location.origin, {
		clientId,
		after: lastSeq,
		proto: OMP_PROTO,
		token,
	});
	const ws = dialSocket(url);
	if (ws === null) return;
	socket = ws;
	armSilenceTimer();
	armStartupGrace();
	// The frame mux: one decoded server frame; `frameSeq` is its ring/priming
	// seq, null when the server sent it unsequenced.
	const handleFrame = (frame: ServerFrame, frameSeq: number | null): void => {
		if (frame.type === "attached") {
			pushDebug("info", "transport", `attached ${frame.scope}`);
			const switched = state.currentWorkspaceId !== "" && state.currentWorkspaceId !== frame.scope;
			// One batch: the incoming workspace's saved dock lands together with
			// its id, so no effect ever sees the previous workspace's dock under the new id.
			batch(() => {
				if (state.currentWorkspaceId !== frame.scope) restoreDockLayout(frame.scope);
				setState("currentWorkspaceId", frame.scope);
			});
			// The subagent forest is pulled afresh on every attach below.
			setState("subagentsLoaded", { mirror: false, roster: false });
			// The attach priming re-sends the running jobs' widgets (nothing when none run): drop the last attachment's.
			clearJobWidgets();
			setState("sessionDownId", "");
			clearUnread(frame.scope);
			// Every attach re-primes history from scratch: drop any in-flight
			// chunked-series accumulation from the previous attach/session.
			pendingHistory = null;
			pendingPresentations = undefined;
			pendingStepSummaries = undefined;
			// A fresh priming series starts; the replay-dedup window resets
			// (seqs restart per connection, see seenFrameSeqs).
			seenFrameSeqs.clear();
			// A priming attach delivers its own `ready`; nothing to restore (see resumeAttachment).
			readyAtBeforeDrop = undefined;
			// The priming re-sends the dialogs still open, after its state frame (see primedUiRequestIds).
			awaitingPrimingState = true;
			primedUiRequestIds = undefined;
			clearWaitingUiRequests();
			// Every attach starts a new attachment generation on the session side,
			// even a re-attach of the SAME session (wake after a UI stop keeps the
			// view, so it is not a switch). The scope of the previous generation
			// would make the on-attach calls below fail the session's stale-scope
			// check; drop it so they go out unscoped (the session accepts calls
			// without a scope) until the attachment's first `state` frame
			// re-stamps it via applyState.
			setState("sessionScope", undefined);
			// Finding #28: the attach waiter settles from the edge's id-keyed
			// attach_result, never from this PROXIED frame; the priming rides
			// the session pipe, which may be mid-redial when the attach lands.
			if (switched) {
				// In-flight calls belonged to the previous session; their results
				// are stale now and would be filtered out below. Clean up BEFORE
				// the getSubagents pull below, or rejectPendingCalls would kill the
				// fresh call too (and resetSessionView wipes its populated result).
				rejectPendingCalls(new Error("session switched"));
				resetSessionView();
				// Phase 3 session switch: drop readiness too. The edge only pipes
				// sessions that passed waitReady, so the proxied priming re-delivers
				// `ready` immediately; until then the composer stays gated and the
				// roster hint shows the session's status.
				setState("readyAt", undefined);
			}
			// Subagent mirror is per-session; pull on EVERY attach (first attach,
			// switch, roster re-attach after reconnect). Calls are answered only
			// once attached, so this is the earliest safe point.
			// Calls parked on "not attached" while the tab was detached go out again
			// now, under their own ids (see retryNotAttachedCalls in store/transport).
			retryNotAttachedCalls();
			void call("getSubagents")
				.then((subs) => {
					const next = new ReactiveMap<string, SubagentInfo>();
					for (const s of subs as SubagentInfo[]) if (s.id) next.set(s.id, s);
					batch(() => {
						setState("subagents", next);
						setState("subagentsLoaded", "mirror", true);
					});
				})
				.catch(() => {});
			// The worker roster is a separate read model: pull it on attach too, so
			// parked and idle workers reappear without waiting for a lifecycle frame.
			requestRosterRefresh();
			settingsAttached();
			// Watchers for this attachment (watchAttachment) wait for its first `state` frame.
			settleAttachedFrame(frame.scope);
			return;
		}
		// Stale-frame guard: session-scoped frames for a workspace this tab no
		// longer views (in flight during a switch) are dropped. The edge stamps
		// `scope` on session-scoped types only (isSessionScopedFrameType; the type
		// check stays as a belt). Fleet-scoped frames (session_status,
		// workspace_sessions, worktree_removed, ...) carry `workspaceId` as
		// PAYLOAD naming another row, a different key from the stamp, and always
		// pass. A session-scoped frame WITHOUT a stamp (a bare session) passes
		// too; there is nothing to mismatch. attach_result is a unicast answer
		// (not session-scoped) whose workspaceId is the ATTACHED workspaceId
		// (finding #28); id-matching against pendingAttach handles its staleness.
		if (
			isSessionScopedFrameType(frame.type) &&
			"scope" in frame &&
			frame.scope !== state.currentWorkspaceId
		)
			return;
		// Replay-dedup guard (finding #2): a delta live-delivered during the
		// paced prime is re-sent verbatim by the ring replay. Its seq was seen
		// on this connection already, so the second copy is the replay; drop
		// it (see seenFrameSeqs; unsequenced messages carry no seq).
		if (frameSeq !== null && frameSeq > 0 && seenFrameSeqs.has(frameSeq)) return;
		switch (frame.type) {
			case "history": {
				// A transcript over the client backpressure cap primes as
				// sequential frames (final: false … final: true); a frame
				// WITHOUT `final` (the original single-frame shape) is complete
				// on its own. Reassemble before loadHistory; it rebuilds items
				// from the whole transcript, so a partial load would lose data.
				// Each chunk's `presentations` and `stepSummaries` cover its own messages: the maps merge like the messages.
				if (frame.final === undefined) {
					pendingHistory = null;
					pendingPresentations = undefined;
					pendingStepSummaries = undefined;
					loadHistory(frame.messages, frame.presentations, frame.stepSummaries);
				} else if (frame.final) {
					const all =
						pendingHistory === null ? frame.messages : pendingHistory.concat(frame.messages);
					const presentations = mergeHistoryMaps(pendingPresentations, frame.presentations);
					const stepSummaries = mergeHistoryMaps(pendingStepSummaries, frame.stepSummaries);
					pendingHistory = null;
					pendingPresentations = undefined;
					pendingStepSummaries = undefined;
					loadHistory(all, presentations, stepSummaries);
				} else {
					pendingHistory =
						pendingHistory === null
							? frame.messages.slice()
							: pendingHistory.concat(frame.messages);
					pendingPresentations = mergeHistoryMaps(pendingPresentations, frame.presentations);
					pendingStepSummaries = mergeHistoryMaps(pendingStepSummaries, frame.stepSummaries);
				}
				break;
			}
			case "state":
				applyState(frame.state, frame.stats);
				if (awaitingPrimingState) {
					awaitingPrimingState = false;
					const open = frame.state.pendingUiRequestIds;
					if (open !== undefined) {
						primedUiRequestIds = new Set(open);
						// A shown dialog the session no longer holds belongs to a settled request or a
						// process that is gone: drop it without an answer, which would reach whatever
						// the current process holds under that id.
						if (state.uiRequest && !primedUiRequestIds.has(state.uiRequest.id)) showUiRequest(null);
					}
				}
				// The attachment's scope is set: decide the parked mutations.
				resumeParkedMutations(state.sessionScope);
				// Watchers whose `attached` frame landed post after the scope is set.
				settleAttachmentState();
				break;
			case "ready":
				// R8: the boot session's readiness gate cleared; the composer
				// un-gates. A stamped state frame may have set readyAt already;
				// this later broadcast wins either way.
				setState("readyAt", frame.readyAt);
				break;
			case "event":
				applyEvent(frame.event);
				break;
			case "command_echo":
				pushNotice("echo", frame.text);
				break;
			case "bash_chunk":
				appendBashChunk(frame.id, frame.text);
				break;
			case "terminal_output": {
				const chunk = terminalOutputOf(frame);
				if (chunk !== null) notifyTerminalOutput(chunk);
				break;
			}
			case "terminal_exit":
				setState("terminal", { status: "exited", exitCode: frame.exitCode });
				notifyTerminalExit(frame.exitCode);
				break;
			case "python_chunk":
				appendBashChunk(frame.id, frame.text);
				break;
			case "ephemeral_delta": {
				// Phase 11: /btw side-panel stream; route by streamId, ignore
				// stale frames from a superseded question. Coalesced into the
				// rAF flush by streamId (frames append); the flush re-checks
				// that this stream is still the panel's live one.
				applyBtwEphemeralDelta(state.btw, frame, pendingEphemeral, scheduleFlush);
				// A frame that names its record also streams the note, in every tab.
				if (frame.recordId !== undefined) applyBtwNoteDelta(frame.recordId, frame.text);
				break;
			}
			case "btw_record":
				applyBtwRecordFrame(frame);
				break;
			case "aside_handback":
				applyAsideHandBack(frame.messages);
				break;
			case "call_result":
				settleCallResult(frame);
				break;
			case "attach_result":
				// Finding #28: the edge answers attach with this id-keyed
				// unicast; unrelated global error frames never settle the
				// waiter. Unknown id = superseded/timed out: ignore.
				if (settleAttachResult(frame) && frame.resumed === true) {
					resumeAttachment(frame.workspaceId);
				}
				break;
			case "available_commands":
				setState("availableCommands", frame.commands);
				break;
			case "sessions":
				settleSessions(frame.id, frame.sessions);
				break;
			case "workspace_sessions":
				// Unicast answer to list_workspace_sessions (fleet-scoped: settle keyed
				// by workspaceId + effective limit, no session guards).
				settleWorkspaceSessions(frame.workspaceId, frame.sessions, frame.limit);
				break;
			case "spawned":
				// Unicast answer to spawn, settled by the command id it echoes. A refusal
				// rejects the waiter; its caller reports it once.
				settleSpawned(frame);
				break;
			case "daemons":
				setState({
					daemons: new Map(
						((frame.daemons as DaemonInfo[] | undefined) ?? []).map((d) => [daemonsKey(d), d]),
					),
					daemonsLoaded: true,
				});
				break;
			case "roster":
			case "roster_delta":
				applyRosterFrame(frame);
				break;
			case "session_activity": {
				// Edge-generated, fleet-scoped realtime activity for any managed session.
				// It names the row in its payload `workspaceId`, but it is not a session-scoped frame
				// type (not in SESSION_SCOPED_FRAME_LIST) and never carries the edge's `scope` stamp, so
				// the stale-frame guard above lets it through (per-session, not per-attachment) and it
				// applies regardless of which session this tab is attached to.
				// Snapshot streaming AND blocked BEFORE setState: state.sessionActivity[...]
				// is a live store proxy, so reading prev.* after the set would see the
				// NEW values and neither edge would ever fire.
				const prev = state.sessionActivity[frame.workspaceId];
				const wasStreaming = prev?.streaming === true;
				const wasBlocked = prev?.blocked === true;
				setState("sessionActivity", frame.workspaceId, {
					streaming: frame.streaming,
					blocked: frame.blocked,
				});
				// The attached session never notifies or latches unread (its live
				// signals are on-screen anyway). A split pane has no sidebar and its
				// host suppresses fleet-wide notifications too; a session shown in a
				// host split pane is on-screen as well.
				if (frame.workspaceId === state.currentWorkspaceId) break;
				if (isSplitPane || isInSplitPane(frame.workspaceId)) break;
				// Unread-on-completion: a detached turn's END is observable in
				// realtime (in_progress → idle while unfocused). The precedence in
				// session-activity hides an unread latch while the session still
				// streams (remote live truth beats the unread latch).
				if (wasStreaming && !frame.streaming) {
					markUnread(frame.workspaceId);
					// Only an observed turn end (endedTurn) notifies; a flip from a
					// runtime reset or a resync carries none.
					if (frame.endedTurn !== undefined) {
						const notice = outcomeNotice(frame.endedTurn);
						notifySession(frame.workspaceId, notice.kind, notice.body);
					}
				}
				// A dialog opening on a session whose activity was already known. The
				// first frame for a session (stream priming at page load) is not an
				// edge, so already-waiting sessions do not notify in a burst.
				if (prev !== undefined && !wasBlocked && frame.blocked) {
					notifySession(frame.workspaceId, "ask", "Waiting for input");
				}
				break;
			}
			case "session_status": {
				// finding #P1: announce the transition to a terminal rung
				// (ready/error) before patching the entry.
				const sessionBefore = state.sessionRoster.find((d) => d.workspaceId === frame.workspaceId);
				announceSessionStatus(
					sessionBefore,
					sessionBefore?.name ?? frame.workspaceId,
					frame.status,
				);
				if (frame.workspaceId === state.currentWorkspaceId)
					idleBeforeSessionDies(sessionBefore && { ...sessionBefore, status: frame.status });
				// Path-patch only the matching entry: its store object keeps identity and
				// only status/error notify. Setting `error: undefined` deletes the field,
				// so it clears unless the frame carries a fresh one.
				setState("sessionRoster", (d) => d.workspaceId === frame.workspaceId, {
					status: frame.status,
					error: frame.error,
				});
				pushDebug(
					frame.status === "error" || frame.error !== undefined ? "error" : "info",
					"roster",
					`session process ${frame.workspaceId.slice(0, 8)} → ${frame.status}${frame.error !== undefined ? `: ${frame.error}` : ""}`,
				);
				// Same reconcile as the roster frame: the attached session just
				// went asleep/error, so clear the session view (race-guarded).
				reconcileAttachedSession();
				break;
			}
			case "add_project_result":
				settleAddProject(frame);
				break;
			case "workspace_create_result":
				settleWorkspaceCreate(frame);
				break;
			case "project_branches":
				// Unicast answer to list_project_branches. Settled latest-wins by
				// projectId and remote (the frame carries no command id).
				settleProjectBranches(frame);
				break;
			case "registered_projects":
				// Phase 5: first-class project registry broadcast (fleet-scoped
				// like the roster; it survives session resets, and zero-session
				// projects still render via sessionsByProject).
				setState("registeredProjects", frame.projects);
				// Secret-free provider profile catalog rides the same
				// frame (optional; missing = no catalog).
				setState("providerProfiles", frame.providerProfiles ?? []);
				// Phase 4: the resolved fleet config path rides the same frame
				// (optional; missing = no config file). Also fleet-scoped:
				// resetSessionView must not wipe it.
				setState("fleetConfigPath", frame.configPath ?? null);
				break;
			case "worktree_delete_info":
				// Phase 5: unicast guard evidence for the delete-worktree
				// confirm, keyed by workspaceId (latest-wins like the frames
				// above; fleet-scoped).
				setState("worktreeDeleteInfo", (prev) => ({ ...prev, [frame.workspaceId]: frame }));
				break;
			case "worktree_removed": {
				// The fleet detected a worktree's directory vanished on disk and
				// evicted its session, so each eviction yields one toast plus an
				// aria-live announcement (same text, reusing the finding #P1
				// announce helper). Broadcast, fleet-edge-only like
				// registered_projects: no session guard (a bare omp-session
				// never sends it), and UI-initiated delete_worktree/remove never
				// produce this frame.
				const text = worktreeRemovedToastText(frame.name, frame.path);
				pushToast(text);
				announce(text);
				break;
			}
			case "daemon_logs_result":
				settleDaemonLogs(frame);
				break;
			case "daemon_control_result":
				settleDaemonControl(frame);
				break;
			case "files":
				settleFiles(frame.id, frame.files);
				break;
			case "subagent_lifecycle": {
				applySubagentLifecycle(frame.payload);
				// Parked and revivable state lives in the session roster: refetch it on lifecycle edges (SUB-10).
				requestRosterRefresh();
				break;
			}
			case "subagent_progress": {
				applySubagentProgress(frame.payload);
				break;
			}
			case "login_url":
				// No window.open here: async WS frames lack user activation and the
				// popup would be blocked. LoginPanel owns the tab handoff.
				setState("loginUrl", {
					url: frame.url,
					launchUrl: frame.launchUrl,
					instructions: frame.instructions,
				});
				break;
			case "login_code_request":
				// Every field is written, so a prompt that replaces an unanswered one (the store
				// merges objects) never keeps that one's masked or risk flag.
				setState("loginCodeRequest", {
					requestId: frame.requestId,
					title: frame.title,
					placeholder: frame.placeholder,
					secret: frame.secret,
					allowEmpty: frame.allowEmpty,
					riskAcknowledgement: frame.riskAcknowledgement,
				});
				break;
			case "ui_request":
				if (frame.method === "browser_ui") receiveBrowserUiRequest(frame);
				else {
					const request = { id: frame.id, method: frame.method, params: frame.params };
					const shown = state.uiRequest;
					if (!shown) showUiRequest(request);
					else if (shown.id === frame.id) {
						// The shown dialog re-sent by a priming attach stays mounted with what the user
						// typed; a different one under its id is the current process's, in its place.
						if (
							shown.method !== frame.method ||
							JSON.stringify(shown.params) !== JSON.stringify(frame.params)
						)
							showUiRequest(request);
					} else if (primedUiRequestIds?.has(frame.id)) queueUiRequest(request);
					else {
						// Replace-with-warning: a new dialog supersedes the shown one. Answer the
						// stale id as cancelled so its server-side pending promise settles instead
						// of hanging until socket close; dialogs waiting their turn keep waiting.
						console.warn(`ui_request ${frame.id} superseding unanswered ${shown.id}`);
						queueUiRequest(request, true);
						cancelUiRequest(shown.id);
					}
				}
				break;
			case "ui_request_end":
				// Finding #16: the dialog settled (answered/rejected). Dismiss
				// it if it's the one shown; the ring replay delivers this
				// AFTER a stale ui_request on resume, so an answered dialog
				// never reappears as a hanging modal. The frame carries no
				// method field, so browser_ui contributions always dismiss here
				// alongside the ask dialog.
				endBrowserUiRequest(frame.id);
				if (state.uiRequest?.id === frame.id && frame.answeredBy)
					pushNotice("info", `Question answered by ${frame.answeredBy}`);
				closeUiRequest(frame.id);
				break;
			case "settings_changed": {
				// Session-scoped broadcast: a fresh model after any setSetting,
				// so every attached tab's panel stays in sync.
				const model = (frame as { model: SettingsModel }).model;
				applySettingsModel(model);
				break;
			}
			case "skills_changed":
				// Effective disabledExtensions changed (web, TUI, or a settings file edit):
				// a fresh skill inventory, applied like a getSkillsState reply.
				setState("integrations", skillsPatch(state.integrations, frame.state));
				break;
			case "collab_status":
				setState("collabStatus", frame.status);
				break;
			case "job_widgets":
				applyJobWidgets(frame);
				break;
			case "step_summary":
				// A step's caption, written after the step ended (its card is already in the transcript).
				setState("stepSummaries", stepSummaryKey(frame.timestamp), frame.summary);
				break;
			case "error":
				// Finding #28: an error frame is a GLOBAL uncorrelated broadcast
				// (fire-and-forget spawn failures, a lost pipe for ANOTHER
				// session, "not attached" answers). It must never settle an
				// in-flight attach. Attach failures arrive as id-keyed
				// attach_result frames; global errors only display.
				setState("error", frame.error);
				pushDebug("error", "transport", `error frame: ${frame.error}`);
				break;
			case "hello_ok":
				// Finding #61: the browser enforces OMP_PROTO too. A bare
				// session leads its priming with hello_ok; the fleet edge
				// forwards the (pipe-gated) hello_ok. A mismatch is terminal;
				// fail closed: surface the error, tear the socket down, and do
				// NOT reconnect (the backoff loop would otherwise hot-loop
				// against an undrivable session).
				if (frame.proto !== OMP_PROTO) {
					failProtoMismatch(ws, `session process speaks OMP_PROTO ${String(frame.proto)}`);
					return;
				}
				break;
			default:
				// Anything else unknown is tolerated and ignored, never thrown.
				console.debug(`[omp-session] ignoring ${frame.type} frame`);
				break;
		}
		if (frameSeq !== null && frameSeq > 0 && isRingedFrameType(frame.type)) {
			seenFrameSeqs.add(frameSeq);
		}
	};
	ws.onopen = () => {
		if (socket !== ws) return;
		// Seqs restart with every connection's priming: only the overlap within
		// one connection is deduped (see seenFrameSeqs).
		seenFrameSeqs.clear();
		socketMessages = 0;
		lastDownlinkAt = Date.now();
		setConnected(true);
		setUplink(ws);
		setState({ connected: true, transportStartup: false });
		setState("reconnectDelay", 0);
		pushDebug("info", "transport", "stream open");
		// No boot-time calls: the fleet edge answers every call with "not
		// attached" until the browser picks a session. The attached handler
		// pulls getSubagents. On a RECONNECT the edge has no attach memory, so
		// re-attach to the session we were viewing; `resume` lets the edge
		// continue the previous attachment from its ring replay when it still can.
		if (state.currentWorkspaceId)
			void attachSession(state.currentWorkspaceId, true).catch(() => {});
		else settingsAttached(); // boot with no session: the fleet /ctl values back the display prefs
		// After the re-attach request, so a re-sent command that needs the
		// attachment follows it on the wire.
		resendUnsettled();
	};
	ws.onmessage = (ev) => {
		if (socket !== ws) return;
		const message = parseServerMessage(ev.data);
		if (message === null) {
			pushDebug("error", "transport", "malformed server message, reconnecting");
			teardownSocket(ws, "backoff", 4400, "malformed server message");
			return;
		}
		if (socketMessages++ === 0) reconnectAttempt = 0; // the socket proved itself
		lastDownlinkAt = Date.now();
		armSilenceTimer(); // any downlink activity (frame, ping, ack) means the peer is alive
		setState("lastFrameAt", Date.now());
		switch (message.kind) {
			case "ping":
				// Keepalive tick: nothing to apply, the deadline re-arm above is the point.
				break;
			case "ack":
				acknowledgeCommand(message.id);
				break;
			case "nack":
				refuseCommand(message.id, message.status, message.error);
				break;
			case "frame":
				// A priming seq (1..k, below DELTA_SEQ_START) never replaces a delta-era
				// resume point: a resumed attach sends no priming after the socket's open
				// frames, and `after=k` would make the edge refuse the parked attachment
				// and skip the ring replay. A restarted server's first delta still wins.
				if (
					message.seq !== null &&
					(message.seq >= DELTA_SEQ_START || lastSeq === null || lastSeq < DELTA_SEQ_START)
				)
					lastSeq = message.seq;
				handleFrame(message.frame, message.seq);
				break;
		}
	};
	ws.onclose = (ev) => {
		if (socket !== ws) return; // superseded or already torn down
		const typed = browserCloseFromCode(ev.code, ev.reason);
		pushDebug("info", "transport", `socket closed ${ev.code} ${ev.reason}`.trimEnd());
		switch (typed?.kind) {
			case "unauthorized":
				// Signed out or expired: no reconnect until the sign-in succeeds
				// (initAuth dials again on signedIn). Calls and unacked commands wait.
				awaitingSignIn = true;
				teardownSocket(ws, "hold");
				expireSession();
				break;
			case "forbidden":
				// Origin refused: retrying cannot succeed.
				setState("error", `connection refused: ${typed.message}`);
				pushDebug("error", "transport", `connection refused: ${typed.message}`);
				teardownSocket(ws, "never");
				break;
			case "proto_mismatch":
				failProtoMismatch(ws, `server refused this client (${typed.message})`);
				break;
			case "slow_consumer":
				// Drop-and-resume: the server dropped a slow reader and the ring
				// closes the gap. A socket that was delivering resumes at once.
				teardownSocket(ws, socketMessages > 0 ? "now" : "backoff");
				break;
			default:
				teardownSocket(ws, "backoff");
				break;
		}
	};
}

// ---------------------------------------------------------------------------
// Facade (Phase 3 store facade split): every action the original state.ts
// exported is re-exported here so call sites (components, tests) keep
// importing from "../state" byte-identical. Types and the store stay defined
// above; the actions live in apps/web/store/<domain>.ts.
// ---------------------------------------------------------------------------
export { isReady, isSessionChanging } from "./store/session";
export {
	argsSummary,
	truncateHead,
	setNotifyEnabled,
	toggleToolsExpanded,
	pushNotice,
	pushCompaction,
	addBashItem,
	resolveBashItem,
	dequeueLastQueued,
	stopTurn,
	resumeQueuedMessages,
	editQueuedMessage,
	deleteQueuedMessage,
	runQueuedMessageNow,
	deleteQueuedCommand,
	runQueuedCommandNow,
	promptInsert,
	setPromptInsert,
	promptFocusRequest,
	setPromptFocusRequest,
	startNewSession,
} from "./store/chat";
export {
	listSessions,
	listFiles,
	requestWorkspaceSessions,
	resumeSession,
	setSidebarVisible,
	setSidebarRunningOnly,
	setSidebarSessionTitleLines,
	setSidebarTitleFirst,
	closeDrawers,
	startWorkspaceNewSession,
	switchToSession,
	wakeAndAttach,
	setTxSidebarVisible,
	setView,
	toggleSidebar,
} from "./store/roster";
export {
	listProjectBranches,
	restartSessionById,
	spawnResume,
	stopSessionById,
	addProject,
	sendRemoveProject,
	createWorktree,
	createClone,
	syncProjects,
	openNewWorkspace,
	closeNewWorkspace,
	highlightProject,
	sendDeleteWorktree,
	sendWorktreeDeleteInfo,
	fetchCloneIntoProject,
} from "./store/projects";
export { applyDisplayAttributes, openAppearance, setDisplayPref } from "./store/display";
export {
	closeSessionDetails,
	closeWorktreeSessions,
	closeLightbox,
	openSessionDetails,
	openWorktreeSessions,
	openLightbox,
	sendLoginCode,
	sendUiResponse,
} from "./store/modals";
export { checkSession, signIn, signOut } from "./store/auth";
export { isUserStopped } from "./store/user-stopped";
export { refreshSettings, updateSetting } from "./store/settings";
export { refreshUsageReports, setSidebarUsage } from "./store/usage";
export {
	changeThemeLinked,
	changeThemeMode,
	chooseLinkedTheme,
	chooseSchemeTheme,
	reloadThemes,
	resyncTheme,
} from "./store/themes";
export {
	DEBUG_RING_CAP,
	fetchCtlDebug,
	fetchCtlTemplates,
	fetchSessionStderr,
	requestDaemonLogs,
	stopDaemon,
	restartDaemon,
} from "./store/transport";
export { steerSubagent, abortSubagent } from "./store/subagents";
export { dismissToast, pushToast } from "./store/toasts";
export { announce, appendBashChunk, applyEvent, cancelUiRequest, attachSession, call, clientId };
