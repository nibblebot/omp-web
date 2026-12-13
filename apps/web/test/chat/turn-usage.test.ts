import { describe, expect, test } from "bun:test";
import type { UsageItem } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/usage-row";
import type { ChatItem, CompactionItem } from "../../state";
import { formatTurnStamp, type UsageLike } from "../../usage/usage";
import {
	buildTurnMeta,
	detectCacheInvalidation,
	promptTimestamp,
	turnElapsedMs,
	usageRowText,
} from "../../chat/turn-usage";

function usage(over: Partial<UsageLike>): UsageLike {
	return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...over } as UsageLike;
}

function user(id: number, timestamp?: number): ChatItem {
	return {
		kind: "user",
		id,
		text: "",
		...(timestamp === undefined ? {} : { timestamp }),
	} as ChatItem;
}

function assistant(id: number, completedAt: number | undefined, u?: UsageLike): ChatItem {
	return {
		kind: "assistant",
		id,
		blocks: [],
		...(completedAt === undefined ? {} : { completedAt }),
		...(u === undefined ? {} : { usage: u }),
	} as ChatItem;
}

describe("detectCacheInvalidation", () => {
	test("flags a warm prefix that is re-created with no reads", () => {
		const prev = usage({ cacheRead: 5000 });
		const cur = usage({ cacheRead: 0, cacheWrite: 4000, input: 100 });
		expect(detectCacheInvalidation(prev, cur)).toBe(4100);
	});

	test("ignores a previous turn that read less than the minimum footprint", () => {
		expect(
			detectCacheInvalidation(usage({ cacheRead: 2047 }), usage({ cacheWrite: 9000 })),
		).toBeUndefined();
	});

	test("ignores implicit caches that report no cacheWrite", () => {
		expect(
			detectCacheInvalidation(usage({ cacheRead: 9000 }), usage({ input: 9000 })),
		).toBeUndefined();
	});

	test("ignores a current turn that read back at least half of the previous prefix", () => {
		expect(
			detectCacheInvalidation(
				usage({ cacheRead: 9000 }),
				usage({ cacheRead: 4500, cacheWrite: 9000 }),
			),
		).toBeUndefined();
	});

	test("flags an idle gap where only the shared system block stayed cached", () => {
		const prev = usage({ cacheRead: 200_000 });
		const cur = usage({ cacheRead: 15_000, cacheWrite: 190_000, input: 50 });
		expect(detectCacheInvalidation(prev, cur)).toBe(190_050);
	});

	test("flags a turn that read just under half of the previous prefix", () => {
		expect(
			detectCacheInvalidation(
				usage({ cacheRead: 9000 }),
				usage({ cacheRead: 4499, cacheWrite: 9000 }),
			),
		).toBe(9000);
	});

	test("no previous turn means no invalidation", () => {
		expect(detectCacheInvalidation(undefined, usage({ cacheWrite: 9000 }))).toBeUndefined();
	});
});

describe("turnElapsedMs", () => {
	test("returns the rounded elapsed time when both ends are stamped", () => {
		expect(turnElapsedMs(1000, 2499.6)).toBe(1500);
	});

	test("undefined when either end is missing or the span is not positive", () => {
		expect(turnElapsedMs(undefined, 2000)).toBeUndefined();
		expect(turnElapsedMs(1000, undefined)).toBeUndefined();
		expect(turnElapsedMs(2000, 2000)).toBeUndefined();
	});
});

describe("promptTimestamp", () => {
	test("agent-attributed follow-ups do not anchor a turn", () => {
		expect(promptTimestamp({ timestamp: 5, attribution: "agent" })).toBeUndefined();
	});

	test("user prompts anchor with their timestamp", () => {
		expect(promptTimestamp({ timestamp: 5 })).toBe(5);
		expect(promptTimestamp({ timestamp: "x" })).toBeUndefined();
	});
});

