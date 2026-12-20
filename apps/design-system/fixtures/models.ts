import type {
	ModelBrowserEntry,
	ModelPrice,
	ModelPresetDetail,
	ModelPresetEdits,
	ModelPresetState,
	ModelRoleCatalogEntry,
} from "#lib/wire/protocol";
import { setState, type ModelDialogTab } from "../../web/state";
import { openModelDialog, seedRecentModels } from "../../web/store/models";
import { splitRoleValue } from "../../web/usage/model-roles";
import { addCalls, answerCalls } from "../session";
import { modelInfos, modelRoleCatalog } from "./overlays";

/** Service-tier speeds each fixture provider's family realizes, matching what a session reports. */
const speedsByProvider: Record<string, string[]> = {
	anthropic: ["fast", "std"],
	openai: ["fast", "ultrafast", "slow", "std"],
	google: ["fast", "slow", "std"],
};

/** Per-million prices of the fixture models: two list prices, one the plan includes (struck through), one free. */
const pricesByModel: Record<string, ModelPrice> = {
	"claude-opus-5-5": { in: "5", out: "25" },
	"claude-sonnet-5-5": { in: "3", out: "15" },
	"claude-haiku-5-5": { in: "1", out: "5" },
	"gpt-5.2": { in: "1.75", out: "14", included: true },
	"gemini-3-pro": { status: "free" },
};

/** Browser rows: every fixture model with its price, thinking efforts and service-tier speeds, row 3 locked to show the disabled state. */
export const browserEntries: ModelBrowserEntry[] = modelInfos.map((model, index) => {
	const speeds = speedsByProvider[model.provider];
	return {
		provider: model.provider,
		id: model.id,
		kind: model.kind,
		contextWindow: model.contextWindow,
		reasoning: model.reasoning,
		...(pricesByModel[model.id] ? { price: pricesByModel[model.id] } : {}),
		thinkingEfforts: model.thinking ? [...model.thinking.efforts] : undefined,
		// A model with its own default effort, which a switch applies only when the session has no level.
		...(model.id === "gpt-5.2" ? { thinkingDefault: "low" } : {}),
		...(speeds ? { speeds: [...speeds] } : {}),
		...(index === 3 ? { locked: "credentials" as const } : {}),
	};
});
/** Rows for the pricing states a rate card cannot show: included without a card, variable, unknown, free. */
export const pricingStateEntries: ModelBrowserEntry[] = [
	{
		provider: "omp",
		id: "pass-included",
		kind: "chat",
		contextWindow: 200_000,
		reasoning: true,
		price: { status: "included" },
	},
	{
		provider: "router",
		id: "metered-variable",
		kind: "chat",
		contextWindow: 128_000,
		reasoning: false,
		price: { status: "variable" },
	},
	{
		provider: "local",
		id: "unpriced-unknown",
		kind: "chat",
		contextWindow: 32_000,
		reasoning: false,
		price: { status: "unknown" },
	},
	{
		provider: "local",
		id: "open-weights-free",
		kind: "chat",
		contextWindow: 32_000,
		reasoning: false,
		price: { status: "free" },
	},
	{
		provider: "omp",
		id: "pass-list-price",
		kind: "chat",
		contextWindow: 1_000_000,
		reasoning: true,
		price: { in: "10", out: "40", included: true },
	},
];
const recentSelectors = modelInfos.slice(1, 3).map((model) => `${model.provider}/${model.id}`);

