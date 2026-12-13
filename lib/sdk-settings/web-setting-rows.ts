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

/** A boolean switch; unset keeps the SDK's built-in value. */
export interface WebBooleanControl {
	kind: "boolean";
}

/** A list of strings edited as JSON; blank entries are dropped and anything else is kept. */
export interface WebStringListControl {
	kind: "list";
}

/**
 * A record of name to value strings (for example agent name to "on", "off" or a model
 * pattern), edited as rows. `keySource: "agents"` fills the name suggestions with the
 * SDK's bundled subagent names; any name can still be typed.
 */
export interface WebKeyedValuesControl {
	kind: "keyedValues";
	keyLabel: string;
	/** Source of the name suggestions; absent leaves the name free-form with none. */
	keySource?: "agents";
	valueLabel: string;
	/** Shown in the empty value field. */
	valuePlaceholder: string;
	/**
	 * Quick choices for a value. Without `strictOptions` any other non-empty text is a
	 * model pattern; with it a value must be one of these (an unambiguous prefix works).
	 */
	valueOptions: readonly SettingsOption[];
	/** Refuse a value that is not one of `valueOptions` instead of keeping it as free text. */
	strictOptions?: boolean;
}

export type WebSettingControl =
	| WebNumberControl
	| WebBooleanControl
	| WebStringListControl
	| WebKeyedValuesControl;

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
	{
		path: "compaction.summaryMaxTokens",
		tab: "context",
		group: "Compaction",
		after: "compaction.thresholdTokens",
		label: "Compaction Summary Budget",
		description:
			"Output-token budget for each regular compaction summary. Unset uses 80% of the compaction reserve, capped at 16384; a value above the summarizer's output limit is capped to it.",
		control: { kind: "number", min: 1, max: 1_000_000, step: 1024, placeholder: "16384" },
	},
	{
		path: "autolearn.maxTurns",
		tab: "memory",
		group: "Auto-Learn",
		after: "autolearn.autoContinue",
		label: "Capture Turn Limit",
		description:
			"Model requests one detached Auto-Learn capture may make before it stops, 1 or more. A repeated tool call can stop it earlier. Unset keeps 10.",
		control: { kind: "number", min: 1, max: 1000, step: 1, placeholder: "10" },
	},
	{
		path: "eval.envPassthrough.names",
		tab: "shell",
		group: "Eval & Runtimes",
		after: "python.interpreter",
		label: "Eval Environment Names",
		description:
			"Extra environment variable names Python eval kernels inherit, one per entry. Provider API keys stay blocked. Blank entries are ignored, and a running kernel restarts when the list changes.",
		control: { kind: "list" },
	},
	{
		path: "eval.envPassthrough.prefixes",
		tab: "shell",
		group: "Eval & Runtimes",
		after: "eval.envPassthrough.names",
		label: "Eval Environment Prefixes",
		description:
			"Environment variable name prefixes Python eval kernels inherit, one per entry, such as MY_APP_. Blank entries are ignored, and a running kernel restarts when the list changes.",
		control: { kind: "list" },
	},
	{
		path: "mcp.allowedServers",
		tab: "tools",
		group: "Discovery & MCP",
		after: "mcp.enableProjectConfig",
		label: "Allowed MCP Servers",
		description:
			"When set, only MCP servers with these names load in a new session; every other discovered server is skipped. An empty list loads every server.",
		control: { kind: "list" },
	},
	{
		path: "task.maxEffortByModel",
		tab: "tasks",
		group: "Subagents",
		after: "task.maxEffort",
		label: "Per-Model Effort Ceiling",
		description:
			"Per model pattern, the highest reasoning effort a subagent may use. The longest pattern occurring in the model's provider/id wins, case-insensitively. Unset keeps Maximum Per-Spawn Effort for every model.",
		control: {
			kind: "keyedValues",
			keyLabel: "Model pattern",
			valueLabel: "Ceiling",
			valuePlaceholder: "minimal, low, medium, high, xhigh or max",
			valueOptions: [
				{ value: "minimal", label: "Min", description: "Very brief reasoning (~1k tokens)" },
				{ value: "low", label: "Low", description: "Light reasoning (~2k tokens)" },
				{ value: "medium", label: "Medium", description: "Moderate reasoning (~8k tokens)" },
				{ value: "high", label: "High", description: "Deep reasoning (~16k tokens)" },
				{ value: "xhigh", label: "Xhigh", description: "Extended reasoning (~32k tokens)" },
				{ value: "max", label: "Max", description: "Maximum reasoning the model supports" },
			],
			strictOptions: true,
		},
	},
	{
		path: "launch.ownerNotifications",
		tab: "tools",
		group: "Available Tools",
		after: "launch.enabled",
		label: "Service Owner Notifications",
		description:
			"Notify a session when a service it started or adopted exits or asks for attention. Off keeps services in proc:// without session events; a service started with an explicit notify pattern still reports.",
		control: { kind: "boolean" },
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
 * on/off spellings are folded to "on" and "off". A JSON string is parsed first. With
 * `strictOptions` a value must name one of the control's options, exactly or by an
 * unambiguous prefix of at least two characters, and is stored under its canonical value.
 */
export function validateWebKeyedValues(
	row: WebSettingRow,
	control: WebKeyedValuesControl,
	value: unknown,
): Record<string, string> {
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
		const text = rawValue.trim();
		if (control.strictOptions) {
			const canonical = canonicalOptionValue(control.valueOptions, text);
			if (canonical === undefined)
				throw new Error(
					`Invalid ${row.path}: "${key}" needs ${control.valueOptions.map((option) => option.value).join(", ")}.`,
				);
			out[key] = canonical;
		} else {
			out[key] = canonicalValue(text);
		}
	}
	return out;
}

