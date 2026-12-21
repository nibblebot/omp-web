import { describe, expect, test } from "bun:test";
import { formatModelPrice } from "../../usage/model-options";

describe("formatModelPrice (price on a model picker row)", () => {
	test("shows nothing for a row from a session that sent no price", () => {
		expect(formatModelPrice(undefined)).toBeUndefined();
	});

	test("a rate card is the compact per-million pair", () => {
		expect(formatModelPrice({ in: "3", out: "15" })).toEqual({
			text: "$3·15",
			struck: false,
			title: "$3 in, $15 out per million tokens",
		});
	});

	test("a list price the plan includes is struck and marked included", () => {
		expect(formatModelPrice({ in: "3", out: "15", included: true })).toEqual({
			text: "$3·15",
			struck: true,
			title: "$3 in, $15 out per million tokens (included)",
		});
	});

	test("pricing states use the SDK picker's short labels, never struck", () => {
		expect(formatModelPrice({ status: "free" })?.text).toBe("free");
		expect(formatModelPrice({ status: "included" })?.text).toBe("included");
		expect(formatModelPrice({ status: "variable" })?.text).toBe("varies");
		expect(formatModelPrice({ status: "unknown" })?.text).toBe("unknown");
		expect(formatModelPrice({ status: "included" })?.struck).toBe(false);
	});
});