/** Matches the fixture role catalog exactly, so it reads as the active preset. */
export const heavy: ModelPresetDetail = {
	name: "heavy",
	source: "global",
	modelRoles: {
		default: "anthropic/claude-opus-5-5:high",
		smol: "anthropic/claude-haiku-5-5",
		plan: "openai/gpt-5.2:medium",
	},
	defaultThinkingLevel: "high",
};
/** Differs from the live roles in the default, plan and slow roles, and unsets commit, which is assigned now. */
export const fast: ModelPresetDetail = {
	name: "fast",
	source: "global",
	modelRoles: {
		default: "anthropic/claude-sonnet-5-5",
		smol: "anthropic/claude-haiku-5-5",
		plan: "openai/gpt-5.2:low",
		slow: "google/gemini-3-pro:high",
	},
	unsetRoles: ["commit"],
	defaultThinkingLevel: "low",
};
export const shared: ModelPresetDetail = {
	name: "shared",
	source: "project",
	modelRoles: {
		default: "anthropic/claude-sonnet-5-5",
		smol: "anthropic/claude-haiku-5-5",
	},
};
export const ciFlag: ModelPresetDetail = {
	name: "ci-flag",
	source: "overlay",
	modelRoles: { default: "openai/gpt-5.2:minimal" },
};
export const broken: ModelPresetDetail = {
	name: "broken",
	source: "global",
	modelRoles: {},
	invalid: 'modelRoles.default: expected "provider/model", got 42',
};

/** The session's unsaved edits to `heavy`: plan at a higher level and slow unset. */
export const heavyEdits: ModelPresetEdits = {
	roles: { plan: "openai/gpt-5.2:high", slow: null },
};

/** What a session says when it leaves its preset for the configured roles. */
const LEFT_PRESET = "Left model preset; on config roles (anthropic/claude-opus-5-5 · high)";

/**
 * Seed where the session stands on presets and answer the preset dropdown's picks as a session
 * does: a switch puts it on the preset (and new sessions), leaving puts it on none.
 */
export function seedPresetStanding(standing: ModelPresetState): () => void {
	return () => {
		addCalls({
			applyModelPreset: (args) => {
				const name = String(args[0]);
				setState({
					modelPresets: { names: standing.names, active: name, current: name, startup: name },
				});
				return { applied: name, warnings: [] };
			},
			clearModelPreset: () => {
				setState({ modelPresets: { names: standing.names } });
				return { cleared: true, message: LEFT_PRESET };
			},
		});
		setState({ modelPresets: structuredClone(standing) });
	};
}

/** The fixture role catalog as the session reports it while it holds `edits` to its preset. */
function catalogWith(edits: ModelPresetEdits | undefined): ModelRoleCatalogEntry[] {
	return modelRoleCatalog.map((entry) => {
		const value = edits?.roles?.[entry.role];
		if (value === undefined) return entry;
		if (value === null)
			return {
				...entry,
				provider: undefined,
				id: undefined,
				thinkingLevel: undefined,
				value: undefined,
			};
		const { model, level } = splitRoleValue(value);
		const [provider, id] = model.split("/");
		return { ...entry, provider, id, thinkingLevel: level, value };
	});
}

export interface DialogSeed {
	tab: ModelDialogTab;
	role?: string;
	presets?: ModelPresetDetail[];
	/** The preset the session is on (and new sessions start on); none when absent. */
	active?: string;
	/** The session's unsaved edits to `active`. */
	edits?: ModelPresetEdits;
}

/** Real store actions: the dialog opens through `openModelDialog`, which loads the fake session's answers. */
export function seedDialog({ tab, role, presets = [], active, edits }: DialogSeed): () => void {
	return () => {
		const names = presets.map((preset) => preset.name).sort();
		const standing =
			active === undefined
				? { names }
				: edits === undefined
					? { names, active, current: active, startup: active }
					: { names, current: active, edited: true as const, startup: active };
		answerCalls({
			getModelBrowser: () => browserEntries,
			getModelPresets: () => ({ ...standing, presets, ...(edits ? { edits } : {}) }),
			applyModelPreset: (args) => ({ applied: args[0], warnings: [] }),
			clearModelPreset: () => ({ cleared: true, message: LEFT_PRESET }),
			saveModelPreset: (args) => ({ message: `Saved preset "${args[0]}".` }),
			deleteModelPreset: () => ({ result: "deleted" }),
		});
		setState({
			modelRoleCatalog: catalogWith(edits),
			modelRoleStorage: active === undefined ? "global" : "session",
			thinkingSelectors: ["off", "low", "medium", "high", "xhigh"],
			modelPresets: names.length > 0 ? standing : undefined,
		});
		seedRecentModels(recentSelectors);
		openModelDialog(tab, role);
	};
}
