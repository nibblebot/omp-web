import { afterEach, describe, expect, test } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import { lookup } from "@oh-my-pi/pi-coding-agent/config/registry";
import { createSettingsHost } from "@oh-my-pi/pi-coding-agent/config/settings-ui";
import {
	ADVANCED_GROUP,
	ADVANCED_SETTING_PATHS,
	HIDDEN_SETTING_PATHS,
	TAB_SECTION_ORDER,
	WEB_DEPENDENT_SETTINGS,
	WEB_TRUE_CONDITIONS,
	type SettingGate,
} from "#lib/sdk-settings/settings-layout";
import { WEB_SETTING_ROWS } from "#lib/sdk-settings/web-setting-rows";
import { buildSettingsModel, type SettingsSession } from "#lib/sdk-settings/settings-model";

// The model reads the shared Settings singleton for gates and values. Keep it in-memory.
await Settings.init({ inMemory: true });

const session: SettingsSession = {
	getAvailableThinkingLevels: () => ["low", "high"],
	getAvailableModels: () => [],
};

// The manifest is checked against the live SDK host, never against inventory.json.
const hostRows = createSettingsHost().entries.filter((entry) => entry.ui !== undefined);
const hostPaths = new Set(hostRows.map((entry) => entry.path));
const model = buildSettingsModel(session, []);
const emittedPaths = (built = buildSettingsModel(session, [])) =>
	new Set(
		built.tabs.flatMap((tab) =>
			tab.groups.flatMap((group) => group.items.map((item) => item.path)),
		),
	);
const emitted = emittedPaths(model);

// The dependency test writes controllers into the shared singleton and hands them back.
const written = new Set<string>();
function write(path: string, value: unknown): void {
	lookup(path)!.set(Settings.instance, value as never);
	written.add(path);
}
function restoreWritten(): void {
	for (const path of written) lookup(path)!.unset(Settings.instance);
	written.clear();
}
afterEach(restoreWritten);

