/**
 * How an errored assistant turn reads in the transcript, and the label its
 * notification carries.
 *
 * The SDK separates three causes (pi-ai `AssistantMessage`): a failed provider
 * request (a status or error kind is set), a turn the agent loop stopped itself
 * (`errorFromAgentLoop`, e.g. an unmet soft tool requirement, agent-loop.ts),
 * and a harness failure that has neither (`errorInternal`, set by agent.ts when
 * no HTTP status or error kind marks a provider failure). ACP labels the failed
 * request "Provider request failed" and the harness failure "Agent run failed"
 * (acp-agent.ts); the agent-loop stop is not a provider failure at all, so it
 * gets its own label instead of ACP's silent end_turn.
 */
import type { AssistantMessage } from "@oh-my-pi/pi-ai";
import { formatDuration } from "../subagents/format";

/** Which layer failed the turn. */
export type TurnErrorKind = "provider" | "agent-loop" | "internal";

/** The failure labels the transcript row and the notification both use. */
export const TURN_ERROR_LABEL: Record<TurnErrorKind, string> = {
	provider: "Provider request failed",
	"agent-loop": "Turn stopped by the agent loop",
	internal: "Agent run failed",
};

/** The parts of an errored assistant turn the transcript shows. */
export interface TurnErrorDetail {
	kind: TurnErrorKind;
	label: string;
	/** `errorMessage`, line endings normalized and trimmed; "" when the SDK carried none. */
	message: string;
	/** HTTP status the provider answered with, when it answered. */
	status?: number;
	/** Provider request id (Anthropic sends it as its `request-id` header), for support. */
	requestId?: string;
	/** Retries the provider made on its own before this attempt (their count is the detail). */
	providerRetries?: number;
	/** Longest stream silence the session noticed, in ms. */
	longestSilenceMs?: number;
	/** An automatic retry recovered this attempt: the row reads as a note, not a failure. */
	recovered?: boolean;
	/** How the retry recovered it (`rate-limited; waited; retried`), from the SDK's retry saga. */
	recoveryNote?: string;
	/** `provider/model` a model-switch recovery moved to. */
	recoveredOn?: string;
}

/** Which layer failed the message: any agent-loop stop before it counts as a provider failure. */
export function turnErrorKind(
	msg: Pick<AssistantMessage, "errorInternal" | "errorFromAgentLoop">,
): TurnErrorKind {
	if (msg.errorFromAgentLoop) return "agent-loop";
	if (msg.errorInternal) return "internal";
	return "provider";
}

/**
 * The error row an assistant message shows, or undefined when it does not read
 * as an error: a non-error stop, or an attempt an exhausted retry budget or
 * incremental retry superseded (the SDK hides those; the final attempt's own
 * error carries the story).
 */
export function turnErrorDetail(msg: AssistantMessage): TurnErrorDetail | undefined {
	if (msg.stopReason !== "error") return undefined;
	const retry = msg.retryRecovery;
	if (retry?.status === "superseded") return undefined;
	const kind = turnErrorKind(msg);
	const requestId = typeof msg.requestId === "string" ? msg.requestId.trim() : "";
	const providerRetries = msg.providerRetries?.length ?? 0;
	const recovered = retry?.status === "recovered";
	return {
		kind,
		label: TURN_ERROR_LABEL[kind],
		message:
			typeof msg.errorMessage === "string" ? msg.errorMessage.replace(/\r\n?/g, "\n").trim() : "",
		...(typeof msg.errorStatus === "number" && msg.errorStatus > 0
			? { status: msg.errorStatus }
			: {}),
		...(requestId !== "" ? { requestId } : {}),
		...(providerRetries > 0 ? { providerRetries } : {}),
		...(typeof msg.longestSilenceMs === "number" && msg.longestSilenceMs > 0
			? { longestSilenceMs: msg.longestSilenceMs }
			: {}),
		...(recovered ? { recovered: true } : {}),
		...(retry?.status === "recovered" && retry.note !== "" ? { recoveryNote: retry.note } : {}),
		...(retry?.status === "recovered" &&
		retry.recovery === "model" &&
		retry.supersededBy !== undefined
			? { recoveredOn: `${retry.supersededBy.provider}/${retry.supersededBy.model}` }
			: {}),
	};
}

/** The row's second line, when it has one: the failure layer and how a retry recovered it. */
export function turnErrorNoteText(detail: TurnErrorDetail): string | undefined {
	if (detail.recovered !== true) return undefined;
	const parts = [
		detail.label,
		detail.recoveryNote ?? "",
		detail.recoveredOn !== undefined ? `recovered on ${detail.recoveredOn}` : "",
	].filter((part) => part !== "");
	return parts.join(" · ");
}

/** The row's support facts: HTTP status, provider request id, provider retries, longest stall. */
export function turnErrorMetaText(detail: TurnErrorDetail): string | undefined {
	const parts = [
		detail.status !== undefined ? `HTTP ${detail.status}` : "",
		detail.requestId !== undefined ? `request ${detail.requestId}` : "",
		detail.providerRetries !== undefined
			? `${detail.providerRetries} provider retr${detail.providerRetries === 1 ? "y" : "ies"}`
			: "",
		detail.longestSilenceMs !== undefined
			? `longest stall ${formatDuration(detail.longestSilenceMs)}`
			: "",
	].filter((part) => part !== "");
	return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** The retry saga's end notice: what the last attempt did, and how the retry that worked recovered it. */
export function retryEndNotice(event: {
	success: boolean;
	attempt: number;
	finalError?: string;
	retryErrors?: readonly { note: string }[];
}): { level: "info" | "error"; message: string } {
	const note = (event.retryErrors ?? [])
		.map((error) => error.note)
		.filter((note) => note !== "")
		.at(-1);
	if (event.success) {
		return {
			level: "info",
			message: `Retry ${event.attempt} succeeded${note !== undefined ? ` (${note})` : ""}`,
		};
	}
	const attempts = `${event.attempt} attempt${event.attempt === 1 ? "" : "s"}`;
	return {
		level: "error",
		message: `Retry failed after ${attempts}: ${event.finalError ?? "unknown error"}`,
	};
}

/** The fallback notice: the model switch and, when the SDK names it, the decision-time cause. */
export function retryFallbackNotice(event: { from: string; to: string; reason?: string }): {
	level: "warning";
	message: string;
} {
	const reason = event.reason?.trim() ?? "";
	return {
		level: "warning",
		message: `Model fallback: ${event.from} → ${event.to}${reason !== "" ? ` (${reason})` : ""}`,
	};
}
