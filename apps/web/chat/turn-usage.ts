import type { UsageItem } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/usage-row";
import type { ChatItem } from "../state";
import { formatTokens } from "../usage/context";
import {
	billedInput,
	billedOutput,
	buildUsageRow,
	formatDurationMs,
	formatTurnStamp,
	formatUsageRow,
	type UsageLike,
} from "../usage/usage";

/** Minimum prefix the previous turn must have READ from cache before a collapse counts as an invalidation (pi-tui cache-invalidation-marker.ts). */
const MIN_CACHE_FOOTPRINT = 2048;

/** A finished turn's totals, the line under its last answer (the SDK's TurnUsageSummary). */
export interface TurnUsageSummary {
	/** Prompt to the turn-ending reply; undefined when either end is unknown. */
	elapsedMs: number | undefined;
	/** Prompt tokens: input, cache writes and orchestration input (cache reads stay apart). */
	input: number;
	/** Output tokens, orchestration output included. */
	output: number;
	/** Billed dollars of the turn's requests. */
	cost: number;
}

/** Per-assistant display metadata derived from neighbouring transcript items. */
export interface TurnMeta {
	/** Prompt-to-completion wall time in ms (the usage row's `request.delta`), when both ends are stamped. */
	turnMs?: number;
	/** Prompt tokens re-processed after the cache went cold (display.cacheMissMarker). */
	cacheMissTokens?: number;
	/** The turn's totals on the reply that ends it (`turn.*` items), absent while the turn runs on. */
	turnSummary?: TurnUsageSummary;
}

/** Whether `items` holds any `turn.*` fact (the tally's gate). */
export function showsTurnUsage(items: ReadonlySet<UsageItem>): boolean {
	return items.has("turn.time") || items.has("turn.tokens") || items.has("turn.cost");
}

/**
 * The line under the reply that ends a turn: its `turn.*` facts in the TUI's order
 * (ui/transcript/messages/assistant-message.tsx `formatTurnUsage`), then "this turn",
 * plus the exact counts as its title. Undefined when no selected fact has a value.
 */
export function formatTurnUsage(
	summary: TurnUsageSummary,
	items: ReadonlySet<UsageItem>,
): { text: string; title: string } | undefined {
	const tokens = summary.input + summary.output;
	const cost =
		items.has("turn.cost") && summary.cost > 0
			? summary.cost < 0.005
				? "<$0.01"
				: `$${summary.cost.toFixed(2)}`
			: undefined;
	const seconds =
		items.has("turn.time") && summary.elapsedMs !== undefined
			? formatDurationMs(summary.elapsedMs)
			: undefined;
	const counted = items.has("turn.tokens");
	const text = [seconds, counted ? `${formatTokens(tokens)} tok` : undefined, cost].filter(
		(part) => part !== undefined,
	);
	if (text.length === 0) return undefined;
	const exact = counted
		? `${tokens.toLocaleString("en-US")} tokens (${summary.input.toLocaleString("en-US")} in · ${summary.output.toLocaleString("en-US")} out)`
		: undefined;
	const title = [seconds, exact, cost].filter((part) => part !== undefined).join(" · ");
	return { text: `${text.join(" · ")} this turn`, title: `This turn: ${title}` };
}

/**
 * The usage row under an assistant item: the `request.*` facts of `items` (display.usage.items)
 * the web draws, in the TUI's order (ui/overlays/panels/usage-row.tsx): `request.stamp` (when the
 * request completed), `request.delta` (prompt to this request, `turnMs`), then the row's duration,
 * tokens, cache, ttft, cost and throughput. Undefined when the item reported no usage or none of
 * them shows; `turn.*` facts draw {@link formatTurnUsage} on the turn-ending reply instead.
 * `nowMs` only picks whether the stamp names the year.
 */
export function usageRowText(
	item: Pick<
		Extract<ChatItem, { kind: "assistant" }>,
		"usage" | "ttft" | "duration" | "completedAt"
	>,
	items: ReadonlySet<UsageItem>,
	turnMs: number | undefined,
	nowMs: number,
): string | undefined {
	const row = buildUsageRow(item.usage, item.ttft, item.duration);
	if (!row) return undefined;
	const parts = [
		items.has("request.stamp") && item.completedAt !== undefined
			? formatTurnStamp(item.completedAt, nowMs)
			: "",
		items.has("request.delta") && turnMs !== undefined ? `Δ ${formatDurationMs(turnMs)}` : "",
		formatUsageRow(row, items),
	].filter((part) => part !== "");
	return parts.length > 0 ? parts.join(" · ") : undefined;
}

/**
 * Reprocessed prompt tokens when `current` lost a warm cache that `prev` was
 * reading, else undefined. Same rules as the SDK's detectCacheInvalidation:
 * the previous turn must have read a meaningful prefix, this turn read back
 * less than half of it (a shared system/tool block can stay warm after an idle
 * gap while the history expires) but re-created the prompt past the break
 * (explicit caches report cacheWrite > 0; implicit best-effort caches do not,
 * so they never flag).
 */
