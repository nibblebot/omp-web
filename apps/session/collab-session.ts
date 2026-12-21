import { AgentBusyError } from "@oh-my-pi/pi-agent-core";
import type { AudioContent, ImageContent } from "@oh-my-pi/pi-ai";
import {
	createAgentSession,
	type ExtensionUIContext,
	type ModelRegistry,
	type Settings,
} from "@oh-my-pi/pi-coding-agent";
import { join } from "node:path";
import {
	COLLAB_PROMPT_MESSAGE_TYPE,
	type CollabPromptDetails,
} from "@oh-my-pi/pi-coding-agent/collab/protocol";
import {
	runExtensionCompact,
	runExtensionSetModel,
} from "@oh-my-pi/pi-coding-agent/extensibility/extensions/compact-handler";
import { getSessionSlashCommands } from "@oh-my-pi/pi-coding-agent/extensibility/extensions/get-commands-handler";
import { parseSkillInvocation } from "@oh-my-pi/pi-coding-agent/extensibility/skills";
import { copyForReplication } from "@oh-my-pi/pi-coding-agent/collab/replication-shrink";
import {
	clearPluginRootsAndCaches,
	resolveActiveProjectRegistryPath,
} from "@oh-my-pi/pi-coding-agent/discovery/helpers";
import { reconnectMcpManagerServer } from "@oh-my-pi/pi-coding-agent/mcp/oauth-reauth";
import { cfgContinueShortcuts } from "@oh-my-pi/pi-coding-agent/modes/settings";
import { AgentRegistry, MAIN_AGENT_ID } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { AgentLifecycleManager } from "@oh-my-pi/pi-coding-agent/registry/agent-lifecycle";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import type { AgentSessionHandle } from "@oh-my-pi/pi-coding-agent/session/agent-session-handle";
import type { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";
import {
	SKILL_PROMPT_MESSAGE_TYPE,
	USER_INTERRUPT_LABEL,
} from "@oh-my-pi/pi-coding-agent/session/messages";
import type { SessionEntry as SdkSessionEntry } from "@oh-my-pi/pi-coding-agent/session/session-entries";
import { executeAcpBuiltinSlashCommand } from "@oh-my-pi/pi-coding-agent/slash-commands/acp-builtins";
import type { SlashCommandRuntime } from "@oh-my-pi/pi-coding-agent/slash-commands/types";
import {
	TASK_SUBAGENT_LIFECYCLE_CHANNEL,
	TASK_SUBAGENT_PROGRESS_CHANNEL,
	type AgentProgress,
	type SubagentLifecyclePayload,
	type SubagentProgressPayload,
} from "@oh-my-pi/pi-coding-agent/task";
import { EventBus } from "@oh-my-pi/pi-coding-agent/utils/event-bus";
import type { CollabWireStatus, ServerFrame } from "#lib/wire/protocol";
import { oversizedAudioNotice } from "#lib/wire/audio-limits";
import { oversizedImageNotice } from "#lib/wire/image-limits";
import { bindSessionMesh } from "./agent-mesh";
import { withBlockGuidance } from "./block-guidance";
import { withEmbedGuidance } from "./embed-guidance";
import type { CollabAgentRef, CollabHostStatus, CollabSessionPort } from "./collab-host";
import { type QueuedCommand, drainQueuedCommands } from "./command-queue";
import type { SessionConfig } from "./config";
import type { DaemonBroker } from "./daemon-broker";
import { installPlanReviewHandler } from "./review-plan";
import { executeCompaction } from "./compaction-adapter";
import { localHandoffBriefPath } from "./handoff-brief";
import { awaitYield, compactionStillApplies } from "./queued-compaction";
import { BOOT_HANDLE, type SessionEntry } from "./session-entry";
import type { SessionLocks } from "./session-locks";
import { transcriptHistoryFrames } from "./transcript-history";
import {
	broadcast,
	broadcastHistory,
	broadcastTo,
	notifyEvent,
	streamingToolCall,
	toWireEvent,
	trackStreamingAssistant,
} from "./client-delivery";
import {
	presentedWireEvent,
	recordedCallArgs,
	watchTranscriptPresenters,
} from "./transcript-presenters";
import { cancelEntryUiRequests } from "./ui-context";
import { handleSubagentLifecycle, handleSubagentProgress } from "./subagent-mirror";
import { wireJobWidgets } from "./job-widgets";
import { wireStepSummaries } from "./step-summaries";
import { buildUiContext } from "./ui-context";
import { scopeWidgetsToConversation } from "./browser-ui";
import { watchExtensionAutocomplete } from "./extension-autocomplete";
import { refreshKnownPlugins } from "./plugin-attribution";
import { watchSkills } from "./skill-methods";
import { ensureWorkerReviver } from "./worker-lifecycle";

// ---------------------------------------------------------------------------
// Collab session port (Slice C): the session's per-session surface the collab
// host adapter drives: session getters, event/entry/bus taps, guest prompt
// injection, agent roster/control, and transcript resolution. Also owns the
// slash runtime and the session factory itself (createSession).
// ---------------------------------------------------------------------------

export type Images = ImageContent[] | undefined;
export type Audios = AudioContent[] | undefined;

export interface CollabSessionDeps {
	config: SessionConfig;
	agentDir: string;
	authStorage: AuthStorage;
	modelRegistry: ModelRegistry;
	settings: Settings;
	broker: DaemonBroker;
	/** Session-file locks; a builtin command (`/session delete`, `/move`) may move the live file. */
	sessionLocks: Pick<SessionLocks, "change">;
}

/** Where a refused prompt goes back to (jx0b): a queued command keeps its place at the head. */
type PromptOrigin = "queue" | "direct";

export interface CollabSession {
	createSession(sessionCwd: string): Promise<SessionEntry>;
	buildCollabPort(entry: SessionEntry): CollabSessionPort;
	buildSlashRuntime(entry: SessionEntry): SlashCommandRuntime;
	toWireStatus(status: CollabHostStatus | null): CollabWireStatus;
	liveSubagentSession(
		entry: SessionEntry,
		agentId: string,
		op: "steer" | "abort",
	): AgentSessionHandle;
	abortSubagent(entry: SessionEntry, agentId: string): Promise<void>;
	fireAndForgetPrompt(
		entry: SessionEntry,
		text: string,
		images: Images,
		audios?: Audios,
		origin?: PromptOrigin,
	): Promise<void>;
	runBuiltinSlashCommand(
		entry: SessionEntry,
		text: string,
		images: Images,
		audios?: Audios,
		origin?: PromptOrigin,
	): Promise<boolean>;
	/** Ends the entry's live room, if any; guests get a bye. Idempotent. */
	stopRoom(entry: SessionEntry, reason: string): Promise<void>;
	/** Runs queued slash commands in order; called at turn end and on Resume queue. */
	drainCommands(entry: SessionEntry): Promise<void>;
	/** Echoes and runs one queued command now (the caller decides when). */
	runCommandNow(entry: SessionEntry, command: QueuedCommand): Promise<void>;
	/** Test seam: wire a session's event stream to its broadcast/state-resync. */
	wireSession(entry: SessionEntry): void;
	/**
	 * The boot warnings (the SDK's model fallback when the default model is unavailable, then any
	 * held with {@link holdStartupNotice}) as notice frames for the first client priming; empty
	 * afterwards and when there were none.
	 */
	takeStartupNoticeFrames(): ServerFrame[];
	/** Hold a boot warning (no client is attached yet) for the first client priming. */
	holdStartupNotice(message: string): void;
}

export function createCollabSession(deps: CollabSessionDeps): CollabSession {
	/** Collab wire rosters only carry running/idle/parked/aborted; the mirror's wider status union maps down. */
	function collabAgentStatus(status: AgentProgress["status"]): CollabAgentRef["status"] {
		if (status === "running" || status === "pending") return "running";
		if (status === "aborted") return "aborted";
		return "idle";
	}

	function buildCollabPort(entry: SessionEntry): CollabSessionPort {
		const { session } = entry;
		return {
			getSessionId: () => session.sessionId,
			getCwd: () => session.sessionManager.getCwd(),
			getSessionName: () => session.sessionName,
			isStreaming: () => session.isStreaming,
			isAborting: () => session.isAborting,
			isCompacting: () => session.isCompacting,
			isRetrying: () => session.isRetrying,
			queuedMessageCount: () => session.queuedMessageCount,
			getModel: () => session.model,
			getThinkingLevel: () => session.thinkingLevel,
			getContextUsage: () => session.getContextUsage(),
			getContinueShortcuts: () => [...cfgContinueShortcuts.get(session.settings)],
			// The SDK returns the live header/entries (no copy since 18.8). The host
			// strips welcome images in place, so hand it the SDK's depth-bounded copy.
			snapshot: () => {
				const live = session.sessionManager.snapshotForReplication();
				return {
					header: copyForReplication(live.header),
					entries: copyForReplication(live.entries as SdkSessionEntry[]),
				};
			},
			getEntry: (id) => session.sessionManager.getEntry(id),
			subscribe: (cb) => session.subscribe(cb),
			// Single slot; the adapter restores it (with null) on teardown.
			onEntryAppended: (cb) => {
				session.sessionManager.onEntryAppended = cb ?? undefined;
			},
			// Both task channels: the same EventBus traffic the subagent mirror taps.
			subscribeBus: (cb) => {
				const unsubs = [
					entry.eventBus.on(TASK_SUBAGENT_LIFECYCLE_CHANNEL, (data) =>
						cb(TASK_SUBAGENT_LIFECYCLE_CHANNEL, data),
					),
					entry.eventBus.on(TASK_SUBAGENT_PROGRESS_CHANNEL, (data) =>
						cb(TASK_SUBAGENT_PROGRESS_CHANNEL, data),
					),
				];
				return () => {
					for (const unsub of unsubs) unsub();
				};
			},
			subscribeAgents: (cb) => {
				const unsubRegistry = entry.agentRegistry.onChange(() => cb());
				entry.onSubagentsChange = cb;
				return () => {
					unsubRegistry();
					entry.onSubagentsChange = null;
				};
			},
			emitNotice: (level, message) => notifyEvent(entry, message, level),
			// 18.x returns whether the prompt was picked up; the guest port is
			// fire-and-forget (collab-host only observes rejections), so the
			// disposition is discarded.
			promptFromGuest: async (text, images, fromName, followUp) => {
				await session.promptCustomMessage(
					{
						customType: COLLAB_PROMPT_MESSAGE_TYPE,
						content: images?.length ? [{ type: "text", text }, ...images] : text,
						display: true,
						details: { from: fromName } satisfies CollabPromptDetails,
						attribution: "user",
					},
					{ streamingBehavior: followUp ? "followUp" : "steer", queueChipText: text },
				);
			},
			abort: () => {
				cancelEntryUiRequests(entry);
				return session.abort({ reason: USER_INTERRUPT_LABEL });
			},
			resume: () => session.resume(),
			// Interrupt-and-deliver, as the SDK's own collab host and RPC mode do it: tools that can
			// move to the background keep running, since the guest redirects the agent, not stops it.
			deliverQueue: async () => {
				if (!session.isStreaming || !session.hasInterruptibleInput) return false;
				await session.abort({
					reason: USER_INTERRUPT_LABEL,
					deliverQueuedMessages: true,
					detachTools: true,
				});
				return true;
			},
			listAgents: () => {
				const refs: CollabAgentRef[] = [];
				// Main from the registry; task subagents from the per-session lifecycle
				// mirror (snapshots), enriched with their registry refs.
				for (const ref of entry.agentRegistry.list()) {
					if (ref.kind !== "main") continue;
					refs.push({
						id: ref.id,
						kind: "main",
						displayName: ref.displayName,
						status: ref.status,
						hasSessionFile: !!ref.sessionFile,
						createdAt: ref.createdAt,
						lastActivity: ref.lastActivity,
					});
				}
				for (const snap of entry.subagentSnapshots.values()) {
					const ref = AgentRegistry.global().get(snap.id);
					refs.push({
						id: snap.id,
						kind: "sub",
						displayName: ref?.displayName ?? snap.agent ?? snap.id,
						status: ref?.status ?? collabAgentStatus(snap.status),
						parentId: snap.parentToolCallId,
						hasSessionFile: !!snap.sessionFile,
						createdAt: ref?.createdAt ?? 0,
						lastActivity: ref?.lastActivity ?? snap.lastUpdate,
					});
				}
				return refs;
			},
			agentCmd: async (cmd, agentId, text) => {
				if (cmd === "chat") {
					if (agentId === MAIN_AGENT_ID) {
						// Fire-and-forget: prompt resolves at turn end; failures are
						// logged (the adapter targets its own error frames).
						void session.prompt(text ?? "", { streamingBehavior: "steer" }).catch((err) => {
							console.error("collab guest prompt failed:", err);
						});
					} else {
						await liveSubagentSession(entry, agentId, "steer").steer(text ?? "");
					}
					return;
				}
				if (cmd === "kill") {
					if (agentId === MAIN_AGENT_ID) await session.abort({ reason: USER_INTERRUPT_LABEL });
					else await abortSubagent(entry, agentId);
					return;
				}
				// revive: the Main agent cannot be revived (it never dies).
				if (agentId === MAIN_AGENT_ID) throw new Error("no such agent");
				await AgentLifecycleManager.global().ensureLive(agentId);
			},
			resolveTranscriptFile: (agentId) =>
				agentId === MAIN_AGENT_ID
					? (session.sessionFile ?? null)
					: (entry.transcriptSessionFilesBySubagentId.get(agentId) ??
						entry.subagentSnapshots.get(agentId)?.sessionFile ??
						null),
		};
	}

	/** Map the adapter's host status onto the wire status web clients render. */
	function toWireStatus(status: CollabHostStatus | null): CollabWireStatus {
		if (!status) return { state: "off" };
		if (status.state === "error") return { state: "error", error: status.error ?? "collab error" };
		return {
			state: "live",
			link: status.link,
			viewLink: status.viewLink,
			access: status.access,
			browserLink: status.browserLink,
			browserViewLink: status.browserViewLink,
			relayUrl: status.relayUrl,
			roomId: status.roomId,
			participants: status.participants,
			maxGuests: deps.config.collabMaxGuests,
			relay: status.relay,
		};
	}

	// Slash commands typed into chat run through the ACP builtin dispatch before
	// hitting the model (parity with RPC mode's prompt flow).
	function buildSlashRuntime(entry: SessionEntry): SlashCommandRuntime {
		const { session } = entry;
		return {
			session,
			sessionManager: session.sessionManager,
			settings: session.settings,
			cwd: session.sessionManager.getCwd(),
			output: (text) => {
				// `/handoff --local` prints the path it saved (the SDK's saveLocalHandoff):
				// remember it for the download action and tell the browser what the notice is.
				const brief = localHandoffBriefPath(text);
				if (brief !== null) entry.handoffBriefPath = brief;
				notifyEvent(entry, text, "info", brief !== null ? "handoff-brief" : undefined);
			},
			refreshCommands: () => deps.broker.broadcastAvailableCommands(entry),
			// `/reload` (and `/reload keep`) reload plugin state the way RPC mode
			// does: drop plugin roots and caches, rediscover skills and commands,
			// then re-advertise the command list.
			reloadPlugins: async () => {
				const projectPath = await resolveActiveProjectRegistryPath(session.sessionManager.getCwd());
				clearPluginRootsAndCaches(projectPath ? [projectPath] : undefined);
				await session.refreshSkillsAndCommands();
				await deps.broker.broadcastAvailableCommands(entry);
			},
			// No notifyTitleChanged: the SDK calls it after a setSessionName, which the
			// name listener in wireSession already broadcasts, or beside
			// notifyConfigChanged (model/preset switch, move), which broadcasts state.
			notifyConfigChanged: () => deps.broker.broadcastState(entry),
			// `/mcp reauth` writes the refreshed credential to config; reconnect the
			// live manager's entry so the server comes back without a restart, as
			// RPC mode does. The manager has no tools-changed callback here, so
			// rebind the recovered tools explicitly. No `signal` or
			// `runCommandInBackground`: the browser wait is bounded by the SDK's own
			// 5 minute timeout and runs inside the awaited `prompt` call like
			// /compact does.
			mcpManager: entry.mcpManager,
			reconnectMcpServer: entry.mcpManager
				? async (name, selected) => {
						const manager = entry.mcpManager;
						const state = await reconnectMcpManagerServer(manager, name, selected);
						if (state && manager) await session.refreshMCPTools(manager.getTools());
						return state;
					}
				: undefined,
		};
	}

	function wireSession(entry: SessionEntry): void {
		const { session, eventBus } = entry;
		// session.subscribe covers the entire AgentSessionEvent union, the same
		// frames the RPC child emitted onSessionEvent.
		// A tool call's end event names no arguments: a presenter reads them from the call itself.
		const callArgs = (toolCallId: string): unknown =>
			streamingToolCall(entry, toolCallId)?.arguments ??
			recordedCallArgs(session.messages, toolCallId);
		session.subscribe((event) => {
			trackStreamingAssistant(entry, event);
			const wire = toWireEvent(entry.handle, event);
			if (wire !== null)
				broadcastTo(entry.handle, {
					type: "event",
					event: presentedWireEvent(session, event, wire, callArgs),
				});
			// Tokens/cost/context/queue counts all change when a model loop stops, whether
			// the run goes on (`agent_pause`) or ends (`agent_end`). A queued slash command
			// only waits for the session to stop streaming, so it drains at either.
			if (event.type === "agent_pause" || event.type === "agent_end") {
				void deps.broker.broadcastState(entry, true).catch(() => {});
				void drainCommands(entry);
			}
			// SDK queue_update is coalesced to displayable queue transitions.
			// Unlike message_start, it covers follow-ups, removal/restoration and
			// dequeue without a visible user message. QueueBar refetches on state.
			if (event.type === "queue_update") {
				void deps.broker.broadcastState(entry).catch(() => {});
			}
		});
		// Every session name change (SDK auto-title on first message or replan,
		// /rename, the setSessionName and resumeRename calls) broadcasts state here:
		// auto-titles emit no session event, and the name-only calls skip their
		// post-mutation resync (methods.ts NAME_ONLY) so a rename yields one frame.
		session.sessionManager.onSessionNameChanged(() => {
			void deps.broker.broadcastState(entry).catch(() => {});
		});
		eventBus.on(TASK_SUBAGENT_LIFECYCLE_CHANNEL, (data) => {
			handleSubagentLifecycle(entry, data as SubagentLifecyclePayload);
		});
		eventBus.on(TASK_SUBAGENT_PROGRESS_CHANNEL, (data) => {
			handleSubagentProgress(entry, data as SubagentProgressPayload);
		});
		// Running background jobs' widget glances ride `job_widgets` frames while a client is attached.
		wireJobWidgets(entry);
		// Each tool-calling step gets a one-line caption while `display.stepSummaries` is on.
		wireStepSummaries(entry);
		// Attached transcripts redraw with the new answers whenever the extension transcript
		// presenters change (the setting flips, an extension registers, disposes or is suspended).
		entry.presentersUnlisten?.();
		entry.presentersUnlisten = watchTranscriptPresenters(session, () => {
			void broadcastHistory(entry.handle, transcriptHistoryFrames(session)).catch((err) => {
				console.error("Transcript presenter resync failed:", err);
			});
		});
	}

	/** Boot warnings (the SDK's start-up model fallback first), held until a client first attaches. */
	let startupNotices: string[] = [];

	function takeStartupNoticeFrames(): ServerFrame[] {
		const messages = startupNotices;
		startupNotices = [];
		return messages.map((message): ServerFrame => ({
			type: "event",
			event: { type: "notice", level: "warning", message },
		}));
	}

	function holdStartupNotice(message: string): void {
		startupNotices.push(message);
	}

	async function createSession(sessionCwd: string): Promise<SessionEntry> {
		// Main registers in the process-global registry, as in every SDK host: IrcBus.global(), the
		// agent mesh and the task executor resolve agents only there, so a message to Main from a
		// subagent or another instance reaches it, and Main's own registry lists its subagents. The
		// boot session is the process's only one and keeps its registration across new, switch and branch.
		const agentRegistry = AgentRegistry.global();
		const eventBus = new EventBus();
		const result = await createAgentSession({
			cwd: sessionCwd,
			agentDir: deps.agentDir,
			authStorage: deps.authStorage,
			modelRegistry: deps.modelRegistry,
			settings: deps.settings,
			// No sessionManager: the SDK's default writes the transcript under deps.agentDir's session root.
			eventBus,
			// Nested spawns emit lifecycle/progress to this bus too; sharing the root bus keeps depth >= 2 visible to wireSession.
			subagentEventBus: eventBus,
			hasUI: true,
			// Names unnamed sessions through the SDK's own flow, which honors title.generator (fork|tiny) and PI_NO_TITLE; subagents are excluded by the SDK.
			autoTitle: true,
			// The web never sets tuiTranscript, so the SDK would never tell the model it may reply with rich blocks
			// (block-guidance.ts) or <img>/<iframe> embeds (embed-guidance.ts).
			systemPrompt: (blocks) => withEmbedGuidance(withBlockGuidance(blocks), deps.settings),
		});
		const entry: SessionEntry = {
			handle: BOOT_HANDLE,
			cwd: sessionCwd,
			session: result.session,
			mcpManager: result.mcpManager,
			agentRegistry,
			eventBus,
			// Assigned right below: the runtime's closures need the entry.
			slashRuntime: undefined!,
			pendingUiRequests: new Map(),
			subagentSnapshots: new Map(),
			pausedQueue: [],
			queuedCommands: { commands: [], paused: false, draining: false },
			activeCommand: null,
			transcriptSessionFilesBySubagentId: new Map(),
			staleSubagentIds: new Set(),
			collab: { adapter: null, starting: false, refusal: null },
			onSubagentsChange: null,
		};
		entry.slashRuntime = buildSlashRuntime(entry);
		// With task.crossInstance on, omp instances bound to this directory find and message each
		// other through agent://peers, as the CLI's interactive session does (agent-mesh.ts).
		bindSessionMesh(entry);
		// One browser UI context for the tools and the extension runner.
		const uiContext = buildUiContext(entry);
		// Its widgets belong to one conversation, as in the SDK's terminal host (browser-ui.ts).
		scopeWidgetsToConversation(entry);
		// A provider an extension adds (at session_start or later) reaches attached composers
		// through the state frame's `extensionAutocomplete` field.
		watchExtensionAutocomplete(entry, () => void deps.broker.broadcastState(entry).catch(() => {}));
		// Feeds the tool UI context; without hasUI the ask tool never registers.
		result.setToolUIContext(uiContext, true);
		// LSP follows the CLI default (main.ts: sessionOptions.enableLsp ?? true); omp-session sessions set no override.
		ensureWorkerReviver(entry, {
			authStorage: deps.authStorage,
			modelRegistry: deps.modelRegistry,
			settings: deps.settings,
			enableLsp: true,
			sessionsDir: join(deps.agentDir, "sessions"),
		});
		wireSession(entry);
		// One `disabledExtensions` listener per entry; the session object persists across new/switch/delete.
		watchSkills(entry, {
			broadcastAvailableCommands: (target) => deps.broker.broadcastAvailableCommands(target),
			broadcastSkillsChanged: (target, state) =>
				broadcastTo(target.handle, { type: "skills_changed", state }),
		});
		installPlanReviewHandler(entry);
		// Before the first handler runs: a bar set at session_start is traced to its plugin.
		await refreshKnownPlugins(sessionCwd);
		await initializeExtensionRunner(entry, uiContext);
		// Boot has no client yet and a broadcast is never replayed to a fresh stream, so hold
		// the SDK's model diagnostic until the first priming (takeStartupNoticeFrames).
		startupNotices = result.modelFallbackMessage ? [result.modelFallbackMessage] : [];
		return entry;
	}

	/**
	 * Wires the session's extension runner as the SDK's own hosts do right after createAgentSession
	 * (modes/runtime-init.ts for print and RPC, modes/acp/acp-agent.ts #configureExtensions):
	 * runtime actions, the browser UI context the tools get, then `session_start`. Before
	 * `initialize` the runner holds the SDK's no-op UI context, so `hasUI()` is false and every
	 * reader takes its no-prompt path: a saved-reset auto-redeem whose window is unset only posts a
	 * notice (session/agent-session.ts #confirmAutoRedeem; `interactivePrompts` is left at its
	 * default, true), an extension's `ctx.ui` dialogs resolve as dismissed, and a tool call that
	 * needs approval fails closed (extensibility/extensions/wrapper.ts). After it those prompts are
	 * browser dialogs. With no browser or writable guest attached a dialog rejects at once (No
	 * connected client), which the auto-redeem and approval paths read as "spend nothing" and "deny".
	 *
	 * Runs once: the AgentSession, and the runner it was built with, survives new, switch, branch and
	 * resume. No command context actions: an extension command's newSession, switchSession, branch,
	 * navigateTree and reload keep the runner's defaults, since a web session change has to go
	 * through the session methods that resync clients and per-session state (methods.ts changeSession).
	 */
	async function initializeExtensionRunner(
		entry: SessionEntry,
		uiContext: ExtensionUIContext,
	): Promise<void> {
		const { session } = entry;
		const runner = session.extensionRunner;
		if (!runner) return;
		const report = (message: string): void => {
			console.error(`omp-session: ${message}`);
			notifyEvent(entry, message, "error");
		};
		runner.initialize(
			{
				sendMessage: (message, options) => {
					session.sendCustomMessage(message, options).catch((err: unknown) => {
						report(`Extension message failed: ${String(err)}`);
					});
				},
				sendUserMessage: (content, options) => session.sendUserMessage(content, options),
				appendEntry: (customType, data) => {
					session.sessionManager.appendCustomEntry(customType, data);
				},
				setLabel: (targetId, label) => {
					session.sessionManager.appendLabelChange(targetId, label);
				},
				getActiveTools: () => session.getEnabledToolNames(),
				getAllTools: () => session.getAllToolInfos(),
				setActiveTools: (toolNames) => session.setActiveToolsByName(toolNames),
				getCommands: () => getSessionSlashCommands(session),
				setModel: (model) => runExtensionSetModel(session, model),
				getThinkingLevel: () => session.thinkingLevel,
				setThinkingLevel: (level) => session.setThinkingLevel(level),
				getServiceTiers: () => session.serviceTierByFamily,
				setServiceTier: (family, tier) => session.setServiceTierFamily(family, tier),
				getSessionName: () => session.sessionManager.getSessionName(),
				setSessionName: async (name) => {
					await session.sessionManager.setSessionName(name, "user");
				},
			},
			{
				getModel: () => session.model,
				isIdle: () => !session.isStreaming,
				abort: () => {
					void session.abort({ reason: USER_INTERRUPT_LABEL });
				},
				hasPendingMessages: () => session.queuedMessageCount > 0,
				shutdown: () => {},
				getContextUsage: () => session.getContextUsage(),
				getSystemPrompt: () => session.systemPrompt,
				getSkills: () => session.skills,
				setSkillHidden: (name, hidden) => session.setSkillHidden(name, hidden),
				runEphemeralTurn: (args) => session.runEphemeralTurn(args),
				compact: (instructionsOrOptions) => runExtensionCompact(session, instructionsOrOptions),
			},
			undefined,
			uiContext,
			// The SDK's mode for a host whose UI is remote; the ACP host passes it too.
			"rpc",
		);
		// Handler and custom command failures; without a listener the runner drops them.
		runner.onError((error) => report(`Extension "${error.extensionPath}" error: ${error.error}`));
		await runner.emit({ type: "session_start" });
	}

	/**
	 * AgentSession.prompt does not expand `/skill:<name>`; the SDK's RPC and ACP modes do ahead of
	 * it (resolveRpcSkillInvocation / runRpcSkillCommand). Mirrors that: gated on the skill-commands
	 * setting and a known skill, the built skill prompt goes in as a user custom message with the
	 * images attached (a custom message cannot carry audio, so with audio the built skill text goes
	 * through `prompt` as a plain user message). No streamingBehavior, so a busy turn refuses with AgentBusyError and the
	 * caller queues the original text like any prompt. Returns false (nothing sent) for anything
	 * else so the literal prompt path runs unchanged.
	 */
	async function promptSkillCommand(
		session: AgentSession,
		text: string,
		images: Images,
		audios: Audios,
	): Promise<boolean> {
		if (!session.skillsSettings?.enableSkillCommands) return false;
		const parsed = parseSkillInvocation(text);
		if (!parsed) return false;
		const skill = session.skills.find((candidate) => candidate.name === parsed.name);
		if (!skill) return false;
		const built = await session.buildUserSkillPrompt(skill, parsed);
		if (audios?.length) {
			await session.prompt(built.message, { images, audios });
			return true;
		}
		await session.promptCustomMessage(
			{
				customType: SKILL_PROMPT_MESSAGE_TYPE,
				content: images?.length
					? [{ type: "text", text: built.message }, ...images]
					: built.message,
				display: true,
				details: built.details,
				attribution: "user",
			},
			{ queueChipText: text },
		);
		return true;
	}

	// Fire-and-forget: prompt resolves at turn end, so awaiting it would block
	// the relay. Failures surface as an error frame; a busy refusal queues instead.
	// A queue-origin prompt resolves once admitted (agent_start) or settled, so the
	// drain never starts the next command into an admission still in flight.
	function fireAndForgetPrompt(
		entry: SessionEntry,
		text: string,
		images: Images,
		audios?: Audios,
		origin: PromptOrigin = "direct",
	): Promise<void> {
		const admitted = Promise.withResolvers<void>();
		const unsubscribe =
			origin === "queue"
				? entry.session.subscribe((event) => {
						if (event.type !== "agent_start") return;
						unsubscribe?.();
						admitted.resolve();
					})
				: undefined;
		const turn = (async () => {
			try {
				if (!(await promptSkillCommand(entry.session, text, images, audios)))
					await entry.session.prompt(text, { images, audios });
			} catch (err) {
				if (!queueBusyText(entry, text, images, audios, err, origin))
					broadcast({ type: "error", error: String(err) });
			} finally {
				unsubscribe?.();
				admitted.resolve();
			}
		})();
		return origin === "queue" ? admitted.promise : turn;
	}

	/** Queues a prompt the SDK refused as busy (CMD-08). A refused queued command returns to the head, so order holds. Images and audio queue with their text; an image over the per-image limit or audio over the per-message limit is refused with a notice and never queued. */
	function queueBusyText(
		entry: SessionEntry,
		text: string,
		images: Images,
		audios: Audios,
		err: unknown,
		origin: PromptOrigin,
	): boolean {
		if (!(err instanceof AgentBusyError)) return false;
		const notice = oversizedImageNotice(images) ?? oversizedAudioNotice(audios);
		if (notice) {
			broadcast({ type: "error", error: notice });
			return true;
		}
		const command: QueuedCommand = { text, images, ...(audios?.length ? { audios } : {}) };
		if (origin === "queue") entry.queuedCommands.commands.unshift(command);
		else entry.queuedCommands.commands.push(command);
		void drainCommands(entry);
		return true;
	}

	/** Runs builtin / commands (/export, /compact, …); returns true when the input was consumed. */
	async function runBuiltinSlashCommand(
		entry: SessionEntry,
		text: string,
		images: Images,
		audios?: Audios,
		origin: PromptOrigin = "direct",
	): Promise<boolean> {
		entry.activeCommand = text.startsWith("/") ? `/${text.slice(1).split(/\s/, 1)[0]}` : null;
		const builtinResult = await deps.sessionLocks
			.change(undefined, () => executeAcpBuiltinSlashCommand(text, entry.slashRuntime))
			.catch((err: unknown) => {
				if (queueBusyText(entry, text, images, audios, err, origin)) return "queued" as const;
				throw err;
			})
			.finally(() => {
				entry.activeCommand = null;
			});
		if (builtinResult === "queued") return true;
		if (builtinResult === false) return false;
		if ("prompt" in builtinResult) {
			const started = fireAndForgetPrompt(entry, builtinResult.prompt, images, audios, origin);
			if (origin === "queue") await started;
			else void started;
		}
		return true;
	}

	/**
	 * Runs a `/compact` queued for the next yield exactly as an idle `/compact` runs (`compactEx`):
	 * the same adapter, mode and focus text, then the transcript resync every tab gets after one.
	 * A position the conversation has left (switch, tree move) never compacts; a failure surfaces as an error frame.
	 */
	async function runQueuedCompaction(entry: SessionEntry, command: QueuedCommand): Promise<void> {
		const request = command.compaction;
		if (!request) return;
		if (!compactionStillApplies(entry, command)) {
			broadcastTo(entry.handle, {
				type: "event",
				event: {
					type: "notice",
					level: "warning",
					message: `Queued ${command.text} dropped: the conversation changed before it ran.`,
				},
			});
			return;
		}
		const outcome = await executeCompaction(entry.session, {
			...(request.mode ? { mode: request.mode } : {}),
			...(request.instructions ? { instructions: request.instructions } : {}),
			onStarted: () => void deps.broker.broadcastState(entry).catch(() => {}),
		});
		if (!outcome.ok) {
			if (outcome.failureKind !== "cancelled")
				broadcast({ type: "error", error: outcome.error ?? "Queued compaction failed." });
			return;
		}
		await broadcastHistory(entry.handle, transcriptHistoryFrames(entry.session));
	}

	/** Echoes a queued command as it starts, then runs it like a typed prompt with its images; resolves once it is admitted or refused. */
	async function runCommandNow(entry: SessionEntry, command: QueuedCommand): Promise<void> {
		if (command.compaction) return runQueuedCompaction(entry, command);
		broadcastTo(entry.handle, { type: "command_echo", text: command.text });
		if (
			!(await runBuiltinSlashCommand(entry, command.text, command.images, command.audios, "queue"))
		)
			await fireAndForgetPrompt(entry, command.text, command.images, command.audios, "queue");
	}

	/** Runs queued slash commands in order while idle and not paused (see command-queue.ts). */
	function drainCommands(entry: SessionEntry): Promise<void> {
		let ran = false;
		return drainQueuedCommands(entry.queuedCommands, {
			isStreaming: () => entry.session.isStreaming,
			settle: (command) => awaitYield(entry, command),
			run: (command) => {
				ran = true;
				return runCommandNow(entry, command);
			},
		})
			.catch((err) => broadcast({ type: "error", error: String(err) }))
			.finally(() => {
				// Only a dequeue changes the queue; an empty drain leaves the state as the turn-end frame sent it.
				if (ran) void deps.broker.broadcastState(entry).catch(() => {});
			});
	}

	/**
	 * Steer target: a registered agent with a live, running session. Parked refs have session null.
	 * Task subagents register in AgentRegistry.global() (executor.ts hardcodes it). The per-session
	 * allowlist is the lifecycle mirror: an id absent from subagentSnapshots belongs to another
	 * session (or no session) and is rejected.
	 */
	function liveSubagentSession(
		entry: SessionEntry,
		agentId: string,
		op: "steer" | "abort",
	): AgentSessionHandle {
		if (!entry.subagentSnapshots.has(agentId))
			throw new Error(`Cannot ${op} agent ${agentId}: no such agent`);
		const ref = AgentRegistry.global().get(agentId);
		if (!ref) throw new Error(`Cannot ${op} agent ${agentId}: no such agent`);
		if (ref.status !== "running" || !ref.session) {
			throw new Error(`Cannot ${op} agent ${agentId}: not running (status: ${ref.status})`);
		}
		return ref.session;
	}

	/**
	 * Abort mirrors the SDK's cancel path (async/job-control.ts executeCancel): kill the async job
	 * first, since bare session.abort() only interrupts the in-flight turn and the executor keeps
	 * the job running. Jobless registrations (pre-job spawn, idle/parked zombies) die via abort +
	 * lifecycle release.
	 */
	async function abortSubagent(entry: SessionEntry, agentId: string): Promise<void> {
		if (!entry.subagentSnapshots.has(agentId))
			throw new Error(`Cannot abort agent ${agentId}: no such agent`);
		const manager = entry.session.asyncJobManager;
		const job = manager?.getJob(agentId);
		if (job) {
			if (job.status === "running") {
				if (!manager!.cancel(agentId))
					throw new Error(`Cannot abort agent ${agentId}: job already settled`);
				return;
			}
			// Settled job row: fall through to the registration kill (rows outlive
			// the run inside the retention window while the agent lives on).
		}
		const ref = AgentRegistry.global().get(agentId);
		if (!ref) throw new Error(`Cannot abort agent ${agentId}: no such agent`);
		if (ref.status === "running" && ref.session) {
			await ref.session.abort({ reason: USER_INTERRUPT_LABEL });
		}
		await AgentLifecycleManager.global().release(agentId);
	}

	/** Ends the entry's live room, if any. Clears the slot first so a re-entrant stop is a no-op. */
	async function stopRoom(entry: SessionEntry, reason: string): Promise<void> {
		const adapter = entry.collab.adapter;
		if (!adapter) return;
		entry.collab.adapter = null;
		await adapter.stop(reason).catch(() => {});
	}

	return {
		createSession,
		buildCollabPort,
		buildSlashRuntime,
		toWireStatus,
		liveSubagentSession,
		abortSubagent,
		fireAndForgetPrompt,
		runBuiltinSlashCommand,
		stopRoom,
		drainCommands,
		runCommandNow,
		wireSession,
		takeStartupNoticeFrames,
		holdStartupNotice,
	};
}
