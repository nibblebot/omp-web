import type { Model } from "@oh-my-pi/pi-ai";
import type { Effort } from "@oh-my-pi/pi-catalog/effort";
import type {
	ModelPresetDetail,
	ModelRoleCatalogEntry,
	PredictNextMessageReply,
	SessionListEntry,
} from "#lib/wire/protocol";
import type { ResumeCandidate } from "../web/store/resume";
import type { GraphNode, GraphPage } from "../web/store/graph";
import { type ChatItem, setState, state } from "../web/state";
import { settleFiles, settleSessions, settleWorkspaceSessions } from "../web/store/roster";
import { currentThinkingSelector } from "../web/usage/model-search";
import { switchThinking } from "../web/usage/model-switch";
import { addCalls, answerCommands, type CallHandlers } from "./session";
import { upsertRosterEntry } from "./fixtures/command-bus";
import { appSessions, appWorkspaceSessions } from "./fixtures/app-sessions";
import { daemonCommands, daemonsPatch } from "./fixtures/activities";
import { repoFiles, screenIntegrationMentions, screenPredictions } from "./fixtures/composer";
import {
	btwCalls,
	compactionSnapshotReady,
	pendingColdCompactionFixture,
} from "./fixtures/dialogs";
import { extensionStateCalls } from "./fixtures/extensions";
import { jobCalls, screenJobDetails, screenJobTree } from "./fixtures/jobs";
import { browserEntries, fast, heavy, shared } from "./fixtures/models";
import { contextBreakdown, modelInfos, modelRoleCatalog, sessionTools } from "./fixtures/overlays";
import { projectCommands } from "./fixtures/roster-seed";
import { promptCacheFixture } from "./fixtures/prompt-cache";
import { scheduleSecretCalls } from "./fixtures/schedule-secrets";
import { shellVizOfCommand, shellVizReplayAt, shellVizRetry } from "./fixtures/shell-viz";
import { newWorkspaceCommands } from "./fixtures/new-workspace";
import { SCREEN_SESSION_ID, SCREEN_WORKSPACE_ID, screenSubagents } from "./fixtures/screen";
import { sessionSettingsModel, settingsCalls } from "./fixtures/settings";
import {
	argRecord,
	screenAdvisorHistory,
	screenAdvisorOverview,
	screenSubagentTranscripts,
	screenSubagentWorkerRows,
	subagentCalls,
	transcriptPage,
} from "./fixtures/subagents";

/**
 * The demo's fake session (`bun run demo`): every call and command the App sends while a visitor
 * looks around is answered with fixture data, as a healthy session and fleet would answer it.
 * Answers follow the attached session: the screen session (`dmn_a002`) has the task call's two
 * scouts, their jobs, the dev server it left running and a todo board; the other sessions ran no
 * subagents. The fleet's daemons are listed, and their logs, restart and kill answered, as a
 * `daemons` frame would.
 * Writes the UI offers (model, thinking level, presets, roles, settings, extensions, the session
 * name) succeed and show in the store the way a session's state frame would show them.
 */

/** The browser's model rows, every one usable (the picker's locked-row state belongs to its story). */
const demoBrowserEntries = browserEntries.map(({ locked: _locked, ...entry }) => entry);

/**
 * The role catalog with every role on a model the browser lists, and the default role on no
 * `:level` suffix, so the default thinking level setting applies (the Settings row warns otherwise).
 */
const demoRoleCatalog: ModelRoleCatalogEntry[] = modelRoleCatalog.map((entry) => {
	if (entry.role === "default")
		return { ...entry, thinkingLevel: undefined, value: `${entry.provider}/${entry.id}` };
	if (entry.role === "slow")
		return {
			...entry,
			provider: "google",
			id: "gemini-3-pro",
			thinkingLevel: "high",
			value: "google/gemini-3-pro:high",
		};
	return entry;
});

