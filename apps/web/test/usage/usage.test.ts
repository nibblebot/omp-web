import { describe, expect, test } from "bun:test";
import type { UsageLimit, UsageReport, UsageWindow } from "@oh-my-pi/pi-ai";
import type { UsageItem } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/usage-row";
import { formatAiuCredits as sdkFormatAiuCredits } from "@oh-my-pi/pi-coding-agent/session/aiu-billing";
import { usageSubscriptionPlan as sdkUsageSubscriptionPlan } from "@oh-my-pi/pi-ai/usage";
import { claudeProfilePlan } from "@oh-my-pi/pi-ai/usage/claude";
import type { WebSessionStats } from "#lib/wire/protocol";
import {
	billedInput,
	billedOutput,
	buildUsageRow,
	formatAiuCredits,
	formatAmount,
	formatCreditAmount,
	formatDurationMs,
	formatForkBaseline,
	formatModelShare,
	formatRequestCost,
	formatTurnStamp,
	formatTokensPerSec,
	formatUnitAmount,
	formatUsageRow,
	formatTimeRemaining,
	isRetryAfterLimit,
	logoBrand,
	resolveElapsedFraction,
	resolveUsedPercent,
	retryAfterState,
	sessionStatsDetails,
	sessionStatsFigures,
	usageAccountTitle,
	usageBrand,
	usageLimitTitle,
	usageRefreshIntervalMs,
	usageSubscriptionPlan,
	type UsageLike,
} from "../../usage/usage";

describe("buildUsageRow", () => {
	test("null when no usage reported", () => {
		expect(buildUsageRow(undefined)).toBeNull();
	});

	test("core buckets copied through", () => {
		const row = buildUsageRow({ input: 1200, output: 340, cacheRead: 5120, cacheWrite: 0 });
		expect(row).toEqual({
			tokensIn: 1200,
			tokensOut: 340,
			cacheRead: 5120,
			cacheWrite: 0,
		});
	});

	test("ttft included when positive", () => {
		expect(buildUsageRow(usage(), 812, 4200)?.ttftMs).toBe(812);
		expect(buildUsageRow(usage(), 0, 4200)?.ttftMs).toBeUndefined();
		expect(buildUsageRow(usage(), Number.NaN, 4200)?.ttftMs).toBeUndefined();
	});

	test("tokens per second from duration, rounded", () => {
		// 1000 output tokens over 2s → 500 tok/s.
		expect(buildUsageRow({ ...usage(), output: 1000 }, undefined, 2000)?.tokensPerSec).toBe(500);
		// 340 tokens over 4.2s → 80.95… → 81.
		expect(buildUsageRow(usage(), undefined, 4200)?.tokensPerSec).toBe(81);
		// Zero/absent duration → no throughput.
		expect(buildUsageRow(usage(), undefined, 0)?.tokensPerSec).toBeUndefined();
		expect(buildUsageRow(usage())?.tokensPerSec).toBeUndefined();
	});

	test("duration and billed cost copied through, zero or absent left out", () => {
		expect(buildUsageRow(usage(), undefined, 4200)?.durationMs).toBe(4200);
		expect(buildUsageRow(usage(), undefined, 0)?.durationMs).toBeUndefined();
		expect(buildUsageRow({ ...usage(), cost: { total: 0.041 } })?.cost).toBe(0.041);
		// A zero cost is not a fact (the TUI hides it too), and an old transcript has none.
		expect(buildUsageRow({ ...usage(), cost: { total: 0 } })?.cost).toBeUndefined();
		expect(buildUsageRow(usage())?.cost).toBeUndefined();
	});
});

describe("billedInput and billedOutput", () => {
	test("cache writes and orchestration tokens count as prompt and output", () => {
		const usage = {
			input: 100,
			output: 50,
			cacheRead: 900,
			cacheWrite: 20,
			orchestration: { input: 5, output: 3, cacheRead: 7 },
		};
		expect(billedInput(usage)).toBe(125);
		expect(billedOutput(usage)).toBe(53);
	});

	test("orchestration absent leaves the conversation buckets", () => {
		const usage = { input: 10, output: 5, cacheRead: 7, cacheWrite: 2 };
		expect(billedInput(usage)).toBe(12);
		expect(billedOutput(usage)).toBe(5);
	});
});

