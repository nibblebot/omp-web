import type { Effort } from "@oh-my-pi/pi-catalog/effort";
import { ModelSearchList } from "../../../web/components/models/ModelSearchList";
import { seedRecentModels } from "../../../web/store/models";
import { browserEntries, pricingStateEntries } from "../../fixtures/models";
import { modelInfos, sessionModel } from "../../fixtures/overlays";
import { defineStory } from "../../registry";
import { setState } from "../../../web/state";

const recentSelectors = modelInfos.slice(1, 3).map((model) => `${model.provider}/${model.id}`);
const accept = async (): Promise<boolean> => true;
const current = `${sessionModel.provider}/${sessionModel.id}`;

export default defineStory({
	id: "models-model-search-list",
	title: "ModelSearchList",
	component: { file: "apps/web/components/models/ModelSearchList.tsx", export: "ModelSearchList" },
	seed: { currentWorkspaceId: "sess_09a41c" },
	variants: [
		{
			name: "Browser loaded",
			description:
				"Recent rows first, one locked row with its reason, the current model marked. Each row shows its per-million price ($in·out); gpt-5.2 is a model the plan includes, so its list price is struck through and marked (included), and gemini-3-pro is free.",
			seed: () => {
				seedRecentModels(recentSelectors);
				setState("modelBrowser", browserEntries);
			},
			render: () => (
				<ModelSearchList
					label="Search models"
					placeholder="Search models"
					currentSelector={current}
					onPick={accept}
					onPicked={() => undefined}
				/>
			),
		},
		{
			name: "Pricing states",
			description:
				"Rows without a rate card to show: included, price varies, pricing unknown and free, beside a list price the plan includes.",
			seed: () => setState("modelBrowser", pricingStateEntries),
			render: () => (
				<ModelSearchList
					label="Search models"
					placeholder="Search models"
					onPick={accept}
					onPicked={() => undefined}
				/>
			),
		},
		{
			name: "Thinking selector",
			description:
				"The highlighted model's thinking levels (auto, off, its efforts) start at the session's level (medium), fitted to that model's efforts, which is what an untouched pick keeps; left and right arrow keys step them. A model with no effort to pick shows why instead.",
			seed: () => {
				seedRecentModels(["anthropic/claude-opus-5-5", "google/gemini-3-pro"]);
				setState("modelBrowser", browserEntries);
				setState("thinkingLevel", "medium" as Effort);
			},
			render: () => (
				<ModelSearchList
					label="Search models"
					placeholder="Search models"
					currentSelector={current}
					thinking
					onPick={accept}
					onPicked={() => undefined}
				/>
			),
		},
		{
			name: "Provider filter",
			description: "The list limited to one provider; the select returns to all providers.",
			seed: () => setState("modelBrowser", browserEntries),
			render: () => (
				<ModelSearchList
					label="Search models"
					placeholder="Search models"
					currentSelector={current}
					initialProvider="anthropic"
					thinking
					onPick={accept}
					onPicked={() => undefined}
				/>
			),
		},
		{
			name: "Empty catalog",
			description: "No model rows at all.",
			render: () => (
				<ModelSearchList
					label="Search models"
					placeholder="Search models"
					onPick={accept}
					onPicked={() => undefined}
				/>
			),
		},
	],
});
