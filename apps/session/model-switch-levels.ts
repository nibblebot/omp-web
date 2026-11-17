import { getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import type { Model } from "@oh-my-pi/pi-catalog/types";
import type { ConfiguredThinkingLevel } from "@oh-my-pi/pi-tui/thinking";
import {
	getModelMatchPreferences,
	resolveModelRoleValue,
} from "@oh-my-pi/pi-coding-agent/config/model-resolver";
import { getKnownRoleIds } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";

/**
 * Explicit thinking level of the first configured role that resolves to each model,
 * keyed `provider/id`: what the SDK applies when a session-only switch names no level
 * (`resolveTemporaryModelThinkingLevel`), computed once for the whole catalog instead
 * of once per model.
 */
export function roleThinkingBySelector(session: AgentSession): Map<string, string> {
	const found = new Map<string, string>();
	const { settings } = session;
	const roleValues = getKnownRoleIds(settings).flatMap((role) => {
		const value = settings.getModelRole(role);
		return value ? [value] : [];
	});
	if (roleValues.length === 0) return found;
	const available = session.modelRegistry.getAvailable();
	if (available.length === 0) return found;
	const matchPreferences = getModelMatchPreferences(settings);
	for (const roleValue of roleValues) {
		const resolved = resolveModelRoleValue(roleValue, available, { settings, matchPreferences });
		if (
			!resolved.explicitThinkingLevel ||
			resolved.thinkingLevel === undefined ||
			!resolved.model
		) {
			continue;
		}
		const selector = `${resolved.model.provider}/${resolved.model.id}`;
		if (!found.has(selector)) found.set(selector, resolved.thinkingLevel);
	}
	return found;
}

/**
 * The level a picker choice names for `model`: `auto`, `off`, or one of the model's own
 * efforts (the slider's steps), and nothing for a model that does not reason, as for
 * `setThinkingLevel`. Anything else is rejected, so no switch lands on a level
 * the model cannot run.
 */
export function parseSwitchLevel(model: Model, raw: unknown): ConfiguredThinkingLevel {
	const level = String(raw);
	const efforts: readonly string[] = getSupportedEfforts(model);
	// The selectors `setThinkingLevel` offers the active model: none for a model that does not reason.
	const selectors = model.reasoning ? ["off", "auto", ...efforts] : [];
	if (selectors.includes(level)) return level as ConfiguredThinkingLevel;
	const supported = selectors.length > 0 ? ["auto", "off", ...efforts].join(", ") : "none";
	throw new Error(
		`Thinking "${level}" is not supported by ${model.provider}/${model.id}. Supported: ${supported}.`,
	);
}
