import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Model } from "@oh-my-pi/pi-ai";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import {
	applyModelPreset,
	findActiveModelPreset,
	type ModelPresetSession,
} from "@oh-my-pi/pi-coding-agent/config/model-presets";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { registerBootSettings, startConversationFromConfig } from "../conversation-start";

afterAll(cleanupTempDirs);

const CONFIG = `defaultThinkingLevel: high
modelRoles:
  default: a/one
  smol: a/small
  slow: a/slow
modelPresets:
  fast:
    modelRoles:
      default: b/two
      smol: b/small
    defaultThinkingLevel: low
`;

const BASE_ROLES = { default: "a/one", smol: "a/small", slow: "a/slow" };
/** `fast` over config: the roles it leaves out come from `modelRoles`. */
const FAST_ROLES = { default: "b/two", smol: "b/small", slow: "a/slow" };

const MODELS = ["a/one", "a/small", "a/slow", "b/two", "b/small"].map((selector) => {
	const [provider, id] = selector.split("/");
	return { provider, id, name: id } as unknown as Model;
});

function fakeSession(settings: Settings) {
	const live: { model?: Model; thinking?: string } = {};
	const session = {
		settings,
		get model() {
			return live.model;
		},
		scopedModels: [],
		scopedModelsFromSettings: false,
		getAvailableModels: () => MODELS,
		modelRegistry: { hasConfiguredAuth: () => true, hasConcreteAuth: () => true },
		setModelPreset: (preset: Settings["sessionModelPreset"]) =>
			settings.setSessionModelPreset(preset),
		setModel: async (model: Model) => {
			live.model = model;
		},
		setThinkingLevel: (level: string) => {
			live.thinking = level;
		},
	} as unknown as ModelPresetSession & Parameters<typeof startConversationFromConfig>[0];
	return { session, live };
}

/** Two session processes sharing one config.yml; the second is the one under test. */
async function twoProcesses() {
	const dir = tempDir("omp-conversation-start-");
	writeFileSync(join(dir, "config.yml"), CONFIG);
	const other = await Settings.loadIsolated({ agentDir: dir, cwd: dir });
	const settings = await Settings.loadIsolated({ agentDir: dir, cwd: dir });
	registerBootSettings(settings);
	return { other, settings };
}

/** The other process switches to `fast`, which becomes the preset new sessions start on. */
async function switchOtherToFast(other: Settings, settings: Settings): Promise<void> {
	await applyModelPreset(other, fakeSession(other).session, "fast");
	await other.flush();
	await settings.reloadFromDisk();
}

describe("a new conversation in a running session process", () => {
	test("starts on the configured default preset, its model and thinking; the running one did not move", async () => {
		const { other, settings } = await twoProcesses();
		await switchOtherToFast(other, settings);
		expect(settings.getModelRoles()).toEqual(BASE_ROLES);
		expect(findActiveModelPreset(settings)).toBeUndefined();
		// The previous conversation ran the base model at a level of its own.
		const { session, live } = fakeSession(settings);
		live.model = MODELS[0];
		live.thinking = "max";

		expect(await startConversationFromConfig(session)).toBeUndefined();

		expect(findActiveModelPreset(settings)).toBe("fast");
		expect(settings.getModelRoles()).toEqual(FAST_ROLES);
		expect(live.model?.id).toBe("two");
		expect(live.thinking).toBe("low");
	});

	test("whose model switch fails keeps the previous model and level, with a warning", async () => {
		const { other, settings } = await twoProcesses();
		await switchOtherToFast(other, settings);
		const { session, live } = fakeSession(settings);
		live.model = MODELS[0];
		live.thinking = "max";
		const failing = Object.assign(Object.create(session), {
			setModel: async () => {
				throw new Error("metadata refresh failed");
			},
		}) as typeof session;

		const warning = await startConversationFromConfig(failing);

		expect(warning).toContain("metadata refresh failed");
		expect(findActiveModelPreset(settings)).toBe("fast");
		expect(live.model?.id).toBe("one");
		expect(live.thinking).toBe("max");
	});

	test("leaves the previous conversation's edited preset when config names no default preset", async () => {
		const { settings } = await twoProcesses();
		settings.setSessionModelPreset({ preset: "fast", roles: { smol: "a/small" } });
		const { session, live } = fakeSession(settings);
		live.model = MODELS[3];
		live.thinking = "low";

		await startConversationFromConfig(session);

		expect(settings.sessionModelPreset).toBeUndefined();
		expect(settings.getModelRoles()).toEqual(BASE_ROLES);
		expect(live.model?.id).toBe("one");
		expect(live.thinking).toBe("high");
	});
});
