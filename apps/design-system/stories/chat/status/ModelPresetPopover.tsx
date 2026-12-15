import { ModelPresetPopover } from "../../../../web/components/chat/status/ModelPresetPopover";
import { seedPresetStanding } from "../../../fixtures/models";
import { PopoverAnchor } from "../../../fixtures/popover-anchor";
import { defineStory } from "../../../registry";

const TRIGGER = "segment segment-button preset-segment";

export default defineStory({
	id: "chat-status-model-preset-popover",
	title: "ModelPresetPopover",
	component: {
		file: "apps/web/components/chat/status/ModelPresetPopover.tsx",
		export: "ModelPresetPopover",
	},
	// Fixed-position surfaces from several variants would stack over each other.
	tabs: true,
	variants: [
		{
			name: "Active preset",
			description:
				"Every saved preset with the one the session is on checked; a pick applies it and closes the dropdown. 'No preset (configured roles)' leaves it; 'Manage presets…' opens the Models dialog on its Presets tab.",
			seed: seedPresetStanding({
				names: ["fast", "review-heavy", "scratch"],
				active: "review-heavy",
				current: "review-heavy",
				startup: "review-heavy",
			}),
			render: () => (
				<PopoverAnchor
					label="review-heavy"
					x="start"
					class={TRIGGER}
					popover={ModelPresetPopover}
				/>
			),
		},
		{
			name: "Edited preset",
			description:
				"The session holds unsaved edits to its preset: it stays checked with an edited badge and the chip reads 'review-heavy*'; picking it drops the edits.",
			seed: seedPresetStanding({
				names: ["fast", "review-heavy", "scratch"],
				current: "review-heavy",
				edited: true,
				startup: "review-heavy",
			}),
			render: () => (
				<PopoverAnchor
					label="review-heavy*"
					x="start"
					class={TRIGGER}
					popover={ModelPresetPopover}
				/>
			),
		},
		{
			name: "No preset",
			description:
				"Presets exist but the session is on the configured role models: nothing is checked, the no-preset choice is gone and the chip reads 'no preset'.",
			seed: seedPresetStanding({ names: ["fast", "review-heavy"] }),
			render: () => (
				<PopoverAnchor label="no preset" x="start" class={TRIGGER} popover={ModelPresetPopover} />
			),
		},
		{
			name: "No presets saved",
			description:
				"Nothing saved yet: the chip reads 'presets' and the dropdown only offers 'Manage presets…'.",
			seed: { modelPresets: undefined },
			render: () => (
				<PopoverAnchor label="presets" x="start" class={TRIGGER} popover={ModelPresetPopover} />
			),
		},
	],
});
