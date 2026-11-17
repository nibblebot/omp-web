import type { SettingsItem, SettingsOption, SettingsRange } from "#lib/wire/protocol";
import { displayOptionValue } from "./settings";

/**
 * Control selection and value logic for settings rows. Pure functions over the
 * wire model so the row components stay thin views and this stays unit-testable.
 */

export type ControlKind =
	| "toggle"
	| "segmented"
	| "select"
	| "stepper"
	| "number"
	| "text"
	| "secret"
	| "orderedList"
	| "providerLimits"
	| "keyedValues"
	| "json";

/** Longest option label a segmented control may carry before a select pill reads better. */
const SEGMENT_LABEL_MAX = 14;
const SEGMENT_OPTIONS_MAX = 3;

/** Numeric value an option stands for (`default` is the stored -1 sentinel); undefined when not numeric. */
export function numericOptionValue(value: string): number | undefined {
	if (value === "default") return -1;
	const n = Number(value);
	return value.trim() !== "" && Number.isFinite(n) ? n : undefined;
}

/** Options of a submenu or enum item as option objects (enums carry bare values). */
export function itemOptions(item: SettingsItem): SettingsOption[] {
	if (item.options) return item.options;
	return (item.values ?? []).map((value) => ({ value, label: value }));
}

/** A selected label longer than this makes the select too wide to sit beside its help text. */
const WIDE_SELECTED_LABEL = 18;

/** Whether the selected option's label is long enough that its row stacks the select below the text. */
export function hasWideSelection(item: SettingsItem): boolean {
	const selected = displayOptionValue(item, item.value);
	const label = itemOptions(item).find((option) => option.value === selected)?.label ?? selected;
	return label.length > WIDE_SELECTED_LABEL;
}

/** Which control a row shows. Wire types never change; the choice is derived from type, option shape and value. */
export function controlKind(item: SettingsItem): ControlKind {
	switch (item.type) {
		case "boolean":
			return "toggle";
		case "enum": {
			const options = itemOptions(item);
			const short = options.every((o) => o.label.length <= SEGMENT_LABEL_MAX);
			return options.length >= 2 && options.length <= SEGMENT_OPTIONS_MAX && short
				? "segmented"
				: "select";
		}
		case "submenu": {
			const options = item.options ?? [];
			const numeric =
				options.length >= 2 && options.every((o) => numericOptionValue(o.value) !== undefined);
			return numeric ? "stepper" : "select";
		}
		case "text":
			if (item.secret) return "secret";
			if (item.range) return "number";
			// Advanced numeric rows arrive as text; the value type says they are numbers.
			return typeof item.value === "number" ? "number" : "text";
		case "multiselect":
			return "orderedList";
		case "providerLimits":
			return "providerLimits";
		case "record":
			return item.keyedValues ? "keyedValues" : "json";
		case "list":
			return "json";
	}
}

/** Value as a record for provider limits and other object-valued rows; anything else reads as empty. */
export function asRecord(value: unknown): Record<string, unknown> {
	if (value !== null && typeof value === "object" && !Array.isArray(value)) {
		return value as Record<string, unknown>;
	}
	return {};
}

// ---------------------------------------------------------------------------
// Option stepper (numeric submenus): steps through the option list.
// ---------------------------------------------------------------------------

export interface OptionStep {
	/** Text shown between the buttons: the matching option's label, or the raw value when unlisted. */
	text: string;
	/** Option the minus button selects; undefined when there is none. */
	previous?: SettingsOption;
	/** Option the plus button selects; undefined when there is none. */
	next?: SettingsOption;
}

/**
 * Position of a numeric value among the options. A value matches an option
 * numerically (`0.9` is the option `0.90`; -1 is `default`). A value between
 * options (set by hand in config.yml) steps to the nearest option on each side.
 */
