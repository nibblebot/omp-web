import { describe, expect, test } from "bun:test";
import type { Model } from "@oh-my-pi/pi-ai";
import { modelPrice } from "../model-price";

function priced(cost: Partial<Model["cost"]>, pricingStatus?: Model["pricingStatus"]): Model {
	return {
		provider: "acme",
		id: "m",
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...cost },
		...(pricingStatus ? { pricingStatus } : {}),
	} as Model;
}

describe("modelPrice (the SDK picker's price, as wire legs)", () => {
	test("a rate card becomes its two per-million legs", () => {
		expect(modelPrice(priced({ input: 3, output: 15 }))).toEqual({ in: "3", out: "15" });
		expect(modelPrice(priced({ input: 0.25, output: 12.5 }))).toEqual({ in: "0.25", out: "12.5" });
	});

	test("a plan-included model with a rate card keeps the list price and sets included", () => {
		expect(modelPrice(priced({ input: 3, output: 15 }, "included"))).toEqual({
			in: "3",
			out: "15",
			included: true,
		});
	});

	test("declared states without a card, and zero rates, carry the state alone", () => {
		expect(modelPrice(priced({}, "included"))).toEqual({ status: "included" });
		expect(modelPrice(priced({}, "variable"))).toEqual({ status: "variable" });
		expect(modelPrice(priced({}, "unknown"))).toEqual({ status: "unknown" });
		expect(modelPrice(priced({}, "free"))).toEqual({ status: "free" });
		expect(modelPrice(priced({}))).toEqual({ status: "free" });
	});

	test("a model with no cost object reads as free, as the SDK picker shows it", () => {
		expect(modelPrice({ provider: "acme", id: "m" } as Model)).toEqual({ status: "free" });
	});
});
