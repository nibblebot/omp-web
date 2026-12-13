import { describe, expect, test } from "bun:test";
import type { PromptCacheStatusDto } from "#lib/wire/protocol";
import { promptCacheIndicator } from "../../usage/prompt-cache";

const base: PromptCacheStatusDto = {
	state: "warm",
	inferred: false,
	tier: "short",
	touchedAt: 10_000,
	ttlMs: 300_000,
	expiresAt: 10_000 + 300_000,
	cachedTokens: 40_000,
	nextTokens: 42_000,
};

describe("promptCacheIndicator", () => {
	test("a confirmed warm entry reads warm", () => {
		expect(promptCacheIndicator(base, 20_000)).toEqual({
			tone: "warm",
			label: "warm",
			expired: false,
		});
	});

	test("an inferred warm entry reads likely warm", () => {
		expect(promptCacheIndicator({ ...base, inferred: true }, 20_000)).toEqual({
			tone: "likely",
			label: "likely warm",
			expired: false,
		});
	});

	test("a cold entry reads cold, whatever the clock says", () => {
		const cold: PromptCacheStatusDto = { ...base, state: "cold", reason: { kind: "tools" } };
		expect(promptCacheIndicator(cold, 20_000)).toEqual({
			tone: "cold",
			label: "cold",
			expired: false,
		});
		expect(promptCacheIndicator(cold, 99_000_000).expired).toBe(false);
	});

	test("warm flips to cold at expiresAt, not before", () => {
		const expiresAt = 10_000 + 300_000;
		expect(promptCacheIndicator(base, expiresAt - 1).tone).toBe("warm");
		expect(promptCacheIndicator(base, expiresAt)).toEqual({
			tone: "cold",
			label: "cold",
			expired: true,
		});
		expect(promptCacheIndicator({ ...base, inferred: true }, expiresAt + 1).tone).toBe("cold");
	});

	test("a keepalive that holds the entry past its lifetime keeps it warm until it lets go", () => {
		const heldUntil = 10_000 + 3_600_000;
		const held: PromptCacheStatusDto = { ...base, expiresAt: heldUntil };
		expect(promptCacheIndicator(held, 10_000 + 300_000).tone).toBe("warm");
		expect(promptCacheIndicator(held, heldUntil).expired).toBe(true);
	});

	test("an entry the provider never expires stays warm", () => {
		const { ttlMs: _ttl, expiresAt: _expiresAt, ...forever } = base;
		expect(promptCacheIndicator(forever, Number.MAX_SAFE_INTEGER).tone).toBe("warm");
	});

	test("a session process that answers only ttlMs keeps its countdown", () => {
		const { expiresAt: _expiresAt, ...older } = base;
		expect(promptCacheIndicator(older, 10_000 + 299_999).tone).toBe("warm");
		expect(promptCacheIndicator(older, 10_000 + 300_000).expired).toBe(true);
	});
});