describe("formatRequestCost", () => {
	test("more decimals the smaller the amount, as the TUI prints it", () => {
		expect(formatRequestCost(0.0042)).toBe("$0.0042");
		expect(formatRequestCost(0.009999)).toBe("$0.0100");
		expect(formatRequestCost(0.041)).toBe("$0.041");
		expect(formatRequestCost(0.5)).toBe("$0.500");
		expect(formatRequestCost(1.25)).toBe("$1.25");
		expect(formatRequestCost(1234.5)).toBe("$1234.50");
	});
});

describe("formatUsageRow", () => {
	const metrics = new Set<UsageItem>([
		"request.input",
		"request.output",
		"request.cache",
		"request.ttft",
		"request.rate",
	]);

	test("full row renders all segments", () => {
		const row = buildUsageRow(
			{ input: 1200, output: 340, cacheRead: 5120, cacheWrite: 80 },
			812,
			4200,
		)!;
		expect(formatUsageRow(row, metrics)).toBe("↑1.2k ↓340 · cache 5.1k/80 · ttft 0.8s · 81 tok/s");
	});

	test("cache segment dropped when both buckets are zero", () => {
		const row = buildUsageRow({ input: 10, output: 5, cacheRead: 0, cacheWrite: 0 })!;
		expect(formatUsageRow(row, metrics)).toBe("↑10 ↓5");
	});

	test("ttft and throughput segments optional", () => {
		const row = buildUsageRow({ input: 100, output: 50, cacheRead: 0, cacheWrite: 0 })!;
		expect(formatUsageRow(row, metrics)).toBe("↑100 ↓50");
	});

	test("each display.usage.items request fact gates its own segment", () => {
		const row = buildUsageRow(
			{ input: 1200, output: 340, cacheRead: 5120, cacheWrite: 80 },
			812,
			4200,
		)!;
		expect(formatUsageRow(row, new Set(["request.output", "request.rate"]))).toBe(
			"↓340 · 81 tok/s",
		);
		expect(formatUsageRow(row, new Set(["request.input", "request.cache"]))).toBe(
			"↑1.2k · cache 5.1k/80",
		);
		expect(formatUsageRow(row, new Set(["turn.tokens", "request.cost"]))).toBe("");
	});

	test("duration leads and cost follows ttft in the TUI's order", () => {
		const row = buildUsageRow(
			{ input: 1200, output: 340, cacheRead: 0, cacheWrite: 0, cost: { total: 0.041 } },
			undefined,
			4200,
		)!;
		expect(
			formatUsageRow(row, new Set(["request.duration", "request.input", "request.cost"])),
		).toBe("took 4.2s · ↑1.2k · $0.041");
		expect(formatUsageRow(row, new Set(["request.cost"]))).toBe("$0.041");
		expect(formatUsageRow(row, new Set(["request.duration"]))).toBe("took 4.2s");
		// No duration or cost on the row: neither segment draws.
		expect(
			formatUsageRow(buildUsageRow(usage())!, new Set(["request.duration", "request.cost"])),
		).toBe("");
	});
});

describe("formatDurationMs", () => {
	test("one decimal second", () => {
		expect(formatDurationMs(812)).toBe("0.8s");
		expect(formatDurationMs(3200)).toBe("3.2s");
		expect(formatDurationMs(0)).toBe("0.0s");
	});
});

describe("formatTokensPerSec", () => {
	test("compact token count + suffix", () => {
		expect(formatTokensPerSec(81)).toBe("81 tok/s");
		expect(formatTokensPerSec(1200)).toBe("1.2k tok/s");
	});
});

describe("formatAmount", () => {
	test("locale-grouped integers", () => {
		expect(formatAmount(1250)).toBe("1,250");
		expect(formatAmount(0)).toBe("0");
	});
	test("absent values render as a dash", () => {
		expect(formatAmount(undefined)).toBe("-");
		expect(formatAmount(Number.NaN)).toBe("-");
	});
});

