import type { AgentToolResult } from "@oh-my-pi/pi-agent-core";
import type { AskToolDetails } from "@oh-my-pi/pi-coding-agent/tools/details/ask";
import type { ExtensionUIContext } from "@oh-my-pi/pi-coding-agent";
import type { AudioContent } from "@oh-my-pi/pi-ai";
import { isUserRequestEntry } from "@oh-my-pi/pi-coding-agent/session/transcript/transcript-entry";
import type { ToolSession } from "@oh-my-pi/pi-coding-agent/tools";
import { AskTool } from "@oh-my-pi/pi-coding-agent/tools/ask";
import { ToolAbortError } from "@oh-my-pi/pi-coding-agent/tools/tool-errors";
import { createHash } from "node:crypto";
import type {
	AgentSession,
	NavigateTreeResult,
} from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { conversationRows } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/conversation-rows";
import { sessionConversationTree } from "@oh-my-pi/pi-coding-agent/session/conversation-tree";
import type { SessionEntry as SdkEntry } from "@oh-my-pi/pi-coding-agent/session/session-entries";
import { formatModelStringWithRouting } from "@oh-my-pi/pi-coding-agent/config/model-resolver";
import {
	applyModelPreset,
	defaultSessionModelPreset,
	deleteModelPreset,
	findActiveModelPreset,
	formatModelPresetSwitch,
	getModelPreset,
	getModelPresetNames,
	saveSessionModelPreset,
	sessionModelPresetInEffect,
	unsavedModelPresetWarning,
} from "@oh-my-pi/pi-coding-agent/config/model-presets";
import { hasSessionModelPresetEdits } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import type { Settings } from "@oh-my-pi/pi-coding-agent";
import type {
	ModelPresetDetail,
	ModelPresetEdits,
	ModelPresetState,
	ModelPresetsAnswer,
} from "#lib/wire/protocol";
import { dropHeldQueue } from "./queue-hold";
import { entryAudios } from "./queued-audio";
import { loadedPresetRoles } from "./retired-speech-roles";
import type { SessionEntry } from "./session-entry";

/**
 * Where the session stands on model presets: the saved names, the preset deciding its roles
 * (`current`, edited or not; `active` only while it holds no edits) and the one new sessions
 * start on. Undefined when no preset exists and the session is on none.
 */
export function modelPresetState(settings: Settings): ModelPresetState | undefined {
	const names = getModelPresetNames(settings);
	const current = sessionModelPresetInEffect(settings);
	if (names.length === 0 && current === undefined) return undefined;
	const active = findActiveModelPreset(settings);
	const startup = defaultSessionModelPreset(settings)?.preset;
	return {
		names,
		...(active !== undefined ? { active } : {}),
		...(current !== undefined ? { current: current.preset } : {}),
		...(current !== undefined && hasSessionModelPresetEdits(current) ? { edited: true } : {}),
		...(startup !== undefined ? { startup } : {}),
	};
}

/** The session's unsaved edits to its preset; undefined when it holds none. */
function modelPresetEdits(settings: Settings): ModelPresetEdits | undefined {
	const current = sessionModelPresetInEffect(settings);
	if (current === undefined || !hasSessionModelPresetEdits(current)) return undefined;
	return {
		...(current.roles !== undefined ? { roles: { ...current.roles } } : {}),
		...(current.defaultThinkingLevel !== undefined
			? { defaultThinkingLevel: current.defaultThinkingLevel }
			: {}),
	};
}

/**
 * After a resume, fork or rewind, as the TUI does: a warning notice when the session is on edits
 * to its preset that were never saved back, else nothing.
 */
export function warnUnsavedModelPreset(
	entry: SessionEntry,
	notify: (entry: SessionEntry, message: string, level: "warning") => void,
): void {
	const warning = unsavedModelPresetWarning(entry.session.settings);
	if (warning !== undefined) notify(entry, warning, "warning");
}