/** The option a value names, exactly or by an unambiguous prefix of at least two characters. */
function canonicalOptionValue(
	options: readonly SettingsOption[],
	text: string,
): string | undefined {
	if (options.some((option) => option.value === text)) return text;
	if (text.length < 2) return undefined;
	const matches = options.filter((option) => option.value.startsWith(text));
	return matches.length === 1 ? matches[0].value : undefined;
}

/** Validate a boolean the SDK would store. Text "true"/"false" is accepted from typed input. */
export function validateWebBoolean(row: WebSettingRow, value: unknown): boolean {
	if (value === true || value === "true") return true;
	if (value === false || value === "false") return false;
	throw new Error(`Invalid ${row.path}: expected true or false, got ${JSON.stringify(value)}.`);
}

/**
 * Validate a string list: a JSON array of strings. A JSON string is parsed first; entries
 * are trimmed and blank entries dropped, the way the SDK ignores blank entries.
 */
export function validateWebStringList(row: WebSettingRow, value: unknown): string[] {
	let parsed: unknown = value;
	if (typeof value === "string") {
		try {
			parsed = JSON.parse(value);
		} catch {
			throw new Error(`Invalid list JSON for ${row.path}`);
		}
	}
	if (!Array.isArray(parsed)) throw new Error(`Invalid list JSON for ${row.path}`);
	const out: string[] = [];
	for (const entry of parsed) {
		if (typeof entry !== "string")
			throw new Error(`Invalid ${row.path}: every entry must be text.`);
		const trimmed = entry.trim();
		if (trimmed !== "") out.push(trimmed);
	}
	return out;
}

/** Validated, normalized value for a web-owned row; throws a descriptive Error for a bad one. */
export function validateWebSettingValue(row: WebSettingRow, value: unknown): unknown {
	switch (row.control.kind) {
		case "number":
			return validateWebNumber(row, row.control, value);
		case "boolean":
			return validateWebBoolean(row, value);
		case "list":
			return validateWebStringList(row, value);
		case "keyedValues":
			return validateWebKeyedValues(row, row.control, value);
	}
}
