import type { UsageItem } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/usage-row";
import type { ChatItem } from "../state";
import {
	buildUsageRow,
	formatDurationMs,
	formatTurnStamp,
	formatUsageRow,
	type UsageLike,
} from "../usage/usage";

/** Minimum prefix the previous turn must have READ from cache before a collapse counts as an invalidation (pi-tui cache-invalidation-marker.ts). */
const MIN_CACHE_FOOTPRINT = 2048;

/** Per-assistant display metadata derived from neighbouring transcript items. */
export interface TurnMeta {
	/** Prompt-to-completion wall time in ms (the usage row's `request.delta`), when both ends are stamped. */
	turnMs?: number;
	/** Prompt tokens re-processed after the cache went cold (display.cacheMissMarker). */
	cacheMissTokens?: number;
}

/**
 * The usage row under an assistant item: the `request.*` facts of `items` (display.usage.items)
 * the web draws, in the TUI's order (ui/overlays/panels/usage-row.tsx): `request.stamp` (when the
 * request completed), `request.delta` (prompt to this request, `turnMs`), then tokens, cache, ttft
 * and throughput. Undefined when the item reported no usage or none of them shows. `nowMs` only
 * picks whether the stamp names the year.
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
 */
export function buildTurnMeta(
	items: readonly ChatItem[],
	want: { turnTime: boolean; cacheMiss: boolean },
): Map<number, TurnMeta> {
	const meta = new Map<number, TurnMeta>();
	if (!want.turnTime && !want.cacheMiss) return meta;
	let turnStartedAt: number | undefined;
	let lastUsage: UsageLike | undefined;
	let pendingReset = false;
	let lastModel: string | undefined;
	for (const item of items) {
		if (item.kind === "user") {
			turnStartedAt = item.timestamp;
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
		if (want.turnTime) {
			const ms = turnElapsedMs(turnStartedAt, item.completedAt);
			if (ms !== undefined) entry.turnMs = ms;
		}
		if (item.usage) {
			if (want.cacheMiss && !explained) {
				const miss = detectCacheInvalidation(lastUsage, item.usage);
				if (miss !== undefined) entry.cacheMissTokens = miss;
			}
			if (item.usage.cacheRead + item.usage.cacheWrite + item.usage.input > 0)
				lastUsage = item.usage;
		}
		if (entry.turnMs !== undefined || entry.cacheMissTokens !== undefined) meta.set(item.id, entry);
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
