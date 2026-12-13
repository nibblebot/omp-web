import type { CompactionItem } from "../state";

/**
 * Pure presentation helpers for compaction (no store access): the plain-language
 * error text (CMD-13) and the transcript card built from a settled SDK
 * `compactionSummary` history message (CMD-12).
 */

/** The raw failure text, without the class prefixes ("ManualCompactionNoOpError: ", "Error: Error: "). */
function failureText(raw: unknown): string {
	const text = raw instanceof Error ? raw.message : String(raw ?? "");
	return text.replace(/^(?:\w*Error:\s*)+/, "").trim();
}

const CANCELLED = /cancel|abort/i;

/** True when a compaction or handoff failed because it was cancelled (the SDK's CompactionCancelledError, an abort). */
export function isCompactionCancel(raw: unknown): boolean {
	return CANCELLED.test(failureText(raw));
}

/**
 * True for the SDK's ManualCompactionNoOpError texts ("Nothing to compact ...", "Nothing to shake",
 * "Already compacted", "Conversation is changing; cannot compact"): nothing changed, which the
 * terminal UI shows as a warning, not a failure (command-controller.ts `executeCompaction`).
 */
export function isCompactionNoOp(raw: unknown): boolean {
	return /nothing to (compact|shake|hand off)|already compacted|conversation is changing/i.test(
		failureText(raw),
	);
}

/**
 * True for the modes that rewrite the branch in place without committing a compaction summary,
 * so the dialog must not promise a transcript marker they never write. The terminal UI draws no
 * divider for them either (command-controller.ts `hasDivider`), though the run still names its
 * method through `completedCompactionMethod`.
 */
export function leavesCompactionMarker(method: unknown): boolean {
	return method !== "spotlight" && method !== "shake";
}

/** Plain-language trigger for a deferred cold-resume/model-switch pass. */
export function pendingColdCompactionReasonLabel(reason: unknown): string {
	switch (reason) {
		case "model-switch":
			return "after a model switch";
		case "expired":
			return "after the prompt cache expired";
		case "refresh-missed":
			return "after a missed cache refresh";
		case "idle-timeout":
			return "after the session sat idle";
		default:
			return "after a cold resume";
	}
}

/**
 * Turns a raw SDK/RPC compaction or handoff failure into one plain sentence.
 * Class prefixes ("ManualCompactionNoOpError: ", "Error: Error: ") never reach
 * the user; an unrecognized message keeps its own text, capitalized.
 */
export function humanizeCompactionError(raw: unknown): string {
	const msg = failureText(raw);
	if (/nothing to compact with spotlight|nothing to shake/i.test(msg)) {
		return "Nothing to trim. No tool output, images or thinking in the context are worth dropping.";
	}
	if (/nothing to compact with smolscan/i.test(msg)) {
		return "Nothing to compact yet. Smolscan needs at least two turns.";
	}
	const nothing = /nothing to (compact|hand off)/i.exec(msg);
	if (nothing) {
		const verb = nothing[1]!.toLowerCase();
		if (/no messages yet/i.test(msg))
			return `There is nothing to ${verb} yet. Send a message first.`;
		if (verb === "hand off")
			return "Nothing to hand off yet. The session is too short to summarize.";
		return "Nothing to compact yet. The whole session still fits inside the recent messages that compaction keeps.";
	}
	if (/already compacted/i.test(msg)) {
		return "Nothing more to compact. The earlier messages are already summarized.";
	}
	if (/conversation is changing/i.test(msg)) {
		return "The session is switching conversations. Compact again once it settles.";
	}
	if (/no model selected/i.test(msg)) {
		return "No model is selected. Pick a model first; compaction summarizes with the active model.";
	}
	if (CANCELLED.test(msg)) return "Compaction was cancelled.";
	if (/timed out/i.test(msg)) return "The session did not answer in time. Try again in a moment.";
	if (/handoff input does not fit|leave no room for output/i.test(msg)) {
		return "The session is too large for this model to write a handoff. Compact it first, or switch to a model with a larger context window.";
	}
	if (/model output ended incomplete/i.test(msg)) {
		return "The model hit its output limit before the summary was finished. Try again, or try another method under Advanced.";
	}
	if (/exceeds the context budget|would not reduce|could not bring/i.test(msg)) {
		return "Compaction could not shrink the context enough. Try another method under Advanced, or start a fresh session.";
	}
	if (!msg) return "Compaction failed. Try again.";
	return msg[0]!.toUpperCase() + msg.slice(1);
}

interface SummaryMessageLike {
	role?: unknown;
	summary?: unknown;
	tokensBefore?: unknown;
	tokensAfter?: unknown;
	method?: unknown;
	warning?: unknown;
	timestamp?: unknown;
}

const num = (v: unknown): number | undefined =>
	typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** The card for an SDK `compactionSummary` history message, or null for any other message. */
export function compactionItemOf(msg: unknown): Omit<CompactionItem, "id"> | null {
	const m = msg as SummaryMessageLike | null;
	if (!m || m.role !== "compactionSummary") return null;
	const method = typeof m.method === "string" ? m.method : undefined;
	const tokensBefore = num(m.tokensBefore);
	const tokensAfter = num(m.tokensAfter);
	const timestamp = num(m.timestamp);
	return {
		kind: "compaction",
		action: method === "handoff" ? "handoff" : "compact",
		summary: typeof m.summary === "string" && m.summary ? m.summary : undefined,
		...(tokensBefore !== undefined ? { tokensBefore } : {}),
		...(tokensAfter !== undefined ? { tokensAfter } : {}),
		...(method !== undefined ? { method } : {}),
		...(typeof m.warning === "string" && m.warning ? { warning: m.warning } : {}),
		...(timestamp !== undefined ? { timestamp } : {}),
		skipped: false,
		aborted: false,
		willRetry: false,
	};
}
