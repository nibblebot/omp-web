import type { AudioAttachment } from "../../web/prompt/audio";

/** Sample rate, in Hz, of the story clip: low, so the file stays a few kilobytes. */
const SAMPLE_RATE = 8000;

/** A mono 16-bit PCM WAV of a quiet 440 Hz tone, `seconds` long; real audio, so the chip's player plays it. */
function toneWavBase64(seconds: number): string {
	const samples = Math.round(SAMPLE_RATE * seconds);
	const bytes = new Uint8Array(44 + samples * 2);
	const view = new DataView(bytes.buffer);
	const ascii = (offset: number, text: string): void => {
		for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
	};
	ascii(0, "RIFF");
	view.setUint32(4, 36 + samples * 2, true);
	ascii(8, "WAVE");
	ascii(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, 1, true); // mono
	view.setUint32(24, SAMPLE_RATE, true);
	view.setUint32(28, SAMPLE_RATE * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	ascii(36, "data");
	view.setUint32(40, samples * 2, true);
	for (let i = 0; i < samples; i++)
		view.setInt16(
			44 + i * 2,
			Math.round(Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE) * 2000),
			true,
		);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

/** A voice-memo-sized clip as the composer holds it after an attach. */
export const screenAudio: AudioAttachment = {
	type: "audio",
	data: toneWavBase64(2),
	mimeType: "audio/wav",
	name: "standup-notes.wav",
};