describe("formatUnitAmount", () => {
	test("tokens use the compact formatter", () => {
		expect(formatUnitAmount({ used: 1250, limit: 5000, unit: "tokens" })).toBe("1.3k / 5.0k");
	});

	test("counts are locale-grouped", () => {
		expect(formatUnitAmount({ used: 1250, limit: 5000, unit: "requests" })).toBe("1,250 / 5,000");
	});

	test("percents append %", () => {
		expect(formatUnitAmount({ used: 42, unit: "percent" })).toBe("42%");
	});

	test("missing values render as a dash", () => {
		expect(formatUnitAmount({ unit: "tokens" })).toBe("-");
		expect(formatUnitAmount({ limit: 100, unit: "usd" })).toBe("- / $100.00");
	});

	test("usd reads as dollars with two decimals, capped and uncapped", () => {
		expect(formatUnitAmount({ used: 12.3456, limit: 100, unit: "usd" })).toBe("$12.35 / $100.00");
		expect(formatUnitAmount({ used: 10, unit: "usd" })).toBe("$10.00");
		expect(formatUnitAmount({ used: 1234.5, limit: 5000, unit: "usd" })).toBe(
			"$1,234.50 / $5,000.00",
		);
	});

	test("usd rounds sub-cent spend to the cent", () => {
		expect(formatUnitAmount({ used: 0.004, unit: "usd" })).toBe("$0.00");
		expect(formatUnitAmount({ used: 0.0051, limit: 0.5, unit: "usd" })).toBe("$0.01 / $0.50");
	});
});

describe("resolveUsedPercent", () => {
	const budget = (amount: UsageLimit["amount"]): UsageLimit => ({
		id: "litellm:key:budget",
		label: "Key budget",
		scope: { provider: "litellm", shared: true },
		amount,
	});

	test("an uncapped budget has no bar", () => {
		expect(resolveUsedPercent(budget({ used: 3.2, unit: "usd" }))).toBeUndefined();
	});

	test("a capped budget fills to its share, clamped to 0..100", () => {
		expect(resolveUsedPercent(budget({ used: 25, limit: 100, unit: "usd" }))).toBe(25);
		expect(resolveUsedPercent(budget({ used: 0, limit: 100, unit: "usd" }))).toBe(0);
		expect(resolveUsedPercent(budget({ used: 140, limit: 100, unit: "usd" }))).toBe(100);
		// A zero cap blocks every request; the adapter reports it as fully used.
		expect(resolveUsedPercent(budget({ used: 0, limit: 0, usedFraction: 1, unit: "usd" }))).toBe(
			100,
		);
	});
});

describe("formatTimeRemaining", () => {
	const now = Date.parse("2026-10-09T10:00:00Z");
	const MIN = 60_000;

	test("floors to the two largest units", () => {
		expect(formatTimeRemaining(now + 3 * 1440 * MIN + 4 * 60 * MIN + 59 * MIN, now)).toBe("3d 4h");
		expect(formatTimeRemaining(now + 95 * MIN + 59_000, now)).toBe("1h 35m");
		expect(formatTimeRemaining(now + 60 * MIN, now)).toBe("1h 0m");
		expect(formatTimeRemaining(now + 1440 * MIN, now)).toBe("1d 0h");
		expect(formatTimeRemaining(now + 59 * MIN + 59_000, now)).toBe("59m");
	});

	test("under a minute and past resets", () => {
		expect(formatTimeRemaining(now + 59_999, now)).toBe("<1m");
		expect(formatTimeRemaining(now, now)).toBe("now");
		expect(formatTimeRemaining(now - 5 * MIN, now)).toBe("now");
	});
});

describe("usageBrand", () => {
	test("maps provider families to logos, others to none", () => {
		expect(usageBrand("anthropic")).toBe("anthropic");
		expect(usageBrand("anthropic-long-lived")).toBe("anthropic");
		expect(usageBrand("openai-codex")).toBe("openai");
		expect(usageBrand("openai")).toBe("openai");
		expect(usageBrand("opencode-go")).toBe("opencode");
		expect(usageBrand("openrouter")).toBeUndefined();
		expect(usageBrand("github-copilot")).toBeUndefined();
	});
});

describe("logoBrand", () => {
	test("maps a borrowed providerLogo or regional family to a shipped mark", () => {
		expect(logoBrand("anthropic")).toBe("anthropic");
		expect(logoBrand("openai-codex")).toBe("openai");
		expect(logoBrand("opencode")).toBe("opencode");
		expect(logoBrand("kimi-code")).toBeUndefined();
		expect(logoBrand("google")).toBeUndefined();
		expect(logoBrand(undefined)).toBeUndefined();
	});
});

