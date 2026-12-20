import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { base64Chars, MAX_AUDIO_BYTES } from "#lib/wire/audio-limits";
import { MAX_IMAGE_BYTES } from "#lib/wire/image-limits";
import type { AudioArg, ClientCommand } from "#lib/wire/protocol";
import { dispatchInput } from "../../prompt/commands";
import {
	audioBlob,
	audioMimeType,
	audioSendRefusal,
	draftWeight,
	isAudioFile,
	modelAcceptsAudio,
	readAudioPayload,
	restoredAudios,
	toAudioArgs,
	validateAudio,
	type AudioAttachment,
} from "../../prompt/audio";
import { connect, setState } from "../../state";
import {
	FakeWebSocket,
	attached,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
} from "../web.testkit";

const hearing = { provider: "openai", id: "gpt-6.3-astra", input: ["text", "image", "audio"] };
const deaf = { provider: "anthropic", id: "claude-opus-5-5", input: ["text", "image"] };

describe("audio type gate", () => {
	test("WAV and MP3 are named by their type or, when the browser reports none, their extension", () => {
		expect(audioMimeType("a.wav", "audio/wav")).toBe("audio/wav");
		expect(audioMimeType("a.wav", "audio/x-wav")).toBe("audio/wav");
		expect(audioMimeType("a.mp3", "audio/mpeg")).toBe("audio/mpeg");
		expect(audioMimeType("a.mp3", "audio/mp3")).toBe("audio/mpeg");
		expect(audioMimeType("memo.WAV", "")).toBe("audio/wav");
		expect(audioMimeType("memo.mp3", "application/octet-stream")).toBe("audio/mpeg");
	});

	test("every other audio type is audio but not attachable", () => {
		for (const [name, type] of [
			["a.m4a", "audio/mp4"],
			["a.ogg", "audio/ogg"],
			["a.flac", "audio/flac"],
		] as const) {
			expect(isAudioFile(name, type)).toBe(true);
			expect(audioMimeType(name, type)).toBeUndefined();
		}
		expect(isAudioFile("notes.txt", "text/plain")).toBe(false);
		expect(isAudioFile("clip.mp3", "")).toBe(true);
	});

	test("a model takes audio only when its input lists it", () => {
		expect(modelAcceptsAudio(hearing)).toBe(true);
		expect(modelAcceptsAudio(deaf)).toBe(false);
		expect(modelAcceptsAudio({})).toBe(false);
		expect(modelAcceptsAudio(undefined)).toBe(false);
	});
});

const empty = { audioBytes: 0, otherBytes: 0 };

describe("validateAudio", () => {
	test("accepts a WAV for a model that takes audio and reports the wire type", () => {
		expect(validateAudio("memo.wav", "audio/x-wav", 4000, empty, hearing)).toEqual({
			ok: true,
			mimeType: "audio/wav",
		});
	});

	test("refuses an unsupported audio type by name", () => {
		const result = validateAudio("memo.m4a", "audio/mp4", 4000, empty, hearing);
		expect(result.ok).toBe(false);
		expect(!result.ok && result.reason).toContain("WAV or MP3");
	});

	test("explains a model that does not take audio, naming the model", () => {
		const result = validateAudio("memo.wav", "audio/wav", 4000, empty, deaf);
		expect(result.ok).toBe(false);
		expect(!result.ok && result.reason).toContain("anthropic/claude-opus-5-5 does not take audio");
	});

	test("refuses an empty file", () => {
		const result = validateAudio("memo.wav", "audio/wav", 0, empty, hearing);
		expect(!result.ok && result.reason).toContain("empty");
	});

	test("refuses a clip that passes the per-message budget together with the attached ones", () => {
		expect(validateAudio("a.mp3", "audio/mpeg", MAX_AUDIO_BYTES, empty, hearing).ok).toBe(true);
		const result = validateAudio(
			"b.mp3",
			"audio/mpeg",
			1_000_000,
			{ audioBytes: MAX_AUDIO_BYTES - 999_999, otherBytes: 0 },
			hearing,
		);
		expect(result.ok).toBe(false);
		expect(!result.ok && result.reason).toContain("per-message limit");
	});

	test("refuses a clip that fits the audio budget but not one command beside a full-size image", () => {
		// A 10 MB image is 13.3 MB of base64; 20 MB of audio is 26.7 MB: together over the 32 MiB cap.
		const fullImage = { audioBytes: 0, otherBytes: base64Chars(MAX_IMAGE_BYTES) };
		const result = validateAudio("long.mp3", "audio/mpeg", MAX_AUDIO_BYTES, fullImage, hearing);
		expect(result.ok).toBe(false);
		expect(!result.ok && result.reason).toContain("32 MiB");
		expect(validateAudio("short.mp3", "audio/mpeg", 10_000_000, fullImage, hearing).ok).toBe(true);
	});

	test("sizes a draft as the command it becomes", () => {
		const weight = draftWeight(
			"héllo",
			[{ data: "AAAA" }],
			[{ data: "AAAAAAAA" }, { data: "AAAA" }],
		);
		expect(weight).toEqual({ audioBytes: 9, otherBytes: 6 + 4 });
	});
});

