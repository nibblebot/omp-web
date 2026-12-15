import type { Effort } from "@oh-my-pi/pi-catalog/effort";
import { SessionConfigBar } from "../../../../web/components/chat/status/SessionConfigBar";
import { seedPresetStanding } from "../../../fixtures/models";
import { screenSessionSeed } from "../../../fixtures/screen";
import { defineStory } from "../../../registry";

export default defineStory({
	id: "chat-status-session-config-bar",
	title: "SessionConfigBar",
	component: {
		file: "apps/web/components/chat/status/SessionConfigBar.tsx",
		export: "SessionConfigBar",
	},
	seed: screenSessionSeed,
	variants: [
		{
			name: "Mid-session",
			description: "Opus with high thinking and a healthy context window.",
			render: () => <SessionConfigBar />,
		},
		{
			name: "Thinking off, fresh context",
			description: "Early in a session with reasoning disabled.",
			seed: {
				thinkingLevel: "off",
				contextUsage: { tokens: 4_200, contextWindow: 200_000, percent: 2.1 },
			},
			render: () => <SessionConfigBar />,
		},
		{
			name: "Auto thinking",
			description: "Auto selector active; the chip reads auto.",
			seed: { autoThinking: true, thinkingLevel: "high" as Effort },
			render: () => <SessionConfigBar />,
		},
		{
			name: "Active preset",
			description:
				"Presets saved: the preset chip shows the one the session is on; click opens the preset dropdown.",
			seed: seedPresetStanding({
				names: ["review-heavy", "fast"],
				active: "review-heavy",
				current: "review-heavy",
				startup: "review-heavy",
			}),
			render: () => <SessionConfigBar />,
		},
		{
			name: "Edited preset",
			description:
				"The session holds unsaved edits to its preset: the chip reads review-heavy* and its tooltip says so.",
			seed: seedPresetStanding({
				names: ["review-heavy", "fast"],
				current: "review-heavy",
				edited: true,
				startup: "review-heavy",
			}),
			render: () => <SessionConfigBar />,
		},
		{
			name: "No preset",
			description:
				"Presets exist but the session is on the configured role models: the chip reads no preset.",
			seed: seedPresetStanding({ names: ["review-heavy", "fast"] }),
			render: () => <SessionConfigBar />,
		},
		{
			name: "Near context limit",
			description: "92% of the context window is used; compaction is due soon.",
			seed: {
				contextUsage: { tokens: 184_000, contextWindow: 200_000, percent: 92 },
			},
			render: () => <SessionConfigBar />,
		},
		{
			name: "Plan mode on",
			description:
				"The Plan badge leads the row as a read-only label: plan mode is controlled from the terminal while Plan Mode is in development in the browser.",
			seed: { planModeEnabled: true },
			render: () => <SessionConfigBar />,
		},
		{
			name: "Precise mode on",
			description:
				"Precise mode leads the row as its own badge; clicking it turns precise mode off through the session.",
			seed: { preciseModeEnabled: true },
			render: () => <SessionConfigBar />,
		},
		{
			name: "Session still starting",
			description: "The attached session has not reported ready; the bar shows its starting hint.",
			seed: { readyAt: undefined },
			render: () => <SessionConfigBar />,
		},
	],
});
