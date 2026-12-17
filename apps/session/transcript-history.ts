import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import { cfgDisplayCollapseCompacted } from "@oh-my-pi/pi-coding-agent/modes/settings";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import {
	jobFrameResult,
	jobResults,
} from "@oh-my-pi/pi-coding-agent/session/transcript/tool-execution";
import { type HistoryFrame, historyFrames, messageWithoutShellTrace } from "./client-delivery";
import { savedStepSummaries, STEP_SUMMARY_SETTINGS } from "./step-summaries";
import { historyPresentations, sessionPresenters } from "./transcript-presenters";

/** Settings whose write changes the transcript a fresh attach primes. */
const HISTORY_SETTINGS: Record<string, true> = {
	"display.collapseCompacted": true,
	...STEP_SUMMARY_SETTINGS,
};

/** The session entries `jobResults` reads (a `job_result` custom entry holds its call's last frame). */
type RecordedEntries = Parameters<typeof jobResults>[0];

/**
 * The transcript messages plus the last frames of background jobs that settled
 * after their calls returned. A `job_result` entry is not a message: the SDK
 * keeps it beside the call's persisted result, which is only its job's running
 * start. Replaying each as the tool result it would have been settles the card
 * the transcript already built, so a resumed or evicted job keeps its final
 * output and changed-file details. Only call ids the requested view walks are
 * replayed: a job on a branch the view does not show must not add a card, and
 * the call id is one the transcript context knows. The frames trail the
 * transcript because they patch a card that appears earlier.
 */
function withJobResults(messages: AgentMessage[], entries: RecordedEntries): AgentMessage[] {
	const recorded = jobResults(entries);
	if (recorded.size === 0) return messages;
	const known = new Set<string>();
	for (const message of messages) {
		if (message.role === "toolResult") known.add(message.toolCallId);
		else if (message.role === "assistant") {
			for (const block of message.content) if (block.type === "toolCall") known.add(block.id);
		}
	}
	const finals: AgentMessage[] = [];
	for (const [toolCallId, data] of recorded) {
		if (!known.has(toolCallId)) continue;
		const { result } = jobFrameResult(data.result);
		const message = {
			role: "toolResult" as const,
			toolCallId,
			toolName: data.toolName,
			content: data.result.content,
			details: data.result.details,
			isError: result.isError,
			timestamp: Date.now(),
		} as AgentMessage;
		finals.push(messageWithoutShellTrace(message));
	}
	return finals.length === 0 ? messages : messages.concat(finals);
}

/**
 * The transcript history frames for a session. Built through the SDK's
 * transcript context so `display.collapseCompacted` means what it means in the
 * TUI (interactive-mode.ts, ui-helpers.ts): collapsed shows only the latest
 * compacted tail; full shows every entry with compaction dividers. Mid-stream,
 * the current run's in-flight tool calls are kept, as the TUI keeps them; calls
 * an earlier run left unpaired are stripped (session-provider-boundary.ts).
 * Background jobs that settled after their calls returned ride the same frames
 * as their final tool results (`withJobResults`). While an extension transcript presenter is
 * registered, each frame carries the presenters' answers for its messages (`presentations`).
 * With `display.stepSummaries` on, each carries the captions saved for its steps (`stepSummaries`).
 */
export function transcriptHistoryFrames(
	session: Pick<
		AgentSession,
		| "settings"
		| "isStreaming"
		| "buildTranscriptSessionContext"
		| "sessionManager"
		| "extensionRunner"
		| "obfuscator"
	>,
): HistoryFrame[] {
	const context = session.buildTranscriptSessionContext({
		collapseCompactedHistory: cfgDisplayCollapseCompacted.get(session.settings),
		keepInFlightToolCalls: session.isStreaming,
	});
	const messages = withJobResults(context.messages, session.sessionManager.getEntries());
	return historyFrames(
		messages,
		historyPresentations(sessionPresenters(session), messages),
		savedStepSummaries(session),
	);
}

/**
 * True when a settings RPC changes what the transcript shows, so the session
 * resyncs history to every attached stream (the same path as HISTORY_RELOAD).
 */
export function settingWriteReloadsHistory(
	method: string,
	args: readonly unknown[] | undefined,
): boolean {
	if (method !== "setSetting" && method !== "unsetSetting") return false;
	const path = args?.[0];
	return typeof path === "string" && HISTORY_SETTINGS[path] === true;
}