describe("usageSubscriptionPlan", () => {
	test("reads the plan exactly as the SDK helper does", () => {
		const metadatas: Array<Record<string, unknown> | undefined> = [
			{ subscriptionPlan: "Max 20x" },
			{ subscriptionPlan: "  Pro \n" },
			{ subscriptionPlan: "" },
			{ subscriptionPlan: "   " },
			{ subscriptionPlan: 20 },
			{ subscriptionPlan: null },
			{ planType: "plus" },
			{},
			undefined,
		];
		for (const metadata of metadatas) {
			expect(usageSubscriptionPlan({ metadata })).toBe(sdkUsageSubscriptionPlan({ metadata }));
		}
	});
});

describe("usageAccountTitle", () => {
	const report = (provider: string, metadata?: Record<string, unknown>): UsageReport => ({
		provider,
		fetchedAt: 0,
		limits: [],
		metadata,
	});

	test("a Claude plan follows the account in parentheses, as the TUI's /usage labels it", () => {
		const plan = claudeProfilePlan({
			organization: { rate_limit_tier: "default_claude_max_20x", organization_type: "claude_max" },
		});
		expect(
			usageAccountTitle(
				report("anthropic", {
					email: "joshua@example.com",
					accountId: "acc-1",
					subscriptionPlan: plan,
				}),
			),
		).toBe("anthropic · joshua@example.com (Max 20x)");
		expect(
			usageAccountTitle(report("anthropic", { accountId: "acc-1", subscriptionPlan: "Pro" })),
		).toBe("anthropic · acc-1 (Pro)");
		expect(usageAccountTitle(report("anthropic", { subscriptionPlan: "Team" }))).toBe(
			"anthropic · Team",
		);
	});

	test("no plan, or a blank one, leaves the account bare", () => {
		expect(usageAccountTitle(report("anthropic", { email: "joshua@example.com" }))).toBe(
			"anthropic · joshua@example.com",
		);
		expect(
			usageAccountTitle(
				report("anthropic", { email: "joshua@example.com", subscriptionPlan: " " }),
			),
		).toBe("anthropic · joshua@example.com");
		expect(usageAccountTitle(report("anthropic", { email: "", accountId: "acc-1" }))).toBe(
			"anthropic · acc-1",
		);
	});

	test("API-key accounts without an email or account id are told apart by their credential", () => {
		const first = usageAccountTitle(report("opencode-go", { credentialId: 3 }));
		const second = usageAccountTitle(report("opencode-go", { credentialId: 7 }));
		expect(first).toBe("opencode-go · credential #3");
		expect(second).toBe("opencode-go · credential #7");
		// An OAuth account that also carries its credential row keeps its identity.
		expect(
			usageAccountTitle(report("anthropic", { email: "joshua@example.com", credentialId: 3 })),
		).toBe("anthropic · joshua@example.com");
	});

	test("a report naming no account (an environment key) shows the provider alone", () => {
		expect(usageAccountTitle(report("opencode-go"))).toBe("opencode-go");
		expect(usageAccountTitle(report("opencode-go", { credentialId: "3" }))).toBe("opencode-go");
	});
});

function usage(): UsageLike {
	return { input: 1200, output: 340, cacheRead: 0, cacheWrite: 0 };
}

