import { getKnownRoleIds } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import {
	applyModelPreset,
	getModelPreset,
	getModelPresetNames,
	type ModelPresetSession,
	type ModelPresetSwitchResult,
} from "@oh-my-pi/pi-coding-agent/config/model-presets";
import { cfgModelRoles } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { resolveRoleModelFull } from "@oh-my-pi/pi-coding-agent/session/role-models";
import { cfgDefaultThinkingLevel } from "@oh-my-pi/pi-coding-agent/session/settings";
import {
	newSessionThinkingLevel,
	parseConfiguredThinkingLevel,
} from "@oh-my-pi/pi-coding-agent/thinking/levels";

/**
 * Model roles are sticky per running session, like its live model. Every
 * session watches config.yml (`initSettings`), so a role or preset written by
 * one session would otherwise move the roles, and the reported active preset,
 * of every session already running. A pin copies this process's effective roles
 * into its runtime override layer, which outranks every config layer: a `null`
 * entry is a tombstone that keeps a role this session has unset from appearing
 * when another session sets it. Writes still persist to config.yml for new
 * sessions; this session's own role writes update the pin.
 */
interface Pin {
	roles: Record<string, string | null>;
	/** Reads through `settings` with the thinking level this session started with
	 * (`defaultThinkingLevel` is read at session start), for preset matching. */
	presetView: Settings;
}

const pins = new WeakMap<Settings, Pin>();

/**
 * Retired local speech models and their successors: the SDK's config loader renames them in the
 * `speech` and `dictation` roles of every config file it reads (`RETIRED_LOCAL_SPEECH_MODELS`,
 * config/settings.ts), but not inside a saved preset. A preset saved before the rename would then
 * never match the loaded roles, and applying it would put the retired model back into them.
 */
const RETIRED_SPEECH_MODELS: Readonly<Record<string, string>> = {
	"local/kokoro": "local/phonon-31m",
	"local/parakeet-tdt-0.6b-v3": "local/fluid-speech-pro",
};

/** `value` of `role` as the SDK's config loader reads it. */
function loadedRoleValue(role: string, value: string): string {
	return role === "speech" || role === "dictation"
		? (RETIRED_SPEECH_MODELS[value] ?? value)
		: value;
}

/** A preset's roles as the SDK's config loader would read them as `modelRoles`. */
export function loadedPresetRoles(roles: Readonly<Record<string, string>>): Record<string, string> {
	const loaded: Record<string, string> = {};
	for (const [role, value] of Object.entries(roles)) loaded[role] = loadedRoleValue(role, value);
	return loaded;
}

/** The pin's entry for `role`: its loaded value, or the `null` tombstone when it is unset. */
function pinnedValue(role: string, value: string | undefined): string | null {
	return value === undefined ? null : loadedRoleValue(role, value);
}

function writePin(settings: Settings, roles: Record<string, string | null>): void {
	// The SDK types the record without the `null` tombstone its runtime layer honours
	// (Settings.getModelRoleProvenance), hence the cast.
	cfgModelRoles.override(settings, roles as Record<string, string>);
}

/** Pin this process to the roles config.yml gives now, and its default thinking level.
 * Called at session boot, before any session exists. */
export function pinModelRoles(settings: Settings): void {
	cfgModelRoles.clearOverride(settings);
	const effective = settings.getModelRoles();
	const roles: Record<string, string | null> = {};
	for (const role of new Set([...getKnownRoleIds(settings), ...Object.keys(effective)])) {
		roles[role] = pinnedValue(role, effective[role]);
	}
	writePin(settings, roles);
	pins.set(settings, {
		roles,
		presetView: settings.overlay({ defaultThinkingLevel: cfgDefaultThinkingLevel.get(settings) }),
	});
}

/**
 * A new conversation in a pinned session process starts from config.yml like a new session
 * process does: the roles config.yml gives now, the model of their `default` role, and the
 * thinking level the SDK picks at startup (the role's own level, else the configured default).
 * The SDK's `newSession` keeps the previous conversation's model and level, which would leave
 * them out of step with the re-pinned roles and the preset they report.
 *
 * Runs after the new conversation exists, so it never throws: a model switch that fails leaves
 * the previous model and level in place and resolves to the warning to show, else undefined.
 */
export async function startConversationFromConfig(
	session: Pick<
		AgentSession,
		"settings" | "model" | "modelRegistry" | "getAvailableModels" | "setModel" | "setThinkingLevel"
	>,
): Promise<string | undefined> {
	const { settings } = session;
	if (!pins.has(settings)) return undefined;
	pinModelRoles(settings);
	const resolved = resolveRoleModelFull(
		settings,
		"default",
		session.getAvailableModels(),
		session.model,
	);
	const model = resolved.model;
	// Without credentials a new process would not start on it either: keep the current model.
	if (!model || !session.modelRegistry.hasConfiguredAuth(model)) return undefined;
	if (model.provider !== session.model?.provider || model.id !== session.model.id) {
		try {
			await session.setModel(model, "default");
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			return `The new session kept the previous model: switching to ${model.provider}/${model.id} failed: ${reason}`;
		}
	}
	const level = newSessionThinkingLevel(
		model,
		resolved.explicitThinkingLevel ? resolved.thinkingLevel : undefined,
		parseConfiguredThinkingLevel(cfgDefaultThinkingLevel.get(settings)),
	);
	if (level !== undefined) session.setThinkingLevel(level);
	return undefined;
}

/** Record this session's own write to `role` (hub edit or clear) in the pin. The
 * SDK rebuilds the runtime role map without tombstones on every role write. */
export function repinModelRole(settings: Settings, role: string): void {
	const pin = pins.get(settings);
	if (!pin) return;
	pin.roles[role] = pinnedValue(role, settings.getModelRole(role));
	writePin(settings, pin.roles);
}

/**
 * Preset matching this session's pinned roles and starting thinking level: the SDK's
 * `findActiveModelPreset`, with each preset's roles read as the config loader reads them.
 */
export function activeModelPreset(settings: Settings): string | undefined {
	const view = pins.get(settings)?.presetView ?? settings;
	const roles = view.getModelRoles();
	// As the SDK matches: an empty selector is never stored in a preset.
	const assigned = Object.keys(roles).filter((role) => roles[role]);
	const thinking = cfgDefaultThinkingLevel.get(view);
	return getModelPresetNames(view).find((name) => {
		const lookup = getModelPreset(view, name);
		if (lookup.kind !== "found") return false;
		const { defaultThinkingLevel } = lookup.preset;
		if (defaultThinkingLevel !== undefined && defaultThinkingLevel !== thinking) return false;
		const preset = Object.entries(loadedPresetRoles(lookup.preset.modelRoles));
		return (
			preset.length === assigned.length && preset.every(([role, value]) => roles[role] === value)
		);
	});
}

/**
 * Apply preset `name` through the SDK, which persists it to config.yml for new
 * sessions and switches this session live. The pin is lifted for the apply so
 * the SDK sees, writes and reports against the config layers, then re-taken
 * from the result; a refusal that wrote nothing, or a throw, restores the previous pin.
 */
export async function applyPinnedModelPreset(
	settings: Settings,
	session: ModelPresetSession,
	name: string,
): Promise<ModelPresetSwitchResult> {
	const previous = pins.get(settings);
	if (!previous) return applyModelPreset(settings, session, name);
	cfgModelRoles.clearOverride(settings);
	let written = false;
	try {
		const result = await applyModelPreset(settings, session, name);
		written = result.kind === "switched" || result.kind === "failed";
		return result;
	} finally {
		if (written) pinModelRoles(settings);
		else writePin(settings, previous.roles);
	}
}