describe("send gate and wire form", () => {
	const clip: AudioAttachment = {
		type: "audio",
		data: "UklGRg==",
		mimeType: "audio/wav",
		name: "m.wav",
	};

	test("a clip waits when the model changed to one without audio", () => {
		expect(audioSendRefusal([clip], hearing)).toBeUndefined();
		expect(audioSendRefusal([clip], deaf)).toContain("Remove the attached audio");
		expect(audioSendRefusal([], deaf)).toBeUndefined();
	});

	test("the wire form drops the file name", () => {
		expect(toAudioArgs([clip])).toEqual([
			{ type: "audio", data: "UklGRg==", mimeType: "audio/wav" },
		]);
	});

	test("restored clips get stable names", () => {
		expect(restoredAudios([{ type: "audio", data: "AA==", mimeType: "audio/mpeg" }])).toEqual([
			{ type: "audio", data: "AA==", mimeType: "audio/mpeg", name: "Audio clip 1" },
		]);
		expect(restoredAudios(undefined)).toEqual([]);
	});

	test("a clip's base64 round-trips through the preview blob", async () => {
		const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => i % 251);
		const data = await readAudioPayload(new Blob([bytes]));
		const blob = audioBlob({ type: "audio", data, mimeType: "audio/mpeg" });
		expect(blob.type).toBe("audio/mpeg");
		expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
	});
});

describe("dispatchInput sends audio as the third argument", () => {
	const clip: AudioArg = { type: "audio", data: "UklGRg==", mimeType: "audio/wav" };

	beforeEach(() => {
		installTransportStubs();
		connect();
		FakeWebSocket.instances.at(-1)!.onopen?.();
		FakeWebSocket.deliver(`{"frame":${JSON.stringify(attached("session-a"))}}`);
		setState({ items: [], streaming: false, uiRequest: null, settingValues: {} });
		posted.length = 0;
	});
	afterEach(() => restoreBrowserGlobals());

	const sent = (): Array<Extract<ClientCommand, { type: "call" }>> =>
		posted.filter(
			(cmd): cmd is Extract<ClientCommand, { type: "call" }> =>
				cmd.type === "call" && ["prompt", "steer", "followUp"].includes(cmd.method),
		);

	// An absent images slot crosses the JSON wire as null.
	test("an idle send is a prompt with the clip after the (absent) images", () => {
		dispatchInput("what is said here", undefined, "enter", [clip]);
		expect(sent().map((cmd) => [cmd.method, cmd.args])).toEqual([
			["prompt", ["what is said here", null, [clip]]],
		]);
	});

	test("a lone . with a clip is a message, never the continue shortcut", () => {
		dispatchInput(".", undefined, "enter", [clip]);
		expect(sent().map((cmd) => cmd.method)).toEqual(["prompt"]);
	});

	test("a send during a running turn steers with the clip, and a follow-up queues it", () => {
		setState("streaming", true);
		dispatchInput("and this", undefined, "enter", [clip]);
		dispatchInput("then this", undefined, "followup", [clip]);
		expect(sent().map((cmd) => cmd.method)).toEqual(["steer", "followUp"]);
		for (const cmd of sent()) expect(cmd.args?.[2]).toEqual([clip]);
	});

	test("a clip alone is a message, and a message without audio keeps its two-argument shape", () => {
		dispatchInput("", undefined, "enter", [clip]);
		dispatchInput("plain", undefined, "enter");
		expect(sent().map((cmd) => cmd.args)).toEqual([
			["", null, [clip]],
			["plain", null],
		]);
	});
});
