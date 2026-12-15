/**
 * `display.toolActivity: concise`: the TUI's one status row per tool call, which
 * unfolds into the call's full card. The row is the Agent Hub's recent-activity
 * format (`toolCallSummary` in modes/view-model/overlays/agent-activity.ts and
 * `conciseActivityLine` in ui/transcript/tool-block.tsx, SDK 19.6.1): when the
 * call was made, its status, the tool and its intent (else a short argument
 * summary), then how long it ran. Pure, so the rules test without a DOM.
 */
import { unwrap } from "solid-js/store";
import { isRecord } from "#lib/wire/type-guards";
import type { ToolItem, ToolStatus } from "../state";
import { formatDuration } from "../subagents/format";
import { effectiveStatus } from "./background-job";

/** The TUI's activity status a call's state reads as (AgentActivityStatus). */
export type ConciseStatus = "pending" | "success" | "error" | "aborted";

export function conciseStatus(status: ToolStatus): ConciseStatus {
	switch (status) {
		case "running":
			return "pending";
		case "done":
			return "success";
		case "error":
			return "error";
		case "interrupted":
			return "aborted";
	}
}

/** Summary characters a failed call's row keeps ahead of its error text (`CONCISE_ERROR_SUMMARY_WIDTH`). */
const ERROR_SUMMARY_WIDTH = 48;
/** Longest one-line argument summary built; the row's CSS cuts it to the available width. */
const SUMMARY_WIDTH = 160;

const CLOCK = new Intl.DateTimeFormat(undefined, {
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	hour12: false,
});

/** `21:59:20` in local time, the row's clock (the TUI's `activityClock`). */
export function conciseClock(at: number): string {
	return CLOCK.format(at);
}

/** One row of `display.toolActivity: concise`. */
export interface ConciseRow {
	/** Local wall time the model made the call; absent when the transcript has no start stamp. */
	clock?: string;
	status: ConciseStatus;
	/** The tool's name. */
	name: string;
	/** The call's intent (`i` arg, its label before `: `) else a short summary of its args; a failure appends its error text. */
	summary: string;
	/** How long the call has run (ticking while it does) or ran, when the transcript saw it. */
	elapsed?: string;
}

/**
 * The concise row of one call. `status` is the status the card shows (a waiting
 * card passes its run's last call); `callElapsedMs` comes from `callElapsedMs`
 * below for a settled call that the transcript saw run. `runMs`, a folded wait
 * run's total wait time, stands in for the call's own time, running or settled.
 */
export function conciseRow(
	item: ToolItem,
	now: number,
	status: ToolStatus = effectiveStatus(item),
	callElapsedMs?: number,
	runMs?: number,
): ConciseRow {
	const summary = oneLine(conciseSummary(item.name, item.args), SUMMARY_WIDTH);
	const gist = status === "error" ? lastLine(item.output) : undefined;
	const errorSummary = gist
		? `${clip(summary, ERROR_SUMMARY_WIDTH)} — ${clip(gist, SUMMARY_WIDTH)}`
		: summary;
	const running = status === "running";
	const startedAt = item.startedAt;
	const runningMs = runMs ?? (startedAt === undefined ? undefined : now - startedAt);
	const settledMs = runMs ?? callElapsedMs ?? item.background?.durationMs;
	return {
		...(startedAt !== undefined ? { clock: conciseClock(startedAt) } : {}),
		status: conciseStatus(status),
		name: item.name,
		summary: errorSummary,
		elapsed: running
			? runningMs === undefined
				? undefined
				: `${Math.max(0, Math.floor(runningMs / 1000))}s`
			: settledMs !== undefined
				? formatDuration(settledMs)
				: undefined,
	};
}

/** A tool call's intent (`i`, older calls `intent`) as its brief label, one line; undefined when the call has none. */
export function toolCallIntent(args: unknown): string | undefined {
	const record = isRecord(args) ? args : {};
	const intent = firstString(record, "i") ?? firstString(record, "intent");
	return intent ? toolIntentLabel(intent) : undefined;
}

/** A tool call's intent, else a short argument summary (the TUI's `toolCallSummary`). */
export function conciseSummary(toolName: string, args: unknown): string {
	const intent = toolCallIntent(args);
	if (intent) return intent;
	const record = isRecord(args) ? args : {};
	switch (toolName) {
		case "read":
			return firstString(record, "path") ?? "Read resource";
		case "grep": {
			const pattern = firstString(record, "pattern");
			return [pattern, firstString(record, "path")].filter(Boolean).join(" · ") || "Search text";
		}
		case "glob":
			return firstString(record, "path") ?? "Map files";
		case "bash":
			return firstString(record, "command") ?? "Run command";
		case "write":
		case "edit":
			return firstString(record, "path") ?? `${toolName === "write" ? "Write" : "Edit"} files`;
		case "wait":
			return "Waiting for background work or a peer";
		default: {
			const common =
				firstString(record, "path") ??
				firstString(record, "query", "name", "task", "title", "question", "description");
			if (common) return common;
			try {
				const encoded = JSON.stringify(record);
				return encoded === "{}" ? toolName : encoded;
			} catch {
				return toolName;
			}
		}
	}
}

/** A tool intent's brief label: text before the first `: `, keeping URL and `file:line` references (`toolIntentLabel`). */
export function toolIntentLabel(intent: string): string {
	const separator = intent.search(/:(?=\s|$)/);
	return separator > 0 ? intent.slice(0, separator).trim() || intent : intent;
}

function firstString(record: Record<string, unknown>, ...keys: string[]): string | undefined {
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && value.trim()) return oneLine(value, SUMMARY_WIDTH);
	}
	return undefined;
}

/** A last error line that is one readable line, without terminal control sequences. */
function lastLine(text: string): string | undefined {
	const end = text.trimEnd();
	const line = end.slice(end.lastIndexOf("\n") + 1).trim();
	return line === "" ? undefined : line;
}

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;

/** One readable line: control sequences stripped, runs of whitespace collapsed, cut to `max` characters. */
function oneLine(text: string, max: number): string {
	return clip(
		text
			.replace(ANSI, "")
			.replace(/[\r\n\t]+/g, " ")
			.replace(/\s+/g, " ")
			.trim(),
		max,
	);
}

/** `text` cut to `max` characters (a lone high surrogate at the cut is dropped), with an ellipsis when shorter. */
function clip(text: string, max: number): string {
	if (text.length <= max) return text;
	const cut = text.charCodeAt(max - 1);
	const end = cut >= 0xd800 && cut <= 0xdbff ? max - 1 : max;
	return `${text.slice(0, end).trimEnd()}…`;
}

/**
 * Settled call run times, keyed by the call's raw item. The live store records one
 * when a result lands; a history rebuild computes the same from the toolResult
 * message's stamp. It stays out of the ChatItem on purpose: the live and rebuilt
 * stamps differ by the delivery and message-creation delay, and a resync into the
 * same transcript must keep its on-screen items (`keepUnchangedPrefix`) instead of
 * remounting every card after the first one whose timing moved.
 */
const settledElapsed = new WeakMap<ToolItem, number>();

/** Remember how long a call ran, once its result landed (clamped, rounded to whole ms). */
export function noteCallElapsed(item: ToolItem, ms: number): void {
	if (Number.isFinite(ms) && ms >= 0) settledElapsed.set(unwrap(item), Math.round(ms));
}

/** The run time recorded for a settled call, or undefined when the transcript never saw it run. */
export function callElapsedMs(item: ToolItem): number | undefined {
	return settledElapsed.get(unwrap(item));
}