describe("resolveElapsedFraction", () => {
	const now = Date.parse("2026-10-09T10:00:00Z");
	const HOUR = 3_600_000;
	const limit = (window: Partial<UsageWindow>): UsageLimit => ({
		id: "5h",
		label: "5 Hour",
		scope: { provider: "anthropic" },
		window: { id: "5h", label: "5 Hour", ...window },
		amount: { unit: "percent", usedFraction: 0.5 },
	});

	test("elapsed share of the window, clamped to 0..1", () => {
		expect(
			resolveElapsedFraction(limit({ durationMs: 5 * HOUR, resetsAt: now + 4 * HOUR }), now),
		).toBeCloseTo(0.2);
		expect(
			resolveElapsedFraction(limit({ durationMs: 5 * HOUR, resetsAt: now + 5 * HOUR }), now),
		).toBe(0);
		// A stale report (reset already passed) and a reset further out than the window clamp.
		expect(resolveElapsedFraction(limit({ durationMs: 5 * HOUR, resetsAt: now - HOUR }), now)).toBe(
			1,
		);
		expect(
			resolveElapsedFraction(limit({ durationMs: 5 * HOUR, resetsAt: now + 6 * HOUR }), now),
		).toBe(0);
	});

	test("no marker without a full window, or when resetsAt is a regen tick", () => {
		expect(resolveElapsedFraction(limit({ resetsAt: now + HOUR }), now)).toBeUndefined();
		expect(resolveElapsedFraction(limit({ durationMs: 5 * HOUR }), now)).toBeUndefined();
		expect(
			resolveElapsedFraction(
				limit({ durationMs: 5 * HOUR, resetsAt: now + HOUR, resetLabel: "tick" }),
				now,
			),
		).toBeUndefined();
		expect(
			resolveElapsedFraction(
				limit({ durationMs: 5 * HOUR, resetsAt: now + HOUR, resetLabel: "resets" }),
				now,
			),
		).toBeCloseTo(0.8);
	});
});

