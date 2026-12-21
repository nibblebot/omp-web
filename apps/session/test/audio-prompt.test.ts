/**
 * Audio attachments: a clip sent with a prompt reaches the SDK on an idle session (`prompt` options),
 * on a running one (`steer` and `followUp` options, which queue it like any steer), and through the
 * busy fallback, the queued-command drain and `/compact`-held follow-ups. A clip over the
 * per-message limit is refused with a notice and never queued.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { AgentBusyError } from "@oh-my-pi/pi-agent-core";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { MAX_AUDIO_BYTES } from "#lib/wire/audio-limits";
import type { ServerFrame } from "#lib/wire/protocol";
import { createCollabSession } from "../collab-session";
import type { SessionEntry } from "../session-entry";
import { setOnFrameTap } from "../client-delivery";

// The abort row reaches the SDK goal controller through the autonomy adapter, so it is replaced here;
// a mock only applies to modules imported after it, so methods load dynamically (the one case a static import cannot serve).
mock.module("@oh-my-pi/pi-coding-agent/modes/rpc/rpc-goal", () => ({
	RpcGoalController: class {
		constructor(_session: unknown) {}
		async reconcile(): Promise<void> {}
		observe(): void {}
		stopForHostAbort(): void {}
		async beginSessionChange(): Promise<void> {}
		async endSessionChange(_options?: { detachedRun?: boolean }): Promise<void> {}
		async settled(): Promise<void> {}
	},
}));
const { createWebMethods } = await import("../methods");

const clip = { type: "audio", data: "UklGRg==", mimeType: "audio/wav" } as const;
const image = { type: "image", data: "AAAA", mimeType: "image/png" } as const;
/** Base64 text whose decoded size is just over the per-message audio limit. */
const oversized = {
	type: "audio",
	data: "A".repeat(Math.ceil((MAX_AUDIO_BYTES * 4) / 3) + 8),
	mimeType: "audio/mpeg",
} as const;

const frames: ServerFrame[] = [];
setOnFrameTap((frame) => frames.push(frame as ServerFrame));
afterEach(() => {
	frames.length = 0;
});

const errors = (): string[] => frames.flatMap((f) => (f.type === "error" ? [f.error] : []));

interface Calls {
	prompts: Array<{ text: string; options: unknown }>;
	steers: Array<{ text: string; images: unknown; options: unknown }>;
	followUps: Array<{ text: string; images: unknown; options: unknown }>;
}

/** A session recording what the SDK is handed; `busy` makes `prompt` refuse like a streaming turn. */
function fakeSession(busy = false) {
	const calls: Calls = { prompts: [], steers: [], followUps: [] };
	const state = { busy };
	const session = {
		get isStreaming() {
			return state.busy;
		},
		subscribe: () => () => undefined,
		prompt: async (text: string, options?: unknown) => {
			calls.prompts.push({ text, options });
			if (state.busy) throw new AgentBusyError();
		},
		steer: async (text: string, images?: unknown, options?: unknown) => {
			calls.steers.push({ text, images, options });
		},
		followUp: async (text: string, images?: unknown, options?: unknown) => {
			calls.followUps.push({ text, images, options });
		},
		sessionManager: {
			getSessionId: () => "s1",
			getBranch: () => [],
			appendCustomEntry: () => {},
			flush: async () => {},
		},
	};
	return { session: session as unknown as AgentSession, calls, state };
}

function entryWith(session: AgentSession): SessionEntry {
	return {
		handle: "s1",
		cwd: "/tmp",
		session,
		pausedQueue: [],
		queuedCommands: { commands: [], paused: false, draining: false },
		subagentSnapshots: new Map(),
	} as unknown as SessionEntry;
}

function collab() {
	return createCollabSession({
		sessionLocks: { change: (_target, run) => run() },
		config: { idleTimeoutMs: 0 } as never,
		agentDir: "",
		authStorage: {} as never,
		modelRegistry: {} as never,
		settings: {} as never,
		broker: {
			broadcastState: async () => {},
			broadcastAvailableCommands: async () => {},
		} as never,
	});
}

function methodsFor(deps = collab()) {
	return createWebMethods({
		sessionLocks: { change: (_target, run) => run() },
		settings: {} as never,
		authStorage: {} as never,
		collab: deps,
		broker: { broadcastState: async () => {} } as never,
		materializeSession: async () => ({ alreadyPresent: true as const }),
		sessionsDir: "/tmp/fleet-test-sessions",
		cwd: "/tmp/fleet-test-cwd",
		hasCallbackPair: () => false,
	}).methods;
}