/** The presets, `heavy` matching the demo's role catalog (its level comes from `defaultThinkingLevel`). */
const demoPresets: ModelPresetDetail[] = [
	{ ...heavy, modelRoles: { ...heavy.modelRoles, default: "anthropic/claude-opus-5-5" } },
	fast,
	shared,
];

/** Store fields a session's `state` frame carries that the screen seed leaves out. */
export const demoSessionState: Partial<typeof state> = {
	modelRoleCatalog: demoRoleCatalog,
	modelRoleStorage: "global",
	thinkingSelectors: ["off", "minimal", "low", "medium", "high", "xhigh"],
	modelPresets: { names: [fast.name, heavy.name, shared.name], active: heavy.name },
	autoCompactionEnabled: true,
	autoRetryEnabled: true,
	fastModeEnabled: false,
	ultrafastModeEnabled: false,
	preciseModeEnabled: false,
	sampling: { temperature: 0.7, topP: 0.95, topK: 40, overrides: {} },
};

/** The session model a picker selector (`provider/id[:level]`) names, built on the current model. */
function modelFor(selector: string): { model: Model; level?: string } {
	const [ref = "", level] = selector.split(":");
	const [provider = "", id = ""] = ref.split("/");
	const entry = demoBrowserEntries.find(
		(row) => row.id === id && (provider === "" || row.provider === provider),
	);
	if (entry === undefined) throw new Error(`No model matches "${selector}"`);
	const base = state.model ?? appSessions[SCREEN_WORKSPACE_ID].view.model;
	if (base === undefined) throw new Error("No session model");
	return {
		model: {
			...base,
			id: entry.id,
			name: entry.id,
			provider: entry.provider,
			contextWindow: entry.contextWindow,
			reasoning: entry.reasoning,
			thinking: modelInfos.find((info) => info.provider === entry.provider && info.id === entry.id)
				?.thinking,
		},
		level,
	};
}

/** Model, thinking level, preset and role calls over one in-memory catalog. */
function modelCalls(): CallHandlers {
	const presets = new Map<string, ModelPresetDetail>(
		demoPresets.map((preset) => [preset.name, structuredClone(preset)]),
	);
	const publishPresets = (active = state.modelPresets?.active) =>
		setState("modelPresets", { names: [...presets.keys()].sort(), active });
	const setRole = (role: string, patch: Partial<ModelRoleCatalogEntry>) =>
		setState("modelRoleCatalog", (catalog) =>
			(catalog ?? []).map((entry) => (entry.role === role ? { ...entry, ...patch } : entry)),
		);
	// The picker's level (second argument) lands with the model, as the real call does.
	const switchTo = (selector: string, picked?: string) => {
		const { model, level: suffix } = modelFor(selector);
		// The real server's order: the picker's level, a `:level` suffix, else the session keeps its
		// own level fitted to the model, which is what the untouched slider shows.
		const row = demoBrowserEntries.find(
			(entry) => entry.provider === model.provider && entry.id === model.id,
		);
		const kept =
			row &&
			switchThinking(
				row,
				undefined,
				currentThinkingSelector(state.autoThinking, state.thinkingLevel),
			);
		const level =
			picked ?? suffix ?? (kept && kept.disabled === undefined ? kept.value : undefined);
		setState({
			model,
			...(level ? { autoThinking: level === "auto" } : {}),
			...(level && level !== "auto" ? { thinkingLevel: level as Effort } : {}),
		});
		return { provider: model.provider, id: model.id, thinkingLevel: level };
	};
	return {
		getModelBrowser: () => demoBrowserEntries,
		getModelMentions: () => ({
			mentions: demoBrowserEntries
				.filter((entry) => entry.kind === "chat")
				.map((entry) => ({ provider: entry.provider, id: entry.id })),
		}),
		switchModel: (args) =>
			switchTo(String(args[0]), typeof args[1] === "string" ? args[1] : undefined),
		setThinkingLevel: (args) => {
			setState("thinkingLevel", String(args[0]) as Effort);
			return undefined;
		},
		setTaskModel: (args) => {
			setState("taskModel", typeof args[0] === "string" ? args[0] : undefined);
			return undefined;
		},
		getModelPresets: () => {
			const names = [...presets.keys()].sort();
			return { names, active: state.modelPresets?.active, presets: [...presets.values()] };
		},
		applyModelPreset: (args) => {
			const preset = presets.get(String(args[0]));
			if (preset === undefined) throw new Error(`No preset named "${String(args[0])}"`);
			const selector = preset.modelRoles.default;
			if (selector) switchTo(selector);
			if (preset.defaultThinkingLevel)
				setState("thinkingLevel", preset.defaultThinkingLevel as Effort);
			publishPresets(preset.name);
			return { applied: preset.name, warnings: [] };
		},
		saveModelPreset: (args) => {
			const name = String(args[0]);
			const modelRoles = Object.fromEntries(
				(state.modelRoleCatalog ?? []).flatMap((entry) =>
					entry.value ? [[entry.role, entry.value]] : [],
				),
			);
			presets.set(name, { name, source: "global", modelRoles });
			publishPresets(name);
			return { message: `Saved preset "${name}".` };
		},
		deleteModelPreset: (args) => {
			const name = String(args[0]);
			if (!presets.delete(name)) return { result: "missing" };
			publishPresets(state.modelPresets?.active === name ? undefined : state.modelPresets?.active);
			return { result: "deleted" };
		},
		setModelRole: (args) => {
			const [role, provider, id, level] = args.map(String);
			setRole(role, {
				provider,
				id,
				thinkingLevel: args[3] === undefined ? undefined : level,
				value: `${provider}/${id}${args[3] === undefined ? "" : `:${level}`}`,
				source: "global",
			});
			return undefined;
		},
		clearModelRole: (args) => {
			setRole(String(args[0]), {
				provider: undefined,
				id: undefined,
				thinkingLevel: undefined,
				value: undefined,
				source: "default",
			});
			return undefined;
		},
		setModelRoleHidden: (args) => {
			setRole(String(args[0]), { hidden: args[1] === true });
			return undefined;
		},
	};
}