describe("settings layout manifest", () => {
	test("hidden and advanced path sets are disjoint", () => {
		for (const path of hostPaths) {
			expect({
				path,
				both:
					Object.hasOwn(HIDDEN_SETTING_PATHS, path) && Object.hasOwn(ADVANCED_SETTING_PATHS, path),
			}).toEqual({ path, both: false });
		}
	});

	test("every manifest path exists in the live host", () => {
		for (const set of [HIDDEN_SETTING_PATHS, ADVANCED_SETTING_PATHS]) {
			for (const path of Object.keys(set)) expect(hostPaths.has(path)).toBe(true);
		}
	});

	test("hidden rows are never emitted", () => {
		for (const path of Object.keys(HIDDEN_SETTING_PATHS)) {
			expect(emitted.has(path)).toBe(false);
		}
	});

	test("usage.refreshInterval is visible under Providers > Services", () => {
		// The fleet now applies it to its auth storage, and the web sidebar's timer follows the value.
		expect(Object.hasOwn(HIDDEN_SETTING_PATHS, "usage.refreshInterval")).toBe(false);
		const services = model.tabs
			.find((tab) => tab.id === "providers")
			?.groups.find((group) => group.name === "Services");
		expect(services?.items.map((item) => item.path)).toContain("usage.refreshInterval");
	});

	test("every manifest section exists in the host for its tab", () => {
		for (const [tab, sections] of Object.entries(TAB_SECTION_ORDER)) {
			const groups = new Set(
				hostRows.filter((entry) => entry.ui?.tab === tab).map((entry) => entry.ui?.group ?? ""),
			);
			for (const section of sections)
				expect({ tab, section, present: groups.has(section) }).toEqual({
					tab,
					section,
					present: true,
				});
		}
	});

	test("sections follow the manifest order, ungrouped first, Advanced last", () => {
		for (const tab of model.tabs) {
			const names = tab.groups.map((group) => group.name);
			const listed = TAB_SECTION_ORDER[tab.id] ?? [];
			const positions = names
				.filter((name) => listed.includes(name))
				.map((name) => listed.indexOf(name));
			expect({ tab: tab.id, positions }).toEqual({
				tab: tab.id,
				positions: [...positions].sort((a, b) => a - b),
			});
			if (names.includes(""))
				expect({ tab: tab.id, first: names[0] }).toEqual({ tab: tab.id, first: "" });
			if (names.includes(ADVANCED_GROUP)) {
				expect({ tab: tab.id, last: names.at(-1) }).toEqual({ tab: tab.id, last: ADVANCED_GROUP });
			}
		}
	});

	test("a row without web gates is emitted exactly when its SDK gate holds, honoring WEB_TRUE_CONDITIONS", () => {
		for (const entry of hostRows) {
			if (HIDDEN_SETTING_PATHS[entry.path] || WEB_DEPENDENT_SETTINGS[entry.path]) continue;
			const condition = entry.ui?.condition;
			const forced = condition !== undefined && WEB_TRUE_CONDITIONS[entry.path] === condition;
			const expected = forced || (entry.condition ? entry.condition() : true);
			expect({ path: entry.path, shown: emitted.has(entry.path) }).toEqual({
				path: entry.path,
				shown: expected,
			});
		}
	});

	test("every web-owned row without web gates is emitted, and none is also a hidden or advanced path", () => {
		for (const row of WEB_SETTING_ROWS) {
			if (!WEB_DEPENDENT_SETTINGS[row.path])
				expect({ path: row.path, shown: emitted.has(row.path) }).toEqual({
					path: row.path,
					shown: true,
				});
			expect(Object.hasOwn(HIDDEN_SETTING_PATHS, row.path)).toBe(false);
			expect(Object.hasOwn(ADVANCED_SETTING_PATHS, row.path)).toBe(false);
		}
	});

	test("every gate names a real controller and values that controller can hold", () => {
		const webPaths = new Set(WEB_SETTING_ROWS.map((row) => row.path));
		for (const [path, gates] of Object.entries(WEB_DEPENDENT_SETTINGS)) {
			expect({ path, row: hostPaths.has(path) || webPaths.has(path) }).toEqual({ path, row: true });
			for (const gate of gates) {
				const controller = lookup(gate.on);
				const fits = gate.anyEntry
					? controller?.type === "record" || controller?.type === "array"
					: gate.values.every((value) =>
							controller?.type === "boolean"
								? typeof value === "boolean"
								: controller?.enumValues?.includes(String(value)),
						);
				expect({ path, on: gate.on, fits }).toEqual({ path, on: gate.on, fits: true });
			}
		}
	});

	test("a dependent row shows while a gate holds and leaves once every gate fails", () => {
		/** A controller value that satisfies the gate. */
		const allowing = (gate: SettingGate): unknown =>
			!gate.anyEntry
				? gate.values[0]
				: lookup(gate.on)!.type === "array"
					? [gate.values[0]]
					: { probe: gate.values[0] };
		/** A controller value that fails the gate: the other switch position, another enum value, no entries. */
		const blocking = (gate: SettingGate): unknown => {
			const setting = lookup(gate.on)!;
			if (gate.anyEntry) return setting.type === "array" ? [] : {};
			if (setting.type === "boolean") return !gate.values[0];
			return setting.enumValues!.find((value) => !gate.values.includes(value));
		};
		/** Satisfy the gate and, up a chain, the first gate of each controller. */
		const allow = (gate: SettingGate): void => {
			write(gate.on, allowing(gate));
			const upstream = WEB_DEPENDENT_SETTINGS[gate.on]?.[0];
			if (upstream) allow(upstream);
		};
		for (const [path, gates] of Object.entries(WEB_DEPENDENT_SETTINGS)) {
			for (const gate of gates) {
				allow(gate);
				expect({ path, on: gate.on, shown: emittedPaths().has(path) }).toEqual({
					path,
					on: gate.on,
					shown: true,
				});
				for (const each of gates) write(each.on, blocking(each));
				expect({ path, on: gate.on, shown: emittedPaths().has(path) }).toEqual({
					path,
					on: gate.on,
					shown: false,
				});
				restoreWritten();
			}
		}
	});

	test("a hand-edited subagent prewalk entry the SDK reads as on keeps the auto-prewalk target shown", () => {
		for (const entry of [" On ", "TRUE"]) {
			write("task.agentPrewalkAuto", { reviewer: entry });
			expect({ entry, shown: emittedPaths().has("prewalk.autoTarget") }).toEqual({
				entry,
				shown: true,
			});
		}
		write("task.agentPrewalkAuto", { reviewer: "off" });
		expect(emittedPaths().has("prewalk.autoTarget")).toBe(false);
	});

	test("terminal-probe gates are forced visible in the web model", () => {
		expect(emitted.has("terminal.showImages")).toBe(true);
		expect(emitted.has("expandThinkingBlocks")).toBe(true);
	});

	test("continue shortcuts show in interaction Input as the SDK's two-value list", () => {
		const item = model.tabs
			.flatMap((tab) => tab.groups.flatMap((group) => group.items))
			.find((entry) => entry.path === "input.continueShortcuts");
		expect(item).toMatchObject({
			type: "multiselect",
			value: [".", "c"],
			options: [
				{ value: ".", label: "." },
				{ value: "c", label: "c" },
			],
		});
		const group = model.tabs
			.find((tab) => tab.id === "interaction")
			?.groups.find((entry) => entry.items.some((row) => row.path === "input.continueShortcuts"));
		expect(group?.name).toBe("Input");
	});
});
