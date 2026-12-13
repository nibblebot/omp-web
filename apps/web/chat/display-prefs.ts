import type { ToolActivityMode } from "@oh-my-pi/pi-coding-agent/modes/settings";
import type { UsageItem } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/usage-row";
import { settingValue } from "../store/settings";

/**
 * Transcript display preferences, read from the SDK settings model through
 * `settingValue`. Every getter is reactive when called inside a tracking
 * scope (JSX, createMemo, createEffect), so a toggle changes the surface
 * without a reload. Fallbacks are the SDK registry defaults (modes/settings.ts
 * and session/settings.ts), applied until the model loads and in fixture
 * surfaces with no model.
 */
const flag = (path: string, fallback: boolean): boolean => {
	const v = settingValue<boolean>(path);
	return typeof v === "boolean" ? v : fallback;
};

/** hideThinkingBlock: omit thinking blocks from assistant messages. */
export const hideThinkingBlock = (): boolean => flag("hideThinkingBlock", false);
/** expandThinkingBlocks: keep finished thinking blocks open instead of collapsed. */
export const expandThinkingBlocks = (): boolean => flag("expandThinkingBlocks", false);
/** proseOnlyThinking: elide fenced code in thinking with an ellipsis. */
export const proseOnlyThinking = (): boolean => flag("proseOnlyThinking", true);
/** display.toolActivity: how model-initiated tool calls show (`detailed` full cards, `concise` one row per call, `hidden` none). */
export const toolActivity = (): ToolActivityMode => {
	const v = settingValue<string>("display.toolActivity");
	return v === "concise" || v === "hidden" ? v : "detailed";
};
/** display.toolActivity `hidden`: no model-initiated tool call or result draws. */
export const toolActivityHidden = (): boolean => toolActivity() === "hidden";

/** The SDK's display.usage.items default (DEFAULT_USAGE_ITEMS, modes/view-model/overlays/usage-row.ts). */
const DEFAULT_USAGE_ITEMS: readonly UsageItem[] = ["turn.time", "turn.tokens", "turn.cost"];
const NO_USAGE_ITEMS: ReadonlySet<UsageItem> = new Set();
/**
 * display.usage.items while display.usage.enabled is on, else none: the usage facts replies show
 * (the SDK's `usageItems`, modes/settings.ts). The web draws the `request.*` facts its usage row
 * has (turn-usage.ts `usageRowText`) and the `turn.*` facts as the tally under the reply that
 * ends a turn (`formatTurnUsage`).
 */
export const usageItems = (): ReadonlySet<UsageItem> => {
	if (!flag("display.usage.enabled", true)) return NO_USAGE_ITEMS;
	const v = settingValue<UsageItem[]>("display.usage.items");
	return new Set(Array.isArray(v) ? v : DEFAULT_USAGE_ITEMS);
};
/** display.cacheMissMarker: divider after a turn that lost the prompt cache. */
export const cacheMissMarker = (): boolean => flag("display.cacheMissMarker", false);
/** display.shellVisualization: offer the execution visualization on bash cards (the TUI draws bash calls as it by default). */
export const shellVisualization = (): boolean => flag("display.shellVisualization", true);
/** tui.renderEmbeds: draw an `<img>`/`<iframe>` alone on a line of assistant text as an embed (and invite the model to write them). Only a known true draws: nothing loads while the value is unknown. */
export const renderEmbeds = (): boolean => settingValue<boolean>("tui.renderEmbeds") === true;
/** terminal.showImages: render tool-result images inline. */
export const showImages = (): boolean => flag("terminal.showImages", true);
/** display.smoothStreaming: paced reveal of streamed assistant text. */
export const smoothStreaming = (): boolean => flag("display.smoothStreaming", true);

export type ShimmerMode = "classic" | "kitt" | "disabled";
/** display.shimmer: animation style for the working label. */
export const shimmerMode = (): ShimmerMode => {
	const v = settingValue<string>("display.shimmer");
	return v === "kitt" || v === "disabled" ? v : "classic";
};
