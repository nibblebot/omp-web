import type { UsageLimit, UsageReport } from "@oh-my-pi/pi-ai";
import type { UsageItem } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/usage-row";
import type { WebSessionStats } from "#lib/wire/protocol";
import { formatTokens } from "./context";

/**
 * Per-turn token usage for one assistant message. Structurally compatible
 * with pi-catalog's `Usage` (input/output/cacheRead/cacheWrite/…); kept local
 * so this module stays pure and the client never depends on SDK types.
 */
export interface UsageLike {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens?: number;
	/** Provider-side orchestration tokens (Codex), billed but outside the conversation buckets. */
	orchestration?: { input?: number; output?: number; cacheRead?: number };
	/** Billed dollars of the request; `total` is what the usage lines count. */
	cost?: { total?: number };
}

/** Normalized per-turn usage row rendered under a settled assistant message. */
export interface UsageRow {
	tokensIn: number;
	tokensOut: number;
	cacheRead: number;
	cacheWrite: number;
	/** Time to first token in ms (AssistantMessage.ttft). */
	ttftMs?: number;
	/** Whole-request duration in ms (AssistantMessage.duration), when positive. */
	durationMs?: number;
	/** Output tokens per second (output / duration). */
	tokensPerSec?: number;
	/** Billed dollars of the request (usage.cost.total), when above zero. */
	cost?: number;
}

/**
 * Build the row for one assistant message. Returns null when no usage was
 * reported (e.g. custom agent messages without telemetry) so callers can
 * skip the footer entirely.
 */
export function buildUsageRow(
	usage: UsageLike | undefined,
	ttft?: number,
	duration?: number,
): UsageRow | null {
	if (!usage) return null;
	const row: UsageRow = {
		tokensIn: usage.input,
		tokensOut: usage.output,
		cacheRead: usage.cacheRead,
		cacheWrite: usage.cacheWrite,
	};
	if (typeof ttft === "number" && Number.isFinite(ttft) && ttft > 0) row.ttftMs = ttft;
	if (typeof duration === "number" && Number.isFinite(duration) && duration > 0) {
		row.durationMs = duration;
		const tps = usage.output / (duration / 1000);
		if (Number.isFinite(tps)) row.tokensPerSec = Math.round(tps);
	}
	const cost = usage.cost?.total;
	if (typeof cost === "number" && Number.isFinite(cost) && cost > 0) row.cost = cost;
	return row;
}

/** Billed prompt tokens: input, cache writes and provider orchestration input (cache reads stay apart). */
export function billedInput(usage: UsageLike): number {
	return usage.input + usage.cacheWrite + (usage.orchestration?.input ?? 0);
}

/** Billed output tokens, orchestration output included. */
export function billedOutput(usage: UsageLike): number {
	return usage.output + (usage.orchestration?.output ?? 0);
}

/** Seconds with one decimal, e.g. "3.2s". */
export function formatDurationMs(ms: number): string {
	return `${(ms / 1000).toFixed(1)}s`;
}

/** Compact throughput, e.g. "425 tok/s". */
export function formatTokensPerSec(tps: number): string {
	return `${formatTokens(tps)} tok/s`;
}

/**
 * Billed cost of one request with the TUI's precision: four decimals under a
 * cent, three under a dollar, else two ("$0.0042", "$0.041", "$1.25").
 */
export function formatRequestCost(cost: number): string {
	if (cost < 0.01) return `$${cost.toFixed(4)}`;
	if (cost < 1) return `$${cost.toFixed(3)}`;
	return `$${cost.toFixed(2)}`;
}

/**
 * Compact one-line rendering of the row's `request.*` facts that `items` selects
 * (display.usage.items), in the TUI's order: "took 4.2s · ↑1.2k ↓340 · cache 5.1k/0 ·
 * ttft 0.8s · $0.041 · 425 tok/s" with duration, input, output, cache, ttft, cost and
 * rate selected. Segments with zero/absent values are dropped; empty when nothing shows.
 */
