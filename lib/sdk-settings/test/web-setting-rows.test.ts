import { afterEach, describe, expect, test } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import { lookup } from "@oh-my-pi/pi-coding-agent/config/registry";
import { createSettingsHost } from "@oh-my-pi/pi-coding-agent/config/settings-ui";
import { TAB_SECTION_ORDER } from "#lib/sdk-settings/settings-layout";
import {
	buildSettingsModel,
	buildSettingValues,
	coerceSettingValue,
	settingView,
	type SettingsSession,
} from "#lib/sdk-settings/settings-model";
import { WEB_SETTING_ROWS, webSettingRow } from "#lib/sdk-settings/web-setting-rows";

await Settings.init({ inMemory: true });

afterEach(() => {
	for (const row of WEB_SETTING_ROWS) lookup(row.path)!.unset(Settings.instance);
});

const session: SettingsSession = {
	getAvailableThinkingLevels: () => ["low", "high"],
	getAvailableModels: () => [],
};

function find(path: string) {
	const model = buildSettingsModel(session, []);
	for (const tab of model.tabs)
		for (const group of tab.groups)
			for (const item of group.items) if (item.path === path) return { tab, group, item, model };
	return undefined;
}

describe("web-owned settings rows", () => {
	const hostEntries = createSettingsHost().entries;

	test("each row is an SDK setting registered without ui metadata, in a tab and group the sheet lists", () => {
		for (const row of WEB_SETTING_ROWS) {
			expect({ path: row.path, registered: lookup(row.path) !== undefined }).toEqual({
				path: row.path,
				registered: true,
			});
			// Once the SDK gives the path `ui`, its own row wins and this entry is dead weight.
			const entry = hostEntries.find((candidate) => candidate.path === row.path);
			expect({ path: row.path, sdkUi: entry?.ui !== undefined }).toEqual({
				path: row.path,
				sdkUi: false,
			});
			expect(TAB_SECTION_ORDER[row.tab]).toContain(row.group);
		}
	});

	test("find.hitThreshold sits in Tools > Find right after find.verifyModel; the prewalk record is under Subagents", () => {
		const threshold = find("find.hitThreshold");
		expect(threshold?.tab.id).toBe("tools");
		expect(threshold?.group.name).toBe("Find");
		const paths = threshold!.group.items.map((item) => item.path);
		expect(paths.indexOf("find.hitThreshold")).toBe(paths.indexOf("find.verifyModel") + 1);
		expect(threshold?.item.range).toEqual({
			min: 0,
			max: 1,
			minExclusive: true,
			step: 0.05,
			placeholder: "0.2",
		});
		const auto = find("task.agentPrewalkAuto");
		expect(auto?.tab.id).toBe("tasks");
		expect(auto?.group.name).toBe("Subagents");
		expect(auto?.item.type).toBe("record");
		expect(auto?.item.keyedValues?.keySuggestions).toEqual([
			"reviewer",
			"scout",
			"security-reviewer",
			"sonic",
			"task",
		]);
		expect(auto?.item.keyedValues?.valueOptions.map((option) => option.value)).toEqual([
			"on",
			"off",
		]);
	});

	test("rows read value, source and effect through the same view as SDK rows", () => {
		const settings = Settings.instance;
		expect(find("find.hitThreshold")?.item.value).toBeUndefined();
		expect(find("find.hitThreshold")?.item.changed).toBe(false);
		lookup("find.hitThreshold")!.set(settings, coerceSettingValue("find.hitThreshold", "0.35"));
		const set = find("find.hitThreshold")!.item;
		expect(set.value).toBe(0.35);
		expect(set.changed).toBe(true);
		expect(set.view).toMatchObject({ source: "global", canUnset: true, effect: "live" });
		expect(settingView("task.agentPrewalkAuto", settings).effect).toBe("live");
		expect(buildSettingValues(["find.hitThreshold"]).values["find.hitThreshold"]).toBe(0.35);
		lookup("find.hitThreshold")!.unset(settings);
		expect(find("find.hitThreshold")?.item.changed).toBe(false);
	});

	test("hitThreshold accepts what the SDK accepts and refuses the rest before any write", () => {
		expect(coerceSettingValue("find.hitThreshold", 0.2)).toBe(0.2);
		expect(coerceSettingValue("find.hitThreshold", "1")).toBe(1);
		expect(coerceSettingValue("find.hitThreshold", "0.05")).toBe(0.05);
		for (const bad of [0, -0.1, 1.01, 2, "", "abc", "NaN", null, true, undefined, [0.5]]) {
			expect(() => coerceSettingValue("find.hitThreshold", bad)).toThrow(
				"Invalid find.hitThreshold",
			);
		}
		// The SDK's own validate agrees on every accepted and refused value.
		const validate = lookup("find.hitThreshold")!.definition.validate!;
		for (const ok of [0.01, 0.2, 1]) expect(() => validate(ok)).not.toThrow();
		for (const bad of [0, 1.01, "0.5"]) expect(() => validate(bad)).toThrow();
	});

	test("agentPrewalkAuto normalizes entries the way the SDK reads them and refuses malformed ones", () => {
		expect(
			coerceSettingValue("task.agentPrewalkAuto", {
				" explore ": "OFF",
				task: " On ",
				reviewer: "anthropic/claude-haiku-4-5",
				plan: "true",
				designer: "False",
			}),
		).toEqual({
			explore: "off",
			task: "on",
			reviewer: "anthropic/claude-haiku-4-5",
			plan: "on",
			designer: "off",
		});
		expect(coerceSettingValue("task.agentPrewalkAuto", '{"task":"on"}')).toEqual({ task: "on" });
		expect(coerceSettingValue("task.agentPrewalkAuto", {})).toEqual({});
		for (const bad of [
			"not json",
			"[]",
			null,
			["task"],
			{ "": "on" },
			{ task: "" },
			{ task: "   " },
			{ task: true },
			{ task: 3 },
			{ " task": "on", "task ": "off" },
		]) {
			expect(() => coerceSettingValue("task.agentPrewalkAuto", bad)).toThrow();
		}
	});

	test("a written record shows in the model, and reset clears it", () => {
		const settings = Settings.instance;
		const written = coerceSettingValue("task.agentPrewalkAuto", { task: "on", explore: "off" });
		lookup("task.agentPrewalkAuto")!.set(settings, written);
		const item = find("task.agentPrewalkAuto")!.item;
		expect(item.value).toEqual({ task: "on", explore: "off" });
		expect(item.changed).toBe(true);
		expect(item.view?.canUnset).toBe(true);
		lookup("task.agentPrewalkAuto")!.unset(settings);
		expect(find("task.agentPrewalkAuto")?.item.value).toEqual({});
		expect(find("task.agentPrewalkAuto")?.item.changed).toBe(false);
	});

	test("webSettingRow answers only for web-owned paths", () => {
		expect(webSettingRow("find.hitThreshold")?.control.kind).toBe("number");
		expect(webSettingRow("find.verifyModel")).toBeUndefined();
	});
});
