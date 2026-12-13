import type { ModelBrowserEntry } from "#lib/wire/protocol";

/** Reasoning depths, lowest first (SDK `STANDARD_EFFORTS`). */
const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
/** The opt-in long-running mode (SDK `Effort.Persistent`): listed after the depths, never a depth itself. */
const PERSISTENT = "persistent";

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
	persistent: "Persistent",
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
 * an effort the model lacks as the SDK clamps it (`clampEffort`).
 */
function stepFor(
	model: ModelBrowserEntry,
	steps: readonly string[],
	level: string | undefined,
): string {
	const wanted =
		level === undefined || level === "inherit" ? (model.thinkingDefault ?? "off") : level;
	if (steps.includes(wanted)) return wanted;
	return clampEffort(model, wanted) ?? "off";
}

/**
 * The SDK's `clampThinkingLevelForModel` over the browser row: `persistent` the model lacks falls to
 * the model's default; an unserved depth follows the model's `effortMap` when that names a served
 * depth reaching the wire unchanged, else climbs down to the nearest lower depth the model has, else
 * takes its lowest. Undefined for a level that is not an effort.
 */
function clampEffort(model: ModelBrowserEntry, requested: string): string | undefined {
	const efforts = model.thinkingEfforts ?? [];
	if (requested === PERSISTENT) {
		const fallback = model.thinkingDefault;
		return fallback !== undefined && efforts.includes(fallback) ? fallback : undefined;
	}
	const map = model.thinkingEffortMap;
	const aliased = map?.[requested];
	if (
		aliased !== undefined &&
		aliased !== PERSISTENT &&
		efforts.includes(aliased) &&
		(map?.[aliased] ?? aliased) === aliased
	) {
		return aliased;
	}
	const rank = EFFORT_ORDER.indexOf(requested as (typeof EFFORT_ORDER)[number]);
	if (rank < 0) return undefined;
	let clamped: string | undefined;
	for (const effort of efforts) {
		if (
			effort === PERSISTENT ||
			EFFORT_ORDER.indexOf(effort as (typeof EFFORT_ORDER)[number]) > rank
		)
			break;
		clamped = effort;
	}
	return clamped ?? EFFORT_ORDER.find((effort) => efforts.includes(effort));
}

/** The user's pending level as it applies to `model`: a pending `persistent` only on a model that offers it (the SDK picker's `pendingLevel`). */
function pendingFor(model: ModelBrowserEntry, pending: string | undefined): string | undefined {
	return pending === PERSISTENT && !(model.thinkingEfforts ?? []).includes(pending)
		? undefined
		: pending;
}

/**
 * The slider for `model`: `pending` (the user's choice) when set and it applies to the model, else
 * the session's own selector (`configured`, `auto` included) fitted to the model's ladder, which is
 * what a bare switch keeps (the SDK picker's `thinkingLevelFor`: `setModelTemporary` clamps the
 * carried level, and the model's default fills in only when the session has no level).
 */
export function switchThinking(
	model: ModelBrowserEntry,
	pending: string | undefined,
	configured: string,
): SwitchThinking {
	const { steps, disabled } = stepsOf(model);
	if (disabled !== undefined) return { steps, value: "off", disabled };
	return { steps, value: stepFor(model, steps, pendingFor(model, pending) ?? configured) };
}

/** The level to send with a pick: `pending` fitted to the picked model, or undefined (the server resolves it) when untouched, when it does not apply to the model, or when the model has no effort to pick. */
export function pendingSwitchLevel(
	model: ModelBrowserEntry,
	pending: string | undefined,
): string | undefined {
	const level = pendingFor(model, pending);
	if (level === undefined) return undefined;
	const { steps, disabled } = stepsOf(model);
	return disabled === undefined ? stepFor(model, steps, level) : undefined;
}

/** The step one place along the slider, stopping at its ends; undefined when frozen or already there. */
export function stepSwitchLevel(slider: SwitchThinking, delta: -1 | 1): string | undefined {
	if (slider.disabled !== undefined) return undefined;
	const at = slider.steps.indexOf(slider.value);
	const next = slider.steps[Math.max(0, Math.min(slider.steps.length - 1, at + delta))];
	return next === undefined || next === slider.value ? undefined : next;
}