export function formatUsageRow(row: UsageRow, items: ReadonlySet<UsageItem>): string {
	const parts: string[] = [];
	if (items.has("request.duration") && row.durationMs !== undefined)
		parts.push(`took ${formatDurationMs(row.durationMs)}`);
	const tokens = [
		items.has("request.input") ? `↑${formatTokens(row.tokensIn)}` : "",
		items.has("request.output") ? `↓${formatTokens(row.tokensOut)}` : "",
	]
		.filter((part) => part !== "")
		.join(" ");
	if (tokens !== "") parts.push(tokens);
	if (items.has("request.cache") && (row.cacheRead > 0 || row.cacheWrite > 0))
		parts.push(`cache ${formatTokens(row.cacheRead)}/${formatTokens(row.cacheWrite)}`);
	if (items.has("request.ttft") && row.ttftMs !== undefined)
		parts.push(`ttft ${formatDurationMs(row.ttftMs)}`);
	if (items.has("request.cost") && row.cost !== undefined) parts.push(formatRequestCost(row.cost));
	if (items.has("request.rate") && row.tokensPerSec !== undefined)
		parts.push(formatTokensPerSec(row.tokensPerSec));
	return parts.join(" · ");
}

/** Locale-grouped integer for usage amounts ("1,250"); a dash when absent. */
export function formatAmount(n: number | undefined): string {
	if (n === undefined || !Number.isFinite(n)) return "-";
	return n.toLocaleString("en-US");
}

// Dollars with two decimals and grouping ("$1,234.50"), sub-cent amounts rounded to the cent. Built on
// first use, once, like the turn-stamp formatters below.
let usdFormat: Intl.NumberFormat | undefined;

/**
 * Unit-aware UsageAmount rendering: tokens use the compact k/M formatter,
 * percents append "%", usd reads as dollars ("$12.35 / $100.00"), everything
 * else is locale-grouped ("1,250 / 5,000"). Missing values render as a dash
 * so limits without amounts stay readable.
 */
export function formatUnitAmount(amount: { used?: number; limit?: number; unit: string }): string {
	const v = (n: number | undefined) =>
		n === undefined || !Number.isFinite(n)
			? "-"
			: amount.unit === "tokens"
				? formatTokens(n)
				: amount.unit === "usd"
					? (usdFormat ??= new Intl.NumberFormat("en-US", {
							style: "currency",
							currency: "USD",
						})).format(n)
					: formatAmount(n);
	const used = v(amount.used);
	const suffix = amount.unit === "percent" && amount.used !== undefined ? "%" : "";
	return amount.limit !== undefined ? `${used} / ${v(amount.limit)}${suffix}` : `${used}${suffix}`;
}

/** Server-reported AI credits over a session or a fork baseline (pi-catalog `Usage.aiu`, SDK `AiuTotals`). */
export interface AiuLike {
	/** Charge in nano-AI credits (1e9 nano-AIU = 1 AI credit = $0.01). */
	nano: number;
	/** Calls whose billing frame never arrived: the credits are a lower bound. */
	unknownCalls: number;
}

/**
 * AI credits at `digits` decimals, a trailing `+` when some calls reported no billing frame, as the
 * SDK's `formatAiuCredits` prints the status line and `/session` ("1.2345+"). Its local copy keeps
 * the runtime SDK out of the page bundle.
 */
export function formatAiuCredits(aiu: AiuLike, digits = 4): string {
	return `${(aiu.nano / 1e9).toFixed(digits)}${aiu.unknownCalls > 0 ? "+" : ""}`;
}

/** Earlier spend a forked session inherited (pi-coding-agent `SessionSpend`). */
export interface ForkSpendLike {
	/** Dollars this session's own calls spent before the fork. */
	own: number;
	/** Dollars its subagent tree spent before the fork. */
	subagents: number;
	/** AI credits the same calls reported. */
	aiu?: AiuLike;
}

/**
 * A fork's earlier spend, brackets as the status line shows it: "$1.7500 · 0.5000+ cr", or the
 * credits alone when the session inherited no dollars. Empty when there is nothing to bill.
 */
