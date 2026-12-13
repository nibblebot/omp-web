import { getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import type { Model } from "@oh-my-pi/pi-catalog/types";
import type { ConfiguredThinkingLevel } from "@oh-my-pi/pi-coding-agent/utils/render-utils";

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
