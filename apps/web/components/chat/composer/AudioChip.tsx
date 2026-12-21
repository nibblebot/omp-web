import { createMemo, onCleanup, Show, type Component } from "solid-js";
import {
	AUDIO_NOT_SAVED_NOTE,
	audioBlob,
	audioSizeLabel,
	type AudioAttachment,
} from "../../../prompt/audio";
import { AudioLinesIcon, WarningIcon, XIcon } from "../../ui/icons";

/**
 * An audio clip attached to the composer: its name and size, a player to hear it before sending,
 * and a remove button. `unheard` marks a clip the current model cannot take (the model changed
 * after the attach); the chip says so and the send is refused until the clip is removed. The title
 * tells that a reload drops the clip, since drafts never store audio.
 */
export const AudioChip: Component<{
	audio: AudioAttachment;
	/** The session's model no longer takes audio. */
	unheard?: boolean;
	onRemove: () => void;
}> = (props) => {
	// The player reads an object URL, so the base64 text never becomes an attribute; each new URL frees the last.
	const url = createMemo<string>((previous) => {
		if (previous) URL.revokeObjectURL(previous);
		return URL.createObjectURL(audioBlob(props.audio));
	});
	onCleanup(() => URL.revokeObjectURL(url()));
	return (
		<span
			class="attachment-chip attachment-chip--audio"
			classList={{ "attachment-chip--error": props.unheard === true }}
			title={`${props.audio.name}. ${AUDIO_NOT_SAVED_NOTE}`}
		>
			<Show when={props.unheard} fallback={<AudioLinesIcon class="attachment-chip-icon" />}>
				<WarningIcon class="attachment-chip-icon" />
			</Show>
			<span class="attachment-chip-name">{props.audio.name}</span>
			<span class="attachment-chip-meta">{audioSizeLabel(props.audio)}</span>
			<Show when={props.unheard}>
				<span class="attachment-chip-meta">the model does not take audio</span>
			</Show>
			<audio
				class="attachment-chip-player"
				controls
				preload="metadata"
				src={url()}
				aria-label={`Play ${props.audio.name}`}
			/>
			<button
				type="button"
				class="attachment-chip-remove"
				aria-label={`Remove ${props.audio.name}`}
				onClick={() => props.onRemove()}
			>
				<XIcon class="attachment-chip-icon" />
			</button>
		</span>
	);
};