export function formatForkBaseline(spend: ForkSpendLike): string {
	const held = spend.own + spend.subagents;
	return [held ? `$${held.toFixed(4)}` : "", spend.aiu ? `${formatAiuCredits(spend.aiu)} cr` : ""]
		.filter((part) => part !== "")
		.join(" · ");
}

/** A billed credit amount (Kiro's `Usage.credits`), grouped with up to 4 decimals, as the SDK's `/session` prints it. */
export function formatCreditAmount(value: number): string {
	return value.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

/**
 * Percent of a limit used, clamped to 0..100, for drawing its bar; undefined
 * when the report gives no usable ratio (an uncapped budget), which draws no
 * bar rather than an empty one.
 */
export function resolveUsedPercent(limit: UsageLimit): number | undefined {
	const frac = resolveUsedFraction(limit);
	return frac === undefined || !Number.isFinite(frac)
		? undefined
		: Math.max(0, Math.min(100, frac * 100));
}

/**
 * Fraction of a limit used (0..1), or undefined when the report gives no
 * usable ratio. Local copy of pi-ai's resolveUsedFraction, since a runtime value
 * import from @oh-my-pi/pi-ai pulls the package's non-JS assets into the
 * vite dep graph and breaks the optimizer (documented plan constraint:
 * type-only imports only).
 */
export function resolveUsedFraction(limit: UsageLimit): number | undefined {
	const a = limit.amount;
	if (typeof a.usedFraction === "number" && Number.isFinite(a.usedFraction)) return a.usedFraction;
	if (typeof a.used === "number" && typeof a.limit === "number" && a.limit > 0)
		return a.used / a.limit;
	if (typeof a.remainingFraction === "number" && Number.isFinite(a.remainingFraction))
		return 1 - a.remainingFraction;
	if (typeof a.remaining === "number" && typeof a.limit === "number" && a.limit > 0)
		return 1 - a.remaining / a.limit;
	return undefined;
}

/**
 * Fraction of a limit's window already elapsed (0..1) at `nowMs`, to set
 * against its used fraction. Undefined without both `durationMs` and
 * `resetsAt`, or when `resetLabel` marks `resetsAt` as a regen/tick step
 * rather than the window end.
 */
export function resolveElapsedFraction(limit: UsageLimit, nowMs: number): number | undefined {
	const w = limit.window;
	if (!w || (w.resetLabel !== undefined && w.resetLabel !== "resets")) return undefined;
	const { durationMs, resetsAt } = w;
	if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0)
		return undefined;
	if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt)) return undefined;
	return Math.max(0, Math.min(1, 1 - (resetsAt - nowMs) / durationMs));
}

/** pi-ai's window id for rows synthesized from retry-after refusals (`blockUsageReports`). */
export const RETRY_AFTER_WINDOW_ID = "retry-after";

/**
 * True for a limit synthesized from a retry-after refusal rather than a provider usage probe: its
 * `usedFraction` (1 blocked, 0 not) is a stand-in, so it draws no quota bar or percent.
 */
export function isRetryAfterLimit(limit: UsageLimit): boolean {
	return limit.window?.id === RETRY_AFTER_WINDOW_ID;
}

/**
 * State of a retry-after row for its amount line: an account with a stated reset reads "blocked
 * until reset", an unblocked sibling of the same report reads "available".
 */
export function retryAfterState(limit: UsageLimit): "blocked" | "available" {
	return limit.window?.resetsAt === undefined ? "available" : "blocked";
}

/** One model's share of a pooled allowance: "gemini-3-pro: 62%" (the TUI's `formatModelShare`). */
export function formatModelShare(share: { modelId: string; usedPercentage: number }): string {
	return `${share.modelId}: ${share.usedPercentage}%`;
}

/** Brand whose logo marks a provider account in the sidebar usage panel. */
export type UsageBrand = "anthropic" | "openai" | "opencode";

/**
 * Logo brand for a usage provider id or a provider's borrowed logo id (SDK
 * `providerLogo`): `anthropic`, the `openai*` family (`openai-codex`), and the
 * `opencode*` family (`opencode-go`). Undefined for any other id, which renders
 * a lettered fallback.
 */
