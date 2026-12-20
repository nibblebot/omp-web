/**
 * Audio attachments of one prompt: WAV and MP3 clips the browser composer sends for a model that
 * takes audio input. The SDK ships those two types to the provider as they are (no transcoding);
 * its own inline cap is 50 MiB per recording and 20 minutes, far above what one browser command can
 * carry, so the command size is the limit that binds here.
 */

/**
 * Total decoded audio bytes one message may carry. Base64 grows a clip by a third, so 20 MB rides as
 * about 26.7 MB inside the 32 MiB command cap (`MAX_COMMAND_BYTES`). That leaves room for the text
 * but not for a full-size image beside it, so the composer also checks the whole message against the
 * command cap (`messageTooLarge`) when it attaches and when it sends. The composer refuses an attach
 * that would pass this limit; the session refuses a queued message over it, so a message the
 * composer accepted is never refused by the queue holding it.
 */
export const MAX_AUDIO_BYTES = 20_000_000;

/** Base64 characters of `bytes` raw bytes. */
export function base64Chars(bytes: number): number {
	return 4 * Math.ceil(bytes / 3);
}

/** Audio types the composer attaches: the SDK's native Responses and Chat Completions inputs, WAV and MP3. */
export const AUDIO_MIME_RE = /^audio\/(wav|mpeg)$/;

/** Decoded byte length of a base64 audio payload, without its `=` padding. */
export function audioDecodedBytes(base64: string): number {
	const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
	return Math.floor((base64.length * 3) / 4) - padding;
}

/** Decoded bytes of every clip in `audios`. */
export function totalAudioBytes(audios: ReadonlyArray<{ data: string }> | undefined): number {
	let bytes = 0;
	for (const audio of audios ?? []) bytes += audioDecodedBytes(audio.data);
	return bytes;
}

/** Refusal text when the clips together pass {@link MAX_AUDIO_BYTES}, or undefined when they fit. */
export function oversizedAudioNotice(
	audios: ReadonlyArray<{ data: string }> | undefined,
): string | undefined {
	if (totalAudioBytes(audios) <= MAX_AUDIO_BYTES) return undefined;
	return `Audio is too large to queue (over ${MAX_AUDIO_BYTES / 1_000_000} MB per message). Attach a shorter clip.`;
}
