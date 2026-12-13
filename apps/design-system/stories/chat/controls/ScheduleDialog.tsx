import { ScheduleDialog } from "../../../../web/components/chat/controls/ScheduleDialog";
import { answerCalls } from "../../../session";
import { scheduledPromptsFixture, scheduleSecretCalls } from "../../../fixtures/schedule-secrets";
import { defineStory } from "../../../registry";

export default defineStory({
	id: "chat-controls-schedule-dialog",
	title: "ScheduleDialog",
	component: {
		file: "apps/web/components/chat/controls/ScheduleDialog.tsx",
		export: "ScheduleDialog",
	},
	tabs: true,
	variants: [
		{
			name: "Two pending prompts",
			description:
				"The dialog lists the prompts the terminal scheduled, when each sends, and a two-click cancel per row; Cancel all appears with two or more.",
			seed: () => answerCalls(scheduleSecretCalls()),
			render: (ctx) => <ScheduleDialog onClose={ctx.close} />,
		},
		{
			name: "One pending prompt",
			description: "A single row hides Cancel all.",
			seed: () =>
				answerCalls(
					scheduleSecretCalls({
						prompts: {
							now: Date.now(),
							prompts: scheduledPromptsFixture().prompts.slice(0, 1),
						},
					}),
				),
			render: (ctx) => <ScheduleDialog onClose={ctx.close} />,
		},
		{
			name: "None pending",
			description: "The empty state names the terminal command that schedules one.",
			seed: () => answerCalls(scheduleSecretCalls({ prompts: { now: Date.now(), prompts: [] } })),
			render: (ctx) => <ScheduleDialog onClose={ctx.close} />,
		},
	],
});
