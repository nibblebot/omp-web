import type { SettingsItem, SettingsModel } from "#lib/wire/protocol";
import { setState, state } from "../../web/state";
import { answerCalls } from "../session";
import { settingsCalls } from "./settings";

/**
 * The SDK display settings the Appearance sheet owns (APPEARANCE_SDK_SETTINGS), with the
 * labels, descriptions and defaults the SDK ships, so the sheet renders real rows.
 */
const flag = (path: string, label: string, description: string, value: boolean): SettingsItem => ({
	path,
	label,
	description,
	type: "boolean",
	value,
	changed: false,
});

const sdkItems: SettingsItem[] = [
	flag(
		"hideThinkingBlock",
		"Hide Thinking Blocks",
		"Hide thinking blocks in assistant responses",
		false,
	),
	flag(
		"expandThinkingBlocks",
		"Expand Thinking Blocks",
		"Keep finished thinking blocks expanded instead of collapsing them when the turn ends",
		false,
	),
	flag(
		"proseOnlyThinking",
		"Prose Only Thinking",
		"Omit code blocks from thinking summaries and replace them with an ellipsis",
		true,
	),
	{
		path: "display.toolActivity",
		label: "Tool Activity",
		description:
			"How model-initiated tool calls show in the transcript (concise draws one status row per call; the tool-output toggle opens the full card)",
		type: "submenu",
		value: "detailed",
		changed: false,
		options: [
			{
				value: "detailed",
				label: "Detailed",
				description: "Full tool cards with arguments and output previews",
			},
			{
				value: "concise",
				label: "Concise",
				description: "One row per call: time, status, tool and intent; no arguments or output",
			},
			{
				value: "hidden",
				label: "Hidden",
				description: "Hide tool calls and results from the transcript",
			},
		],
	},
	flag("terminal.showImages", "Show Inline Images", "Render images inline in the terminal", true),
	flag(
		"display.usage.enabled",
		"Usage Lines",
		"Show usage under assistant replies; Usage Items picks what they hold",
		true,
	),
	{
		path: "display.usage.items",
		label: "Usage Items",
		description:
			"Turn items draw one line under the answer that ends a turn; request items draw a row under each request",
		type: "multiselect",
		value: ["turn.time", "turn.tokens", "turn.cost"],
		changed: false,
		ordered: false,
		options: [
			{
				value: "turn.time",
				label: "Turn time",
				description: "Prompt to yield, tool calls included",
			},
			{
				value: "turn.tokens",
				label: "Turn tokens",
				description: "Prompt and output tokens of every request",
			},
			{ value: "turn.cost", label: "Turn cost" },
			{ value: "request.stamp", label: "Request time", description: "When the request finished" },
			{ value: "request.delta", label: "Request delta", description: "Prompt to this request (Δ)" },
			{
				value: "request.duration",
				label: "Request duration",
				description: "How long this API call took",
			},
			{
				value: "request.input",
				label: "Request input",
				description: "Prompt tokens, cache writes included",
			},
			{ value: "request.output", label: "Request output" },
			{ value: "request.cache", label: "Request cache", description: "Cache-read tokens" },
			{ value: "request.ttft", label: "Request TTFT", description: "Time to first token" },
			{ value: "request.rate", label: "Request speed", description: "Output tokens per second" },
			{ value: "request.cost", label: "Request cost", description: "What this API call cost" },
		],
	},
	flag(
		"display.cacheMissMarker",
		"Cache Miss Marker",
		"Show a divider after an assistant turn whose request lost (missed) the prompt cache",
		false,
	),
	flag(
		"display.smoothStreaming",
		"Smooth Streaming",
		"Reveal assistant text and streamed tool input smoothly while chunks arrive",
		true,
	),
	{
		path: "display.shimmer",
		label: "Shimmer",
		description: "Animation style for working/loading messages",
		type: "submenu",
		value: "classic",
		changed: false,
		options: [
			{
				value: "classic",
				label: "Classic",
				description: "Soft cosine wave sweeping across the text",
			},
			{
				value: "kitt",
				label: "KITT Scanner",
				description: "Knight Rider 1982 red light bouncing left-right",
			},
			{ value: "disabled", label: "Disabled", description: "No animation; static muted text" },
		],
	},
];

/** A fresh settings model holding every Appearance sheet SDK row at its default. */
export function appearanceSettingsModel(): SettingsModel {
	return {
		revision: 1,
		target: "current-session",
		tabs: [
			{
				id: "appearance",
				label: "Appearance",
				groups: [{ name: "Display", items: structuredClone(sdkItems) }],
			},
		],
	};
}

/**
 * Attach a session (unless the story already has one) whose settings model carries the Appearance
 * sheet's SDK rows; writes stick (`settingsCalls`).
 */
export function seedAppearanceSettings(): void {
	const model = appearanceSettingsModel();
	if (state.currentWorkspaceId === "") setState("currentWorkspaceId", "sess_09a41c");
	setState("settingsModel", model);
	answerCalls(settingsCalls(model));
}