/** Subagent, worker and job answers for the attached session. */
function activityCalls(): CallHandlers {
	const screen = () => state.currentWorkspaceId === SCREEN_WORKSPACE_ID;
	const screenJobs = jobCalls({ tree: screenJobTree(), details: screenJobDetails });
	const noJobs = jobCalls({ tree: { rootId: "Main", rows: [] } });
	const jobs = () => (screen() ? screenJobs : noJobs);
	let advisorsOn = true;
	return {
		...subagentCalls(),
		getSubagents: () => (screen() ? structuredClone(screenSubagents) : []),
		workerList: () => (screen() ? structuredClone(screenSubagentWorkerRows) : []),
		getSubagentMessages: (args) => {
			const { subagentId, fromByte, maxBytes } = argRecord(args);
			const file = screen() ? screenSubagentTranscripts[String(subagentId)] : undefined;
			if (file === undefined) throw new Error(`No transcript for ${String(subagentId)}`);
			return transcriptPage(
				file,
				typeof fromByte === "number" ? fromByte : 0,
				typeof maxBytes === "number" ? maxBytes : Number.POSITIVE_INFINITY,
			);
		},
		workerPark: (args) => ({ id: String(args[0]), status: "parked", parked: true }),
		workerRevive: (args) => ({ id: String(args[0]), status: "idle" }),
		advisorGetStatus: (args) => {
			const section = argRecord(args).section;
			if (section === "warnings") return { warnings: [] };
			if (section === "stats") return screenAdvisorOverview.stats;
			return { ...screenAdvisorOverview.overview, active: advisorsOn };
		},
		advisorConfigure: (args) => {
			advisorsOn = argRecord(args).enabled !== false;
			return { enabled: advisorsOn, active: advisorsOn };
		},
		advisorTranscript: () => screenAdvisorHistory,
		getJobTree: (args) => jobs().getJobTree?.(args),
		getJobDetail: (args) => jobs().getJobDetail?.(args),
		cancelJob: (args) => jobs().cancelJob?.(args),
	};
}

