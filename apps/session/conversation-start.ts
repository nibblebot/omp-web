import {
	defaultSessionModelPreset,
	sameSessionModelPreset,
	sessionModelPresetThinkingLevel,
} from "@oh-my-pi/pi-coding-agent/config/model-presets";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { resolveRoleModelFull } from "@oh-my-pi/pi-coding-agent/session/role-models";
import { cfgDefaultThinkingLevel } from "@oh-my-pi/pi-coding-agent/session/settings";
import {
	newSessionThinkingLevel,
	parseConfiguredThinkingLevel,
} from "@oh-my-pi/pi-coding-agent/thinking/levels";

/** Settings of this session process, whose new conversations start like a new session process. */
const bootSettings = new WeakSet<Settings>();

/** Register the session process's settings, at boot before any session exists, so its new
 * conversations start from config (see {@link startConversationFromConfig}). */
export function registerBootSettings(settings: Settings): void {
	bootSettings.add(settings);
}

/**
 * A new conversation in this session process starts from config like a new session process
 * does: on the configured default model preset (`modelPreset`, while it exists; none otherwise),
 * on the model of the `default` role that gives, and at the thinking level the SDK picks at
 * startup (the role's own level, else the preset's, else the configured default). The SDK's
 * `newSession` keeps the previous conversation's preset, model and level instead.
 *
 * Runs after the new conversation exists, so it never throws: a model switch that fails leaves
 * the previous model and level in place and resolves to the warning to show, else undefined.
 * A no-op for settings never registered with {@link registerBootSettings}.
 */
export async function startConversationFromConfig(
	session: Pick<
		AgentSession,
		| "settings"
		| "model"
		| "modelRegistry"
		| "getAvailableModels"
		| "setModel"
		| "setThinkingLevel"
		| "setModelPreset"
	>,
): Promise<string | undefined> {
	const { settings } = session;
	if (!bootSettings.has(settings)) return undefined;
	const preset = defaultSessionModelPreset(settings);
	if (!sameSessionModelPreset(preset, settings.sessionModelPreset)) session.setModelPreset(preset);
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
		resolved.explicitThinkingLevel
			? resolved.thinkingLevel
			: sessionModelPresetThinkingLevel(settings),
		parseConfiguredThinkingLevel(cfgDefaultThinkingLevel.get(settings)),
	);
	if (level !== undefined) session.setThinkingLevel(level);
	return undefined;
}