/** Methods whose fire-and-forget prompts can be awaited: `prompt` returns before the turn does. */
function methodsWithStartedPrompt() {
	const deps = collab();
	const started: { turn?: Promise<void> } = {};
	const methods = methodsFor({
		...deps,
		fireAndForgetPrompt: (...args) => (started.turn = deps.fireAndForgetPrompt(...args)),
	});
	return { methods, started };
}

describe("audio on an idle session", () => {
	test("prompt hands the clips to session.prompt beside the images", async () => {
		const fake = fakeSession();
		const { methods, started } = methodsWithStartedPrompt();
		await methods.prompt!(entryWith(fake.session), ["transcribe this", [image], [clip]]);
		await started.turn;
		expect(fake.calls.prompts).toEqual([
			{ text: "transcribe this", options: { images: [image], audios: [clip] } },
		]);
	});

	test("an audio-only prompt with no images slot (null on the wire) still carries the clip", async () => {
		const fake = fakeSession();
		const { methods, started } = methodsWithStartedPrompt();
		await methods.prompt!(entryWith(fake.session), ["", null, [clip]]);
		await started.turn;
		expect(fake.calls.prompts).toEqual([
			{ text: "", options: { images: undefined, audios: [clip] } },
		]);
	});
});

describe("audio on a running turn", () => {
	test("steer passes the clips as the SDK's steer option", async () => {
		const fake = fakeSession(true);
		await methodsFor().steer!(entryWith(fake.session), ["listen to this", null, [clip]]);
		expect(fake.calls.steers).toEqual([
			{ text: "listen to this", images: undefined, options: { audios: [clip] } },
		]);
	});

	test("follow-up passes the clips as the SDK's follow-up option", async () => {
		const fake = fakeSession(true);
		await methodsFor().followUp!(entryWith(fake.session), ["after this", [image], [clip]]);
		expect(fake.calls.followUps).toEqual([
			{ text: "after this", images: [image], options: { audios: [clip] } },
		]);
	});

	test("a steer without audio keeps its two-argument shape", async () => {
		const fake = fakeSession(true);
		await methodsFor().steer!(entryWith(fake.session), ["plain", [image]]);
		expect(fake.calls.steers).toEqual([{ text: "plain", images: [image], options: undefined }]);
	});

	test("a prompt the SDK refuses as busy queues with its clips and runs them at turn end", async () => {
		const fake = fakeSession(true);
		const entry = entryWith(fake.session);
		const deps = collab();
		await deps.fireAndForgetPrompt(entry, "/skill:probe hear", undefined, [clip]);
		expect(entry.queuedCommands.commands).toEqual([
			{ text: "/skill:probe hear", images: undefined, audios: [clip] },
		]);
		expect(errors()).toEqual([]);

		fake.state.busy = false;
		fake.calls.prompts.length = 0;
		await deps.drainCommands(entry);
		expect(fake.calls.prompts).toEqual([
			{ text: "/skill:probe hear", options: { images: undefined, audios: [clip] } },
		]);
		expect(entry.queuedCommands.commands).toEqual([]);
	});

	test("queueCommand keeps the clips with the command", async () => {
		const fake = fakeSession(true);
		const entry = entryWith(fake.session);
		await methodsFor().queueCommand!(entry, ["/skill:a", [image], [clip]]);
		expect(entry.queuedCommands.commands).toEqual([
			{ text: "/skill:a", images: [image], audios: [clip] },
		]);
	});
});

describe("audio over the per-message limit", () => {
	test("queueCommand refuses it with a clear error and queues nothing", async () => {
		const fake = fakeSession(true);
		const entry = entryWith(fake.session);
		await expect(
			methodsFor().queueCommand!(entry, ["/skill:a", null, [oversized]]),
		).rejects.toThrow(/audio is too large/i);
		expect(entry.queuedCommands.commands).toEqual([]);
	});

	test("a busy prompt refused with it broadcasts the notice and is not queued", async () => {
		const fake = fakeSession(true);
		const entry = entryWith(fake.session);
		await collab().fireAndForgetPrompt(entry, "/skill:probe", undefined, [oversized]);
		expect(entry.queuedCommands.commands).toEqual([]);
		expect(errors().join("\n")).toMatch(/audio is too large/i);
	});
});
