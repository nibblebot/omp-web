import { SamplingField } from "../../../../web/components/settings/controls/SamplingField";
import { defineStory } from "../../../registry";

export default [
	defineStory({
		id: "settings-control-sampling-field",
		title: "SamplingField",
		component: {
			file: "apps/web/components/settings/controls/SamplingField.tsx",
			export: "SamplingField",
		},
		variants: [
			{
				name: "Following the saved default",
				description:
					"No session override: the field is empty and the effective value shows as its placeholder.",
				render: () => (
					<SamplingField
						parameter="temperature"
						label="Temperature"
						value={undefined}
						effective={0.7}
					/>
				),
			},
			{
				name: "Overridden",
				description: "A session override is set: the value shows and Default clears it.",
				render: () => (
					<SamplingField parameter="temperature" label="Temperature" value={0.2} effective={0.2} />
				),
			},
			{
				name: "No saved default",
				description: "Neither an override nor a saved setting: the placeholder reads default.",
				render: () => (
					<SamplingField parameter="topK" label="Top K" value={undefined} effective={undefined} />
				),
			},
		],
	}),
];
