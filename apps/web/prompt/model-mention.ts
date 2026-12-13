/**
 * `^` model mention completion, ported from the SDK editor
 * (pi-coding-agent autocomplete/model-mention.ts): `^` lists models, and after
 * `^provider/model:` the thinking efforts and service-tier speeds that model
 * supports, alone or one of each (`:high`, `:fast`, `:high:fast`). Pure: the
 * caller hands in the browser catalog (`getModelBrowser`, which carries each
 * model's SDK-derived `thinkingEfforts` and `speeds`, and the `scoped` marker of
 * the session's model scope) and the recent list.
 */
import type { ModelBrowserEntry } from "#lib/wire/protocol";
import { formatCtx } from "../usage/model-options";
import { rankModels } from "../usage/model-search";

const MAX_MODEL_MENTION_SUGGESTIONS = 20;
const MAX_SUFFIX_CANDIDATE_MODELS = 3;
/** Model speeds the SDK resolves, in its offer order (`MODEL_SPEEDS` in config/service-tier.ts). */
const MODEL_SPEEDS = ["fast", "ultrafast", "slow", "std"] as const;
/** Concrete efforts `parseEffort` resolves; a typed `:<segment>` in this vocabulary is a fixed effort. */
const MODEL_EFFORTS: Record<string, true> = {
	minimal: true,
	low: true,
	medium: true,
	high: true,
	xhigh: true,
	max: true,
	persistent: true,
};

export interface ModelMentionRow {
	/** Canonical selector inserted after `^`: `provider/id`, plus `:<effort>` and `:<speed>` as picked. */
	value: string;
	/** Context window for a model row; `id · effort · speed` for a suffix row. */
	detail?: string;
}

/** One complete `:<effort>`/`:<speed>` before the fragment being typed. */
type FixedModifier = { kind: "effort"; effort?: string } | { kind: "speed"; speed: string };

/** A trailing suffix step: the fragment typed after the last colon and one complete modifier before it. */
interface MentionSuffix {
	base: string;
	typed: string;
	fixed?: FixedModifier;
}

/**
 * The speed a spelling names: exact, or the one unambiguous abbreviation of
 * two letters or more (`fa` -> fast; `s` names slow and std, so neither).
 */
function parseSpeed(value: string): string | undefined {
	const exact = MODEL_SPEEDS.find((speed) => speed === value);
	if (exact !== undefined || value.length < 2) return exact;
	const matches = MODEL_SPEEDS.filter((speed) => speed.startsWith(value));
	return matches.length === 1 ? matches[0] : undefined;
}

/** The effort or speed a complete `:<segment>` names; `auto` is an effort step that names none. */
function parseModifier(segment: string): FixedModifier | undefined {
	if (segment === "auto") return { kind: "effort" };
	if (Object.hasOwn(MODEL_EFFORTS, segment)) return { kind: "effort", effort: segment };
	const speed = parseSpeed(segment);
	return speed === undefined ? undefined : { kind: "speed", speed };
}

/**
 * Split `provider/id:high:f` at the typed fragment and the complete modifier
 * before it, as the SDK does. A colon inside a model id (`qwen3:8b`) is not a
 * suffix because its fragment is not letters.
 */
function splitMentionSuffix(query: string): MentionSuffix | undefined {
	const colon = query.lastIndexOf(":");
	if (colon <= 0) return undefined;
	const typed = query.slice(colon + 1).toLowerCase();
	if (!/^[a-z]*$/.test(typed)) return undefined;
	const base = query.slice(0, colon);
	const previous = base.lastIndexOf(":");
	const fixed = previous > 0 ? parseModifier(base.slice(previous + 1).toLowerCase()) : undefined;
	return fixed === undefined ? { base, typed } : { base: base.slice(0, previous), typed, fixed };
}

/**
 * Model rows for the text after `^`. Provider model ids may contain a colon or
 * end in a level or speed name (`qwen3:8b`, `glm-4.7:max`), so literal selector
 * matches come before suffix rows, and a suffix row whose selector, or the
 * `:<effort>` selector it dispatches, names an available model is dropped in
 * favour of that model's own row.
 */
export function modelMentionRows(
	query: string,
	models: readonly ModelBrowserEntry[],
	recent: readonly string[],
): ModelMentionRow[] {
	// Chat models the session can use; roles-only kinds (search, tts) and locked rows cannot take a subagent.
	const usable = models.filter((model) => model.locked === undefined);
	const chat = usable.filter((model) => model.kind === "chat");
	// Like the SDK, a session model scope narrows the list; none marked = every usable chat model.
	const pool = models.some((model) => model.scoped) ? chat.filter((model) => model.scoped) : chat;
	const candidates = (text: string) => rankModels(pool, text, recent);
	const modelRow = ({ model, selector }: { model: ModelBrowserEntry; selector: string }) => ({
		value: selector,
		detail: formatCtx(model.contextWindow),
	});

	const suffix = splitMentionSuffix(query);
	if (suffix) {
		const available = new Set(usable.map((model) => `${model.provider}/${model.id}`));
		const fixedEffort = suffix.fixed?.kind === "effort" ? suffix.fixed.effort : undefined;
		const fixedSpeed = suffix.fixed?.kind === "speed" ? suffix.fixed.speed : undefined;
		const suffixRows: ModelMentionRow[] = [];
		// A step matching the typed fragment keeps the list in suffix mode even when it is
		// dropped below as another model's id, so that id still lists as its own row.
		let offered = 0;
		for (const { selector, model } of candidates(suffix.base).slice(
			0,
			MAX_SUFFIX_CANDIDATE_MODELS,
		)) {
			const add = (keyword: string, effort?: string, speed?: string) => {
				if (!keyword.startsWith(suffix.typed)) return;
				offered++;
				// Canonical selector: effort before speed, as the SDK's mention grammar writes them.
				const value = `${selector}${effort === undefined ? "" : `:${effort}`}${speed === undefined ? "" : `:${speed}`}`;
				if (available.has(value)) return;
				const dispatch = effort === undefined ? selector : `${selector}:${effort}`;
				if (dispatch !== selector && available.has(dispatch)) return;
				suffixRows.push({
					value,
					detail: `${model.id}${effort === undefined ? "" : ` · ${effort}`}${speed === undefined ? "" : ` · ${speed}`}`,
				});
			};
			// Efforts, then speeds, as the SDK offers them; the kind already fixed cannot repeat.
			if (suffix.fixed?.kind !== "effort") {
				for (const effort of model.thinkingEfforts ?? []) add(effort, effort, fixedSpeed);
			}
			if (suffix.fixed?.kind !== "speed") {
				for (const speed of model.speeds ?? []) add(speed, fixedEffort, speed);
			}
		}
		if (offered > 0) {
			const lowered = query.toLowerCase();
			const literalRows: ModelMentionRow[] = [];
			for (const row of candidates(query)) {
				if (literalRows.length === MAX_MODEL_MENTION_SUGGESTIONS) break;
				if (row.selector.toLowerCase().includes(lowered)) literalRows.push(modelRow(row));
			}
			const literalValues = new Set(literalRows.map((row) => row.value));
			return [...literalRows, ...suffixRows.filter((row) => !literalValues.has(row.value))].slice(
				0,
				MAX_MODEL_MENTION_SUGGESTIONS,
			);
		}
	}
	return candidates(query).slice(0, MAX_MODEL_MENTION_SUGGESTIONS).map(modelRow);
}
