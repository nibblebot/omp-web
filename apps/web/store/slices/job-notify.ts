// Pure slice for the output a running background job or daemon was asked to
// report (`notify` on `bash`, SDK 19.0.0). Holds the transcript item type and
// the message parser that core event handlers and the history builder call, so
// state.ts and chat.ts never import the card.

import type { WireTranscriptPresentation } from "#lib/wire/protocol";
import { isRecord } from "#lib/wire/type-guards";

/** `customType` of the notice (pi-tui `ASYNC_NOTIFY_MESSAGE_TYPE`). */
export const ASYNC_NOTIFY_TYPE = "async-notify";

/** One source's share of a notice (pi-tui `AsyncNotifyReport`). */
export interface JobNotifyReport {
	/** The background job's id, or the daemon's name. */
	id: string;
	/** `bash` for a background job, `service` for a daemon (a named `bash` process). */
	type: "bash" | "service";
	/** Source of the `notify` regex its lines matched. */
	pattern: string;
	/** Matching output lines, oldest first; the session cuts each line and the count. */
	lines: string[];
	/** Matching lines the notice left out. */
	omitted: number;
	/** Whether it still ran when the notice was built. */
	running: boolean;
	/** It matched too often: this is its last notice. */
	stopped: boolean;
}

/** The output lines background jobs and daemons reported while they ran, one notice. */
export type JobNotifyItem = {
	kind: "jobNotify";
	id: number;
	reports: JobNotifyReport[];
	/** How an extension transcript presenter draws the notice (`chat/presentation.ts`); absent = in full. */
	presentation?: WireTranscriptPresentation;
};

function reportOf(raw: unknown): JobNotifyReport | null {
	if (!isRecord(raw) || typeof raw.id !== "string" || raw.id === "") return null;
	const omitted = typeof raw.omitted === "number" && Number.isFinite(raw.omitted) ? raw.omitted : 0;
	return {
		id: raw.id,
		type: raw.type === "service" ? "service" : "bash",
		pattern: typeof raw.pattern === "string" ? raw.pattern : "",
		lines: Array.isArray(raw.lines)
			? raw.lines.filter((line): line is string => typeof line === "string")
			: [],
		omitted: Math.max(0, Math.floor(omitted)),
		running: raw.running === true,
		stopped: raw.stopped === true,
	};
}

/**
 * The sources of a notify notice (`role: "custom"`, `customType:
 * "async-notify"`, `details.reports`), or null for any other message and for a
 * notice that names no source. Only `display` messages render, as in the TUI.
 */
export function jobNotifyReportsOf(message: unknown): JobNotifyReport[] | null {
	if (!isRecord(message) || message.role !== "custom") return null;
	if (message.customType !== ASYNC_NOTIFY_TYPE || message.display !== true) return null;
	const raw = isRecord(message.details) ? message.details.reports : undefined;
	if (!Array.isArray(raw)) return null;
	const reports = raw.flatMap((entry) => reportOf(entry) ?? []);
	return reports.length > 0 ? reports : null;
}