/** Session-level calls: stats, the session name, toggles and a fresh session. */
function sessionCalls(): CallHandlers {
	// A model switch before the demo's first prompt queued the SDK's prefix-free pass.
	let pendingColdCompaction: typeof pendingColdCompactionFixture | null =
		pendingColdCompactionFixture;
	return {
		// The Compact dialog: the session's real snapshot shape, plus runs that settle like an idle session.
		compactionSnapshot: () => ({ ...compactionSnapshotReady, pendingColdCompaction }),
		cancelPendingColdCompaction: () => {
			const cancelled = pendingColdCompaction !== null;
			pendingColdCompaction = null;
			return { cancelled };
		},
		compactEx: (args) => {
			const input = argRecord(args);
			const tokensBefore = state.contextUsage?.tokens;
			return {
				ok: true,
				data: {
					...(typeof input.mode === "string" ? { mode: input.mode } : {}),
					...(typeof input.mode === "string" ? { appliedMethod: input.mode } : {}),
					summary: "Demo compaction: older turns summarized.",
					firstKeptEntryId: "n04",
					...(typeof tokensBefore === "number" ? { tokensBefore } : {}),
					historyRetained: true,
				},
			};
		},
		handoff: () => ({ document: "# Handoff\nOpen work and decisions carried forward." }),
		abortCompaction: () => ({ ok: true }),
		shake: (args) => {
			const input = argRecord(args);
			return {
				ok: true,
				data: {
					mode: typeof input.mode === "string" ? input.mode : "elide",
					summary: "Dropped 9 tool results and 2 thinking blocks",
					tokensFreed: 12_400,
					estimated: true,
					estimateNote: "Token figures are estimates from context samplers, not exact accounting.",
				},
			};
		},
		dropImages: () => ({
			ok: true,
			data: { removed: 3, estimated: true },
		}),
		// A bash card's Visualize: the command's own script, replayable; a subagent's call (not in the store) gets the sample run.
		getShellVisualization: (args) => {
			const { toolCallId, cursor } = argRecord(args);
			const item = state.items.find(
				(entry) => entry.kind === "tool" && entry.toolCallId === toolCallId,
			);
			const command = item?.kind === "tool" ? argRecord([item.args]).command : undefined;
			const view =
				typeof command === "string" ? shellVizOfCommand(command) : structuredClone(shellVizRetry);
			return typeof cursor === "number" ? shellVizReplayAt(view, cursor) : view;
		},
		getSessionStats: () => state.stats && { ...state.stats, contextUsage: state.contextUsage },
		getContextBreakdown: () => {
			const usage = state.contextUsage;
			if (!usage) return contextBreakdown;
			const fixed =
				contextBreakdown.systemPromptTokens +
				contextBreakdown.systemToolsTokens +
				contextBreakdown.systemContextTokens +
				contextBreakdown.instructionFilesTokens +
				contextBreakdown.skillsTokens;
			return {
				...contextBreakdown,
				contextWindow: usage.contextWindow,
				usedTokens: usage.tokens,
				messagesTokens: Math.max(0, (usage.tokens ?? 0) - fixed),
			};
		},
		getToolSchemas: () => sessionTools,
		getIntegrationMentions: () => ({ entries: screenIntegrationMentions }),
		getPromptCacheStatus: () => promptCacheFixture("warm"),
		getQueuedMessages: () => ({ steering: [], followUp: [] }),
		// The saved /handoff --local brief: the fake edge answers the download route from
		// fixtures/embeds by basename, so a visitor's Download brief button saves the sample.
		downloadHandoffBrief: () => ({
			path: "/tmp/omp-demo-sessions/handoff-brief.md",
			clientFilename: "session-demo-handoff-brief.md",
		}),
		// A `/compact` sent with the follow-up key mid-turn: the demo has no compaction to run, so it is accepted and nothing queues.
		queueCompaction: () => undefined,
		setSessionName: (args) => {
			setState("sessionName", String(args[0]));
			return undefined;
		},
		setAutoCompaction: (args) => {
			setState("autoCompactionEnabled", args[0] === true);
			return undefined;
		},
		setAutoRetry: (args) => {
			setState("autoRetryEnabled", args[0] === true);
			return undefined;
		},
		setFastMode: (args) => {
			setState("fastModeEnabled", args[0] === true);
			return undefined;
		},
		setUltrafastMode: (args) => {
			setState("ultrafastModeEnabled", args[0] === true);
			return true;
		},
		setPreciseModeState: (args) => {
			const first = args[0];
			setState(
				"preciseModeEnabled",
				typeof first === "object" && first !== null && "enabled" in first && first.enabled === true,
			);
			return undefined;
		},
		// Session-scoped `/sampling`: the demo keeps the override map and the effective values together.
		setSamplingOverride: (args) => {
			const parameter = args[0];
			if (parameter !== "temperature" && parameter !== "topP" && parameter !== "topK")
				throw new Error(`Unknown sampling parameter: ${String(parameter)}`);
			const value = typeof args[1] === "number" ? args[1] : undefined;
			const current = state.sampling ?? {};
			const overrides = { ...(current.overrides ?? {}) };
			if (value === undefined) delete overrides[parameter];
			else overrides[parameter] = value;
			const next = {
				...current,
				...(value === undefined ? {} : { [parameter]: value }),
				overrides,
			};
			setState("sampling", next);
			return next;
		},
		newSession: () => {
			const dir = state.sessionFile?.slice(0, state.sessionFile.lastIndexOf("/"));
			const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
			setState({
				sessionId: `sess_${crypto.randomUUID().slice(0, 6)}`,
				sessionName: undefined,
				sessionFile: dir === undefined ? undefined : `${dir}/${stamp}.jsonl`,
				items: [],
				todoPhases: [],
				messageCount: 0,
				stats: null,
				contextUsage: {
					tokens: 0,
					contextWindow: state.model?.contextWindow ?? 200_000,
					percent: 0,
				},
			});
			// The fleet's roster follows the session process onto its fresh session.
			const row = state.sessionRoster.find(
				(entry) => entry.workspaceId === state.currentWorkspaceId,
			);
			if (row !== undefined)
				upsertRosterEntry({
					...row,
					sessionTitle: undefined,
					sessionEmpty: true,
					lastSessionFile: state.sessionFile,
				});
			return { cancelled: false };
		},
		predictWord: () => null,
		predictWordFeedback: () => undefined,
		predictNextMessage: (): PredictNextMessageReply => ({
			text: screenPredictions[0]!,
			choices: [...screenPredictions],
		}),
		// The demo session has no journaled prediction to restore.
		restoreComposerPrediction: (): PredictNextMessageReply => ({ text: null }),
		predictionShown: () => ({}),
		predictionAccepted: () => ({}),
	};
}

