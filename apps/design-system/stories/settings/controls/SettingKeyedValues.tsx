import { SettingKeyedValues } from "../../../../web/components/settings/controls/SettingKeyedValues";
import { defineStory } from "../../../registry";

const valueOptions = [
	{
		value: "on",
		label: "On",
		description: "Judge each assignment; hand off to the auto-prewalk target",
	},
	{ value: "off", label: "Off", description: "Never prewalk this subagent automatically" },
];
const keySuggestions = ["designer", "explore", "librarian", "plan", "reviewer", "task"];

export default [
	defineStory({
		id: "settings-control-keyed-values",
		title: "SettingKeyedValues",
		component: {
			file: "apps/web/components/settings/controls/SettingKeyedValues.tsx",
			export: "SettingKeyedValues",
		},
		variants: [
			{
				name: "Entries",
				description:
					"One row per subagent: on, off or a model pattern. The add line suggests unlisted names.",
				render: () => (
					<SettingKeyedValues
						label="Automatic Subagent Prewalk"
						value={{ explore: "off", task: "on", reviewer: "anthropic/claude-haiku-4-5" }}
						keyLabel="Subagent"
						keySuggestions={keySuggestions}
						valueLabel="Hand-off"
						valuePlaceholder="on, off or a model pattern"
						valueOptions={valueOptions}
						onCommit={() => undefined}
					/>
				),
			},
			{
				name: "Empty",
				description: "Nothing set: only the add line shows.",
				render: () => (
					<SettingKeyedValues
						label="Automatic Subagent Prewalk"
						value={{}}
						keyLabel="Subagent"
						keySuggestions={keySuggestions}
						valueLabel="Hand-off"
						valuePlaceholder="on, off or a model pattern"
						valueOptions={valueOptions}
						onCommit={() => undefined}
					/>
				),
			},
			{
				name: "Set by project config",
				description: "Read-only: every field and button is disabled.",
				render: () => (
					<SettingKeyedValues
						label="Automatic Subagent Prewalk"
						value={{ task: "on" }}
						keyLabel="Subagent"
						keySuggestions={keySuggestions}
						valueLabel="Hand-off"
						valuePlaceholder="on, off or a model pattern"
						valueOptions={valueOptions}
						disabled
						onCommit={() => undefined}
					/>
				),
			},
		],
	}),
];