export function detectCacheInvalidation(
	prev: UsageLike | undefined,
	current: UsageLike,
): number | undefined {
	if (!prev || prev.cacheRead < MIN_CACHE_FOOTPRINT) return undefined;
	if (current.cacheRead * 2 >= prev.cacheRead) return undefined;
	if (current.cacheWrite <= 0) return undefined;
	const reprocessed = current.cacheWrite + current.input;
	return reprocessed < MIN_CACHE_FOOTPRINT ? undefined : reprocessed;
}

/** Prompt-to-completion time: the latest preceding user prompt's timestamp to the assistant's completion. */
export function turnElapsedMs(
	turnStartedAt: number | undefined,
	completedAt: number | undefined,
): number | undefined {
	if (turnStartedAt === undefined || completedAt === undefined) return undefined;
	const elapsed = completedAt - turnStartedAt;
	return elapsed > 0 ? Math.round(elapsed) : undefined;
}

/**
 * One pass over the transcript producing metadata per assistant item id.
 * Only the requested derivations run, so callers with both toggles off pay
 * nothing. A user item anchors the turn; the cache baseline is the latest
 * assistant turn that carried any prompt tokens (cache read/write/input).
 * As the SDK's `cacheMissExplainedAt` (session/session-context.ts), a cold
 * cache that has a reason gets no marker: the first answer after an applied
 * compaction, and an answer from another model than the one before it. The
 * transcript holds no model_change or plan-mode entries, so those resets the
 * SDK also counts stay unseen here.
 *
 * `turnUsage` sums each turn the way the SDK's TurnUsageTally does (billed
 * input/output, orchestration included, and cost) and attaches the totals to
 * the reply that ends it: any stop but `toolUse`. A request still calling
 * tools adds to the sums and shows nothing; a new user prompt starts over.
 */
export function buildTurnMeta(
	items: readonly ChatItem[],
	want: { turnTime: boolean; cacheMiss: boolean; turnUsage: boolean },
): Map<number, TurnMeta> {
	const meta = new Map<number, TurnMeta>();
	if (!want.turnTime && !want.cacheMiss && !want.turnUsage) return meta;
	let turnStartedAt: number | undefined;
	let sumInput = 0;
	let sumOutput = 0;
	let sumCost = 0;
	let lastUsage: UsageLike | undefined;
	let pendingReset = false;
	let lastModel: string | undefined;
	for (const item of items) {
		if (item.kind === "user") {
			turnStartedAt = item.timestamp;
			sumInput = 0;
			sumOutput = 0;
			sumCost = 0;
			continue;
		}
		if (item.kind === "compaction") {
			if (!item.skipped && !item.aborted && item.errorMessage === undefined) pendingReset = true;
			continue;
		}
		if (item.kind !== "assistant") continue;
		const modelChanged =
			lastModel !== undefined && item.model !== undefined && item.model !== lastModel;
		if (item.model !== undefined) lastModel = item.model;
		const explained = pendingReset || modelChanged;
		pendingReset = false;
		const entry: TurnMeta = {};
		const elapsed =
			want.turnTime || want.turnUsage ? turnElapsedMs(turnStartedAt, item.completedAt) : undefined;
		if (want.turnTime && elapsed !== undefined) entry.turnMs = elapsed;
		if (want.turnUsage && item.usage) {
			sumInput += billedInput(item.usage);
			sumOutput += billedOutput(item.usage);
			const cost = item.usage.cost?.total;
			if (typeof cost === "number" && Number.isFinite(cost)) sumCost += cost;
		}
		if (item.usage) {
			if (want.cacheMiss && !explained) {
				const miss = detectCacheInvalidation(lastUsage, item.usage);
				if (miss !== undefined) entry.cacheMissTokens = miss;
			}
			if (item.usage.cacheRead + item.usage.cacheWrite + item.usage.input > 0)
				lastUsage = item.usage;
		}
		if (want.turnUsage && item.stopReason !== "toolUse") {
			if (sumInput + sumOutput > 0 || sumCost > 0)
				entry.turnSummary = {
					elapsedMs: elapsed,
					input: sumInput,
					output: sumOutput,
					cost: sumCost,
				};
			sumInput = 0;
			sumOutput = 0;
			sumCost = 0;
		}
		if (
			entry.turnMs !== undefined ||
			entry.cacheMissTokens !== undefined ||
			entry.turnSummary !== undefined
		)
			meta.set(item.id, entry);
	}
	return meta;
}

/** `provider/model` of an assistant message (the item's `model`); undefined when either part is missing. */
export function answeringModel(msg: { provider?: unknown; model?: unknown }): string | undefined {
	return typeof msg.provider === "string" && typeof msg.model === "string"
		? `${msg.provider}/${msg.model}`
		: undefined;
}

/**
 * Turn-anchor stamp for a user message: its timestamp when a user prompt
 * starts a turn (not agent-attributed follow-ups, the TUI's rule).
 */
export function promptTimestamp(msg: {
	timestamp?: unknown;
	attribution?: string;
}): number | undefined {
	if (msg.attribution === "agent") return undefined;
	return typeof msg.timestamp === "number" ? msg.timestamp : undefined;
}
