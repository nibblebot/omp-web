import { describe, expect, test } from "bun:test";
import { formatCompactTokens, formatTokens } from "../../usage/context";

describe("formatCompactTokens", () => {
	test("rolls over to M where the rounded k value would reach 1000", () => {
		expect(formatCompactTokens(999_499, false)).toBe("999k");
		expect(formatCompactTokens(999_500, false)).toBe("1M");
		expect(formatCompactTokens(999_600, false)).toBe("1M");
		expect(formatCompactTokens(999_600, true)).toBe("1.0M");
		expect(formatCompactTokens(1_000_000, false)).toBe("1M");
	});

	test("keeps one decimal in k only while the rounded value stays below 10k", () => {
		expect(formatCompactTokens(9_949, true)).toBe("9.9k");
		expect(formatCompactTokens(9_999, true)).toBe("10k");
		expect(formatCompactTokens(12_400, true)).toBe("12k");
	});

	test("formats ordinary magnitudes", () => {
		expect(formatCompactTokens(128_000, false)).toBe("128k");
		expect(formatCompactTokens(1_200_000, false)).toBe("1.2M");
		expect(formatCompactTokens(1_500, true)).toBe("1.5k");
	});
});

describe("formatTokens", () => {
	test("never shows 1000k", () => {
		expect(formatTokens(842)).toBe("842");
		expect(formatTokens(999_600)).toBe("1.0M");
	});
});
