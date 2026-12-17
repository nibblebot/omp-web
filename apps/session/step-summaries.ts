// Step captions (`display.stepSummaries`) for web sessions.
//
// The SDK writes a caption per tool-calling step only in its TUI's event controller; the web session
// runs the same summarizer (`step-summary/step-summarizer`) on the same trigger. When a step ends
// (`turn_end`) with tool results, the tiny model reads the step's digest and its one-line reply is
// journaled on the session as a `step-summary` `model_usage` entry, the record the SDK's own transcript
// rebuild reads, and sent to the attached browsers as a `step_summary` frame. A history frame carries
// the captions saved on the branch (`savedStepSummaries`), so a reload or a late joiner sees them too.
// Like the TUI, nothing runs unless the setting is on and the usage row's request facts show.
import type { AssistantMessage, ToolResultMessage } from "@oh-my-pi/pi-ai";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgDisplayStepSummaries, usageItems } from "@oh-my-pi/pi-coding-agent/modes/settings";
import { showsUsage } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/usage-row";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session-events";
import { journalCompletion } from "@oh-my-pi/pi-coding-agent/session/model-usage-journal";
import {
	buildStepDigest,
	normalizeStepSummary,
	requestStepSummary,
	STEP_SUMMARY_PURPOSE,
	stepSummariesFromUsage,
} from "@oh-my-pi/pi-coding-agent/step-summary/step-summarizer";
import type { SessionScopedFrame } from "#lib/wire/protocol";
import { broadcastTo } from "./client-delivery";
import type { SessionEntry } from "./session-entry";

/** Settings whose write changes whether captions exist, so the transcript a fresh attach primes. */
export const STEP_SUMMARY_SETTINGS: Readonly<Record<string, true>> = {
	"display.stepSummaries": true,
	"display.usage.enabled": true,
	"display.usage.items": true,
};

/** Whether captions are on: the setting, and the request usage facts the TUI draws a caption above. */
export function stepSummariesEnabled(settings: Settings): boolean {
	return cfgDisplayStepSummaries.get(settings) && showsUsage(usageItems(settings), "request");
}

/**
 * The captions saved on the session's branch, by assistant message `timestamp`; none while captions
 * are off. Secrets the reply kept as placeholders come back as the session knows them.
 */
export function savedStepSummaries(
	session: Pick<AgentSession, "settings" | "sessionManager" | "obfuscator">,
): ReadonlyMap<number, string> | undefined {
	if (!stepSummariesEnabled(session.settings)) return undefined;
	const { sessionManager, obfuscator } = session;
	const captions = stepSummariesFromUsage(
		sessionManager.getBranch(),
		sessionManager.getEntries(),
		(text) => obfuscator?.deobfuscate(text) ?? text,
	);
	return captions.size === 0 ? undefined : captions;
}

type TurnEnd = Extract<AgentSessionEvent, { type: "turn_end" }>;

/** What {@link captionStep} needs from its session; a fake in tests. */
export interface StepCaptionHost {
	/** Captions are on right now (read at the step's end, and again once the reply is in). */
	enabled(): boolean;
	/** A Stop is in flight: nothing new starts. */
	aborting(): boolean;
	/** The text the caption is written from (the step's text and calls, secrets masked). */
	digest(step: AssistantMessage, results: readonly ToolResultMessage[]): string;
	/** Resolve once the step's own entries are saved, so the caption's entry lands after them. */
	settle(): Promise<void>;
	/** Ask the tiny model for the caption, journaled on the session; undefined when no model could write one. */
	write(digest: string): Promise<string | undefined>;
	emit(frame: Extract<SessionScopedFrame, { type: "step_summary" }>): void;
}

/**
 * Caption the step a `turn_end` closed. Resolves once the caption went out or was dropped; never
 * rejects: a caption is best effort, so a failed or timed-out request leaves the step uncaptioned. A step
 * that called no tool is the run's answer, which the transcript shows; an aborted or failed step has
 * nothing to caption.
 */
export async function captionStep(event: TurnEnd, host: StepCaptionHost): Promise<void> {
	const message = event.message;
	if (message.role !== "assistant" || event.toolResults.length === 0) return;
	if (message.stopReason === "aborted" || message.stopReason === "error") return;
	if (!host.enabled() || host.aborting()) return;
	try {
		const digest = host.digest(message, event.toolResults);
		await host.settle();
		const summary = await host.write(digest);
		// The setting can flip while the model writes: a caption nobody asked for never goes out.
		if (summary === undefined || !host.enabled()) return;
		host.emit({ type: "step_summary", timestamp: message.timestamp, summary });
	} catch (error) {
		console.error("Step caption dropped:", error instanceof Error ? error.message : error);
	}
}

/** The host of a live session: the SDK's summarizer under the session's credentials, cost gate and journal. */
function sessionHost(entry: SessionEntry): StepCaptionHost {
	const { session } = entry;
	return {
		enabled: () => stepSummariesEnabled(session.settings),
		aborting: () => session.isAborting,
		digest: (step, results) => buildStepDigest(step, results, session.obfuscator),
		settle: () => session.settleInFlightMessagePersistence(),
		async write(digest) {
			const journal = journalCompletion(session.sessionManager, {
				purpose: STEP_SUMMARY_PURPOSE,
				role: "tiny",
			});
			const reply = await requestStepSummary(session, digest, journal);
			return reply === undefined
				? undefined
				: normalizeStepSummary(session.obfuscator?.deobfuscate(reply) ?? reply);
		},
		emit: (frame) => broadcastTo(entry.handle, frame),
	};
}

const wired = new WeakSet<SessionEntry>();

/** Caption every tool-calling step of the entry's session as it ends. Once per entry. */
export function wireStepSummaries(entry: SessionEntry): void {
	if (wired.has(entry)) return;
	wired.add(entry);
	const host = sessionHost(entry);
	entry.session.subscribe((event) => {
		if (event.type === "turn_end") void captionStep(event, host);
	});
}
