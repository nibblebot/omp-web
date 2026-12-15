/**
 * A model preset saved before the SDK renamed its local speech models still names the retired
 * model; the SDK migrates config `modelRoles` on load but lays preset roles over them verbatim
 * (SDK 19.6.1). The session process renames them inside the global config's presets, so a
 * session bound to such a preset runs the successor and stays on the preset by name, unedited.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import {
	findActiveModelPreset,
	getModelPreset,
} from "@oh-my-pi/pi-coding-agent/config/model-presets";
import { cfgModelPresets } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { holdRetiredSpeechSuccessors, loadedPresetRoles } from "../retired-speech-roles";

afterAll(cleanupTempDirs);

const CONFIG = `modelRoles:
  default: a/one
  speech: local/kokoro
modelPresets:
  voice:
    modelRoles:
      default: a/one
      speech: local/kokoro
      dictation: local/parakeet-tdt-0.6b-v3
    defaultThinkingLevel: high
  other:
    modelRoles:
      default: b/two
      speech: openai/tts-1,local/kokoro
      slow: null
`;

const PROJECT_CONFIG = `modelPresets:
  team:
    modelRoles:
      speech: local/kokoro
`;

async function load(): Promise<{ settings: Settings; dir: string }> {
	const dir = tempDir("omp-retired-speech-");
	writeFileSync(join(dir, "config.yml"), CONFIG);
	mkdirSync(join(dir, ".omp"), { recursive: true });
	writeFileSync(join(dir, ".omp", "config.yml"), PROJECT_CONFIG);
	return { settings: await Settings.loadIsolated({ agentDir: dir, cwd: dir }), dir };
}

describe("retired speech models in saved presets", () => {
	test("a session bound to a migrated preset runs the successors and stays on it unedited", async () => {
		const { settings, dir } = await load();
		// The SDK loads the config role under its successor's name; the presets keep the saved one.
		expect(settings.getModelRole("speech")).toBe("local/phonon-31m");
		holdRetiredSpeechSuccessors(settings);

		settings.setSessionModelPreset({ preset: "voice" });
		expect(settings.getModelRole("speech")).toBe("local/phonon-31m");
		expect(settings.getModelRole("dictation")).toBe("local/fluid-speech-pro");
		expect(findActiveModelPreset(settings)).toBe("voice");

		settings.setSessionModelPreset({ preset: "other" });
		expect(settings.getModelRole("speech")).toBe("openai/tts-1,local/phonon-31m");
		expect(settings.getModelRole("slow")).toBeUndefined();
		expect(findActiveModelPreset(settings)).toBe("other");

		// Only the speech roles moved; everything else in the presets is as saved.
		await settings.flush();
		const saved = readFileSync(join(dir, "config.yml"), "utf8");
		expect(saved).not.toContain("local/kokoro");
		expect(saved).not.toContain("local/parakeet-tdt-0.6b-v3");
		const voice = getModelPreset(settings, "voice");
		if (voice.kind !== "found") throw new Error("preset voice not found");
		expect(voice.preset.modelRoles).toEqual({
			default: "a/one",
			speech: "local/phonon-31m",
			dictation: "local/fluid-speech-pro",
		});
		expect(String(voice.preset.defaultThinkingLevel)).toBe("high");
	});

	test("a preset written later with a retired model is renamed too", async () => {
		const { settings } = await load();
		holdRetiredSpeechSuccessors(settings);

		cfgModelPresets.setEntry(settings, "late", { modelRoles: { speech: "local/kokoro" } });
		// The presets listener is coalesced per microtask.
		await Promise.resolve();
		await Promise.resolve();
		const late = getModelPreset(settings, "late");
		expect(late.kind === "found" && late.preset.modelRoles).toEqual({ speech: "local/phonon-31m" });
	});

	test("a preset only the project config defines is left as written", async () => {
		const { settings, dir } = await load();
		holdRetiredSpeechSuccessors(settings);
		await settings.flush();
		expect(readFileSync(join(dir, ".omp", "config.yml"), "utf8")).toBe(PROJECT_CONFIG);
		const team = getModelPreset(settings, "team");
		expect(team.kind === "found" && team.preset.modelRoles).toEqual({ speech: "local/kokoro" });
	});

	test("listed preset roles read as the session runs them, unset roles left out", () => {
		expect(loadedPresetRoles({ default: "b/two", speech: "local/kokoro", slow: null })).toEqual({
			default: "b/two",
			speech: "local/phonon-31m",
		});
	});
});
