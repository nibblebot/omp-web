import {
	applyAsyncResults,
	asyncResultJobsOf,
	backgroundOf,
	isBackgroundRunning,
} from "./background-job";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { ChatItem, ToolItem } from "../state";
import { advisorNotesOf } from "../store/slices/advisor";
import { guestPromptOf } from "../store/slices/collab";
import { agentMessageOf } from "../store/slices/agent-message";
import { customMessageOf } from "../store/slices/custom-message";
import { jobNotifyReportsOf } from "../store/slices/job-notify";
import { compactionItemOf } from "../store/compaction-view";
import { extractText, scanImages } from "#lib/wire/tool-result";
import { slimWaitJobs } from "#lib/wire/tool-live";
import {
	createWireRefTable,
	observeWireRef,
	readUserRichText,
	type WireRefTable,
} from "./wire-refs";
import { isAbortRelabelable, toolResultStatus } from "./tool-interrupt";
import { noteCallElapsed } from "./tool-concise";
import { assistantBlocks, capTail, tabsToSpaces, userText } from "../store/chat";
import type { UsageLike } from "../usage/usage";
import { answeringModel, promptTimestamp } from "./turn-usage";
import { turnErrorDetail } from "./turn-error";
import { presentationKey, type WireTranscriptPresentation } from "#lib/wire/protocol";
import { withPresentation } from "./presentation";

/** Tail kept of a tool result or shell run's output when a settled transcript is built. */
export const TOOL_OUTPUT_CAP = 8000;

/** What one `append` produced. */
export interface HistoryAppend {
	/** Items created by this call, in transcript order. */
	items: ChatItem[];
	/**
	 * Tool items created by an EARLIER call that this call's results settled
	 * (already mutated in place). Items created and settled within the same
	 * call are not listed: they were never emitted yet.
	 */
	patched: ToolItem[];
}

/**
 * Incremental AgentMessage -> ChatItem conversion shared by the main session
 * history and the subagent transcript. Feed messages in order, in as many
 * `append` calls as needed: the call/result pairing map persists, so a result
 * landing in a later call settles the ToolItem emitted earlier (mutated in
 * place, identity preserved) instead of creating a duplicate.
 */
export interface HistoryBuilder {
	/** `presentations`: the history frame's extension presenter answers (`presentationKey`), for these messages' blocks. */
	append(
		messages: readonly AgentMessage[],
		presentations?: Readonly<Record<string, WireTranscriptPresentation>>,
	): HistoryAppend;
	/** True while a tool item this builder made has no result yet, or is parked on a running background job. */
	hasPendingCalls(): boolean;
	/** Citation table built from every message appended so far (`wire-refs.ts`). */
	readonly wireRefs: WireRefTable;
}

/**
 * `nextId` allocates item ids; callers whose items live in one list pass their
 * own sequence (main shares the store's transcript sequence).
 */