export function optionStep(options: SettingsOption[], current: number): OptionStep {
	const index = options.findIndex((o) => numericOptionValue(o.value) === current);
	if (index >= 0) {
		return { text: options[index]!.label, previous: options[index - 1], next: options[index + 1] };
	}
	let previous: SettingsOption | undefined;
	let next: SettingsOption | undefined;
	for (const option of options) {
		const n = numericOptionValue(option.value);
		if (n === undefined || n === -1) continue;
		if (n < current && (!previous || n > numericOptionValue(previous.value)!)) previous = option;
		if (n > current && (!next || n < numericOptionValue(next.value)!)) next = option;
	}
	return { text: String(current), previous, next };
}

// ---------------------------------------------------------------------------
// Typed number (text rows holding a number).
// ---------------------------------------------------------------------------

const UNIT_SUFFIXES: ReadonlyArray<[RegExp, string]> = [
	[/Ms$/, "ms"],
	[/(Sec|Seconds)$/, "s"],
	[/Minutes$/, "min"],
	[/Hours$/, "h"],
	[/Lines$/, "lines"],
];

/** Unit shown after a typed number, inferred from the path suffix (`mcp.startupTimeoutMs` is ms). */
export function numberUnit(path: string): string | undefined {
	const last = path.split(".").at(-1) ?? path;
	return UNIT_SUFFIXES.find(([pattern]) => pattern.test(last))?.[1];
}

/** Parse a typed number. Empty or non-finite input is rejected so a half-typed value never reaches config. */
export function parseNumberInput(raw: string): number | undefined {
	if (raw.trim() === "") return undefined;
	const n = Number(raw);
	return Number.isFinite(n) ? n : undefined;
}

/**
 * Next value for a typed number stepper. Fractions step by 0.1 without float
 * drift. Integers step by a tenth of their order of magnitude, snapped to
 * round values: 5 moves by 1, 420000 (ms) by 10000 to 430000 or 410000.
 */
export function stepNumber(current: number, direction: -1 | 1): number {
	if (!Number.isInteger(current)) return Math.round((current + direction * 0.1) * 1e6) / 1e6;
	const step = 10 ** Math.max(0, Math.floor(Math.log10(Math.abs(current))) - 1);
	if (step === 1) return current + direction;
	return direction > 0
		? (Math.floor(current / step) + 1) * step
		: (Math.ceil(current / step) - 1) * step;
}

// ---------------------------------------------------------------------------
// Ordered list editor (compaction.methodOrder, ordered multiselects).
// ---------------------------------------------------------------------------

export interface OrderedRow {
	option: SettingsOption;
	/** Position in the stored order when enabled; undefined when off. */
	rank?: number;
}

/** Rows in display order: enabled entries in stored order, then the remaining options in declared order. */
export function orderedRows(options: SettingsOption[], selected: string[]): OrderedRow[] {
	const byValue = new Map(options.map((o) => [o.value, o]));
	const rows: OrderedRow[] = [];
	selected.forEach((value, index) => {
		const option = byValue.get(value);
		if (option) rows.push({ option, rank: index });
	});
	for (const option of options) {
		if (!selected.includes(option.value)) rows.push({ option });
	}
	return rows;
}

/** Move one enabled entry by `direction` within the stored order; the list is returned unchanged at an edge. */
export function moveSelected(selected: string[], value: string, direction: -1 | 1): string[] {
	const from = selected.indexOf(value);
	const to = from + direction;
	if (from < 0 || to < 0 || to >= selected.length) return selected;
	const next = [...selected];
	[next[from], next[to]] = [next[to]!, next[from]!];
	return next;
}

/** Move one enabled entry so it lands before the entry at `insertBefore` (an index into the current order; `selected.length` = last). */
export function reorderSelected(selected: string[], value: string, insertBefore: number): string[] {
	const from = selected.indexOf(value);
	if (from < 0) return selected;
	const next = [...selected];
	next.splice(from, 1);
	const to = from < insertBefore ? insertBefore - 1 : insertBefore;
	if (to === from) return selected;
	next.splice(to, 0, value);
	return next;
}

/** Enable an entry (appended last) or disable it (removed, others keep their order). */
export function toggleSelected(selected: string[], value: string): string[] {
	if (selected.includes(value)) return selected.filter((v) => v !== value);
	return [...selected, value];
}

