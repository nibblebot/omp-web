import { describe, expect, test } from "bun:test";
import type { UsageItem } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/usage-row";
import type { ChatItem, CompactionItem } from "../../state";
import { formatTurnStamp, type UsageLike } from "../../usage/usage";
import {
	buildTurnMeta,
	detectCacheInvalidation,
	formatTurnUsage,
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

function assistant(
	id: number,
	completedAt: number | undefined,
	u?: UsageLike,
	stopReason?: string,
): ChatItem {
	return {
		kind: "assistant",
		id,
		blocks: [],
		...(completedAt === undefined ? {} : { completedAt }),
		...(u === undefined ? {} : { usage: u }),
		...(stopReason === undefined ? {} : { stopReason }),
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
		expect(buildTurnMeta(items, { turnTime: false, cacheMiss: false, turnUsage: false }).size).toBe(
			0,
		);
	});

	test("turn time is measured from the latest prompt to each completion", () => {
		const items = [user(1, 1000), assistant(2, 1800), user(3, 2000), assistant(4, 4200)];
		const meta = buildTurnMeta(items, { turnTime: true, cacheMiss: false, turnUsage: false });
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
		const meta = buildTurnMeta(items, { turnTime: false, cacheMiss: true, turnUsage: false });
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
		const meta = buildTurnMeta(items, { turnTime: false, cacheMiss: true, turnUsage: false });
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

	test("request duration and cost draw in the TUI's place", () => {
		expect(usageRowText(reply, new Set(["request.duration"]), 9200, NOW)).toBe("took 4.2s");
		const billed = {
			...reply,
			usage: usage({ input: 10, output: 5, cost: { total: 0.041 } }),
		};
		expect(usageRowText(billed, new Set(["request.input", "request.cost"]), 9200, NOW)).toBe(
			"↑10 · $0.041",
		);
		// A zero cost is not a fact: no segment.
		const free = { ...reply, usage: usage({ input: 10, output: 5, cost: { total: 0 } }) };
		expect(usageRowText(free, new Set(["request.cost"]), 9200, NOW)).toBeUndefined();
	});

	test("all request facts keep the TUI's order", () => {
		const billed = {
			...reply,
			usage: usage({
				input: 1200,
				output: 340,
				cacheRead: 5120,
				cacheWrite: 80,
				cost: { total: 1.25 },
			}),
		};
		const all = new Set<UsageItem>([
			"request.stamp",
			"request.delta",
			"request.duration",
			"request.input",
			"request.output",
			"request.cache",
			"request.ttft",
			"request.cost",
			"request.rate",
		]);
		expect(usageRowText(billed, all, 9200, NOW)).toBe(
			`${formatTurnStamp(billed.completedAt, NOW)} · Δ 9.2s · took 4.2s · ↑1.2k ↓340 · cache 5.1k/80 · ttft 0.8s · $1.25 · 81 tok/s`,
		);
	});

	test("turn items and a reply without usage draw no request row", () => {
		const turnOnly = new Set<UsageItem>(["turn.time", "turn.tokens", "turn.cost"]);
		expect(usageRowText(reply, turnOnly, 9200, NOW)).toBeUndefined();
		expect(usageRowText({ ...reply, usage: undefined }, migrated, 9200, NOW)).toBeUndefined();
	});
});

describe("formatTurnUsage", () => {
	const summary = { elapsedMs: 9200, input: 20_480, output: 1_206, cost: 0.0431 };
	const DEFAULT_ITEMS = new Set<UsageItem>(["turn.time", "turn.tokens", "turn.cost"]);

	test("the default items read time, tokens and cost in the TUI's order", () => {
		expect(formatTurnUsage(summary, DEFAULT_ITEMS)).toEqual({
			text: "9.2s · 22k tok · $0.04 this turn",
			title: "This turn: 9.2s · 21,686 tokens (20,480 in · 1,206 out) · $0.04",
		});
	});

	test("each turn item gates its own part", () => {
		expect(formatTurnUsage(summary, new Set(["turn.time"]))?.text).toBe("9.2s this turn");
		expect(formatTurnUsage(summary, new Set(["turn.tokens"]))?.text).toBe("22k tok this turn");
		expect(formatTurnUsage(summary, new Set(["turn.cost"]))?.text).toBe("$0.04 this turn");
	});

	test("nothing selected, or no value for the selected facts, draws no line", () => {
		expect(formatTurnUsage(summary, new Set())).toBeUndefined();
		expect(formatTurnUsage(summary, new Set(["request.input", "request.cost"]))).toBeUndefined();
		expect(
			formatTurnUsage({ ...summary, elapsedMs: undefined }, new Set(["turn.time"])),
		).toBeUndefined();
	});

	test("a sub-half-cent cost reads <$0.01 and a zero cost is left out", () => {
		expect(formatTurnUsage({ ...summary, cost: 0.004 }, new Set(["turn.cost"]))?.text).toBe(
			"<$0.01 this turn",
		);
		expect(formatTurnUsage({ ...summary, cost: 0 }, new Set(["turn.cost"]))).toBeUndefined();
	});

	test("the tokens title keeps the exact in/out counts", () => {
		const line = formatTurnUsage({ ...summary, elapsedMs: undefined }, new Set(["turn.tokens"]));
		expect(line?.text).toBe("22k tok this turn");
		expect(line?.title).toBe("This turn: 21,686 tokens (20,480 in · 1,206 out)");
	});
});

describe("buildTurnMeta turn tally", () => {
	const want = { turnTime: false, cacheMiss: false, turnUsage: true };

	test("sums each request of a turn and lands on the reply that ends it", () => {
		const items = [
			user(1, 1000),
			assistant(
				2,
				1500,
				usage({ input: 100, output: 50, cacheWrite: 20, cost: { total: 0.25 } }),
				"toolUse",
			),
			assistant(
				3,
				3500,
				usage({
					input: 200,
					output: 80,
					orchestration: { input: 5, output: 3 },
					cost: { total: 0.5 },
				}),
				"stop",
			),
		];
		const meta = buildTurnMeta(items, want);
		expect(meta.get(2)).toBeUndefined();
		expect(meta.get(3)?.turnSummary).toEqual({
			elapsedMs: 2500,
			input: 325,
			output: 133,
			cost: 0.75,
		});
	});

	test("a new prompt starts the totals over", () => {
		const items = [
			user(1, 0),
			assistant(2, 100, usage({ input: 10, output: 1 }), "stop"),
			user(3, 200),
			assistant(4, 300, usage({ input: 20, output: 2 }), "toolUse"),
			assistant(5, 500, usage({ input: 30, output: 3 }), "length"),
		];
		const meta = buildTurnMeta(items, want);
		expect(meta.get(2)?.turnSummary).toEqual({ elapsedMs: 100, input: 10, output: 1, cost: 0 });
		expect(meta.get(4)).toBeUndefined();
		expect(meta.get(5)?.turnSummary).toEqual({ elapsedMs: 300, input: 50, output: 5, cost: 0 });
	});

	test("no tally while the turn still calls tools", () => {
		const items = [user(1, 0), assistant(2, 100, usage({ input: 10, output: 1 }), "toolUse")];
		expect(buildTurnMeta(items, want).size).toBe(0);
	});

	test("an unstamped transcript still totals tokens and cost without a clock", () => {
		const items = [
			assistant(1, undefined, usage({ input: 10, output: 1, cost: { total: 0.5 } }), "stop"),
		];
		expect(buildTurnMeta(items, want).get(1)?.turnSummary).toEqual({
			elapsedMs: undefined,
			input: 10,
			output: 1,
			cost: 0.5,
		});
	});

	test("a reply without a stop reason ends its turn (transcripts recorded before the field)", () => {
		const items = [user(1, 0), assistant(2, 100, usage({ input: 10, output: 1 }))];
		expect(buildTurnMeta(items, want).get(2)?.turnSummary?.input).toBe(10);
	});

	test("a cost-only turn still gets its summary", () => {
		const items = [user(1, 0), assistant(2, 10, usage({ cost: { total: 0.3 } }), "stop")];
		expect(buildTurnMeta(items, want).get(2)?.turnSummary).toEqual({
			elapsedMs: 10,
			input: 0,
			output: 0,
			cost: 0.3,
		});
	});

	test("an applied compaction keeps the turn's sums", () => {
		const compaction = (id: number): ChatItem => ({
			kind: "compaction",
			id,
			action: "compact",
			skipped: false,
			aborted: false,
			willRetry: false,
		});
		const items = [
			user(1, 0),
			assistant(2, 100, usage({ input: 10, output: 1 }), "toolUse"),
			compaction(3),
			assistant(4, 900, usage({ input: 20, output: 2 }), "stop"),
		];
		expect(buildTurnMeta(items, want).get(4)?.turnSummary).toEqual({
			elapsedMs: 900,
			input: 30,
			output: 3,
			cost: 0,
		});
	});

	test("turnUsage off sums nothing", () => {
		const items = [user(1, 0), assistant(2, 100, usage({ input: 10, output: 1 }), "stop")];
		const meta = buildTurnMeta(items, { turnTime: true, cacheMiss: false, turnUsage: false });
		expect(meta.get(2)?.turnMs).toBe(100);
		expect(meta.get(2)?.turnSummary).toBeUndefined();
	});
});