export function logoBrand(provider: string | undefined): UsageBrand | undefined {
	if (provider === undefined) return undefined;
	if (provider === "anthropic" || provider.startsWith("anthropic-")) return "anthropic";
	if (provider === "openai" || provider.startsWith("openai-")) return "openai";
	if (provider === "opencode" || provider.startsWith("opencode-")) return "opencode";
	return undefined;
}

/** Brand whose logo marks a usage provider id; regional logins map through {@link logoBrand}. */
export function usageBrand(provider: string): UsageBrand | undefined {
	return logoBrand(provider);
}

const TURN_STAMP_FIELDS: Intl.DateTimeFormatOptions = {
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
};
// Built on first use, once: constructing a formatter per call costs far more than formatting with one.
let turnStampSameYear: Intl.DateTimeFormat | undefined;
let turnStampOtherYear: Intl.DateTimeFormat | undefined;

/**
 * Wall-clock stamp for a turn on the usage row: local "Oct 20, 14:32", with
 * the year when it differs from `nowMs`'s.
 */
export function formatTurnStamp(ms: number, nowMs: number): string {
	const at = new Date(ms);
	if (at.getFullYear() === new Date(nowMs).getFullYear()) {
		turnStampSameYear ??= new Intl.DateTimeFormat(undefined, TURN_STAMP_FIELDS);
		return turnStampSameYear.format(at);
	}
	turnStampOtherYear ??= new Intl.DateTimeFormat(undefined, {
		year: "numeric",
		...TURN_STAMP_FIELDS,
	});
	return turnStampOtherYear.format(at);
}

const MINUTE_MS = 60_000;

/** `usage.refreshInterval` values and the web auto-refresh period each means; `off` disables it. */
const USAGE_REFRESH_INTERVAL_MS = {
	"30s": 30_000,
	"1m": 60_000,
	"5m": 300_000,
	off: null,
} as const;

/**
 * Web usage auto-refresh period for a `usage.refreshInterval` value, or null when polling is off.
 * The SDK defaults to 5 minutes, so an absent (settings not loaded yet) or unknown value keeps
 * that period rather than stopping the timer.
 */
export function usageRefreshIntervalMs(value: unknown): number | null {
	return value === "30s" || value === "1m" || value === "5m" || value === "off"
		? USAGE_REFRESH_INTERVAL_MS[value]
		: USAGE_REFRESH_INTERVAL_MS["5m"];
}

/**
 * Time left until a window resets, floored, two units at most: "3d 4h",
 * "1h 35m", "12m", "<1m"; "now" once the reset time has passed (the report is
 * older than the window).
 */
export function formatTimeRemaining(resetsAt: number, nowMs: number): string {
	const left = resetsAt - nowMs;
	if (left <= 0) return "now";
	const minutes = Math.floor(left / MINUTE_MS);
	if (minutes < 1) return "<1m";
	const d = Math.floor(minutes / 1440);
	const h = Math.floor((minutes % 1440) / 60);
	const m = minutes % 60;
	if (d > 0) return `${d}d ${h}h`;
	if (h > 0) return `${h}h ${m}m`;
	return `${m}m`;
}

/**
 * Subscription plan a usage report names in `metadata.subscriptionPlan` ("Max 20x", "Pro"), or
 * undefined. A copy of pi-ai's `usageSubscriptionPlan`: its module builds the SDK's usage schemas on
 * load, which the page has no use for.
 */
export function usageSubscriptionPlan(report: Pick<UsageReport, "metadata">): string | undefined {
	const plan = report.metadata?.subscriptionPlan;
	return typeof plan === "string" && plan.trim() ? plan.trim() : undefined;
}

/**
 * One account's name, the sidebar's hover text and the usage dialog's section heading: the provider
 * id, then the account and its subscription plan in parentheses, as the TUI's /usage labels it
 * ("anthropic · joshua@example.com (Max 20x)"). The account is its email, else its account id, else
 * the stored credential the report was fetched with ("credential #3"), which is all an API-key
 * account reports and what tells two keys of one provider apart.
 */