// ---------------------------------------------------------------------------
// JSON field (records and lists).
// ---------------------------------------------------------------------------

export type JsonParse = { ok: true; value: unknown } | { ok: false; error: string };

/** Parse a JSON field draft, requiring the shape the row holds (array for lists, object for records). */
export function parseJsonDraft(raw: string, type: "list" | "record"): JsonParse {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch (error) {
		return {
			ok: false,
			error: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
	if (type === "list") {
		return Array.isArray(value)
			? { ok: true, value }
			: { ok: false, error: "Expected a JSON list" };
	}
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? { ok: true, value }
		: { ok: false, error: "Expected a JSON object" };
}

// ---------------------------------------------------------------------------
// Provider limits (providers.maxInFlightRequests).
// ---------------------------------------------------------------------------

/** Provider limits record after one provider's input changes; an empty input removes that provider's limit. */
export function applyProviderLimit(
	current: Record<string, unknown>,
	provider: string,
	raw: string,
): Record<string, unknown> {
	const next = { ...current };
	const n = parseNumberInput(raw);
	if (raw.trim() === "") delete next[provider];
	else next[provider] = n ?? raw;
	return next;
}

// ---------------------------------------------------------------------------
// Bounded number (rows with a `range`, such as find.hitThreshold).
// ---------------------------------------------------------------------------

/** Whether `n` lies inside the row's range: a number the SDK would accept. */
export function inRange(n: number, range: SettingsRange): boolean {
	return (range.minExclusive ? n > range.min : n >= range.min) && n <= range.max;
}

/**
 * Next value for a bounded stepper, or undefined at an edge. An unset row steps from its
 * placeholder (the value the SDK uses meanwhile). The result is rounded to the step's
 * precision so repeated steps never drift, and is never outside the range.
 */
export function stepInRange(
	current: number | undefined,
	direction: -1 | 1,
	range: SettingsRange,
): number | undefined {
	const from = current ?? Number(range.placeholder);
	if (!Number.isFinite(from)) return undefined;
	const next = Math.round((from + direction * range.step) * 1e6) / 1e6;
	if (inRange(next, range)) return next;
	// Overshooting an edge lands on the bound itself when the bound is valid.
	const bound = direction < 0 ? range.min : range.max;
	return !(direction < 0 && range.minExclusive) && bound !== from && inRange(bound, range)
		? bound
		: undefined;
}

// ---------------------------------------------------------------------------
// Name-to-value record editor (task.agentPrewalkAuto and its sibling records).
// ---------------------------------------------------------------------------

/** Entries of a name-to-value record in stored order; non-string values read as blank. */
export function keyedEntries(value: unknown): Array<[string, string]> {
	return Object.entries(asRecord(value)).map(([key, entry]) => [
		key,
		typeof entry === "string" ? entry : "",
	]);
}

/**
 * Record after adding or changing one entry, or an error message when the name or value
 * is blank or the name is already listed (`replacing` names the row being renamed or
 * edited). The SDK trims values and folds on/off spellings; the session does the same,
 * so this only refuses what the session would.
 */
export function withKeyedEntry(
	record: Record<string, string>,
	name: string,
	value: string,
	replacing?: string,
): { ok: true; record: Record<string, string> } | { ok: false; error: string } {
	const key = name.trim();
	const text = value.trim();
	if (key === "") return { ok: false, error: "Enter a name." };
	if (text === "") return { ok: false, error: "Enter on, off or a model pattern." };
	if (key !== replacing && Object.hasOwn(record, key))
		return { ok: false, error: `${key} is already listed.` };
	const next: Record<string, string> = {};
	let placed = false;
	for (const [existing, entry] of Object.entries(record)) {
		if (existing === replacing) {
			next[key] = text;
			placed = true;
		} else next[existing] = entry;
	}
	if (!placed) next[key] = text;
	return { ok: true, record: next };
}

/** Record without one entry. */
export function withoutKeyedEntry(
	record: Record<string, string>,
	name: string,
): Record<string, string> {
	return Object.fromEntries(Object.entries(record).filter(([key]) => key !== name));
}
