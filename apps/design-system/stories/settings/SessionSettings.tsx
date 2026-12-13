import { SessionSettings } from "../../../web/components/settings/SessionSettings";
import { answerCalls } from "../../session";
import { defineStory } from "../../registry";

export default defineStory({
	id: "settings-session-settings",
	title: "SessionSettings",
	component: {
		file: "apps/web/components/settings/SessionSettings.tsx",
		export: "SessionSettings",
	},
	seed: { currentWorkspaceId: "sess_09a41c" },
	variants: [
		{
			name: "Defaults",
			description:
				"Fast Mode and Ultrafast off; Auto-Retry and Auto-Compact on; sampling follows the saved defaults.",
			seed: {
				fastModeEnabled: false,
				ultrafastModeEnabled: false,
				autoRetryEnabled: true,
				autoCompactionEnabled: true,
				sampling: { temperature: 0.7, topP: 0.95, topK: 40, overrides: {} },
			},
			render: () => <SessionSettings />,
		},
		{
			name: "All overridden",
			description:
				"Ultrafast on (so Fast reads off); Auto-Retry and Auto-Compact off; every sampling parameter overridden.",
			seed: {
				fastModeEnabled: true,
				ultrafastModeEnabled: true,
				autoRetryEnabled: false,
				autoCompactionEnabled: false,
				sampling: {
					temperature: 0.2,
					topP: 0.9,
					topK: 20,
					overrides: { temperature: 0.2, topP: 0.9, topK: 20 },
				},
			},
			render: () => <SessionSettings />,
		},
		{
			name: "Fast Mode unsupported",
			description:
				"The model has no fast mode: switching Fast Mode on answers unsupported and the error banner shows.",
			seed: () => answerCalls({ setFastMode: () => false }),
			render: () => <SessionSettings />,
		},
		{
			name: "Ultrafast unsupported",
			description:
				"The model has no Ultrafast tier: switching Ultrafast on answers unsupported and the error banner shows.",
			seed: () => answerCalls({ setUltrafastMode: () => false }),
			render: () => <SessionSettings />,
		},
	],
});