function presetDetail(settings: Settings, name: string): ModelPresetDetail {
	// getModelPresetNames only lists names with an owning layer, so a miss is a bug.
	const owned = settings.getOwnedModelPreset(name);
	if (!owned) throw new Error(`Model preset "${name}" is listed but has no owning layer`);
	const lookup = getModelPreset(settings, name);
	switch (lookup.kind) {
		case "found": {
			// A `null` role unsets it for sessions on the preset: assigned roles are listed as the
			// session runs them (retired speech models under their successors), unset ones apart.
			const unsetRoles = Object.keys(lookup.preset.modelRoles).filter(
				(role) => lookup.preset.modelRoles[role] === null,
			);
			return {
				name,
				source: owned.source,
				modelRoles: loadedPresetRoles(lookup.preset.modelRoles),
				...(unsetRoles.length > 0 ? { unsetRoles } : {}),
				...(lookup.preset.defaultThinkingLevel !== undefined
					? { defaultThinkingLevel: lookup.preset.defaultThinkingLevel }
					: {}),
			};
		}
		case "invalid":
			return { name, source: owned.source, modelRoles: {}, invalid: lookup.reason };
		case "missing":
			throw new Error(`Model preset "${name}" is listed but could not be read`);
	}
}

export interface GraphQuery {
	cursor?: string;
	limit?: number;
	filter?: "all" | "user" | "conversation" | "tool" | "label";
	query?: string;
}
export interface GraphNode {
	id: string;
	parentId: string | null;
	type:
		| "user"
		| "assistant"
		| "tool"
		| "ask"
		| "control"
		| "compaction"
		| "summary"
		| "model"
		| "other";
	entryType: SdkEntry["type"];
	label?: string;
	timestamp: string;
	preview: string;
	hasImages: boolean;
	childCount: number;
}
export interface GraphPage {
	sessionId: string;
	revision: string;
	leafId: string | null;
	parentSession?: string;
	nodes: GraphNode[];
	nextCursor: string | null;
	hasMore: boolean;
}

/** One lane cell of a branch row's commit-style graph (the SDK's `SessionGraphCell`). */
export type BranchGraphCell = "node" | "rail" | "blank" | "across" | "cross" | "tee" | "corner";

/** Where a branch row's lanes run (the SDK's `SessionFamilyShape`). */
export interface BranchGraphShape {
	/** Side branches between the row and the root: a fork's first branch stays at its depth, later ones nest one deeper. */
	depth: number;
	/** A lane runs into the row from above: every row but one at a root. */
	top: boolean;
	/** The row has branches leaving it. */
	parent: boolean;
	/** The row's lanes, left to right; the row's marker is its `node` cell. */
	cells: BranchGraphCell[];
	/** The lanes still running under the row. */
	below: boolean[];
}

/**
 * A split (where branches part) or a leaf (where one ends) of the session's conversation tree,
 * standing on the entry a pick switches to.
 */
export interface BranchRow {
	kind: "split" | "leaf";
	/** The entry the row stands on: a split's last shared entry, a leaf's last entry. */
	at: string;
	/** The path keys ending on a leaf. A split carries the ends folded into it. */
	keys: string[];
	shape: BranchGraphShape;
	/** A split's closest prompt before it, a leaf's name (why its branch split). */
	label: string;
	/** The label the user set on the `at` entry, as `GraphNode.label`; absent when it has none. */
	entryLabel?: string;
	/** A split's nested branch prompt or a leaf's ending exchange. */
	detail?: string;
	/** The current branch runs through this row (or ends on it). */
	current: boolean;
}

/**
 * The session tree's branches as rows: every branch end and the splits above them, the current
 * branch first, in the order the SDK's `/tree` Branches graph draws them. As there, only rows that
 * stand on an entry, each entry once: any row's `at`, sent with `revision`, is a `navigateTree` target.
 */