/** Sessions the palette and `/resume` list: every App view session, newest first. */
function allSessions(): SessionListEntry[] {
	return Object.keys(appSessions)
		.flatMap((workspaceId) => appWorkspaceSessions(workspaceId))
		.sort((a, b) => b.modifiedAt - a.modifiedAt);
}

/**
 * `resumeList` over every App view session (the palette and the resume picker): a title, file or
 * first-prompt match on the query; sessions of the attached session's project are local. The
 * `phase` argument (preliminary or complete) is answered alike, with the whole list.
 */
function resumeCalls(): CallHandlers {
	return {
		resumeList: (args) => {
			const { query, limit, allProjects } = argRecord(args);
			const needle = typeof query === "string" ? query.trim().toLowerCase() : "";
			const projectOf = (workspaceId: string) =>
				state.sessionRoster.find((row) => row.workspaceId === workspaceId)?.projectId;
			const current = projectOf(state.currentWorkspaceId);
			const candidates: ResumeCandidate[] = Object.keys(appSessions).flatMap((workspaceId) => {
				const prompt = appSessions[workspaceId]?.items.find((item) => item.kind === "user");
				return appWorkspaceSessions(workspaceId).map((entry): ResumeCandidate => ({
					id: entry.id,
					sessionFile: entry.path,
					cwd: entry.cwd,
					title: entry.name,
					createdMs: entry.modifiedAt,
					modifiedMs: entry.modifiedAt,
					messageCount: entry.messageCount ?? 0,
					firstMessage: prompt?.kind === "user" ? prompt.text : undefined,
					pinned: false,
					scope: projectOf(workspaceId) === current ? "local" : "global",
				}));
			});
			const hits = candidates
				.filter((c) => allProjects === true || c.scope === "local")
				.filter(
					(c) =>
						needle === "" ||
						[c.title, c.firstMessage, c.sessionFile, c.id].some((text) =>
							text?.toLowerCase().includes(needle),
						),
				)
				.sort((a, b) => b.modifiedMs - a.modifiedMs);
			return {
				candidates: hits.slice(0, typeof limit === "number" ? limit : hits.length),
				pinnedIds: [],
				sessionDir: "/home/joshua/.omp/sessions",
				total: hits.length,
				allProjects: allProjects === true,
				// Every phase answers the whole list: the demo has no scan to wait for.
				complete: true,
			};
		},
	};
}

