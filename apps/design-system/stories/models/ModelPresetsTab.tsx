import type { JSX } from "solid-js";
import { ModelPresetsTab } from "../../../web/components/models/ModelPresetsTab";
import { broken, ciFlag, fast, heavy, heavyEdits, seedDialog, shared } from "../../fixtures/models";
import { defineStory } from "../../registry";

/** The tab fills the dialog's panel: a frame stands in for the Modal's fixed height and surface. */
const Host = (props: { children: JSX.Element }) => (
	<div class="ds-frame ds-frame-column ds-frame-panel">
		<div class="model-dialog-panel">{props.children}</div>
	</div>
);

const render = () => (
	<Host>
		<ModelPresetsTab pane="list" onPane={() => undefined} onClose={() => undefined} />
	</Host>
);

export default defineStory({
	id: "models-model-presets-tab",
	title: "ModelPresetsTab",
	component: {
		file: "apps/web/components/models/ModelPresetsTab.tsx",
		export: "ModelPresetsTab",
	},
	seed: { currentWorkspaceId: "sess_09a41c" },
	variants: [
		{
			name: "Active preset",
			description:
				"The preset the session is on, selected: no row differs from the live roles, new sessions start on it, and Leave preset switches to the configured roles.",
			seed: seedDialog({
				tab: "presets",
				presets: [heavy, fast, shared, ciFlag, broken],
				active: "heavy",
			}),
			render,
		},
		{
			name: "Edited preset",
			description:
				"The session holds unsaved edits to its preset: an edited badge, the edits listed, rows marked where the session differs, Drop edits switches back to the preset as saved and Save edits writes them into it.",
			seed: seedDialog({
				tab: "presets",
				presets: [heavy, fast, shared],
				active: "heavy",
				edits: heavyEdits,
			}),
			render,
		},
		{
			name: "On no preset",
			description:
				"The session is on the configured roles: the first preset is selected, rows that differ show the current model and a role the preset unsets reads unset.",
			seed: seedDialog({ tab: "presets", presets: [fast, heavy, shared] }),
			render,
		},
		{
			name: "Malformed preset",
			description: "The parse error replaces the roles; Activate and Update are disabled.",
			seed: seedDialog({ tab: "presets", presets: [broken, ciFlag, fast] }),
			render,
		},
		{
			name: "No presets",
			seed: seedDialog({ tab: "presets" }),
			render,
		},
	],
});