export interface SessionBranchesPage {
	sessionId: string;
	revision: string;
	leafId: string | null;
	rows: BranchRow[];
}
export type GraphNavigateOptions = Omit<
	NonNullable<Parameters<AgentSession["navigateTree"]>[1]>,
	"reanswerAskResult"
> & {
	revision?: string;
	/**
	 * Stop running work and discard queued input before the navigation, as the TUI's rewind
	 * does (default true). An Undo passes false: it moves nothing while a new turn runs.
	 */
	abortBusy?: boolean;
};

/** What `navigateTree` and `reanswerAsk` answer (wire shape of the SDK's NavigateTreeResult). */
export interface GraphNavigateAnswer {
	editorText?: string;
	editorImages?: NavigateTreeResult["editorImages"];
	/** The rewound prompt's audio clips; the SDK's draft restores images only, so they come from the prompt's entry. */
	editorAudios?: AudioContent[];
	cancelled?: boolean;
	aborted?: boolean;
	summaryEntry?: { id: string };
	reopenAsk?: NavigateTreeResult["reopenAsk"];
	askReanswerCommitted?: boolean;
	/** Where the leaf was before the navigation; an Undo navigates back to it. */
	previousLeafId?: string | null;
	/** User turns the navigation dropped from the active branch (the target as the TUI counts it). */
	rewoundTurns?: number;
	/** False when the navigation landed on the entry the leaf already had ("Already at this point"). */
	moved?: boolean;
	revision: string;
}

/**
 * Runs one transcript change between the goal controller's session-change hooks, as RPC mode
 * brackets every one (modes/rpc/rpc-mode.ts). The web passes `bracketSessionChange`, so a
 * rewind cannot race a queued goal continuation or adopt another transcript's goal.
 */
export type TranscriptChangeBracket = <T>(
	entry: SessionEntry,
	cancelled: (result: T) => boolean,
	change: () => Promise<T>,
) => Promise<T>;

/**
 * A transcript message a turn action names: its role and its `timestamp` (ms), the SDK's
 * `TurnMessage`. The session resolves it to the entry on the current branch.
 */
export interface TurnRef {
	role: "user" | "assistant";
	at: number;
}

/** `rewindTurn` options: the turn action (additive; an older browser sends none). */
export interface TurnRewindOptions {
	act?: "edit" | "retry";
}

/** What `rewindTurn` answers: the navigation's answer plus what an Undo needs. */
export interface TurnRewindAnswer extends GraphNavigateAnswer {
	/** The prompt entry the rewind went past. */
	entryId: string;
	/** Where the leaf was before the rewind; an Undo navigates back to it. */
	previousLeafId: string | null;
	/** User turns the rewind dropped from the active branch, the prompt's own included. */
	rewoundTurns: number;
}

/**
 * The entry `turn` names on the current branch, found as the SDK's `runTurnAction` finds it:
 * the last message entry of that role and timestamp.
 */
function turnOnBranch(
	session: AgentSession,
	turn: TurnRef,
): { branch: readonly SdkEntry[]; index: number } {
	if ((turn?.role !== "user" && turn?.role !== "assistant") || !Number.isFinite(turn.at))
		throw new Error("Invalid turn: expected { role: 'user' | 'assistant', at: number }");
	const branch = session.sessionManager.getBranch();
	const index = branch.findLastIndex(
		(e) => e.type === "message" && e.message.role === turn.role && e.message.timestamp === turn.at,
	);
	if (index < 0) throw new Error("That message is no longer on this branch");
	return { branch, index };
}

/**
 * Revision includes content and labels, not only append count or current leaf.
 * Cheap invariants (length, last id, leaf) are unsound: SDK `rewriteEntries()`
 * (session-maintenance, turn-recovery) mutates entries in place, and the only
 * correct counter (`#bodyRevision`) has no public getter. Hashing every entry
 * stays the correct choice until the SDK exposes one.
 */
