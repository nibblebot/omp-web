import { type AgentMessage, ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import { IntegrationsMentionSource } from "@oh-my-pi/pi-coding-agent/autocomplete/mentions/sources/integrations";
import { getBlobsDir } from "@oh-my-pi/pi-utils";
import { toolWireSchema } from "@oh-my-pi/pi-ai/utils/schema";
import { formatModelSelectorValue } from "@oh-my-pi/pi-coding-agent/config/model-selector";
import { getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import { modelKind } from "@oh-my-pi/pi-catalog/types";
import type { ConfiguredThinkingLevel } from "@oh-my-pi/pi-coding-agent/utils/render-utils";
import { getAvailableThemesWithPaths, type Settings } from "@oh-my-pi/pi-coding-agent";
import { MODEL_ROLE_IDS } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import { cfgModelRoleStorage, cfgModelTags } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import {
	editSessionModelRole,
	sessionModelPresetInEffect,
} from "@oh-my-pi/pi-coding-agent/config/model-presets";
import { supportedModelSpeeds } from "@oh-my-pi/pi-coding-agent/config/service-tier";
import {
	disabledProviderIds,
	getModelMatchPreferences,
	resolveCliModel,
} from "@oh-my-pi/pi-coding-agent/config/model-resolver";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { BlobStore } from "@oh-my-pi/pi-coding-agent/session/blob-store";
import type { Model } from "@oh-my-pi/pi-ai";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import type { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";
import { USER_INTERRUPT_LABEL } from "@oh-my-pi/pi-coding-agent/session/messages";
import {
	isUserAuthoredQueuedMessage,
	toRestoredQueuedMessage,
} from "@oh-my-pi/pi-coding-agent/session/queued-messages";
import { resolveRoleModelFull } from "@oh-my-pi/pi-coding-agent/session/role-models";
import { isUserRequestEntry } from "@oh-my-pi/pi-coding-agent/session/transcript/transcript-entry";
import { cfgTaskAgentModelOverrides } from "@oh-my-pi/pi-coding-agent/task/settings";
import type {
	AbortAnswer,
	AsideAnswer,
	IntegrationMentionEntry,
	ModelBrowserEntry,
	ModelBrowserPage,
	ModelLockReason,
	QueuedCommandRef,
	QueuedMessageRef,
	QueuedMessagesSnapshot,
	QueueCompactionArgs,
	ToolBriefInfo,
	WebMethodName,
} from "#lib/wire/protocol";
import {
	MODEL_BROWSER_PAGE_BYTES,
	READ_ONLY_METHODS,
	TOOL_BRIEF_DESCRIPTION_CHARS,
} from "#lib/wire/protocol";
import { oversizedAudioNotice } from "#lib/wire/audio-limits";
import { oversizedImageNotice } from "#lib/wire/image-limits";
import { acceptsSamplingValue, isSamplingParameter, samplingValueError } from "#lib/wire/sampling";
import type { Audios, CollabSession, Images } from "./collab-session";
import { hasQueuedCompaction, removeQueuedCommand } from "./command-queue";
import { holdsFollowUps, queuedCompactionCommand } from "./queued-compaction";
import type { DaemonBroker } from "./daemon-broker";
import { startConversationFromConfig } from "./conversation-start";
import { listLoginProviders, signOutLogins } from "./login";
import { modelPrice } from "./model-price";
import { parseSwitchLevel } from "./model-switch-levels";
import { holdWebDefaults } from "./default-pins";
import type { SessionEntry } from "./session-entry";
import type { SessionLocks } from "./session-locks";
import { webSessionStats } from "./session-stats";
import {
	dropHeldQueue,
	holdQueuedMessages,
	type QueueHost,
	resumeHeldQueue,
	takeQueuedMessage,
} from "./queue-hold";
import { entryAudios, withAudios } from "./queued-audio";
import { createPluginMethods } from "./plugin-methods";
import { resolveSessionMainFile, MaterializeSessionError } from "./session-materialize";
import os from "node:os";
import { createDownloadMethods } from "./download-manifest";
import { createResumeHandlers, followSessionContinuation } from "./resume-adapter";
import { listWorkers, parkWorker, resolveTranscriptFile, reviveWorker } from "./worker-lifecycle";
import {
	getAdvisorOverview,
	getAdvisorStats,
	getAdvisorWarnings,
	setAdvisorEnabled,
} from "./advisor-service";
import { readAdvisorHistory } from "./advisor-history";
import { noteUserInput } from "./agent-mesh";
import { bracketSessionChange, getAutonomyAdapter } from "./autonomy-adapter";
import {
	cancelLoop,
	createGoal,
	dropGoal,
	getLoopPolicy,
	pauseGoal,
	pauseLoop,
	previewLoop,
	replaceGoal,
	resumeGoal,
	resumeLoop,
	setBudget,
	startGuidedGoal,
	startLoop,
} from "./goal-service";
import {
	getVibeState,
	killAllVibeWorkers,
	killVibeWorker,
	rehydrateVibeWorkers,
	sendVibeWorker,
	setVibeMode,
	spawnVibeWorker,
	waitVibeWorkers,
} from "./vibe-service";
import { serviceFor, type BtwPageCursor, type BtwTurnOptions } from "./btw-history-adapter";
import { asideSteeringFor, type AsideHost, type AsideMessage } from "./aside-steering";
import {
	abortCompactionRun,
	cancelPendingColdCompactionRun,
	compactionRequestRefusal,
	compactionSnapshot,
	executeCompaction,
	executeDropImages,
	executeShake,
} from "./compaction-adapter";
import { createLifecycleMethods, type LifecycleMirror } from "./lifecycle-adapter";
import { createComposerMethods } from "./composer-methods";
import { createPasteMethods } from "./paste-methods";
import { createExtensionAutocompleteMethods } from "./extension-autocomplete";
import { createSettingsMethods } from "./settings-methods";
import { buildUiContext, cancelEntryUiRequests, rejectEntryUiRequests } from "./ui-context";
import { setPluginBrowserUiEnabled } from "./browser-ui";
import { refreshKnownPlugins } from "./plugin-attribution";
import { createAnnotationMethods } from "./review-annotations";
import { createGitReviewMethods } from "./review-git";
import { createPlanReviewMethods, exitPlanMode } from "./review-plan";
import { buildSamplingState } from "./sampling";
import { createTodoMethods } from "./review-todos";
import { createJobMethods } from "./job-methods";
import { createTerminalMethods } from "./terminal-methods";
import { createScheduleSecretsMethods } from "./schedule-secrets-methods";
import { createShellVizMethods } from "./shell-viz-methods";
import { createPromptCacheMethods } from "./prompt-cache-methods";
import { createMcpMethods } from "./mcp-methods";
import { createSkillMethods } from "./skill-methods";
import { broadcast, broadcastHistory, broadcastTo, notifyAfterHistory } from "./client-delivery";
import { clearSubagents, readSubagentTranscript, subagentProgressFields } from "./subagent-mirror";
import { readSubagentImage } from "./subagent-image";
import {
	createGraphModelHandlers,
	type GraphNavigateOptions,
	type GraphQuery,
	type TurnRef,
	type TurnRewindOptions,
	warnUnsavedModelPreset,
} from "./graph-model-adapter";
import { transcriptHistoryFrames } from "./transcript-history";

// ---------------------------------------------------------------------------
// Model-role picker helpers (TUI model-hub parity).
// ---------------------------------------------------------------------------

// Role-id validation shared by the roles-picker mutations; matches the TUI
// model-hub custom-role regex.
const MODEL_ROLE_ID_RE = /^[a-zA-Z][\w-]*$/;

function assertModelRoleId(role: string): void {
	if (!MODEL_ROLE_ID_RE.test(role)) {
		throw new Error(`Invalid model role: ${role}`);
	}
}

/** Concrete thinking selectors accepted by setModelRole (excludes the "auto" sentinel). */
const THINKING_LEVEL_VALUES = Object.values(ThinkingLevel);

/**
 * The session's currently active role per the same cycle order the session
 * broker's state snapshot uses: built-in roles in canonical order, then
 * custom roles from settings. Undefined when no role cycle resolves.
 */
function activeRoleOf(session: AgentSession): string | undefined {
	const customRoles = Object.keys(session.settings.getModelRoles()).filter(
		(role) => !(MODEL_ROLE_IDS as readonly string[]).includes(role),
	);
	const cycle = session.getRoleModelCycle([...MODEL_ROLE_IDS, ...customRoles]);
	return cycle?.models[cycle.currentIndex]?.role;
}

/**
 * What a side turn streams to the attached tabs: its answer text as `ephemeral_delta` frames
 * (keyed by the asking call's stream id, and by the record id so every tab's note can follow),
 * and each saved state of its record as `btw_record` frames.
 */
function btwStreamHooks(
	entry: SessionEntry,
	streamId: number | undefined,
): Pick<BtwTurnOptions, "onDelta" | "onRecord"> {
	return {
		onDelta: (text, recordId) => {
			broadcastTo(entry.handle, {
				type: "ephemeral_delta",
				id: streamId ?? 0,
				text,
				recordId,
			});
		},
		onRecord: (record) => {
			broadcastTo(entry.handle, {
				type: "btw_record",
				record,
				...(streamId !== undefined ? { streamId } : {}),
			});
		},
	};
}

/**
 * Sends a message the aside held to main as the user's own (`steeringTarget: aside`): a steer while it
 * runs, a new turn when idle, templates unexpanded. Resolves once the session admitted it; rejects when
 * it was dropped or refused before admission. A failure after admission is an error frame.
 */
function sendAsideVerbatim(entry: SessionEntry, message: AsideMessage): Promise<void> {
	noteUserInput(message.text, message.images);
	const { promise, resolve, reject } = Promise.withResolvers<void>();
	let admitted = false;
	entry.session
		.prompt(message.text, {
			images: message.images,
			streamingBehavior: "steer",
			expandPromptTemplates: false,
			throwOnDrop: true,
			onPromptAdmitted: () => {
				admitted = true;
				resolve();
			},
		})
		.then(
			() => resolve(),
			(err: unknown) => {
				if (admitted) broadcast({ type: "error", error: String(err) });
				else reject(err instanceof Error ? err : new Error(String(err)));
			},
		);
	return promise;
}

/** What the session's aside steering uses of the entry: its /btw history, frames, and main. */
function asideHost(entry: SessionEntry): AsideHost {
	return {
		session: entry.session,
		service: () => serviceFor(entry.session),
		streamHooks: () => btwStreamHooks(entry, undefined),
		publishRecord: (record) => broadcastTo(entry.handle, { type: "btw_record", record }),
		handBack: (messages) => broadcastTo(entry.handle, { type: "aside_handback", messages }),
		sendVerbatim: (message) => sendAsideVerbatim(entry, message),
		error: (error) => broadcast({ type: "error", error }),
	};
}

// ---------------------------------------------------------------------------
// The METHODS dispatch table: every WebMethodName the `call` command
// route can invoke. Rows are closures over the session entry; the boot-local
// settings/authStorage singletons and the collab-session / daemon-broker
// surfaces are injected at construction. The dispatch core itself (routing,
// readiness gate, resync, login special-casing) lives in apps/session/index.ts.
// ---------------------------------------------------------------------------

export interface WebMethodsDeps {
	settings: Settings;
	authStorage: AuthStorage;
	collab: CollabSession;
	broker: DaemonBroker;
	/** Wake: materialize a session's stored transcripts from the fleet
	 * log store into the agent sessions dir (wired by apps/session/index.ts). */
	materializeSession: (
		entry: SessionEntry,
		args: { sessionId?: string },
	) => Promise<{ files: number; bytes: number } | { alreadyPresent: true }>;
	/** Blob store holding the sessions' externalized images; defaults to the agent directory's shared store. */
	blobStore?: BlobStore;
	/** Agent sessions root the session writes into (boot-time constant). */
	sessionsDir: string;
	/** Session bound cwd (resume scoping); entry.cwd matches it on this session. */
	cwd: string;
	/** True when a fleet callback pair is active (clone workspaces). A live
	 * pair is the ONLY way a bare session id can be resolved against the
	 * fleet store; without it, switchSession keeps its path semantics. */
	hasCallbackPair: () => boolean;
	/** Fleet mirror for acknowledged deletion; absent when no callback pair is active. */
	lifecycleMirror?: LifecycleMirror;
	/** Session-file locks: a switch claims its target's lock before it runs (session-locks.ts). */
	sessionLocks: Pick<SessionLocks, "change">;
	/** True while any browser consumer (direct socket or pair stream) is attached, for terminal output. */
	hasBrowserConsumers?: () => boolean;
	/** Bytes queued for browser consumers, for terminal output pacing. */
	deliveryBacklogBytes?: () => number;
}

export interface WebMethods {
	methods: Partial<
		Record<
			WebMethodName,
			(entry: SessionEntry, args: unknown[], streamId?: number) => Promise<unknown>
		>
	>;
	readOnly: Partial<Record<WebMethodName, true>>;
	notReadyGated: Partial<Record<WebMethodName, true>>;
	historyReload: Partial<Record<WebMethodName, true>>;
	nameOnly: Partial<Record<WebMethodName, true>>;
	getInFlightBash(): number;
	getInFlightPython(): number;
	/** True while the session terminal's shell is running (idle-exit suppression). */
	hasLiveTerminal(): boolean;
	/** Kill the session terminal (shutdown). */
	disposeTerminals(): void;
}

/**
/** * Interrupt a streaming turn to deliver queued input now, as the SDK's
 * `abort_and_deliver_queue` (RPC mode) and collab host do: a running bash or
 * eval call detaches into a background job instead of being killed, because
 * the operator is redirecting the agent, not stopping its work. Plain Stop
 * must not pass this; it still kills a running call.
 */
function interruptToDeliver(entry: SessionEntry): Promise<void> {
	return entry.session.abort({ reason: USER_INTERRUPT_LABEL, detachTools: true });
}

/**
 * Whether the running turn emitted any assistant content yet: text, reasoning, a tool call, an
 * image. Mirrors the TUI's Esc check: the streamed message first, then the transcript back to the
 * last user message (a tool result counts even when its call is not the last message).
 */
function turnProducedOutput(session: AgentSession): boolean {
	const hasOutput = (message: AgentMessage | null): boolean =>
		message?.role === "assistant" &&
		message.content.some((block) => {
			switch (block.type) {
				case "text":
					return block.text.trim().length > 0;
				case "thinking":
					return block.thinking.trim().length > 0;
				case "fallback":
					return false;
				default:
					return true;
			}
		});
	const state = session.state;
	// A host without agent state cannot prove the turn is empty: keep the normal stop.
	if (!state) return true;
	if (hasOutput(state.streamMessage)) return true;
	for (let i = state.messages.length - 1; i >= 0; i--) {
		const message = state.messages[i]!;
		if (message.role === "assistant") return hasOutput(message);
		if (message.role === "toolResult") return true;
		if (message.role === "user") return false;
	}
	return false;
}

/**
 * Stop on a turn the model has not answered yet withdraws it as the TUI's Esc does: the SDK's own
 * rewind (`navigateTree`) moves the leaf past the turn's prompt and returns that prompt's draft,
 * which the browser puts back in the composer. The abort row is not a static HISTORY_RELOAD, so
 * this branch resyncs the rebuilt transcript itself before it answers.
 */
async function withdrawUnstartedTurn(entry: SessionEntry): Promise<AbortAnswer> {
	const { session } = entry;
	const prompt = session.sessionManager.getBranch().findLast((item) => isUserRequestEntry(item));
	let editorText: string | undefined;
	let editorImages: AbortAnswer["editorImages"];
	// The SDK's draft carries images only; the prompt's clips go back to the composer from its entry.
	let editorAudios: AbortAnswer["editorAudios"];
	if (prompt) {
		editorAudios = entryAudios(prompt);
		const result = await session.navigateTree(prompt.id, { summarize: false, requireIdle: true });
		editorText = result.editorText;
		editorImages = result.editorImages;
	}
	await broadcastHistory(entry.handle, transcriptHistoryFrames(session));
	return { withdrawn: true, editorText, editorImages, ...(editorAudios ? { editorAudios } : {}) };
}

/**
 * The slice of a session the held-queue helpers drive. The clips of queued messages are read from the
 * raw queue messages (the SDK's own restore shape holds images only), so this also exposes them in
 * the order `clearQueue({ forInterrupt })` withdraws them: live steers and batches on their way
 * first, then the queue, user-authored messages only.
 */
function queueHost(session: AgentSession): QueueHost {
	const userAuthored = (messages: readonly AgentMessage[]) =>
		messages.filter(isUserAuthoredQueuedMessage);
	return {
		clearQueue: (options) => session.clearQueue(options),
		takeQueuedMessage: (text, queue) => session.takeQueuedMessage(text, queue),
		steer: (text, images, options) => session.steer(text, images, options),
		followUp: (text, images, options) => session.followUp(text, images, options),
		withdrawableQueues: () => ({
			steering: userAuthored([
				...session.agent.peekLiveSteeredMessages(),
				...session.agent.peekDeliveringMessages("steering"),
				...session.agent.peekSteeringQueue(),
			]),
			followUp: userAuthored([
				...session.agent.peekDeliveringMessages("followUp"),
				...session.agent.peekFollowUpQueue(),
			]),
		}),
		peekQueue: (queue) =>
			userAuthored(
				queue === "steering"
					? session.agent.peekSteeringQueue()
					: session.agent.peekFollowUpQueue(),
			),
	};
}

export function createWebMethods(deps: WebMethodsDeps): WebMethods {
	/**
	 * The `@` completion rows of the session's integration mention source: the
	 * mentionable eval preludes (`@computer`, `@browser`) and every connected MCP
	 * resource whose catalog is loaded (`@int:`). Ordered by the SDK source with
	 * an empty query: preludes first, then resources server by server. A catalog
	 * still loading is warmed for the next call, never waited on here.
	 */
	const integrationMentions = (entry: SessionEntry): IntegrationMentionEntry[] => {
		const source = new IntegrationsMentionSource({ manager: () => entry.mcpManager });
		const result = source.querySync({
			trigger: "@",
			prefix: "@int:",
			query: "",
			rawBody: "int:",
			syntaxLock: "integrations",
		});
		source.warm();
		return result.items.map((item) => ({
			url: item.insertText,
			label: item.label,
			detail: item.description ?? "",
			icon: item.pickerItem.icon ?? "mcp",
			...(item.state !== undefined ? { server: item.state } : {}),
		}));
	};

	/** In-flight user bash/python calls (idle suppression, R11); wrapper counters
	 *  around METHODS rows. */
	let inFlightBash = 0;
	let inFlightPython = 0;
	/** Fire-and-forget state frame, for a mid-call change browsers must see before the answer. */
	const publishState = (entry: SessionEntry): void => {
		void deps.broker.broadcastState(entry).catch(() => {});
	};

	/**
	 * Drains the command queue for a call that answers once it has. A queue holding a `/compact` drains in
	 * the background: the call must not wait out the turn the compaction queues behind, nor the compaction itself.
	 */
	const drainQueued = async (entry: SessionEntry): Promise<void> => {
		const drain = deps.collab.drainCommands(entry);
		if (!hasQueuedCompaction(entry.queuedCommands)) await drain;
	};

	// Calls whose only state change is the session name. The SDK name listener
	// (collab-session.ts wireSession) already broadcasts that change, so these
	// skip the post-mutation state broadcast and a rename yields one state frame.
	const NAME_ONLY: Partial<Record<WebMethodName, true>> = {
		setSessionName: true,
		resumeRename: true,
	};

	// Readiness gate (R8): before the boot session's provider/model/auth
	// resolution completes, prompt-family methods fail with a not_ready error
	// instead of failing obscurely against a half-built session.
	const NOT_READY_GATED: Partial<Record<WebMethodName, true>> = {
		prompt: true,
		steer: true,
		steerAside: true,
		followUp: true,
		resumeAgent: true,
		resumeQueue: true,
		runQueuedNow: true,
		queueCommand: true,
		queueCompaction: true,
		runQueuedCommandNow: true,
		predictNextMessage: true,
		// Sends the side answer's steering prompt as a `btw → main` custom message (steer or new turn).
		btwInject: true,
		// `/guided-goal` starts a turn with the SDK's hidden interview kickoff.
		guidedGoal: true,
	};

	// Calls that replace the transcript; every tab resyncs, not just the requester.
	// Handoff, compaction, shake, and image drops rewrite the transcript in place; every rewrite resyncs all tabs.
	const HISTORY_RELOAD: Partial<Record<WebMethodName, true>> = {
		newSession: true,
		switchSession: true,
		branch: true,
		fork: true,
		handoff: true,
		compactEx: true,
		shake: true,
		dropImages: true,
		clearSession: true,
		deleteSession: true,
		navigateTree: true,
		rewindTurn: true,
		reanswerAsk: true,
		resumeAfterAskReanswer: true,
		btwPromote: true,
	};

	async function changeSession(
		entry: SessionEntry,
		kind: "newSession" | "switchSession" | "branch",
		arg: string | undefined,
	): Promise<unknown> {
		// A READY clone's dropdown sends the session ID (the
		// fleet store key: path=id=sessionId), not a file path. The SDK
		// switchSession treats a non-existent path as "start fresh at
		// that path", which is the "only New session" defect. Resolve a
		// bare id (slash-free, non-.jsonl, not an existing file) against
		// the fleet store FIRST: materialize-if-cold via the callback
		// pair, then switch to the resolved main JSONL. Only when a pair
		// is active; direct/worktree sessions pass real paths and keep
		// the SDK path semantics unchanged.
		const target = kind === "switchSession" ? await resolveSwitchSessionTarget(entry, arg) : arg;
		// A switch claims its target's lock before anything changes: a session open in
		// another session process refuses here, with this session, its room and autonomy untouched.
		return deps.sessionLocks.change(kind === "switchSession" ? target : undefined, async () => {
			// A live room hosts this session's transcript; a session change ends it (guests get a bye).
			await deps.collab.stopRoom(entry, "session changed");
			// The SDK contract: new and switch stop the running agent; branch navigation does not.
			return bracketSessionChange(
				entry,
				kind !== "branch",
				(result) => {
					// The saved `/handoff --local` brief describes the transcript being replaced;
					// a download action from the old one must not reach it after the swap.
					if (!result.cancelled) entry.handoffBriefPath = undefined;
					return result.cancelled;
				},
				() => swapTranscript(entry, kind, target),
			);
		});
	}

	async function swapTranscript(
		entry: SessionEntry,
		kind: "newSession" | "switchSession" | "branch",
		arg: string | undefined,
	): Promise<{ cancelled: boolean; text?: string }> {
		const { session } = entry;
		holdWebDefaults(session);
		if (kind === "newSession") {
			const ok = await session.newSession(arg ? { parentSession: arg } : undefined);
			if (ok) {
				const warning = await startConversationFromConfig(session);
				if (warning) notifyAfterHistory(entry, warning, "warning");
				clearSubagents(entry);
				dropHeldQueue(entry);
				await deps.broker.broadcastAvailableCommands(entry);
			}
			return { cancelled: !ok };
		}
		if (kind === "switchSession") {
			await exitPlanMode(entry);
			const ok = await session.switchSession(arg as string);
			if (ok) {
				clearSubagents(entry);
				dropHeldQueue(entry);
				await deps.broker.broadcastAvailableCommands(entry);
				// The SDK rebinds the model preset the resumed file recorded, edits included.
				warnUnsavedModelPreset(entry, notifyAfterHistory);
			}
			return { cancelled: !ok };
		}
		const result = await session.branch(arg as string);
		if (!result.cancelled) {
			clearSubagents(entry);
			dropHeldQueue(entry);
			await deps.broker.broadcastAvailableCommands(entry);
		}
		return { text: result.selectedText, cancelled: result.cancelled };
	}

	/**
	 * Resolve a switchSession argument to a real main JSONL path. Real
	 * .jsonl file paths (worktree/direct dropdown picks, TUI) pass through
	 * unchanged. A bare session id is resolved only when a fleet callback
	 * pair is active (clone workspaces): materialize the session's stored
	 * transcripts if cold, then locate its main file under the sessions
	 * root. A store miss surfaces as typed `unavailable` (the membership
	 * rejection, never a silent fresh session).
	 */
	async function resolveSwitchSessionTarget(
		entry: SessionEntry,
		arg: string | undefined,
	): Promise<string> {
		const raw = arg ?? "";
		if (raw === "") {
			throw new Error("switchSession requires a session file path or session id");
		}
		const looksLikePath =
			raw.includes("/") ||
			raw.includes("\\") ||
			raw.endsWith(".jsonl") ||
			raw.startsWith(".") ||
			raw.startsWith("-");
		if (looksLikePath || !deps.hasCallbackPair()) {
			// Real path (worktree/direct) or no store to resolve against:
			// keep the SDK's path semantics, but open the newer copy when this
			// conversation went on in another file (the SDK's `--resume <path>`
			// does the same); resuming the old file would revive it as it was
			// before the move.
			if (!looksLikePath) return raw;
			const continuation = await followSessionContinuation(raw);
			return continuation?.session.path ?? raw;
		}
		// A bare id: verify membership against the local tree OR the fleet
		// store, materializing when cold. materializeSession throws typed
		// `unavailable` when the fleet lacks the session (the membership
		// boundary); a warm volume makes it a no-op.
		await deps.materializeSession(entry, { sessionId: raw });
		const mainFile = resolveSessionMainFile(deps.sessionsDir, raw);
		if (mainFile === null) {
			throw new MaterializeSessionError(
				"unavailable",
				`session ${raw} has no transcript on this workspace or in the fleet store`,
			);
		}
		const continuation = await followSessionContinuation(mainFile);
		return continuation?.session.path ?? mainFile;
	}

	const plugins = createPluginMethods({ cwd: deps.cwd });
	const graph = createGraphModelHandlers({
		rebuildTranscript: (entry) =>
			broadcastHistory(entry.handle, transcriptHistoryFrames(entry.session)),
		notifyAfterHistory,
		uiContext: buildUiContext,
		// A same-file rewind leaves the transcript id, so the goal change detaches no run; the
		// bracket only holds a queued continuation until the navigation (and any abort) lands.
		bracketChange: (entry, cancelled, change) =>
			bracketSessionChange(entry, false, cancelled, change),
	});
	const settingsMethods = createSettingsMethods({
		settings: deps.settings,
		// The SDK's own theme list (modes/setup builds it the same way): built-ins and custom theme files.
		getThemes: async () => (await getAvailableThemesWithPaths()).map((theme) => theme.name),
		broadcast: (model) => broadcast({ type: "settings_changed", model }),
	});
	const terminalMethods = createTerminalMethods({
		cwd: deps.cwd,
		hasBrowserConsumers: deps.hasBrowserConsumers ?? (() => true),
		deliveryBacklogBytes: deps.deliveryBacklogBytes ?? (() => 0),
	});
	const METHODS: Partial<
		Record<
			WebMethodName,
			(entry: SessionEntry, args: unknown[], streamId?: number) => Promise<unknown>
		>
	> = {
		...terminalMethods.methods,
		prompt: async (entry, a) => {
			const text = a[0] as string;
			const images = (a[1] ?? undefined) as Images;
			const audios = (a[2] ?? undefined) as Audios;
			noteUserInput(text, images, audios);
			if (await deps.collab.runBuiltinSlashCommand(entry, text, images, audios)) return undefined;
			void deps.collab.fireAndForgetPrompt(entry, text, images, audios);
			return undefined;
		},
		// Audio rides the SDK's steer/follow-up options (`SteerOptions.audios`, `FollowUpOptions.audios`),
		// so a clip sent during a running turn queues like any steer or follow-up.
		steer: async (entry, a) => {
			const images = (a[1] ?? undefined) as Images;
			const audios = (a[2] ?? undefined) as Audios;
			noteUserInput(a[0] as string, images, audios);
			return entry.session.steer(a[0] as string, images, audios?.length ? { audios } : undefined);
		},
		// `steeringTarget: aside`: the aside answers a message sent while the agent works (a /btw side turn
		// that steers the agent only with what it must act on). `taken: false` means nothing took it
		// (aside off, the agent idle, a /btw question running): the browser steers as usual.
		steerAside: async (entry, a) => {
			// The browser names its message (args `[id, text, images?]`), so a hand-back that lands
			// before this call answers still finds the id it remembered.
			const id = typeof a[0] === "string" ? a[0] : "";
			if (id === "") throw new Error("steerAside needs a message id.");
			const text = typeof a[1] === "string" ? a[1] : "";
			const images = a[2] as Images;
			const taken = await asideSteeringFor(asideHost(entry)).ask({
				id,
				text,
				...(images?.length ? { images } : {}),
			});
			if (!taken) return { taken: false } satisfies AsideAnswer;
			noteUserInput(text, images);
			return { taken: true } satisfies AsideAnswer;
		},
		// `input.continueShortcuts`: the submitted text was exactly a configured shortcut, so it is
		// not a message. `resume()` interrupts a running turn first and continues from current state.
		resumeAgent: async (entry, a) => {
			noteUserInput(typeof a[0] === "string" ? a[0] : "", undefined);
			await entry.session.resume();
		},
		followUp: async (entry, a) => {
			const images = (a[1] ?? undefined) as Images;
			const audios = (a[2] ?? undefined) as Audios;
			noteUserInput(a[0] as string, images, audios);
			// A `/compact` queued for turn end holds later follow-ups behind it (as interactive mode does):
			// they join the command queue and run after it, not into the turn that is about to yield.
			if (holdsFollowUps(entry)) {
				const notice = oversizedImageNotice(images) ?? oversizedAudioNotice(audios);
				if (notice) throw new Error(notice);
				entry.queuedCommands.commands.push({
					text: a[0] as string,
					images,
					...(audios?.length ? { audios } : {}),
				});
				return;
			}
			return entry.session.followUp(
				a[0] as string,
				images,
				audios?.length ? { audios } : undefined,
			);
		},
		getQueuedMessages: async (entry): Promise<QueuedMessagesSnapshot> => {
			const live = entry.session.getQueuedMessages();
			const { agent } = entry.session;
			// Same filter and order as the SDK's chip texts (getQueuedMessages), so each count lines up
			// with its chip: input the agent already took (live steering, then the batch on its way into
			// the next request) stays first in its queue until the transcript records it.
			const steeringImageCounts = [
				...agent.peekLiveSteeredMessages(),
				...agent.peekDeliveringMessages("steering"),
				...agent.peekSteeringQueue(),
			]
				.filter(isUserAuthoredQueuedMessage)
				.map((message) => toRestoredQueuedMessage(message).images?.length ?? 0);
			const followUpImageCounts = [
				...agent.peekDeliveringMessages("followUp"),
				...agent.peekFollowUpQueue(),
			]
				.filter(isUserAuthoredQueuedMessage)
				.map((message) => toRestoredQueuedMessage(message).images?.length ?? 0);
			return {
				steering: [...live.steering],
				followUp: [...live.followUp],
				liveSteered: live.liveSteered,
				steeringImageCounts,
				followUpImageCounts,
				paused: entry.pausedQueue.map(({ kind, message }) => ({
					kind,
					text: message.text,
					imageCount: message.images?.length ?? 0,
				})),
				commands: entry.queuedCommands.commands.map((command) => command.text),
				commandImageCounts: entry.queuedCommands.commands.map(
					(command) => command.images?.length ?? 0,
				),
				commandsPaused: entry.queuedCommands.paused,
			};
		},
		popLastQueuedMessage: async (entry) => {
			// The SDK pops the last user-authored message of steering, else of follow-up; read its clips first.
			const host = queueHost(entry.session);
			const raw = host.peekQueue!("steering").at(-1) ?? host.peekQueue!("followUp").at(-1);
			const popped = entry.session.popLastQueuedMessage();
			return popped ? withAudios(popped, raw) : entry.pausedQueue.pop()?.message;
		},
		clearQueue: async (entry) => {
			entry.pausedQueue.length = 0;
			entry.queuedCommands.commands.length = 0;
			return entry.session.clearQueue();
		},
		abort: async (entry) => {
			// Mirror the TUI's Esc: a turn whose model has not answered yet (no text, reasoning,
			// tool call, or result) is withdrawn below instead of left as an empty interrupted turn.
			const withdraw = entry.session.isStreaming && !turnProducedOutput(entry.session);
			// Stop always cancels a pending ask, even when the SDK's signal never reaches it.
			cancelEntryUiRequests(entry);
			holdQueuedMessages(queueHost(entry.session), entry.pausedQueue);
			// Stop also holds queued slash commands until Resume queue.
			entry.queuedCommands.paused = true;
			getAutonomyAdapter(entry).stopForHostAbort();
			await entry.session.abort({ reason: USER_INTERRUPT_LABEL });
			for (const [id, snapshot] of entry.subagentSnapshots) {
				if (snapshot.status === "pending" || snapshot.status === "running") {
					await deps.collab.abortSubagent(entry, id).catch(() => {});
				}
			}
			if (withdraw) return withdrawUnstartedTurn(entry);
		},
		resumeQueue: async (entry) => {
			entry.queuedCommands.paused = false;
			const result = await resumeHeldQueue(queueHost(entry.session), entry.pausedQueue);
			await drainQueued(entry);
			return result;
		},
		takeQueued: async (entry, a) =>
			takeQueuedMessage(queueHost(entry.session), entry.pausedQueue, a[0] as QueuedMessageRef),
		queueCommand: async (entry, a) => {
			const images = (a[1] ?? undefined) as Images;
			const audios = (a[2] ?? undefined) as Audios;
			noteUserInput(a[0] as string, images, audios);
			const notice = oversizedImageNotice(images) ?? oversizedAudioNotice(audios);
			if (notice) throw new Error(notice);
			entry.queuedCommands.commands.push({
				text: a[0] as string,
				images,
				...(audios?.length ? { audios } : {}),
			});
			await drainQueued(entry);
		},
		// `/compact` sent with the follow-up key: runs once the turn yields (or at once when idle). Validated
		// here so a malformed request is refused now; the run-time gates (model, route) judge it at the yield.
		queueCompaction: async (entry, a) => {
			const input = (a[0] ?? {}) as { mode?: unknown; instructions?: unknown };
			const request: QueueCompactionArgs = {
				...(typeof input.mode === "string" && input.mode ? { mode: input.mode } : {}),
				...(typeof input.instructions === "string" && input.instructions.trim()
					? { instructions: input.instructions }
					: {}),
			};
			const refusal = compactionRequestRefusal(request);
			if (refusal) throw new Error(refusal);
			entry.queuedCommands.commands.push(queuedCompactionCommand(entry, request));
			await drainQueued(entry);
		},
		takeQueuedCommand: async (entry, a) => {
			const ref = a[0] as QueuedCommandRef;
			removeQueuedCommand(entry.queuedCommands, ref.index, ref.text);
			void deps.broker.broadcastState(entry).catch(() => {});
		},
		runQueuedCommandNow: async (entry, a) => {
			const ref = a[0] as QueuedCommandRef;
			const command = removeQueuedCommand(entry.queuedCommands, ref.index, ref.text);
			if (!command) return;
			if (!entry.queuedCommands.paused) {
				// Front of the queue: the running turn's next stop (agent_pause or agent_end) drains it first.
				entry.queuedCommands.commands.unshift(command);
				if (entry.session.isStreaming) await interruptToDeliver(entry);
				await drainQueued(entry);
				return;
			}
			// Stop paused the queue: run this one now and leave the rest for Resume queue.
			if (entry.session.isStreaming) await interruptToDeliver(entry);
			const run = deps.collab.runCommandNow(entry, command);
			if (command.compaction) {
				// The call answers now; the compaction settles later and its resync reaches every tab.
				void run
					.catch((err) => broadcast({ type: "error", error: String(err) }))
					.finally(() => publishState(entry));
				return;
			}
			await run;
			void deps.broker.broadcastState(entry).catch(() => {});
		},
		runQueuedNow: async (entry, a) => {
			const ref = a[0] as QueuedMessageRef;
			if (ref.paused === undefined && ref.kind === "follow-up") {
				entry.session.promoteQueuedMessage(ref.text);
				return;
			}
			const message = takeQueuedMessage(queueHost(entry.session), entry.pausedQueue, ref);
			if (!message) return;
			const { audios } = message;
			if (ref.paused !== undefined) {
				if (entry.session.isStreaming)
					await entry.session.steer(
						message.text,
						message.images,
						audios?.length ? { audios } : undefined,
					);
				else void deps.collab.fireAndForgetPrompt(entry, message.text, message.images, audios);
				return;
			}
			await interruptToDeliver(entry);
			void deps.collab.fireAndForgetPrompt(entry, message.text, message.images, audios);
		},
		// newSession/clearSession/freshSession/deleteSession land via the lifecycle spread below.
		switchSession: (entry, a) => changeSession(entry, "switchSession", a[0] as string),
		branch: (entry, a) => changeSession(entry, "branch", a[0] as string),
		getSessionGraph: async (entry, a) => graph.getSessionGraph(entry, (a[0] ?? {}) as GraphQuery),
		// Read-only (READ_ONLY_METHODS): the session tree's split and branch-end rows, no args.
		getSessionBranches: async (entry) => graph.getSessionBranches(entry),
		navigateTree: async (entry, a) =>
			graph.navigateTree(entry, a[0] as string, (a[1] ?? {}) as GraphNavigateOptions),
		reanswerAsk: async (entry, a) =>
			graph.reanswerAsk(entry, a[0] as string, (a[1] ?? {}) as { revision?: string }),
		resumeAfterAskReanswer: async (entry) => graph.resumeAfterAskReanswer(entry),
		// A transcript turn's Edit & resend / Retry (args `[{ role, at }, { act? }]`): a same-file
		// rewind past its prompt. `act` ("edit" | "retry", additive) names the turn action.
		rewindTurn: async (entry, a) =>
			graph.rewindTurn(entry, a[0] as TurnRef, (a[1] ?? {}) as TurnRewindOptions),
		// Read-only (READ_ONLY_METHODS): the entry id a transcript turn (args `[{ role, at }]`) names on the branch.
		findTurnEntry: async (entry, a) => graph.findTurnEntry(entry, a[0] as TurnRef),
		retry: (entry) => entry.session.retry(),
		// `/fork` copies the session into a new file; with an entry id it holds only the
		// conversation up to that message (the TUI's turn Fork). An entry fork is a snapshot:
		// stop running work and drop the queue first, then move onto the new transcript. The
		// goal hooks bracket the file switch, and the answer names the file so browsers can
		// say where the previous one went.
		fork: async (entry, a) => {
			const entryId = typeof a[0] === "string" && a[0] ? (a[0] as string) : undefined;
			const { session } = entry;
			const previousSessionFile = session.sessionFile;
			const cancelled = await bracketSessionChange(
				entry,
				entryId !== undefined,
				(refused: boolean) => refused,
				async () => {
					if (entryId !== undefined && session.isBusyForSnapshot) {
						cancelEntryUiRequests(entry);
						await session.abortForRewind();
						dropHeldQueue(entry);
					}
					const ok = await session.fork(entryId);
					if (ok) {
						clearSubagents(entry);
						dropHeldQueue(entry);
						await deps.broker.broadcastAvailableCommands(entry);
						warnUnsavedModelPreset(entry, notifyAfterHistory);
					}
					return !ok;
				},
			);
			return {
				cancelled,
				sessionFile: session.sessionFile,
				previousSessionFile,
			};
		},
		// `/handoff` is the SDK's `/compact handoff` (19.0.0): a background compaction that keeps the
		// live turn running and commits the handoff summary at its next boundary. Cancelled by abortCompaction.
		handoff: (entry, a) => {
			const pending = entry.session.compact(a[0] as string | undefined, { mode: "handoff" });
			// The SDK marks the background compaction before its first await; publish
			// that now so browsers show progress while the document is generated.
			// A throw skips the post-mutation resync, so a failure republishes the
			// cleared flag itself.
			publishState(entry);
			return pending.then(
				// The answer keeps its `{ document }` shape: the committed handoff summary.
				(result) => ({ document: result.summary }),
				(err: unknown) => {
					publishState(entry);
					throw err;
				},
			);
		},
		setSessionName: (entry, a) => entry.session.setSessionName(a[0] as string, "user"),
		// Phase 9 (SDK 18.2.6): /goal and /plan are NOT ACP-intercepted server-side, so
		// goal/plan control drives the SDK directly. The post-mutation state
		// broadcast re-reads getGoalModeState()/getPlanModeState()?.enabled.
		setPlanModeState: async (entry, a) => {
			const next = a[0] as { enabled: boolean } | undefined;
			if (!next?.enabled) return exitPlanMode(entry);
			// The TUI's mode gates (interactive-mode.ts #planSessionModeTransition): precise is exclusive with plan.
			if (entry.session.getPreciseModeState()?.enabled) throw new Error("Exit precise mode first");
			// Same path rule as the TUI (#getPlanFilePath): the session's reference path, else the SDK default.
			entry.session.setPlanModeState({
				enabled: true,
				planFilePath: entry.session.getPlanReferencePath() || "local://PLAN.md",
			});
		},
		// SDK 19.6.0 /precise, headless: the TUI's #enterPreciseMode/#exitPreciseMode. The SDK owns the
		// state (turn recovery reads it); the mode journal records it as the terminal does.
		setPreciseModeState: async (entry, a) => {
			const { session } = entry;
			const first = a[0];
			const enabled =
				typeof first === "object" && first !== null && "enabled" in first && first.enabled === true;
			if (!enabled) {
				if (!session.getPreciseModeState()?.enabled) return;
				session.setPreciseModeState(undefined);
				session.sessionManager.appendModeChange("none");
				return;
			}
			if (session.getPreciseModeState()?.enabled) return;
			if (session.getPlanModeState()?.enabled) throw new Error("Exit plan mode first");
			const getVibe = session.getVibeModeState;
			if (typeof getVibe === "function" && getVibe.call(session)?.enabled === true) {
				throw new Error("Exit vibe mode first");
			}
			const goal = session.getGoalModeState();
			if (goal && (goal.enabled || goal.goal.status === "paused")) {
				throw new Error("Exit goal mode first");
			}
			session.setPreciseModeState({ enabled: true });
			session.sessionManager.appendModeChange("precise");
		},
		// Goal runtime owns consent, budgets, and exclusion guards (goal-service).
		goalCreate: (entry, a) => {
			const first = a[0];
			if (typeof first === "object" && first !== null) {
				const input = first as { objective?: unknown; tokenBudget?: number; consent?: boolean };
				return createGoal(entry, {
					objective: String(input.objective ?? ""),
					tokenBudget: input.tokenBudget,
					consent: input.consent,
				});
			}
			return createGoal(entry, { objective: String(first ?? ""), consent: true });
		},
		goalReplace: (entry, a) =>
			replaceGoal(entry, {
				objective: String(a[0] ?? ""),
				...(typeof a[1] === "object" && a[1] !== null
					? (a[1] as { tokenBudget?: number; consent?: boolean })
					: {}),
			}),
		goalBudget: (entry, a) => setBudget(entry, typeof a[0] === "number" ? a[0] : undefined),
		goalPause: (entry) => pauseGoal(entry),
		goalResume: (entry, a) =>
			resumeGoal(
				entry,
				typeof a[0] === "object" && a[0] !== null ? (a[0] as { consent?: boolean }) : undefined,
			),
		goalDrop: (entry) => dropGoal(entry),
		// `/guided-goal`: the SDK's hidden interview kickoff as a synthetic developer prompt.
		// The turn runs detached like the prompt relay, so a late failure is a session error.
		guidedGoal: async (entry, a) =>
			startGuidedGoal(entry, typeof a[0] === "string" ? a[0] : undefined, {
				onLateError: (error) => broadcast({ type: "error", error: String(error) }),
			}),
		formatSessionAsText: async (entry) => entry.session.formatSessionAsText(),

		// Model-roles picker (TUI model-hub parity). All three are mutations:
		// none sit in READ_ONLY_METHODS (the post-mutation broadcast refreshes state,
		// incl. the catalog) and, like setModel, none are readiness-gated or
		// transcript reloads. Persistence scope follows `modelRoleStorage`, except
		// that a session on a model preset keeps role edits to itself until the
		// preset is saved, as in the TUI model hub. A changed role applies live
		// only when it is the session's active role.
		setModelRole: async (entry, a) => {
			const { session } = entry;
			const role = String(a[0] ?? "");
			assertModelRoleId(role);
			const provider = String(a[1]);
			const modelId = String(a[2]);
			// `auto` cannot round-trip through a baked `provider/model:level`
			// role value, so reject it (the TUI persists it via
			// defaultThinkingLevel instead). "inherit"/undefined → no explicit
			// thinking baked in.
			const rawLevel = a[3];
			let level: ThinkingLevel | undefined;
			if (rawLevel !== undefined) {
				const asString = String(rawLevel);
				if (asString === "auto") {
					throw new Error(
						"Thinking level 'auto' cannot be baked into a role value; pick a concrete level or 'inherit'",
					);
				}
				if (!(THINKING_LEVEL_VALUES as readonly string[]).includes(asString)) {
					throw new Error(`Invalid thinking level: ${asString}`);
				}
				level = asString === ThinkingLevel.Inherit ? undefined : (asString as ThinkingLevel);
			}
			let model = session
				.getAvailableModels()
				.find((m) => m.provider === provider && m.id === modelId);
			if (!model) {
				// Cold start: discovery-backed providers populate seconds after
				// session ready; wait for in-flight discovery before giving up
				// (mirrors setModel).
				await session.modelRegistry.awaitBackgroundRefresh();
				model = session
					.getAvailableModels()
					.find((m) => m.provider === provider && m.id === modelId);
			}
			if (!model) throw new Error(`Model not found: ${provider}/${modelId}`);
			const settings = session.settings;
			const targetScope = cfgModelRoleStorage.get(settings) === "project" ? "project" : "global";
			const modelRoleValue = formatModelSelectorValue(`${model.provider}/${model.id}`, level);
			if (role === "default") {
				const onPreset = sessionModelPresetInEffect(settings) !== undefined;
				const { switched } = await session.setModel(model, "default", {
					thinkingLevel: level,
					persist: !onPreset && targetScope === "global",
				});
				if (!switched) return { role, provider: model.provider, id: model.id };
				if (onPreset) {
					editSessionModelRole(settings, session, role, modelRoleValue);
				} else if (targetScope === "project") {
					settings.setProjectModelRole("default", modelRoleValue);
				}
				// setModel bakes `level` into the persisted role value but keeps the
				// live effort; apply it like the TUI model hub's onAssign does.
				if (level !== undefined) session.setThinkingLevel(level);
				return { role, provider: model.provider, id: model.id };
			}
			if (!editSessionModelRole(settings, session, role, modelRoleValue)) {
				if (targetScope === "project") {
					settings.setProjectModelRole(role, modelRoleValue);
				} else {
					settings.setModelRole(role, modelRoleValue);
				}
			}
			// Apply live when the changed role is the session's active role.
			if (activeRoleOf(session) === role) {
				const resolved = resolveRoleModelFull(
					settings,
					role,
					session.getAvailableModels(),
					session.model,
				);
				if (resolved.model) {
					await session.applyRoleModel({
						role,
						model: resolved.model,
						thinkingLevel: resolved.thinkingLevel,
						explicitThinkingLevel: resolved.explicitThinkingLevel,
					});
				}
			}
			return { role, provider: model.provider, id: model.id };
		},
		clearModelRole: async (entry, a) => {
			const { session } = entry;
			const role = String(a[0] ?? "");
			assertModelRoleId(role);
			const settings = session.settings;
			const targetScope = cfgModelRoleStorage.get(settings) === "project" ? "project" : "global";
			// Capture the active role before clearing, since an unassigned role drops
			// out of the cycle entirely, so the post-clear cycle can't name it.
			const wasActive = activeRoleOf(session) === role;
			// On a model preset the role is unset for this session alone.
			if (!editSessionModelRole(settings, session, role, undefined)) {
				if (targetScope === "project") {
					settings.clearProjectModelRole(role);
				} else {
					settings.setModelRole(role, undefined);
				}
			}
			if (!wasActive) return { role };
			// The cleared role re-resolves from the newly exposed persisted layer
			// (on a preset it stays unset); apply the effective value live when one resolves.
			// applyRoleModel switches without persisting and then applies the
			// role's explicit thinking, which a bare setModel never does live.
			const resolved = resolveRoleModelFull(
				settings,
				role,
				session.getAvailableModels(),
				session.model,
			);
			if (!resolved.model) return { role };
			await session.applyRoleModel({
				role,
				model: resolved.model,
				thinkingLevel: resolved.thinkingLevel,
				explicitThinkingLevel: resolved.explicitThinkingLevel,
			});
			return { role };
		},
		setModelRoleHidden: async (entry, a) => {
			const role = String(a[0] ?? "");
			assertModelRoleId(role);
			const hidden = a[1] === true;
			const settings = entry.session.settings;
			const tags = cfgModelTags.get(settings);
			// modelTags is a global-layer setting: persist globally, and the
			// picker filters hidden roles client-side while they stay functional.
			cfgModelTags.set(settings, { ...tags, [role]: { ...tags[role], hidden } });
			return { role, hidden };
		},
		setThinkingLevel: async (entry, a) => {
			const { session } = entry;
			const level = a[0] as ConfiguredThinkingLevel;
			const supported = session.getAvailableEffortSelectors();
			if (!supported.includes(level)) {
				const model = session.model
					? `${session.model.provider}/${session.model.id}`
					: "the current model";
				const list = supported.length > 0 ? supported.join(", ") : "none";
				throw new Error(`Thinking "${level}" is not supported by ${model}. Supported: ${list}.`);
			}
			session.setThinkingLevel(level);
		},
		switchModel: async (entry, a) => {
			const { session } = entry;
			const selector = a[0] as string;
			await session.modelRegistry.awaitBackgroundRefresh();
			const scoped = session.scopedModels.map((scopedModel) => scopedModel.model);
			const resolved = resolveCliModel({
				cliModel: selector,
				modelRegistry: session.modelRegistry,
				availableModels: scoped.length > 0 ? scoped : undefined,
				settings: session.settings,
				preferences: getModelMatchPreferences(session.settings),
			});
			if (!resolved.model) throw new Error(resolved.error ?? `Unknown model: ${selector}`);
			// The picker's slider level (a[1]) wins, then a `:level` suffix; with neither, the SDK
			// keeps the session's level (auto included), clamped to the new model, and applies the
			// model's own default only when no level is set, as its own picker does. Model and level
			// land in one call, so the session never runs the model at a stale level.
			const thinkingLevel: ConfiguredThinkingLevel | undefined =
				a[1] !== undefined && a[1] !== null
					? parseSwitchLevel(resolved.model, a[1])
					: resolved.thinkingLevel;
			await session.setModelTemporary(resolved.model, thinkingLevel);
			return {
				provider: resolved.model.provider,
				id: resolved.model.id,
				// What the session now runs, after any clamp: `auto` while auto-thinking.
				thinkingLevel: session.configuredThinkingLevel(),
			};
		},
		getModelBrowser: async (entry, a): Promise<ModelBrowserEntry[] | ModelBrowserPage> => {
			const { session } = entry;
			const page = a[0] as { from?: unknown } | undefined;
			if (
				page !== undefined &&
				(typeof page?.from !== "number" || !Number.isSafeInteger(page.from) || page.from < 0)
			) {
				throw new Error("getModelBrowser page requires a non-negative integer from");
			}
			await session.modelRegistry.awaitBackgroundRefresh();
			const usable = new Set(
				// "all": role assignments may name non-chat models (search, tts, ...), which the chat-only default hides.
				session.modelRegistry.getAvailable("all").map((model) => `${model.provider}/${model.id}`),
			);
			const disabled = disabledProviderIds(session.settings);
			// Same scope `switchModel` and the SDK's `^` mention resolution use; empty = unscoped, no row is marked.
			const scope = new Set(
				session.scopedModels.map(({ model }) => `${model.provider}/${model.id}`),
			);
			const toRow = (model: Model): ModelBrowserEntry => {
				const { provider, id, contextWindow, reasoning } = model;
				const locked: ModelLockReason | undefined = disabled.has(provider)
					? "disabled"
					: usable.has(`${provider}/${id}`)
						? undefined
						: "credentials";
				// Same set the session derives for an active model, minus off/auto.
				const thinkingEfforts = getSupportedEfforts(model);
				// Service-tier speeds the model realizes as `:fast`/`:std` mention suffixes.
				const speeds = supportedModelSpeeds(model);
				return {
					provider,
					id,
					contextWindow,
					reasoning,
					kind: modelKind(model),
					price: modelPrice(model),
					...(thinkingEfforts.length > 0 ? { thinkingEfforts: [...thinkingEfforts] } : {}),
					...(thinkingEfforts.length > 0 && model.thinking?.defaultLevel !== undefined
						? { thinkingDefault: model.thinking.defaultLevel }
						: {}),
					...(thinkingEfforts.length > 0 &&
					model.thinking?.effortMap !== undefined &&
					Object.keys(model.thinking.effortMap).length > 0
						? { thinkingEffortMap: { ...model.thinking.effortMap } as Record<string, string> }
						: {}),
					...(speeds.length > 0 ? { speeds: [...speeds] } : {}),
					...(locked ? { locked } : {}),
					...(scope.has(`${provider}/${id}`) ? { scoped: true as const } : {}),
				};
			};
			const models = session.modelRegistry.getAll();
			if (page === undefined) return models.map(toRow);
			// One answer must fit one callback envelope: rows from `from` up to the byte budget,
			// at least one so the reader always advances.
			const from = page.from as number;
			const entries: ModelBrowserEntry[] = [];
			let bytes = 2;
			let index = from;
			for (; index < models.length; index++) {
				const row = toRow(models[index]!);
				const rowBytes = Buffer.byteLength(JSON.stringify(row), "utf8") + 1;
				if (entries.length > 0 && bytes + rowBytes > MODEL_BROWSER_PAGE_BYTES) break;
				entries.push(row);
				bytes += rowBytes;
			}
			return index < models.length ? { entries, next: index } : { entries };
		},
		setTaskModel: async (entry, a) => {
			const { settings } = entry.session;
			const selector = a[0] as string | null;
			const next = { ...cfgTaskAgentModelOverrides.get(settings) };
			if (selector === null) delete next.task;
			else next.task = selector;
			cfgTaskAgentModelOverrides.override(settings, next);
		},
		getModelPresets: async (entry) => graph.getModelPresets(entry),
		saveModelPreset: async (entry, a) => graph.saveModelPreset(entry, a[0] as string),
		applyModelPreset: async (entry, a) => graph.applyModelPreset(entry, a[0] as string),
		deleteModelPreset: async (entry, a) => graph.deleteModelPreset(entry, a[0] as string),
		clearModelPreset: async (entry) => graph.clearModelPreset(entry),
		getModelMentions: async (entry) => graph.getModelMentions(entry),
		getIntegrationMentions: async (entry) => ({ entries: integrationMentions(entry) }),
		setAutoCompaction: async (entry, a) => {
			entry.session.setAutoCompactionEnabled(a[0] as boolean);
		},
		setAutoRetry: async (entry, a) => {
			entry.session.setAutoRetryEnabled(a[0] as boolean);
			await settingsMethods.publish(entry);
		},
		setFastMode: async (entry, a) => {
			const supported = entry.session.setFastMode(a[0] as boolean);
			await settingsMethods.publish(entry);
			return supported;
		},
		// SDK 19.6.0 `/ultrafast`: its own OpenAI-family tier, not a setting. Returns whether the model realizes it;
		// the post-mutation state broadcast carries the new tier to every tab.
		setUltrafastMode: async (entry, a) => entry.session.setUltrafastMode(a[0] as boolean),
		// `/sampling <parameter> <value|default>` without a transcript echo: value null clears the session override.
		setSamplingOverride: async (entry, a) => {
			const parameter = a[0];
			if (!isSamplingParameter(parameter)) {
				throw new Error(`Unknown sampling parameter: ${String(parameter)}`);
			}
			const raw = a[1];
			if (raw === null || raw === undefined) {
				await entry.session.setSamplingOverride(parameter, undefined);
			} else {
				if (typeof raw !== "number" || !acceptsSamplingValue(parameter, raw)) {
					throw new Error(samplingValueError(parameter));
				}
				await entry.session.setSamplingOverride(parameter, raw);
			}
			return buildSamplingState(entry.session);
		},
		// Read-only rows (READ_ONLY_METHODS): context breakdown and tool schemas (skip the state broadcast).
		getContextBreakdown: async (entry) => entry.session.getContextBreakdown(),
		// `[{ brief: true }]` answers name and a short description only: the stats dialog lists tools
		// and never reads the parameter schemas, which dominate the full answer.
		getToolSchemas: async (entry, a) => {
			const { tools } = entry.session.agent.state;
			if ((a[0] as { brief?: unknown } | undefined)?.brief === true)
				return tools.map((tool): ToolBriefInfo => ({
					name: tool.name,
					description: tool.description.slice(0, TOOL_BRIEF_DESCRIPTION_CHARS),
				}));
			return tools.map((tool) => ({
				name: tool.name,
				description: tool.description,
				parameters: toolWireSchema(tool),
				examples: tool.examples,
			}));
		},
		// Phase 10: onChunk relays live output as session-scoped chunk frames
		// (streamId = the client's bash-item id). `!!`/`$$` dimmed variants are
		// excluded from the agent's context, matching the TUI semantic.
		// In-flight counters feed the idle auto-exit check (R11).
		bash: (entry, a, streamId) => {
			inFlightBash++;
			return entry.session
				.executeBash(
					a[0] as string,
					(chunk) => {
						if (streamId !== undefined)
							broadcastTo(entry.handle, { type: "bash_chunk", id: streamId, text: chunk });
					},
					{ excludeFromContext: a[1] === true },
				)
				.finally(() => {
					inFlightBash--;
				});
		},
		abortBash: async (entry) => {
			entry.session.abortBash();
		},
		python: (entry, a, streamId) => {
			inFlightPython++;
			return entry.session
				.executePython(
					a[0] as string,
					(chunk) => {
						if (streamId !== undefined)
							broadcastTo(entry.handle, { type: "python_chunk", id: streamId, text: chunk });
					},
					{ excludeFromContext: a[1] === true },
				)
				.finally(() => {
					inFlightPython--;
				});
		},
		abortEval: async (entry) => {
			entry.session.abortEval();
		},
		getSessionStats: async (entry) => webSessionStats(entry.session),
		// As the SDK's login pickers list them (rpc-mode.ts get_login_providers): a provider listed
		// only from a later date shows before then only when it already holds a credential here.
		getLoginProviders: async () => listLoginProviders(deps.authStorage),
		// Removes every stored login for one login picker entry (OAuth and persisted API keys),
		// revoking OAuth grants through the provider's `sign-out` hook, then re-discovers its models
		// as the SDK's logout path does. A hook failure still removes the login and is reported.
		signOutProvider: async (entry, a) => {
			const providerId = a[0];
			if (typeof providerId !== "string" || providerId === "")
				throw new Error("signOutProvider expects a provider id");
			const { provider, removed, signOutError } = await signOutLogins(deps.authStorage, providerId);
			if (removed > 0) {
				await entry.session.modelRegistry.refreshProvider(provider, "online");
				await entry.session.refreshScopedModels();
			}
			return { removed, ...(signOutError !== undefined ? { signOutError } : {}) };
		},
		login: () => Promise.reject(new Error("login is handled per-socket")),
		getSubagents: async (entry) => {
			// Roster from the per-session lifecycle mirror (the global registry holds every
			// session's subagents), enriched with live registry data when the ref still exists.
			return [...entry.subagentSnapshots.values()].map((snap) => {
				const ref = AgentRegistry.global().get(snap.id);
				return {
					id: snap.id,
					index: snap.index,
					agent: snap.agent ?? ref?.displayName ?? "agent",
					description: snap.description,
					task: snap.task,
					status: snap.status ?? ref?.status,
					lastUpdate: snap.lastUpdate,
					sessionFile: snap.sessionFile ?? ref?.sessionFile,
					progress:
						snap.progress === undefined ? undefined : subagentProgressFields(entry, snap.progress),
				};
			});
		},
		getSubagentMessages: async (entry, a) => {
			const selector = a[0] as {
				subagentId?: string;
				sessionFile?: string;
				fromByte?: number;
				maxBytes?: number;
			};
			return readSubagentTranscript(
				await resolveTranscriptFile(entry, selector),
				selector.fromByte,
				selector.maxBytes,
			);
		},
		getSubagentImage: async (entry, a) => {
			const selector = a[0] as { subagentId?: string; hash?: unknown };
			if (typeof selector?.subagentId !== "string") {
				throw new Error("getSubagentImage requires subagentId");
			}
			return readSubagentImage(
				await resolveTranscriptFile(entry, { subagentId: selector.subagentId }),
				selector.hash,
				deps.blobStore ?? new BlobStore(getBlobsDir()),
			);
		},
		subagentSteer: async (entry, a) => {
			await deps.collab.liveSubagentSession(entry, a[0] as string, "steer").steer(a[1] as string);
		},
		subagentAbort: async (entry, a) => {
			await deps.collab.abortSubagent(entry, a[0] as string);
		},
		...createLifecycleMethods({
			sessionsDir: deps.sessionsDir,
			hasCallbackPair: deps.hasCallbackPair,
			mirror: deps.lifecycleMirror,
			assertWritable: async (entry) => {
				if (entry.session.sessionFile == null || !entry.session.sessionFile.endsWith(".jsonl"))
					throw new Error("Session lifecycle refused: no persisted file-backed session");
			},
			settleHostWork: async (entry) => {
				rejectEntryUiRequests(entry, "session lifecycle boundary");
			},
			settleWorkers: async (entry) => {
				for (const id of entry.subagentSnapshots.keys()) {
					await deps.collab.abortSubagent(entry, id).catch(() => {});
				}
			},
			broadcastAvailableCommands: (entry) => deps.broker.broadcastAvailableCommands(entry),
		}),
		...settingsMethods.methods,
		...createAnnotationMethods(),
		...createGitReviewMethods(),
		...createPlanReviewMethods(),
		...createTodoMethods(),
		...createJobMethods(),
		...createScheduleSecretsMethods(),
		...createShellVizMethods({ resolveTranscriptFile }),
		...createPromptCacheMethods(),
		...createComposerMethods(),
		...createPasteMethods(),
		...createExtensionAutocompleteMethods(),
		...createMcpMethods({
			broadcastAvailableCommands: (entry) => deps.broker.broadcastAvailableCommands(entry),
		}),
		...createSkillMethods({
			broadcastAvailableCommands: (entry) => deps.broker.broadcastAvailableCommands(entry),
			broadcastSkillsChanged: (entry, state) =>
				broadcastTo(entry.handle, { type: "skills_changed", state }),
		}),
		...createDownloadMethods({
			manifestDeps: (entry) => ({
				sessionId: entry.session.sessionId,
				...(entry.session.sessionFile ? { sessionFile: entry.session.sessionFile } : {}),
				sessionsDir: deps.sessionsDir,
				artifactsDir: entry.session.sessionManager.getArtifactsDir() ?? undefined,
			}),
			roots: () => [deps.sessionsDir, os.tmpdir()],
		}),
		...Object.fromEntries(
			Object.entries(
				createResumeHandlers({
					cwd: deps.cwd,
					sessionsRoot: deps.sessionsDir,
					lifecycleMirror: deps.lifecycleMirror,
				}),
			).map(([name, handler]) => [
				name,
				(entry: SessionEntry, args: unknown[]) => handler(args, entry),
			]),
		),
		compactionSnapshot: async (entry) => compactionSnapshot(entry.session),
		compactEx: async (entry, a) => {
			const input = (a[0] ?? {}) as { mode?: unknown; instructions?: unknown };
			// No mode runs the configured compaction.methodOrder (bare /compact), never a fixed soft pass.
			return executeCompaction(entry.session, {
				...(typeof input.mode === "string" && input.mode ? { mode: input.mode } : {}),
				...(typeof input.instructions === "string" ? { instructions: input.instructions } : {}),
				// The post-mutation state broadcast clears the flag; this one raises it.
				onStarted: () => publishState(entry),
			});
		},
		shake: async (entry, a) => {
			const input = (a[0] ?? {}) as { mode?: string };
			const mode = input.mode === "images" || input.mode === "thinking" ? input.mode : "elide";
			return executeShake(entry.session, mode);
		},
		dropImages: async (entry) => executeDropImages(entry.session),
		abortCompaction: async (entry, a) => {
			const reason = (a[0] as { reason?: unknown } | undefined)?.reason;
			return abortCompactionRun(entry.session, reason);
		},
		// A deferred cold-resume/model-switch pass (SDK 19.6.0) is not a running compaction:
		// abortCompaction does not clear it, so the dialog cancels it through its own method.
		cancelPendingColdCompaction: async (entry) => cancelPendingColdCompactionRun(entry.session),
		btwList: async (entry, a) => {
			const cursor = a[0] as BtwPageCursor | undefined;
			// `onBranch` asks for the transcript's notes: only topics asked on the current branch.
			const branch =
				cursor?.onBranch === true
					? new Set(entry.session.sessionManager.getBranch().map((node) => node.id))
					: undefined;
			return (await serviceFor(entry.session)).listBtwRecords(cursor, branch);
		},
		btwSearch: async (entry, a) =>
			(await serviceFor(entry.session)).listBtwSearch(String(a[0] ?? ""), a[1] as never),
		btwPage: async (entry, a) =>
			(await serviceFor(entry.session)).pageBtwTurns(String(a[0]), a[1] as never, a[2] as never),
		btwStart: async (entry, a, streamId) => {
			const service = await serviceFor(entry.session);
			const record = await service.startBtwTurn(entry.session, String(a[0] ?? ""), {
				...btwStreamHooks(entry, streamId),
			});
			return { record };
		},
		btwFollowUp: async (entry, a, streamId) => {
			const service = await serviceFor(entry.session);
			const record = await service.startBtwTurn(entry.session, String(a[1] ?? ""), {
				recordId: String(a[0]),
				...btwStreamHooks(entry, streamId),
			});
			return { record };
		},
		btwCancel: async (entry, a) => ({
			record: await (await serviceFor(entry.session)).cancelBtwTurn(String(a[0])),
		}),
		btwInject: async (entry, a) => {
			const record = await (
				await serviceFor(entry.session)
			).injectBtw(entry.session, String(a[0]), {
				onLateError: (err) => broadcast({ type: "error", error: String(err) }),
			});
			// Every tab's note shows the block as sent.
			broadcastTo(entry.handle, { type: "btw_record", record });
			return { record };
		},
		btwCopy: async (entry, a) => ({
			text: (await serviceFor(entry.session)).copyBtwText(String(a[0])) ?? null,
		}),
		btwPromotePreview: async (entry, a) =>
			(await serviceFor(entry.session)).previewPromoteBtw(
				entry.session,
				entry.session.sessionManager,
				String(a[0]),
			),
		btwPromote: async (entry, a) =>
			(await serviceFor(entry.session)).promoteBtwToBranch(
				entry.session,
				entry.session.sessionManager,
				String(a[0]),
			),
		workerList: async (entry) => ({ workers: await listWorkers(entry) }),
		workerPark: async (entry, a) => parkWorker(entry, String(a[0])),
		workerRevive: async (entry, a) => reviveWorker(entry, String(a[0])),
		advisorGetStatus: async (entry, a) => {
			const section = (a[0] as { section?: string } | undefined)?.section;
			if (section === "stats") return getAdvisorStats(entry);
			if (section === "warnings") return getAdvisorWarnings(entry);
			return getAdvisorOverview(entry);
		},
		advisorConfigure: async (entry, a) => {
			const enabled = (a[0] as { enabled?: unknown } | undefined)?.enabled;
			if (typeof enabled !== "boolean")
				throw new Error("advisorConfigure requires { enabled: boolean }");
			return setAdvisorEnabled(entry, enabled);
		},
		advisorTranscript: async (entry, a) => readAdvisorHistory(entry, (a[0] ?? {}) as never),
		loopPreview: async (_entry, a) => previewLoop(String(a[0] ?? "")),
		loopPolicy: async (entry) => getLoopPolicy(entry),
		loopStart: async (entry, a) =>
			startLoop(entry, {
				argsText: String(a[0] ?? ""),
				...(typeof a[1] === "object" && a[1] !== null
					? (a[1] as { prompt?: string; consent?: boolean })
					: {}),
			}),
		loopPause: async (entry) => pauseLoop(entry),
		loopCancel: async (entry) => cancelLoop(entry),
		loopResume: async (entry, a) =>
			resumeLoop(
				entry,
				typeof a[0] === "object" && a[0] !== null ? (a[0] as { consent?: boolean }) : {},
			),
		vibeStatus: async (entry) => getVibeState(entry),
		vibeSetMode: async (entry, a) =>
			setVibeMode(
				entry,
				a[0] === true,
				typeof a[1] === "object" && a[1] !== null ? (a[1] as { consent?: boolean }) : undefined,
			),
		vibeSpawn: async (entry, a) => spawnVibeWorker(entry, (a[0] ?? {}) as never),
		vibeSend: async (entry, a) => sendVibeWorker(entry, (a[0] ?? {}) as never),
		vibeWait: async (entry, a) => waitVibeWorkers(entry, (a[0] ?? {}) as never),
		vibeKill: async (entry, a) => killVibeWorker(entry, String(a[0])),
		vibeKillAll: async (entry) => killAllVibeWorkers(entry),
		vibeRehydrate: async (entry) => rehydrateVibeWorkers(entry),
		listPlugins: async (_entry, a) => plugins.listPlugins(a),
		getPluginConfig: async (_entry, a) => plugins.getPluginConfig(a),
		setPluginEnabled: async (entry, a) => {
			const detail = await plugins.setPluginEnabled(a);
			// The plugin's code stays loaded until the next boot; its bars follow the switch now.
			await refreshKnownPlugins(deps.cwd);
			setPluginBrowserUiEnabled(entry, detail.name, detail.enabled);
			return detail;
		},
		setPluginFeatures: async (_entry, a) => plugins.setPluginFeatures(a),
		setPluginSetting: async (_entry, a) => plugins.setPluginSetting(a),
	};

	return {
		methods: METHODS,
		readOnly: READ_ONLY_METHODS,
		nameOnly: NAME_ONLY,
		notReadyGated: NOT_READY_GATED,
		historyReload: HISTORY_RELOAD,
		getInFlightBash: () => inFlightBash,
		getInFlightPython: () => inFlightPython,
		hasLiveTerminal: terminalMethods.hasLiveTerminal,
		disposeTerminals: terminalMethods.disposeTerminals,
	};
}
