import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { FEATURE_IDS } from "../../features/manifest";
import {
	activateFeatures,
	featureDock,
	featureHeaderActions,
	isFeatureEnabled,
} from "../../features/registry";
import { setState, state } from "../../state";

const baselineActiveIds = FEATURE_IDS.filter(isFeatureEnabled);
const baselineDock = state.dock;

afterAll(async () => {
	setState("dock", baselineDock);
	await activateFeatures(baselineActiveIds);
});

describe("terminal feature", () => {
	beforeEach(async () => {
		await activateFeatures(["terminal"]);
		setState("dock", null);
	});

	test("the transcript header action opens and toggles the terminal dock", () => {
		const action = featureHeaderActions().find((entry) => entry.label === "Terminal");
		expect(action?.active?.()).toBe(false);
		action!.run();
		expect(state.dock).toEqual({ kind: "terminal" });
		expect(action?.active?.()).toBe(true);
		action!.run();
		expect(state.dock).toBeNull();
	});

	test("the header action and terminal dock disappear while the feature is off", async () => {
		expect(featureHeaderActions().some((entry) => entry.label === "Terminal")).toBe(true);
		expect(featureDock("terminal")?.title).toBe("Terminal");
		await activateFeatures([]);
		expect(featureHeaderActions().some((entry) => entry.label === "Terminal")).toBe(false);
		expect(featureDock("terminal")).toBeUndefined();
	});
});
