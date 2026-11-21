import { PromptBox } from "../../../../web/components/chat/composer/PromptBox";
import { setPromptInsert, setState } from "../../../../web/state";
import { askFormParams, askFormRequest } from "../../../fixtures/dialogs";
import { screenSessionSeed } from "../../../fixtures/screen";
import { defineStory } from "../../../registry";

export default defineStory({
	id: "chat-composer-prompt-box",
	title: "PromptBox",
	component: { file: "apps/web/components/chat/composer/PromptBox.tsx", export: "PromptBox" },
	seed: screenSessionSeed,
	variants: [
		{
			name: "Ready",
			description: "Idle session with the session process ready for the next prompt.",
			render: () => (
				<div class="ds-frame">
					<PromptBox />
				</div>
			),
		},
		{
			name: "Agent busy",
			description: "A turn is running, so Enter queues the message as a follow-up.",
			seed: { streaming: true, workingIntent: "Running the types check" },
			render: () => (
				<div class="ds-frame">
					<PromptBox />
				</div>
			),
		},
		{
			name: "Agent asks, the draft skips it",
			description:
				"The ask tool's form waits above the composer and the draft is a plain message: Enter sends it, which skips the form, and the notice says so. The session already has the answers changed in the form (the browser reports them as they change and again before the message), so the model gets them with the interruption.",
			seed: () => {
				setState({
					streaming: true,
					workingIntent: "Waiting for your answers",
					uiRequest: askFormRequest("form_65", { ...askFormParams, reportGiven: "story-form-65" }),
				});
				setPromptInsert({ text: "Use Redis, and skip the migration for now", replace: true });
			},
			render: () => (
				<div class="ds-frame">
					<PromptBox />
				</div>
			),
		},
		{
			name: "Starting up",
			description:
				"Connected, but the session process has not reported ready yet; sending is gated.",
			seed: { readyAt: undefined },
			render: () => (
				<div class="ds-frame">
					<PromptBox />
				</div>
			),
		},
		{
			name: "Disconnected",
			seed: { connected: false },
			render: () => (
				<div class="ds-frame">
					<PromptBox />
				</div>
			),
		},
		{
			name: "Switching session",
			description:
				"A session switch is loading (or failed): the composer is disabled, the old session may still be attached underneath.",
			seed: { transcriptPhase: "attaching", transcriptTarget: "dmn_a002" },
			render: () => (
				<div class="ds-frame">
					<PromptBox />
				</div>
			),
		},
	],
});
