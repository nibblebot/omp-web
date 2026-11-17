import type { ModelBrowserEntry } from "#lib/wire/protocol";

/** Concrete efforts, lowest first (SDK `THINKING_EFFORTS`). */
const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** Slider step labels, as the SDK's own picker shows them. */
const STEP_LABELS: Readonly<Record<string, string>> = {
	auto: "Auto",
	off: "Off",
	minimal: "Min",
	low: "Low",
	medium: "Med",
	high: "High",
	xhigh: "XHigh",
	max: "Max",
};

export function switchStepLabel(step: string): string {
	return STEP_LABELS[step] ?? step;
}

/** The thinking choice for one model in a session-only switch: its steps, the shown one, and why there are none. */
export interface SwitchThinking {
	/** Auto, off, then the model's own efforts, low to high; empty when the model has no effort to pick. */
	steps: readonly string[];
	value: string;
	/** Why the slider is frozen (the model reasons on its own or does not reason). */
	disabled?: string;
}

/** `model`'s steps, from the same `thinkingEfforts` the thinking-level control offers. */
function stepsOf(model: ModelBrowserEntry): { steps: readonly string[]; disabled?: string } {
	const efforts = model.thinkingEfforts ?? [];
	if (efforts.length > 0) return { steps: ["auto", "off", ...efforts] };
	return {
		steps: [],
		disabled: model.reasoning ? `${model.id} picks its own effort` : `${model.id} does not reason`,
	};
}

/**
 * `level` as one of `model`'s steps: unset or `inherit` as the model's own default (else off),
 * an effort the model lacks as the nearest lower one it has (off when none is lower).
 */
function stepFor(
	model: ModelBrowserEntry,
	steps: readonly string[],
	level: string | undefined,
): string {
	const wanted =
		level === undefined || level === "inherit" ? (model.thinkingDefault ?? "off") : level;
	if (steps.includes(wanted)) return wanted;
	const rank = EFFORT_ORDER.indexOf(wanted as (typeof EFFORT_ORDER)[number]);
	if (rank < 0) return "off";
	for (let at = rank - 1; at >= 0; at--) {
		if (steps.includes(EFFORT_ORDER[at])) return EFFORT_ORDER[at];
	}
	return "off";
}

/**
 * What a switch to `model` applies when the slider is untouched: its role's explicit level,
 * else the session's `auto` carried over, else the model's own default, else the session's
 * level (the SDK picker's `thinkingLevelFor`). `configured` is the session's current selector.
 */
function defaultLevel(model: ModelBrowserEntry, configured: string): string {
	if (model.roleThinking !== undefined) return model.roleThinking;
	if (configured === "auto") return configured;
	return model.thinkingDefault ?? configured;
}

/** The slider for `model`: `pending` (the user's choice) when set, else the default a bare switch resolves. */
export function switchThinking(
	model: ModelBrowserEntry,
	pending: string | undefined,
	configured: string,
): SwitchThinking {
	const { steps, disabled } = stepsOf(model);
	if (disabled !== undefined) return { steps, value: "off", disabled };
	return { steps, value: stepFor(model, steps, pending ?? defaultLevel(model, configured)) };
}

/** The level to send with a pick: `pending` fitted to the picked model, or undefined (the server resolves it) when untouched or the model has no effort to pick. */
export function pendingSwitchLevel(
	model: ModelBrowserEntry,
	pending: string | undefined,
): string | undefined {
	if (pending === undefined) return undefined;
	const { steps, disabled } = stepsOf(model);
	return disabled === undefined ? stepFor(model, steps, pending) : undefined;
}

/** The step one place along the slider, stopping at its ends; undefined when frozen or already there. */
export function stepSwitchLevel(slider: SwitchThinking, delta: -1 | 1): string | undefined {
	if (slider.disabled !== undefined) return undefined;
	const at = slider.steps.indexOf(slider.value);
	const next = slider.steps[Math.max(0, Math.min(slider.steps.length - 1, at + delta))];
	return next === undefined || next === slider.value ? undefined : next;
}