describe("buildTurnMeta", () => {
	test("both toggles off yields an empty map", () => {
		const items = [user(1, 0), assistant(2, 500)];
		expect(buildTurnMeta(items, { turnTime: false, cacheMiss: false }).size).toBe(0);
	});

	test("turn time is measured from the latest prompt to each completion", () => {
		const items = [user(1, 1000), assistant(2, 1800), user(3, 2000), assistant(4, 4200)];
		const meta = buildTurnMeta(items, { turnTime: true, cacheMiss: false });
		expect(meta.get(2)).toEqual({ turnMs: 800 });
		expect(meta.get(4)).toEqual({ turnMs: 2200 });
	});

	test("cache miss is attributed to the assistant turn that lost the cache", () => {
		const items = [
			user(1),
			assistant(2, undefined, usage({ cacheRead: 5000, input: 10 })),
			user(3),
			assistant(4, undefined, usage({ cacheWrite: 6000, input: 50 })),
		];
		const meta = buildTurnMeta(items, { turnTime: false, cacheMiss: true });
		expect(meta.get(2)).toBeUndefined();
		expect(meta.get(4)).toEqual({ cacheMissTokens: 6050 });
	});

	test("an applied compaction or a model change explains the next cold cache (SDK cacheMissExplainedAt)", () => {
		const warm = usage({ cacheRead: 5000, input: 10 });
		const cold = usage({ cacheWrite: 6000, input: 50 });
		const compaction = (id: number, over: Partial<CompactionItem> = {}): ChatItem => ({
			kind: "compaction",
			id,
			action: "compact",
			skipped: false,
			aborted: false,
			willRetry: false,
			...over,
		});
		const items: ChatItem[] = [
			assistant(1, undefined, warm),
			compaction(2),
			assistant(3, undefined, cold),
			assistant(4, undefined, warm),
			compaction(5, { skipped: true }),
			assistant(6, undefined, cold),
			{ ...assistant(7, undefined, warm), model: "anthropic/opus" } as ChatItem,
			{ ...assistant(8, undefined, cold), model: "openai/gpt" } as ChatItem,
		];
		const meta = buildTurnMeta(items, { turnTime: false, cacheMiss: true });
		expect(meta.get(3)).toBeUndefined();
		expect(meta.get(6)).toEqual({ cacheMissTokens: 6050 });
		expect(meta.get(8)).toBeUndefined();
	});
});

describe("usageRowText", () => {
	const NOW = new Date(2026, 9, 21, 9, 0).getTime();
	const reply = {
		usage: usage({ input: 1200, output: 340, cacheRead: 5120, cacheWrite: 80 }),
		ttft: 812,
		duration: 4200,
		completedAt: new Date(2026, 9, 20, 14, 32).getTime(),
	};
	// What the SDK's settings migration writes for the old token usage and turn time switches both on.
	const migrated = new Set<UsageItem>([
		"turn.time",
		"turn.tokens",
		"turn.cost",
		"request.stamp",
		"request.input",
		"request.output",
		"request.cache",
		"request.ttft",
		"request.rate",
		"request.delta",
	]);

	test("the request items draw stamp, prompt-to-request time, tokens, cache, ttft and speed", () => {
		expect(usageRowText(reply, migrated, 9200, NOW)).toBe(
			`${formatTurnStamp(reply.completedAt, NOW)} · Δ 9.2s · ↑1.2k ↓340 · cache 5.1k/80 · ttft 0.8s · 81 tok/s`,
		);
	});

	test("each item gates its own segment", () => {
		expect(usageRowText(reply, new Set(["request.output"]), 9200, NOW)).toBe("↓340");
		expect(usageRowText(reply, new Set(["request.delta", "request.input"]), 9200, NOW)).toBe(
			"Δ 9.2s · ↑1.2k",
		);
		expect(usageRowText(reply, new Set(["request.delta"]), undefined, NOW)).toBeUndefined();
		expect(
			usageRowText({ ...reply, completedAt: undefined }, new Set(["request.stamp"]), 9200, NOW),
		).toBeUndefined();
	});

	test("turn items, request duration and cost, and a reply without usage draw no row", () => {
		const unshown = new Set<UsageItem>([
			"turn.time",
			"turn.tokens",
			"turn.cost",
			"request.duration",
			"request.cost",
		]);
		expect(usageRowText(reply, unshown, 9200, NOW)).toBeUndefined();
		expect(usageRowText({ ...reply, usage: undefined }, migrated, 9200, NOW)).toBeUndefined();
	});
});
