import { cfgModelPresets, type ModelPreset } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { isRecord } from "#lib/wire/type-guards";

/**
 * Local workaround, SDK 19.6.1 (still needed in 19.8.6): retired local speech models inside saved model presets.
 *
 * The SDK's config loader renames retired local speech models in the `speech` and `dictation`
 * roles of every config file it reads (`migrateRetiredSpeechSettings`, config/settings.ts:499,
 * table `RETIRED_LOCAL_SPEECH_MODELS` at :487), but never inside `modelPresets.<name>`. Since
 * 19.6.1 a session on a preset takes the preset's roles over config verbatim
 * (`#sessionPresetValues` and `copyPresetModelRoles`, config/settings.ts:2665 and :636), so a
 * preset saved before the rename puts the retired model back into the role, and every new session
 * starts on the configured preset. Drop this module once the SDK migrates preset roles too.
 */
const RETIRED_SPEECH_MODELS: Readonly<Record<string, string>> = {
	"local/kokoro": "local/phonon-31m",
	"local/parakeet-tdt-0.6b-v3": "local/fluid-speech-pro",
};

/** `value` of `role` as the SDK's config loader reads it: each entry of a speech chain under its successor's name. */
function loadedRoleValue(role: string, value: string): string {
	if (role !== "speech" && role !== "dictation") return value;
	return value
		.split(",")
		.map((entry) => RETIRED_SPEECH_MODELS[entry] ?? entry)
		.join(",");
}

/** A preset's roles as the SDK's config loader would read them as `modelRoles`; `null` (unset) roles are left out. */
export function loadedPresetRoles(
	roles: Readonly<Record<string, string | null>>,
): Record<string, string> {
	const loaded: Record<string, string> = {};
	for (const [role, value] of Object.entries(roles)) {
		if (value !== null) loaded[role] = loadedRoleValue(role, value);
	}
	return loaded;
}

/** `entry` with its speech roles under their successors' names; undefined when it names no retired model. */
function migratedPreset(entry: unknown): ModelPreset | undefined {
	if (!isRecord(entry) || !isRecord(entry.modelRoles)) return undefined;
	const roles: Record<string, unknown> = { ...entry.modelRoles };
	let changed = false;
	for (const role of ["speech", "dictation"]) {
		const value = roles[role];
		if (typeof value !== "string") continue;
		const loaded = loadedRoleValue(role, value);
		if (loaded === value) continue;
		roles[role] = loaded;
		changed = true;
	}
	// The raw config entry, kept whole but for the renamed roles; `setEntry` validates it as it writes.
	return changed ? ({ ...entry, modelRoles: roles } as unknown as ModelPreset) : undefined;
}

/** Rename retired speech models in the presets the global config holds, as the SDK renames them in its `modelRoles`. */
function migratePresets(settings: Settings): void {
	const presets = settings.getGlobalSettings().modelPresets;
	if (!isRecord(presets)) return;
	for (const [name, entry] of Object.entries(presets)) {
		const migrated = migratedPreset(entry);
		if (migrated) cfgModelPresets.setEntry(settings, name, migrated);
	}
}

/**
 * Keep the global config's model presets on the successors of retired local speech models: once
 * at boot, before any session binds a preset, and again whenever the presets change (a hand edit
 * or an older process writing one). The preset itself then names the model the session runs, so
 * its binding, its name and its unsaved-edits state stay the SDK's. A preset only a project config
 * defines is left as it is: that file is not this process's to rewrite.
 */
export function holdRetiredSpeechSuccessors(settings: Settings): void {
	migratePresets(settings);
	cfgModelPresets.listen(settings, () => migratePresets(settings));
}