/** A user prompt or an answer: the transcript cards the demo's session tree holds. */
type TurnItem = Extract<ChatItem, { kind: "user" | "assistant" }>;

const turnItem = (item: ChatItem): item is TurnItem =>
	item.kind === "user" || item.kind === "assistant";

/** The demo's id for a transcript card's entry. */
const entryIdOf = (item: TurnItem): string => `demo-${item.id}`;

/**
 * The session tree and the turn actions over the attached transcript: its prompts and answers
 * are the tree's one branch, and a rewind or an Undo swaps the transcript the way the session's
 * history resync would. A canned turn's cards carry message timestamps, so a visitor's own
 * prompts and answers offer Edit & resend, Retry turn, Rewind to here… and Fork from here.
 */
function turnCalls(): CallHandlers {
	/** Transcripts the visitor rewound away from, by the leaf they ended on: an Undo restores one. */
	const leftBehind = new Map<string, ChatItem[]>();
	const turns = () => state.items.filter(turnItem);
	const leafId = () => {
		const last = turns().at(-1);
		return last ? entryIdOf(last) : null;
	};
	const indexOfTurn = (args: unknown[]): number => {
		const { role, at } = argRecord(args);
		const index = state.items.findIndex(
			(item) => turnItem(item) && item.kind === role && item.timestamp === at,
		);
		if (index < 0) throw new Error("That message is no longer on this branch");
		return index;
	};
	/** Rewind past the prompt at `index`: the transcript ends before it, its text goes to the composer. */
	const rewindPast = (index: number) => {
		const prompt = state.items[index];
		if (prompt?.kind !== "user") throw new Error("No prompt to resend before this answer");
		const previousLeafId = leafId();
		if (previousLeafId !== null) leftBehind.set(previousLeafId, [...state.items]);
		const rewoundTurns = state.items.slice(index).filter((item) => item.kind === "user").length;
		setState("items", state.items.slice(0, index));
		return {
			revision: `demo-${state.items.length}`,
			editorText: prompt.text,
			...(prompt.images ? { editorImages: prompt.images } : {}),
			entryId: entryIdOf(prompt),
			previousLeafId,
			rewoundTurns,
			moved: true,
		};
	};
	return {
		getSessionGraph: (): GraphPage => {
			const shown = turns();
			const nodes: GraphNode[] = shown.map((item, i) => ({
				id: entryIdOf(item),
				parentId: i === 0 ? null : entryIdOf(shown[i - 1]!),
				type: item.kind,
				timestamp: new Date(item.timestamp ?? Date.now()).toISOString(),
				preview:
					item.kind === "user"
						? item.text
						: item.blocks
								.filter((block) => block.kind === "text")
								.map((block) => block.text)
								.join("\n"),
				hasImages: item.kind === "user" && (item.images?.length ?? 0) > 0,
				childCount: i < shown.length - 1 ? 1 : 0,
			}));
			return {
				sessionId: state.sessionId,
				revision: `demo-${state.items.length}`,
				leafId: leafId(),
				nodes: nodes.reverse(),
				hasMore: false,
				nextCursor: null,
			};
		},
		findTurnEntry: (args) => ({ entryId: entryIdOf(state.items[indexOfTurn(args)] as TurnItem) }),
		rewindTurn: (args) => {
			const index = indexOfTurn(args);
			const prompt =
				state.items[index]?.kind === "user"
					? index
					: state.items.slice(0, index).findLastIndex((item) => item.kind === "user");
			return rewindPast(prompt);
		},
		navigateTree: (args) => {
			const target = String(args[0]);
			const restored = leftBehind.get(target);
			if (restored !== undefined) {
				leftBehind.delete(target);
				setState("items", restored);
				return { revision: `demo-${state.items.length}`, moved: true };
			}
			const index = state.items.findIndex((item) => turnItem(item) && entryIdOf(item) === target);
			if (index < 0) throw new Error("Graph entry no longer exists");
			if (state.items[index]?.kind === "user") return rewindPast(index);
			const previousLeafId = leafId();
			const rewoundTurns = state.items
				.slice(index + 1)
				.filter((item) => item.kind === "user").length;
			if (previousLeafId !== null) leftBehind.set(previousLeafId, [...state.items]);
			setState("items", state.items.slice(0, index + 1));
			// A non-user target keeps itself: picking the leaf again moves nothing.
			return {
				revision: `demo-${state.items.length}`,
				previousLeafId,
				rewoundTurns,
				moved: previousLeafId !== target,
			};
		},
		// Fork from here: the session moves onto a new file holding the conversation up to the message.
		fork: (args) => {
			const entryId = typeof args[0] === "string" ? args[0] : undefined;
			const previousSessionFile = state.sessionFile;
			if (entryId !== undefined) {
				const index = state.items.findIndex(
					(item) => turnItem(item) && entryIdOf(item) === entryId,
				);
				if (index < 0) throw new Error("Invalid entry ID for forking");
				setState("items", state.items.slice(0, index + 1));
			}
			const next = `sess_${crypto.randomUUID().slice(0, 6)}`;
			setState({
				sessionId: next,
				sessionFile: `/home/joshua/.omp/sessions/omp-web/${next}.jsonl`,
			});
			return { cancelled: false, sessionFile: state.sessionFile, previousSessionFile };
		},
	};
}

