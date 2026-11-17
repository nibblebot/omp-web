import { describe, expect, test } from "bun:test";
import type { ModelBrowserEntry } from "#lib/wire/protocol";
import { filterByProvider, providerScopes } from "../../usage/model-query";
import {
	pendingSwitchLevel,
	stepSwitchLevel,
	switchStepLabel,
	switchThinking,
} from "../../usage/model-switch";

const opus: ModelBrowserEntry = {
	provider: "anthropic",
	id: "opus",
	kind: "chat",
	contextWindow: 1,
	reasoning: true,
	thinkingEfforts: ["low", "medium", "high", "xhigh"],
	thinkingDefault: "medium",
};
const gemini: ModelBrowserEntry = {
	provider: "google",
	id: "gemini",
	kind: "chat",
	contextWindow: 1,
	reasoning: true,
	thinkingEfforts: ["low", "high"],
};
const selfPicking: ModelBrowserEntry = {
	provider: "devin",
	id: "cascade",
	kind: "chat",
	contextWindow: 1,
	reasoning: true,
};
const plain: ModelBrowserEntry = {
	provider: "openai",
	id: "gpt",
	kind: "chat",
	contextWindow: 1,
	reasoning: false,
};

describe("switchThinking steps", () => {
	test("offers auto, off and exactly the model's own efforts", () => {
		expect(switchThinking(opus, undefined, "inherit").steps).toEqual([
			"auto",
			"off",
			"low",
			"medium",
			"high",
			"xhigh",
		]);
		expect(switchThinking(gemini, undefined, "inherit").steps).toEqual([
			"auto",
			"off",
			"low",
			"high",
		]);
	});

	test("freezes a model with no effort to pick, saying why", () => {
		expect(switchThinking(selfPicking, undefined, "high")).toMatchObject({
			steps: [],
			disabled: "cascade picks its own effort",
		});
		expect(switchThinking(plain, undefined, "high")).toMatchObject({
			steps: [],
			disabled: "gpt does not reason",
		});
	});
});

describe("switchThinking default", () => {
	test("a role level wins", () => {
		expect(switchThinking({ ...opus, roleThinking: "high" }, undefined, "auto").value).toBe("high");
	});

	test("auto carries over, else the model default beats a fixed session level", () => {
		expect(switchThinking(opus, undefined, "auto").value).toBe("auto");
		expect(switchThinking(opus, undefined, "low").value).toBe("medium");
	});

	test("without a model default the session level carries over, fitted to the ladder", () => {
		expect(switchThinking(gemini, undefined, "high").value).toBe("high");
		// medium is not on gemini's ladder: the nearest lower step.
		expect(switchThinking(gemini, undefined, "medium").value).toBe("low");
		// inherit reads as off; an effort below everything the model offers fits to its lowest one.
		expect(switchThinking(gemini, undefined, "inherit").value).toBe("off");
		expect(switchThinking(gemini, undefined, "minimal").value).toBe("low");
	});

	test("an effort the model answers as another follows its effortMap, as the SDK clamps it", () => {
		const mapped = {
			...gemini,
			thinkingEfforts: ["low", "high"],
			thinkingEffortMap: { medium: "high" },
		};
		expect(switchThinking(mapped, "medium", "inherit").value).toBe("high");
		// A map target that itself maps elsewhere is not a unchanged wire tier: fall back to climbing down.
		const chained = { ...mapped, thinkingEffortMap: { medium: "high", high: "xhigh" } };
		expect(switchThinking(chained, "medium", "inherit").value).toBe("low");
	});

	test("the user's pending level overrides the default", () => {
		expect(switchThinking(opus, "off", "auto").value).toBe("off");
		expect(switchThinking(opus, "max", "auto").value).toBe("xhigh");
	});
});

describe("pendingSwitchLevel", () => {
	test("is undefined until the user steps, so the server resolves the default", () => {
		expect(pendingSwitchLevel(opus, undefined)).toBeUndefined();
	});

	test("fits the choice to the picked model and skips models with no effort", () => {
		expect(pendingSwitchLevel(opus, "xhigh")).toBe("xhigh");
		expect(pendingSwitchLevel(gemini, "xhigh")).toBe("high");
		expect(pendingSwitchLevel(gemini, "auto")).toBe("auto");
		expect(pendingSwitchLevel(plain, "high")).toBeUndefined();
		expect(pendingSwitchLevel(selfPicking, "high")).toBeUndefined();
	});
});

describe("stepSwitchLevel", () => {
	test("moves one step and stops at both ends", () => {
		const at = (value: string) => ({ ...switchThinking(gemini, value, "inherit") });
		expect(stepSwitchLevel(at("off"), 1)).toBe("low");
		expect(stepSwitchLevel(at("low"), -1)).toBe("off");
		expect(stepSwitchLevel(at("auto"), -1)).toBeUndefined();
		expect(stepSwitchLevel(at("high"), 1)).toBeUndefined();
	});

	test("does nothing on a frozen slider", () => {
		expect(stepSwitchLevel(switchThinking(plain, undefined, "off"), 1)).toBeUndefined();
	});
});

describe("labels", () => {
	test("match the SDK picker", () => {
		expect(["auto", "minimal", "medium", "xhigh"].map(switchStepLabel)).toEqual([
			"Auto",
			"Min",
			"Med",
			"XHigh",
		]);
	});
});

describe("provider scopes", () => {
	const rows = [opus, gemini, { ...gemini, id: "flash" }, plain];

	test("one scope per provider with its count, alphabetical", () => {
		expect(providerScopes(rows)).toEqual([
			{ provider: "anthropic", count: 1 },
			{ provider: "google", count: 2 },
			{ provider: "openai", count: 1 },
		]);
	});

	test("filters to one provider, or keeps all", () => {
		expect(filterByProvider(rows, "google").map((row) => row.id)).toEqual(["gemini", "flash"]);
		expect(filterByProvider(rows, undefined)).toBe(rows);
	});
});