export function usageAccountTitle(report: UsageReport): string {
	const meta = report.metadata ?? {};
	const credentialId = meta.credentialId;
	const who =
		[meta.email, meta.accountId].find((v): v is string => typeof v === "string" && v !== "") ??
		(typeof credentialId === "number" && Number.isInteger(credentialId)
			? `credential #${credentialId}`
			: undefined);
	const plan = usageSubscriptionPlan(report);
	const account = who && plan ? `${who} (${plan})` : (who ?? plan);
	return account ? `${report.provider} · ${account}` : report.provider;
}

/** Hover text for one limit bar: its label, percent used, and local reset time. */
export function usageLimitTitle(limit: UsageLimit): string {
	const parts = [limit.label];
	if (isRetryAfterLimit(limit)) {
		// The row's 0/1 fraction is a blocked/not stand-in, not a quota share: name the state instead.
		const resetsAt = limit.window?.resetsAt;
		if (resetsAt === undefined) parts.push("available");
		else {
			parts.push("blocked by a retry-after refusal");
			parts.push(`resets ${new Date(resetsAt).toLocaleString()}`);
		}
		return parts.join(" · ");
	}
	const frac = resolveUsedFraction(limit);
	if (frac !== undefined) parts.push(`${Math.round(frac * 100)}% used`);
	const resetsAt = limit.window?.resetsAt;
	if (resetsAt !== undefined)
		parts.push(`${limit.window?.resetLabel ?? "resets"} ${new Date(resetsAt).toLocaleString()}`);
	return parts.join(" · ");
}

/**
 * Session stats dialog's Overview key figures, in display order: totals, estimated cost,
 * server-reported AI credits, the spend a fork inherited, context, and message counts.
 */
export function sessionStatsFigures(stats: WebSessionStats): Array<[string, string]> {
	const figures: Array<[string, string]> = [
		["total tokens", formatTokens(stats.tokens.total)],
		["cost", `$${stats.cost.toFixed(4)}`],
	];
	if (stats.aiu) figures.push(["AI credits (reported)", formatAiuCredits(stats.aiu)]);
	if (stats.forkBaseline) figures.push(["earlier spend", formatForkBaseline(stats.forkBaseline)]);
	figures.push(
		["context", stats.contextUsage ? `${stats.contextUsage.percent.toFixed(1)}%` : "n/a"],
		["messages", String(stats.totalMessages)],
		["tool calls", String(stats.toolCalls)],
	);
	return figures;
}

/**
 * Session stats dialog's detail rows: message and token totals, then the meters a dollar or token
 * total cannot show: calls whose token counts or billing frame never arrived, and Kiro's billed
 * credits (cost, committed cost and ACU).
 */
export function sessionStatsDetails(stats: WebSessionStats): Array<[string, string]> {
	const rows: Array<[string, string]> = [
		["user / assistant", `${stats.userMessages} / ${stats.assistantMessages}`],
		["input tokens", formatTokens(stats.tokens.input)],
		["output tokens", formatTokens(stats.tokens.output)],
		["reasoning tokens", formatTokens(stats.tokens.reasoning)],
		[
			"cache read / write",
			`${formatTokens(stats.tokens.cacheRead)} / ${formatTokens(stats.tokens.cacheWrite)}`,
		],
		["premium requests", String(stats.premiumRequests)],
	];
	if (stats.tokensMissingCalls) {
		rows.push(["calls without token counts", stats.tokensMissingCalls.toLocaleString("en-US")]);
	}
	if (stats.aiu && stats.aiu.unknownCalls > 0) {
		rows.push(["calls without billing frame", stats.aiu.unknownCalls.toLocaleString("en-US")]);
	}
	if (stats.credits) {
		rows.push(
			["credits", formatCreditAmount(stats.credits.cost)],
			["committed credits", formatCreditAmount(stats.credits.committedCost)],
			["committed ACU", formatCreditAmount(stats.credits.acuCost)],
		);
	}
	if (stats.contextUsage) {
		rows.push([
			"context used",
			`${formatTokens(stats.contextUsage.tokens)} / ${formatTokens(stats.contextUsage.contextWindow)}`,
		]);
	}
	return rows;
}
