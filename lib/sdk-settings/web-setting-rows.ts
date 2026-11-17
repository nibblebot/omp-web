import type { SettingsOption } from "#lib/wire/protocol";

/**
 * Settings the SDK registers without `ui` metadata, shown on the web anyway. The SDK's
 * own rows come from its settings host; a path listed here gets its tab, group, label,
 * description and control from this table, and buildSettingsModel merges it so the row
 * behaves like any SDK row (scope, source, reset, search, write path). A path the SDK
 * later gives `ui` metadata is shown from the SDK's metadata instead;
 * lib/sdk-settings/test/web-setting-rows.test.ts fails until the entry is removed here.
 *
 * Writes validate here exactly as the SDK validates a configured value, so a bad value is
 * refused before it reaches config.yml.
 */

/** A number held in a closed or half-open range; unset keeps the SDK's built-in value. */
export interface WebNumberControl {
	kind: "number";
	min: number;
	max: number;
	/** The lower bound itself is invalid ("above 0"). */
	minExclusive?: boolean;
	/** Step of the stepper buttons. */
	step: number;
	/** Shown in the empty field: the value the SDK uses while the row is unset. */
	placeholder: string;
}

/**
 * A record of name to value strings (for example agent name to "on", "off" or a model
 * pattern), edited as rows. `keySource: "agents"` fills the name suggestions with the
 * SDK's bundled subagent names; any name can still be typed.
 */
export interface WebKeyedValuesControl {
	kind: "keyedValues";
	keyLabel: string;
	keySource: "agents";
	valueLabel: string;
	/** Shown in the empty value field. */
	valuePlaceholder: string;
	/** Quick choices for a value; any other non-empty text is a model pattern. */
	valueOptions: readonly SettingsOption[];
}

export type WebSettingControl = WebNumberControl | WebKeyedValuesControl;

export interface WebSettingRow {
	path: string;
	tab: string;
	group: string;
	label: string;
	description: string;
	/** Insert the row after this path in its group; the end of the group when absent or not shown. */
	after?: string;
	control: WebSettingControl;
}

export const WEB_SETTING_ROWS: readonly WebSettingRow[] = [
	{
		path: "find.hitThreshold",
		tab: "tools",
		group: "Find",
		after: "find.verifyModel",
		label: "Find Hit Threshold",
		description:
			"Verified-passage probability, above 0 and up to 1, at or above which find reports a file as a hit and lists a line range. Unset keeps the built-in 0.2, which suits TypeSafe Jev; raise it when the judge model scores unrelated passages high.",
		control: { kind: "number", min: 0, max: 1, minExclusive: true, step: 0.05, placeholder: "0.2" },
	},
	{
		path: "task.agentPrewalkAuto",
		tab: "tasks",
		group: "Subagents",
		label: "Automatic Subagent Prewalk",
		description:
			"Per subagent, let the judge decide for each assignment whether to arm prewalk: the subagent starts on its own model, then hands off at its first edit or write. A value of on hands off to the auto-prewalk target; off disables it; any other text is a model pattern to hand off to. Subagents that already prewalk unconditionally are not judged.",
		control: {
			kind: "keyedValues",
			keyLabel: "Subagent",
			keySource: "agents",
			valueLabel: "Hand-off",
			valuePlaceholder: "on, off or a model pattern",
			valueOptions: [
				{
					value: "on",
					label: "On",
					description: "Judge each assignment; hand off to the auto-prewalk target",
				},
				{ value: "off", label: "Off", description: "Never prewalk this subagent automatically" },
			],
		},
	},
];

const BY_PATH = new Map(WEB_SETTING_ROWS.map((row) => [row.path, row]));

/** The web-owned row for a path, or undefined when the SDK owns it. */
export function webSettingRow(path: string): WebSettingRow | undefined {
	return BY_PATH.get(path);
}

/**
 * Validate a number the way the SDK's `validate` does (a number in range, never text) and
 * return it. Text typed into a field arrives as a string and is parsed first.
 */
export function validateWebNumber(
	row: WebSettingRow,
	control: WebNumberControl,
	value: unknown,
): number {
	const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
	const aboveMin = control.minExclusive
		? (n as number) > control.min
		: (n as number) >= control.min;
	if (typeof n !== "number" || !Number.isFinite(n) || !aboveMin || n > control.max) {
		const lower = control.minExclusive ? `above ${control.min}` : `at least ${control.min}`;
		throw new Error(
			`Invalid ${row.path}: expected a number ${lower}, up to ${control.max}, got ${JSON.stringify(value)}.`,
		);
	}
	return n;
}

/** Spellings of the two switches the SDK reads case-insensitively, folded to their canonical form. */
function canonicalValue(text: string): string {
	const lowered = text.toLowerCase();
	if (lowered === "on" || lowered === "true") return "on";
	if (lowered === "off" || lowered === "false") return "off";
	return text;
}

/**
 * Validate a name-to-value record: a plain object whose names and values are non-blank
 * strings. Names and values are trimmed (the SDK trims a value before reading it) and
 * on/off spellings are folded to "on" and "off". A JSON string is parsed first.
 */
export function validateWebKeyedValues(row: WebSettingRow, value: unknown): Record<string, string> {
	let parsed: unknown = value;
	if (typeof value === "string") {
		try {
			parsed = JSON.parse(value);
		} catch {
			throw new Error(`Invalid record JSON for ${row.path}`);
		}
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
		throw new Error(`Invalid record JSON for ${row.path}`);
	const out: Record<string, string> = {};
	for (const [rawKey, rawValue] of Object.entries(parsed)) {
		const key = rawKey.trim();
		if (key === "") throw new Error(`Invalid ${row.path}: a name is blank.`);
		if (typeof rawValue !== "string" || rawValue.trim() === "")
			throw new Error(`Invalid ${row.path}: "${key}" needs on, off or a model pattern.`);
		if (Object.hasOwn(out, key)) throw new Error(`Invalid ${row.path}: "${key}" is listed twice.`);
		out[key] = canonicalValue(rawValue.trim());
	}
	return out;
}

/** Validated, normalized value for a web-owned row; throws a descriptive Error for a bad one. */
export function validateWebSettingValue(row: WebSettingRow, value: unknown): unknown {
	return row.control.kind === "number"
		? validateWebNumber(row, row.control, value)
		: validateWebKeyedValues(row, value);
}