/** Install the demo's answers; call after `answerCannedTurns` (its `answerCalls` replaces the set). */
export function answerDemoSession(): void {
	addCalls({
		...activityCalls(),
		// The seeded side questions belong to the screen session; another session starts with none.
		...btwCalls(undefined, SCREEN_SESSION_ID),
		...settingsCalls(sessionSettingsModel()),
		...modelCalls(),
		...extensionStateCalls(),
		...sessionCalls(),
		...resumeCalls(),
		...turnCalls(),
		...scheduleSecretCalls(),
	});
	answerCommands({
		...projectCommands,
		...daemonCommands(),
		...newWorkspaceCommands({ start: true }),
		list_workspace_sessions: (cmd) => {
			if (cmd.type === "list_workspace_sessions")
				settleWorkspaceSessions(cmd.workspaceId, appWorkspaceSessions(cmd.workspaceId), cmd.limit);
		},
		list_sessions: (cmd) => {
			if (cmd.type === "list_sessions") settleSessions(cmd.id, allSessions());
		},
		list_files: (cmd) => {
			if (cmd.type !== "list_files") return;
			const query = cmd.query.toLowerCase();
			const hits = repoFiles.filter((path) => path.toLowerCase().includes(query));
			settleFiles(cmd.id, hits.slice(0, cmd.limit ?? 50));
		},
	});
	setState({ ...structuredClone(demoSessionState), ...daemonsPatch() });
}