export function createHistoryBuilder(nextId: () => number = sequence()): HistoryBuilder {
	// First tool item per toolCallId (the store's findToolIndex semantics).
	const tools = new Map<string, ToolItem>();
	// Tool items of the closest assistant message that made calls in the current turn: what an aborted message interrupts.
	let lastCalls: ToolItem[] = [];
	// Citation lookup for this transcript; subagent pages carry their own copy on each assistant item.
	const wireRefs = createWireRefTable();
	return {
		append(messages, presentations) {
			const callPresentation = (toolCallId: string) =>
				withPresentation(presentations?.[presentationKey({ type: "toolCall", toolCallId })]);
			const messagePresentation = (timestamp: number) =>
				withPresentation(presentations?.[presentationKey({ type: "message", timestamp })]);
			const items: ChatItem[] = [];
			const fresh = new Set<ToolItem>();
			const patched = new Set<ToolItem>();
			for (const msg of messages) {
				observeWireRef(wireRefs, msg);
				if (msg.role === "user") {
					const images = scanImages(msg.content);
					const richText = readUserRichText(msg);
					lastCalls = [];
					const stamp = promptTimestamp(msg);
					items.push({
						kind: "user",
						id: nextId(),
						text: userText(msg.content),
						...(images.length > 0 ? { images } : {}),
						...(richText !== undefined ? { richText } : {}),
						...(stamp !== undefined ? { timestamp: stamp } : {}),
					});
				} else if (msg.role === "assistant") {
					if (msg.stopReason === "aborted") {
						// Relabel before this message's own calls join `lastCalls`. A tool item
						// emitted by an earlier append is mutated in place and handed back as patched.
						for (const item of lastCalls) {
							if (!isAbortRelabelable(item)) continue;
							item.status = "interrupted";
							if (!fresh.has(item)) patched.add(item);
						}
					}
					const meta = msg as {
						usage?: UsageLike;
						ttft?: number;
						duration?: number;
						completedAt?: number;
						stopReason?: string;
					};
					const model = answeringModel(msg);
					const error = turnErrorDetail(msg);
					items.push({
						kind: "assistant",
						id: nextId(),
						blocks: assistantBlocks(msg.content),
						usage: meta.usage,
						ttft: meta.ttft,
						duration: meta.duration,
						...(meta.completedAt !== undefined ? { completedAt: meta.completedAt } : {}),
						...(typeof msg.timestamp === "number" ? { timestamp: msg.timestamp } : {}),
						...(meta.stopReason === "aborted" ? { interrupted: true } : {}),
						...(typeof meta.stopReason === "string" ? { stopReason: meta.stopReason } : {}),
						...(model !== undefined ? { model } : {}),
						...(error !== undefined ? { error } : {}),
						wireRefs,
					});
					const calls: ToolItem[] = [];
					for (const c of msg.content) {
						if (c.type !== "toolCall") continue;
						const item: ToolItem = {
							kind: "tool",
							id: nextId(),
							toolCallId: c.id,
							name: c.name,
							args: c.arguments ?? {},
							// No result yet means the call is still in flight (a pending ask, say);
							// the matching toolResult settles it, now or in a later append.
							status: "running",
							...(meta.completedAt !== undefined ? { startedAt: meta.completedAt } : {}),
							output: "",
							...callPresentation(c.id),
						};
						if (!tools.has(c.id)) tools.set(c.id, item);
						fresh.add(item);
						calls.push(item);
						items.push(item);
					}
					if (calls.length > 0) lastCalls = calls;
				} else if (msg.role === "toolResult") {
					const output = capTail(tabsToSpaces(extractText(msg)), TOOL_OUTPUT_CAP);
					const status = toolResultStatus(msg.isError, msg.details);
					const images = scanImages(msg);
					const item = tools.get(msg.toolCallId);
					if (item) {
						item.output = output;
						item.status = status;
						if (images.length > 0) item.images = images;
						item.details = msg.details;
						const parked = backgroundOf(item.name, msg.details, msg.timestamp);
						if (parked !== undefined) item.background = parked;
						// The toolResult message's stamp is the call's settle time: the concise
						// row's elapsed, as the live store records it on tool_execution_end.
						if (item.startedAt !== undefined) noteCallElapsed(item, msg.timestamp - item.startedAt);
						if (!fresh.has(item)) patched.add(item);
					} else {
						const parkedUnmatched = backgroundOf(msg.toolName, msg.details, msg.timestamp);
						const unmatched: ToolItem = {
							kind: "tool",
							id: nextId(),
							toolCallId: msg.toolCallId,
							name: msg.toolName,
							args: null,
							status,
							output,
							...(images.length > 0 ? { images } : {}),
							details: msg.details,
							...(parkedUnmatched !== undefined ? { background: parkedUnmatched } : {}),
							...callPresentation(msg.toolCallId),
						};
						tools.set(msg.toolCallId, unmatched);
						fresh.add(unmatched);
						items.push(unmatched);
					}
					// Jobs a `wait` consumed get no async-result message: the wait's settled jobs report them.
					if (msg.toolName === "wait") {
						const waited = (slimWaitJobs(msg.details)?.jobs ?? []).flatMap((job) =>
							job.status === "running"
								? []
								: [{ jobId: job.id, state: job.status, durationMs: job.durationMs }],
						);
						if (waited.length > 0) {
							for (const card of applyAsyncResults(tools.values(), waited)) {
								if (!fresh.has(card)) patched.add(card);
							}
						}
					}
				} else if (msg.role === "bashExecution" || msg.role === "pythonExecution") {
					// `!`/`$` runs: the same card the live call renders, settled.
					items.push({
						kind: "bash",
						id: nextId(),
						command: msg.role === "bashExecution" ? msg.command : msg.code,
						dimmed: msg.excludeFromContext === true,
						lang: msg.role === "bashExecution" ? "bash" : "python",
						status: "done",
						output: capTail(msg.output, TOOL_OUTPUT_CAP),
						exitCode: msg.exitCode ?? null,
						truncated: msg.truncated,
						...messagePresentation(msg.timestamp),
					});
				} else if (msg.role === "compactionSummary") {
					// The settled divider for a compaction boundary (see compaction-view).
					const card = compactionItemOf(msg);
					if (card !== null) items.push({ ...card, id: nextId() });
				} else {
					// Advisor cards, guest prompts, other agents' messages, job notify output and
					// every other displayable custom message render inline like the TUI; hidden
					// custom/developer messages, and displayable types the web shows elsewhere, do not.
					const notes = advisorNotesOf(msg);
					if (notes !== null)
						items.push({
							kind: "advisor",
							id: nextId(),
							notes,
							...messagePresentation(msg.timestamp),
						});
					const guest = guestPromptOf(msg);
					if (guest !== null) items.push({ kind: "guestPrompt", id: nextId(), ...guest });
					const agent = agentMessageOf(msg);
					if (agent !== null) items.push({ kind: "agentMessage", id: nextId(), ...agent });
					const reports = jobNotifyReportsOf(msg);
					if (reports !== null)
						items.push({
							kind: "jobNotify",
							id: nextId(),
							reports,
							...messagePresentation(msg.timestamp),
						});
					const custom = customMessageOf(msg);
					if (custom !== null) items.push({ kind: "customMessage", id: nextId(), ...custom });
					// A job that settled after its call returned: the delivery settles the parked card.
					const delivered = asyncResultJobsOf(msg);
					if (delivered.length > 0) {
						for (const card of applyAsyncResults(tools.values(), delivered)) {
							if (!fresh.has(card)) patched.add(card);
						}
					}
				}
			}
			return { items, patched: [...patched] };
		},
		hasPendingCalls() {
			for (const item of tools.values()) {
				if (item.status === "running" || isBackgroundRunning(item)) return true;
			}
			return false;
		},
		get wireRefs() {
			return wireRefs;
		},
	};
}

function sequence(): () => number {
	let next = 1;
	return () => next++;
}