describe("formatTurnStamp", () => {
	const fields = { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" } as const;
	const now = new Date(2026, 9, 28, 12, 0).getTime();

	test("the same year omits it", () => {
		const at = new Date(2026, 9, 20, 14, 32).getTime();
		expect(formatTurnStamp(at, now)).toBe(new Date(at).toLocaleString(undefined, fields));
	});

	test("another year adds it", () => {
		const at = new Date(2025, 11, 31, 23, 59).getTime();
		expect(formatTurnStamp(at, now)).toBe(
			new Date(at).toLocaleString(undefined, { year: "numeric", ...fields }),
		);
		expect(formatTurnStamp(at, now)).toContain("2025");
	});
});

describe("AI credits and fork spend", () => {
	test("formatAiuCredits matches the SDK's status-line formatter", () => {
		for (const aiu of [
			{ nano: 0, unknownCalls: 0 },
			{ nano: 1_234_567_890, unknownCalls: 0 },
			{ nano: 1_234_567_890, unknownCalls: 2 },
			{ nano: 999_999_999, unknownCalls: 1 },
		]) {
			expect(formatAiuCredits(aiu)).toBe(sdkFormatAiuCredits(aiu, 4));
		}
	});

	test("fork baseline brackets inherited dollars and credits", () => {
		expect(formatForkBaseline({ own: 1.5, subagents: 0.25 })).toBe("$1.7500");
		expect(
			formatForkBaseline({
				own: 0,
				subagents: 0,
				aiu: { nano: 500_000_000, unknownCalls: 1 },
			}),
		).toBe("0.5000+ cr");
		expect(
			formatForkBaseline({
				own: 1,
				subagents: 0,
				aiu: { nano: 2_000_000_000, unknownCalls: 0 },
			}),
		).toBe("$1.0000 · 2.0000 cr");
		expect(formatForkBaseline({ own: 0, subagents: 0 })).toBe("");
	});

	test("billed credit amounts group with up to four decimals", () => {
		expect(formatCreditAmount(1234.5)).toBe("1,234.5");
		expect(formatCreditAmount(12.345678)).toBe("12.3457");
	});
});

function statsWithAccounting(): WebSessionStats {
	return {
		sessionFile: "/tmp/session.jsonl",
		sessionId: "sess_accounting",
		userMessages: 2,
		assistantMessages: 3,
		toolCalls: 4,
		toolResults: 4,
		totalMessages: 5,
		tokens: { input: 1000, output: 200, reasoning: 50, cacheRead: 0, cacheWrite: 0, total: 1250 },
		premiumRequests: 1,
		cost: 0.1234,
		tokensMissingCalls: 2,
		aiu: { nano: 1_500_000_000, unknownCalls: 1 },
		credits: { cost: 3.5, committedCost: 2, acuCost: 1.5 },
		forkBaseline: { own: 0.5, subagents: 0.25, aiu: { nano: 1_000_000_000, unknownCalls: 0 } },
		contextUsage: { tokens: 1250, contextWindow: 10_000, percent: 12.5 },
	};
}

describe("session stats accounting", () => {
	test("figures add reported AI credits and the fork's earlier spend", () => {
		const figures = sessionStatsFigures(statsWithAccounting());
		expect(figures).toContainEqual(["AI credits (reported)", "1.5000+"]);
		expect(figures).toContainEqual(["earlier spend", "$0.7500 · 1.0000 cr"]);
		expect(figures).toContainEqual(["cost", "$0.1234"]);
	});

	test("details name unknown spend and Kiro's billed credits", () => {
		const details = sessionStatsDetails(statsWithAccounting());
		expect(details).toContainEqual(["calls without token counts", "2"]);
		expect(details).toContainEqual(["calls without billing frame", "1"]);
		expect(details).toContainEqual(["credits", "3.5"]);
		expect(details).toContainEqual(["committed credits", "2"]);
		expect(details).toContainEqual(["committed ACU", "1.5"]);
		expect(details).toContainEqual(["context used", "1.3k / 10k"]);
	});

	test("plain stats keep the old figures and rows", () => {
		const stats = { ...statsWithAccounting() };
		delete stats.aiu;
		delete stats.credits;
		delete stats.forkBaseline;
		delete stats.tokensMissingCalls;
		const figures = sessionStatsFigures(stats);
		expect(figures.map(([label]) => label)).toEqual([
			"total tokens",
			"cost",
			"context",
			"messages",
			"tool calls",
		]);
		const details = sessionStatsDetails(stats).map(([label]) => label);
		expect(details).not.toContain("calls without token counts");
		expect(details).not.toContain("calls without billing frame");
		expect(details).not.toContain("credits");
	});
});

describe("retry-after limit rows", () => {
	const limit = (resetsAt?: number): UsageLimit => ({
		id: "retry-after:claude-sonnet-4",
		label: "claude-sonnet-4",
		scope: { provider: "github-copilot", modelId: "claude-sonnet-4" },
		window: {
			id: "retry-after",
			label: "Retry-after",
			...(resetsAt === undefined ? {} : { resetsAt }),
		},
		amount: { usedFraction: resetsAt === undefined ? 0 : 1, unit: "unknown" },
		status: resetsAt === undefined ? "ok" : "exhausted",
	});

	test("detected by window id, with blocked and available states", () => {
		const blocked = limit(Date.parse("2026-10-09T12:00:00Z"));
		expect(isRetryAfterLimit(blocked)).toBe(true);
		expect(retryAfterState(blocked)).toBe("blocked");
		// The stand-in fraction is what the dialog must not draw as a quota bar.
		expect(resolveUsedPercent(blocked)).toBe(100);
		const available = limit();
		expect(isRetryAfterLimit(available)).toBe(true);
		expect(retryAfterState(available)).toBe("available");
		expect(
			isRetryAfterLimit({
				id: "5h",
				label: "5 Hour",
				scope: { provider: "anthropic" },
				window: { id: "5h", label: "5 Hour" },
				amount: { unit: "percent", usedFraction: 0.5 },
			}),
		).toBe(false);
	});

	test("title names the block and reset instead of a percent used", () => {
		const resetsAt = Date.parse("2026-10-09T12:00:00Z");
		expect(usageLimitTitle(limit(resetsAt))).toBe(
			`claude-sonnet-4 · blocked by a retry-after refusal · resets ${new Date(resetsAt).toLocaleString()}`,
		);
		expect(usageLimitTitle(limit())).toBe("claude-sonnet-4 · available");
	});
});

describe("model shares", () => {
	test("one model's share reads as the TUI labels it", () => {
		expect(formatModelShare({ modelId: "gemini-3-pro", usedPercentage: 62 })).toBe(
			"gemini-3-pro: 62%",
		);
	});
});

describe("usageRefreshIntervalMs", () => {
	test("maps the SDK's choices; unset or unknown keeps the 5 minute default", () => {
		expect(usageRefreshIntervalMs("30s")).toBe(30_000);
		expect(usageRefreshIntervalMs("1m")).toBe(60_000);
		expect(usageRefreshIntervalMs("5m")).toBe(300_000);
		expect(usageRefreshIntervalMs("off")).toBeNull();
		expect(usageRefreshIntervalMs(undefined)).toBe(300_000);
		expect(usageRefreshIntervalMs("weekly")).toBe(300_000);
	});
});
