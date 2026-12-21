import {
	audioDecodedBytes,
	base64Chars,
	MAX_AUDIO_BYTES,
	totalAudioBytes,
} from "#lib/wire/audio-limits";
import { messageTooLarge, utf8ByteLength } from "#lib/wire/command-limits";
import type { AudioArg } from "#lib/wire/protocol";

/**
 * Audio attachments of the composer: WAV and MP3 clips for a model that takes audio input. The SDK
 * ships both types to the provider as they are, so nothing is transcoded here. Pure functions, so
 * tests drive them without DOM. The payload is never saved with the draft (drafts.ts keeps text,
 * images and file chips only), and a clip a reload would drop says so on its chip.
 */

/** `accept` fragment for the attach picker: WAV and MP3 by type and by extension. */
export const AUDIO_ACCEPT = "audio/wav,audio/mpeg,.wav,.mp3";

/** What the chip tooltip tells about a reload. */
export const AUDIO_NOT_SAVED_NOTE = "Audio clips are not kept in the draft: a reload drops them.";

/** A clip in the composer tray: the wire payload plus the file name its chip shows. */
export type AudioAttachment = AudioArg & { name: string };

/** The model fields the audio gate reads (`Model` of the state frame fits). */
export interface AudioModel {
	provider: string;
	id: string;
	input?: readonly string[];
}

/** Whether the model lists audio among its input types; false while no model is known. */
export function modelAcceptsAudio(model: Pick<AudioModel, "input"> | undefined): boolean {
	return model?.input?.includes("audio") === true;
}

const WAV_TYPE_RE = /^audio\/(wav|x-wav|wave|vnd\.wave)$/;
const MP3_TYPE_RE = /^audio\/(mpeg|mp3|x-mpeg|mpeg3)$/;

/**
 * The wire type of a picked file: `audio/wav` or `audio/mpeg`, from its type or, when the browser
 * reports none (or a generic one), its extension. Undefined for anything else.
 */
export function audioMimeType(name: string, type: string): "audio/wav" | "audio/mpeg" | undefined {
	const lower = type.toLowerCase().split(";", 1)[0]!.trim();
	if (WAV_TYPE_RE.test(lower)) return "audio/wav";
	if (MP3_TYPE_RE.test(lower)) return "audio/mpeg";
	if (lower === "" || lower === "application/octet-stream") {
		const extension = name.toLowerCase().match(/\.(wav|mp3)$/)?.[1];
		if (extension === "wav") return "audio/wav";
		if (extension === "mp3") return "audio/mpeg";
	}
	return undefined;
}

/** Whether a file takes the audio route, so an unsupported audio type is refused by name instead of read as text. */
export function isAudioFile(name: string, type: string): boolean {
	return type.toLowerCase().startsWith("audio/") || audioMimeType(name, type) !== undefined;
}

/** Megabytes as the notices write them: one decimal, never below 0.1. */
function megabytes(bytes: number): string {
	return `${Math.max(0.1, bytes / 1_000_000).toFixed(1)} MB`;
}

/** Refusal for an attach the model cannot hear, or undefined when it takes audio. */
export function audioModelRefusal(model: AudioModel | undefined): string | undefined {
	if (modelAcceptsAudio(model)) return undefined;
	return model
		? `${model.provider}/${model.id} does not take audio. Switch to a model that accepts audio to attach a clip.`
		: "No model is selected yet. Pick a model that accepts audio to attach a clip.";
}

export type AudioValidation =
	| { ok: true; mimeType: "audio/wav" | "audio/mpeg" }
	| { ok: false; reason: string };

/** What the draft already holds: its clips (decoded bytes) and the rest of the message (text bytes plus the images' base64 characters). */
export interface DraftWeight {
	audioBytes: number;
	otherBytes: number;
}

/**
 * Gate for one picked, dropped or pasted clip: a WAV or MP3, a model that takes audio, not empty,
 * within the per-message audio budget together with the clips already attached, and small enough
 * that the whole message (text, images and audio, as base64) still fits one command.
 */
export function validateAudio(
	name: string,
	type: string,
	bytes: number,
	attached: DraftWeight,
	model: AudioModel | undefined,
): AudioValidation {
	const attachedBytes = attached.audioBytes;
	const mimeType = audioMimeType(name, type);
	if (!mimeType)
		return {
			ok: false,
			reason: `"${name}" is not a WAV or MP3 file; audio attaches as WAV or MP3 only.`,
		};
	const refusal = audioModelRefusal(model);
	if (refusal) return { ok: false, reason: refusal };
	if (bytes === 0) return { ok: false, reason: `"${name}" is empty.` };
	if (attachedBytes + bytes > MAX_AUDIO_BYTES)
		return {
			ok: false,
			reason: `"${name}" is too large to send (${megabytes(attachedBytes + bytes)} of audio, over the ${megabytes(MAX_AUDIO_BYTES)} per-message limit). Attach a shorter clip.`,
		};
	if (messageTooLarge(attached.otherBytes, base64Chars(attachedBytes + bytes)))
		return {
			ok: false,
			reason: `"${name}" does not fit in one message with the text and images already attached (the limit is 32 MiB in all). Attach a shorter clip or remove an image.`,
		};
	return { ok: true, mimeType };
}

/** Why a draft's clips cannot be sent now, or undefined: the current model must take audio. */
export function audioSendRefusal(
	audios: readonly AudioAttachment[],
	model: AudioModel | undefined,
): string | undefined {
	if (audios.length === 0) return undefined;
	const refusal = audioModelRefusal(model);
	return refusal ? `${refusal} Remove the attached audio to send without it.` : undefined;
}

/** The draft's weight as the command it becomes: clips on one side, the text and the images' base64 on the other. */
export function draftWeight(
	text: string,
	images: ReadonlyArray<{ data: string }>,
	audios: ReadonlyArray<{ data: string }>,
): DraftWeight {
	let otherBytes = utf8ByteLength(text);
	for (const image of images) otherBytes += image.data.length;
	return { audioBytes: totalAudioBytes(audios), otherBytes };
}

/** The tray's clips for audio the session hands back (a withdrawn or rewound prompt, a queued message), which carries no file names. */
export function restoredAudios(audios: readonly AudioArg[] | undefined): AudioAttachment[] {
	return (audios ?? []).map(({ type, data, mimeType }, i) => ({
		type,
		data,
		mimeType,
		name: `Audio clip ${i + 1}`,
	}));
}

/** Wire form of the tray: file names stay in the browser. */
export function toAudioArgs(audios: readonly AudioAttachment[]): AudioArg[] {
	return audios.map(({ type, data, mimeType }) => ({ type, data, mimeType }));
}

/** Chip size label for a clip. */
export function audioSizeLabel(audio: AudioArg): string {
	const bytes = audioDecodedBytes(audio.data);
	return bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : megabytes(bytes);
}

/** The clip as a Blob, for the chip's player (an object URL, so the base64 text never becomes an attribute). */
export function audioBlob(audio: AudioArg): Blob {
	const binary = atob(audio.data);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return new Blob([bytes], { type: audio.mimeType });
}

/** Bytes per `String.fromCharCode` call when encoding, small enough for any argument limit. */
const BASE64_CHUNK = 0x8000;

/** Base64 payload of a picked clip, read whole. */
export async function readAudioPayload(file: Blob): Promise<string> {
	const bytes = new Uint8Array(await file.arrayBuffer());
	let binary = "";
	for (let i = 0; i < bytes.length; i += BASE64_CHUNK)
		binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK));
	return btoa(binary);
}
