import { SecretsDialog } from "../../../../web/components/chat/controls/SecretsDialog";
import { answerCalls } from "../../../session";
import {
	scheduleSecretCalls,
	secretsFixture,
	secretsUnsealedFixture,
} from "../../../fixtures/schedule-secrets";
import { defineStory } from "../../../registry";

export default defineStory({
	id: "chat-controls-secrets-dialog",
	title: "SecretsDialog",
	component: {
		file: "apps/web/components/chat/controls/SecretsDialog.tsx",
		export: "SecretsDialog",
	},
	tabs: true,
	variants: [
		{
			name: "Saved and session-only",
			description:
				"Saved secrets list their @s: ids and update time; a session-only secret lists as #n. The add form's value field is the only place a value is entered and it is never shown again.",
			seed: () => answerCalls(scheduleSecretCalls()),
			render: (ctx) => <SecretsDialog onClose={ctx.close} />,
		},
		{
			name: "OS keychain unavailable",
			description: "Storage reads agent.db when new writes cannot be sealed.",
			seed: () => answerCalls(scheduleSecretCalls({ secrets: secretsUnsealedFixture })),
			render: (ctx) => <SecretsDialog onClose={ctx.close} />,
		},
		{
			name: "Nothing saved",
			description: "Empty sections and the add form.",
			seed: () =>
				answerCalls(
					scheduleSecretCalls({
						secrets: { ...secretsFixture, saved: [], session: [] },
					}),
				),
			render: (ctx) => <SecretsDialog onClose={ctx.close} />,
		},
		{
			name: "Add with prefilled name",
			description:
				"`/secrets add <name>` opens the dialog with that name ready; the value is typed hidden.",
			seed: () => answerCalls(scheduleSecretCalls()),
			render: (ctx) => <SecretsDialog onClose={ctx.close} initialName="stripe-api-key" />,
		},
		{
			name: "Secret protection off",
			description:
				"With secrets.enabled off, listing still works and the add form names the setting.",
			seed: () =>
				answerCalls(scheduleSecretCalls({ secrets: { ...secretsFixture, canAdd: false } })),
			render: (ctx) => <SecretsDialog onClose={ctx.close} />,
		},
	],
});