export function graphRevision(
	sessionId: string,
	leafId: string | null,
	entries: readonly SdkEntry[],
): string {
	return createHash("sha256")
		.update(JSON.stringify([sessionId, leafId, entries]))
		.digest("hex");
}

export function createGraphModelHandlers(deps: {
	/** Publish rebuilt history and await delivery scheduling before permitting ask resume. */
	rebuildTranscript(entry: SessionEntry): Promise<void>;
	/** Post a notice about the call's transcript change, after its history resync (the unsaved
	 * model preset warning after a rewind). */
	notifyAfterHistory(entry: SessionEntry, message: string, level: "warning"): void;
	/** The session's browser UI context: where the re-asked form is shown. */
	uiContext(entry: SessionEntry): ExtensionUIContext;
	/** Bracket a transcript change with the goal controller's session-change hooks. */
	bracketChange: TranscriptChangeBracket;
}) {
	/** The ask probe a re-answer may consume: the form's HTML is the session's, never the client's. */
	const pendingAnswers = new WeakMap<
		AgentSession,
		{ targetId: string; revision: string; html: string }
	>();
	const committedAnswers = new WeakMap<AgentSession, string>();
	const revisionOf = (session: AgentSession) =>
		graphRevision(
			session.sessionId,
			session.sessionManager.getLeafId(),
			session.sessionManager.getEntries(),
		);
	/**
	 * After a rewind that landed, as the TUI warns after one (never after an ask re-answer): the
	 * session may be on unsaved edits to its model preset.
	 */
	const warnAfterRewind = (entry: SessionEntry, result: NavigateTreeResult): void => {
		if (result.reopenAsk || result.cancelled || result.aborted || result.askReanswerCommitted)
			return;
		warnUnsavedModelPreset(entry, deps.notifyAfterHistory);
	};
	/** Rebuild the transcript after a landed navigation and answer in the wire shape. */
	const settleNavigation = async (
		entry: SessionEntry,
		result: NavigateTreeResult,
	): Promise<GraphNavigateAnswer> => {
		const { session } = entry;
		if (!result.reopenAsk && !result.cancelled && !result.aborted) {
			await deps.rebuildTranscript(entry);
			if (result.askReanswerCommitted) committedAnswers.set(session, revisionOf(session));
		}
		return {
			editorText: result.editorText,
			editorImages: result.editorImages,
			cancelled: result.cancelled,
			aborted: result.aborted,
			summaryEntry: result.summaryEntry ? { id: result.summaryEntry.id } : undefined,
			reopenAsk: result.reopenAsk,
			askReanswerCommitted: result.askReanswerCommitted,
			revision: revisionOf(session),
		};
	};
	return {
		getSessionGraph(entry: SessionEntry, query: GraphQuery = {}): GraphPage {
			const { session } = entry;
			const manager = session.sessionManager;
			const entries = manager.getEntries();
			const leafId = manager.getLeafId();
			const revision = graphRevision(session.sessionId, leafId, entries);
			const filter = query.filter ?? "all";
			const text = query.query ?? "";
			if (!["all", "user", "conversation", "tool", "label"].includes(filter))
				throw new Error("Invalid graph filter");
			const limit = query.limit ?? 100;
			if (!Number.isInteger(limit) || limit < 1 || limit > 500)
				throw new Error("Graph limit must be an integer from 1 to 500");
			const childCounts = new Map<string, number>();
			for (const node of entries)
				if (node.parentId)
					childCounts.set(node.parentId, (childCounts.get(node.parentId) ?? 0) + 1);
			const nodes: GraphNode[] = entries
				.map((node) => {
					let type: GraphNode["type"] = "control";
					let preview: string = node.type;
					let hasImages = false;
					if (node.type === "message") {
						const message = node.message;
						type =
							message.role === "user"
								? "user"
								: message.role === "assistant"
									? "assistant"
									: message.role === "toolResult"
										? message.toolName === "ask"
											? "ask"
											: "tool"
										: "other";
						if ("content" in message) {
							if (typeof message.content === "string") preview = message.content;
							else if (Array.isArray(message.content)) {
								const texts: string[] = [];
								for (const part of message.content) {
									if (part.type === "text") texts.push(part.text);
									else if (part.type === "image") hasImages = true;
									else if (part.type === "toolCall") texts.push(`[${part.name}]`);
								}
								preview = texts.join("\n") || (hasImages ? "[image]" : message.role);
							}
						}
					} else if (node.type === "custom_message") {
						preview =
							typeof node.content === "string"
								? node.content
								: node.content
										.filter((part) => part.type === "text")
										.map((part) => part.text)
										.join("\n");
						hasImages =
							Array.isArray(node.content) && node.content.some((part) => part.type === "image");
					} else if (node.type === "compaction") {
						type = "compaction";
						preview = node.summary;
					} else if (node.type === "branch_summary") {
						type = "summary";
						preview = node.summary;
					} else if (node.type === "model_preset") {
						// The TUI tree's label: the preset the session went on, or none when it left one.
						type = "model";
						preview = `model preset ${node.preset ?? "none"}`;
					} else if (node.type === "model_change" || node.type === "model_usage") type = "model";
					return {
						id: node.id,
						parentId: node.parentId,
						type,
						entryType: node.type,
						label: manager.getLabel(node.id),
						timestamp: node.timestamp,
						preview: preview.slice(0, 160),
						hasImages,
						childCount: childCounts.get(node.id) ?? 0,
					};
				})
				.filter(
					(node) =>
						(filter === "all" ||
							(filter === "user" && node.type === "user") ||
							(filter === "conversation" && (node.type === "user" || node.type === "assistant")) ||
							(filter === "tool" && (node.type === "tool" || node.type === "ask")) ||
							(filter === "label" && !!node.label)) &&
						(!text ||
							`${node.label ?? ""}\n${node.preview}\n${node.id}`
								.toLowerCase()
								.includes(text.toLowerCase())),
				)
				.reverse();
			let start = 0;
			if (query.cursor) {
				let cursor: unknown;
				try {
					cursor = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8"));
				} catch {
					throw new Error("Invalid graph cursor");
				}
				if (
					!cursor ||
					typeof cursor !== "object" ||
					!("revision" in cursor) ||
					cursor.revision !== revision ||
					!("filter" in cursor) ||
					cursor.filter !== filter ||
					!("query" in cursor) ||
					cursor.query !== text ||
					!("lastId" in cursor) ||
					typeof cursor.lastId !== "string"
				)
					throw new Error("Graph page is stale or belongs to another query; reload");
				const index = nodes.findIndex((node) => node.id === cursor.lastId);
				if (index < 0) throw new Error("Graph cursor entry no longer exists; reload");
				start = index + 1;
			}
			const page = nodes.slice(start, start + limit);
			const hasMore = start + page.length < nodes.length;
			return {
				sessionId: session.sessionId,
				revision,
				leafId,
				parentSession: manager.getHeader()?.parentSession,
				nodes: page,
				hasMore,
				nextCursor: hasMore
					? Buffer.from(
							JSON.stringify({ revision, filter, query: text, lastId: page[page.length - 1].id }),
						).toString("base64url")
					: null,
			};
		},
		/**
		 * The session tree's Branches graph: every branch end and the split points above them,
		 * composed by the SDK's own conversation tree and lane layout so the web preview says
		 * the same thing as `/tree`'s Branches tab. Read-only: it never moves the leaf.
		 */
		getSessionBranches(entry: SessionEntry): SessionBranchesPage {
			const { session } = entry;
			const manager = session.sessionManager;
			const entries = manager.getEntries();
			const leafId = manager.getLeafId();
			const revision = graphRevision(session.sessionId, leafId, entries);
			// Entries on the current branch, so a split the current leaf sits on or under is marked.
			const onCurrentBranch = new Set<string>();
			const byId = new Map(entries.map((node) => [node.id, node]));
			for (let id = leafId; id !== null;) {
				const node = byId.get(id);
				if (!node || onCurrentBranch.has(id)) break;
				onCurrentBranch.add(id);
				id = node.parentId;
			}
			const tree = sessionConversationTree(manager.getTree(), leafId);
			const rows: BranchRow[] = [];
			// As the SDK's Branches tab (tree-selector.tsx `branchRows`): a split before any entry
			// (several roots) has nothing to switch to, and a leaf moved back onto a split (the
			// current leaf, with nothing new after it) is that split's row, so the first row wins.
			const placed = new Set<string>();
			for (const row of tree ? conversationRows(tree, true) : []) {
				const at = row.at;
				if (at === undefined || !byId.has(at) || placed.has(at)) continue;
				placed.add(at);
				const entryLabel = manager.getLabel(at);
				rows.push({
					kind: row.kind,
					at,
					keys: [...row.keys],
					shape: {
						depth: row.shape.depth,
						top: row.shape.top,
						parent: row.shape.parent,
						cells: [...row.shape.cells],
						below: [...row.shape.below],
					},
					label: row.label,
					...(entryLabel !== undefined ? { entryLabel } : {}),
					...(row.detail !== undefined ? { detail: row.detail } : {}),
					current: row.kind === "split" ? onCurrentBranch.has(at) : row.keys.includes(leafId ?? ""),
				});
			}
			return { sessionId: session.sessionId, revision, leafId, rows };
		},
		async navigateTree(
			entry: SessionEntry,
			targetId: string,
			options: GraphNavigateOptions = {},
		): Promise<GraphNavigateAnswer> {
			const { session } = entry;
			const revision = revisionOf(session);
			if (options.revision !== revision)
				throw new Error("Graph selection is stale; reload and re-pick");
			const target = session.sessionManager.getEntry(targetId);
			if (!target) throw new Error("Graph entry no longer exists");
			if ("reanswerAskResult" in options)
				throw new Error("Ask re-answers run in the session; use reanswerAsk");
			const { revision: _revision, abortBusy = true, ...navigation } = options;
			return deps.bracketChange(
				entry,
				(answer) => answer.cancelled === true || answer.aborted === true,
				async () => {
					// A pick stops running work and drops what was queued behind it, as the TUI's rewind
					// does. An Undo (abortBusy false) must not kill a turn sent after the rewind, so it
					// only requires an idle session below.
					if (abortBusy && session.isBusyForSnapshot) {
						await session.abortForRewind();
						dropHeldQueue(entry);
					}
					const previousLeafId = session.sessionManager.getLeafId();
					const targetIsUserRequest = isUserRequestEntry(target);
					const branch = session.sessionManager.getBranch();
					const at = branch.findIndex((e) => e.id === targetId);
					// The TUI's count: a user request rewinds past itself, any other target keeps itself.
					const rewoundTurns =
						at < 0
							? 0
							: branch.slice(targetIsUserRequest ? at : at + 1).filter((e) => isUserRequestEntry(e))
									.length;
					committedAnswers.delete(session);
					const editorAudios = targetIsUserRequest ? entryAudios(target) : undefined;
					const result = await session.navigateTree(targetId, {
						...navigation,
						requireIdle: true,
					});
					const answer = await settleNavigation(entry, result);
					// An Undo goes back silently, as the TUI's does.
					if (abortBusy) warnAfterRewind(entry, result);
					if (result.reopenAsk)
						pendingAnswers.set(session, {
							targetId,
							revision: answer.revision,
							html: result.reopenAsk.html,
						});
					else pendingAnswers.delete(session);
					return {
						...answer,
						...(editorAudios ? { editorAudios } : {}),
						previousLeafId,
						rewoundTurns,
						moved: session.sessionManager.getLeafId() !== previousLeafId || targetIsUserRequest,
					};
				},
			);
		},
		/**
		 * Second pass of an ask re-answer, after a `navigateTree` probe answered `reopenAsk`: runs the
		 * SDK's AskTool against the probe's form through the session's browser UI context (the
		 * composer shows it), then navigates with the tool's own result. A cancelled ask navigates
		 * nowhere. Any outcome spends the probe.
		 */
		async reanswerAsk(
			entry: SessionEntry,
			targetId: string,
			options: { revision?: string } = {},
		): Promise<GraphNavigateAnswer> {
			const { session } = entry;
			const revision = revisionOf(session);
			if (options.revision !== revision)
				throw new Error("Graph selection is stale; reload and re-pick");
			const pending = pendingAnswers.get(session);
			if (!pending || pending.targetId !== targetId || pending.revision !== revision)
				throw new Error("Ask re-answer has no current probe; reopen the question");
			pendingAnswers.delete(session);
			const toolSession: ToolSession = {
				cwd: session.sessionManager.getCwd(),
				hasUI: true,
				settings: session.settings,
				getSessionFile: () => session.sessionManager.getSessionFile() ?? null,
				getSessionSpawns: () => null,
				getPlanModeState: () => session.getPlanModeState(),
				// What AskTool reads to describe an answer's images for a text-only model and save them
				// under the session's `local://` root; without them the images go through undescribed.
				getSessionId: () => session.sessionManager.getSessionId(),
				getArtifactsDir: () => session.sessionManager.getArtifactsDir(),
				getActiveModel: () => session.model,
				getActiveModelString: () => {
					const model = session.model;
					return model ? formatModelStringWithRouting(model) : undefined;
				},
				modelRegistry: session.modelRegistry,
				costGate: session.costGate,
				getTelemetry: () => session.agent.telemetry,
			};
			let reanswerAskResult: AgentToolResult<AskToolDetails>;
			try {
				reanswerAskResult = await new AskTool(toolSession).execute(
					"tree-reanswer",
					{ html: pending.html },
					undefined,
					undefined,
					session.buildAskReanswerContext(deps.uiContext(entry)),
				);
			} catch (error) {
				if (error instanceof ToolAbortError)
					return { cancelled: true, revision: revisionOf(session) };
				throw error;
			}
			// The form can stay open a long time; the tree it was probed against must not have moved.
			if (revisionOf(session) !== revision)
				throw new Error("Session changed while the question was open; reopen the question");
			committedAnswers.delete(session);
			const result = await session.navigateTree(targetId, {
				allowAskReopen: true,
				reanswerAskResult,
			});
			return settleNavigation(entry, result);
		},
		resumeAfterAskReanswer(entry: SessionEntry) {
			const { session } = entry;
			if (committedAnswers.get(session) !== revisionOf(session))
				throw new Error("No rebuilt current ask re-answer to resume");
			committedAnswers.delete(session);
			session.resumeAfterAskReanswer();
			return { resumed: true };
		},
		/** The entry id of a transcript turn on the current branch (the rewind picker selects it). */
		findTurnEntry(entry: SessionEntry, turn: TurnRef): { entryId: string } {
			const { branch, index } = turnOnBranch(entry.session, turn);
			return { entryId: branch[index]!.id };
		},
		/**
		 * A turn's Edit & resend and Retry (the SDK's `runTurnAction`): a same-file rewind past the
		 * turn's prompt (the user message itself, or the last prompt before an answer) without a
		 * summary. Stops the running response and discards what was queued behind it first, as the
		 * TUI does since SDK 19.2.0; the answer carries the prompt's draft (`editorText`,
		 * `editorImages`) and what an Undo needs: the leaf before the rewind and how many user turns
		 * it dropped. An Edit warns about unsaved model preset edits as the TUI's does; a Retry,
		 * which sends the prompt again at once, does not.
		 */
		async rewindTurn(
			entry: SessionEntry,
			turn: TurnRef,
			options: TurnRewindOptions = {},
		): Promise<TurnRewindAnswer> {
			const { session } = entry;
			return deps.bracketChange(
				entry,
				(answer) => answer.cancelled === true || answer.aborted === true,
				async () => {
					// The turn action owns the transcript from here: stop the response and drop the
					// queue it would otherwise continue with (on an idle session the abort is a no-op).
					await session.abortForRewind();
					dropHeldQueue(entry);
					// Resolve the turn only after the abort settled: a prompt still unwinding is
					// recorded as its answer lands.
					const { branch, index } = turnOnBranch(session, turn);
					const at =
						turn.role === "user"
							? index
							: branch.slice(0, index).findLastIndex((e) => isUserRequestEntry(e));
					if (at < 0) throw new Error("No prompt to resend before this answer");
					const prompt = branch[at]!;
					const previousLeafId = session.sessionManager.getLeafId();
					const rewoundTurns = branch.slice(at).filter((e) => isUserRequestEntry(e)).length;
					committedAnswers.delete(session);
					pendingAnswers.delete(session);
					const editorAudios = entryAudios(prompt);
					const result = await session.navigateTree(prompt.id, {
						summarize: false,
						requireIdle: true,
					});
					const answer = await settleNavigation(entry, result);
					if (options.act === "edit") warnAfterRewind(entry, result);
					return {
						...answer,
						...(editorAudios ? { editorAudios } : {}),
						entryId: prompt.id,
						previousLeafId,
						rewoundTurns,
						moved: true,
					};
				},
			);
		},
		getModelPresets(entry: SessionEntry): ModelPresetsAnswer {
			const { settings } = entry.session;
			const state = modelPresetState(settings) ?? { names: [] };
			const edits = modelPresetEdits(settings);
			return {
				...state,
				presets: state.names.map((name) => presetDetail(settings, name)),
				...(edits !== undefined ? { edits } : {}),
			};
		},
		// Saves the session's roles and puts it on the saved preset, like `/modelpreset save`;
		// `shadowed` when a project or overlay preset of that name still wins over the saved one.
		saveModelPreset(entry: SessionEntry, name: string): { message: string; shadowed?: true } {
			const { message, shadowed } = saveSessionModelPreset(
				entry.session.settings,
				entry.session,
				name,
			);
			return shadowed ? { message, shadowed } : { message };
		},
		// Puts the session on the preset and makes it the one new sessions start on.
		async applyModelPreset(entry: SessionEntry, name: string) {
			const result = await applyModelPreset(entry.session.settings, entry.session, name);
			switch (result.kind) {
				case "switched":
					return { applied: name, warnings: [] };
				// The session is on the preset, but the live model was not switched.
				case "failed":
					return { applied: name, warnings: [formatModelPresetSwitch(name, result)] };
				default:
					throw new Error(formatModelPresetSwitch(name, result));
			}
		},
		// `/modelpreset clear`: the session leaves its preset for the configured role models, and
		// new sessions start on none. `warning` when it left but the live model was not switched.
		async clearModelPreset(
			entry: SessionEntry,
		): Promise<{ cleared: true; message: string; warning?: true }> {
			const result = await applyModelPreset(entry.session.settings, entry.session, undefined);
			const message = formatModelPresetSwitch(undefined, result);
			switch (result.kind) {
				case "switched":
					return { cleared: true, message };
				case "failed":
					return { cleared: true, message, warning: true };
				default:
					throw new Error(message);
			}
		},
		deleteModelPreset(entry: SessionEntry, name: string) {
			return { result: deleteModelPreset(entry.session.settings, name) };
		},
		getModelMentions(entry: SessionEntry) {
			return { mentions: entry.session.modelMentions.map((mention) => ({ ...mention })) };
		},
	};
}
