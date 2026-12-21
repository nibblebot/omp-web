import { AudioChip } from "../../../../web/components/chat/composer/AudioChip";
import { defineStory } from "../../../registry";
import { screenAudio } from "../../../fixtures/audio";

export default defineStory({
	id: "chat-composer-audio-chip",
	title: "AudioChip",
	component: {
		file: "apps/web/components/chat/composer/AudioChip.tsx",
		export: "AudioChip",
	},
	variants: [
		{
			name: "Attached clip",
			description:
				"A WAV or MP3 for a model that takes audio: name, size, a player to hear it before sending, and a remove button. The tooltip says a reload drops the clip, since drafts never store audio.",
			render: () => (
				<div class="ds-frame">
					<div class="attachment-tray">
						<AudioChip audio={screenAudio} onRemove={() => {}} />
					</div>
				</div>
			),
		},
		{
			name: "Model does not take audio",
			description:
				"The model changed after the attach. The chip turns to the error tone and says so; sending is refused until the clip is removed or a model that takes audio is picked.",
			render: () => (
				<div class="ds-frame">
					<div class="attachment-tray">
						<AudioChip audio={screenAudio} unheard onRemove={() => {}} />
					</div>
				</div>
			),
		},
	],
});
