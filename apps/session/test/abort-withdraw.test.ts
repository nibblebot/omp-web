/**
 * Stop (Esc) on a turn whose model has not answered yet withdraws it as the TUI does: the abort
 * row aborts, then the SDK's own `navigateTree` moves the leaf past the turn's prompt, whose draft
 * the row returns for the composer, and resyncs the rebuilt transcript. Once any output exists
 * (text, reasoning, a tool call, or a tool result) Stop keeps the normal stop path.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import { setOnHistoryTap } from "../client-delivery";
import type { SessionEntry } from "../session-entry";

// The abort row constructs the SDK goal controller; its reconcile is unrelated to this path.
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
// Dynamic import: it must follow the mock above, which a static import would hoist past.
const { createWebMethods } = await import("../methods");

const editorImages = [{ type: "image" as const, data: "aW1n", mimeType: "image/png" }];
let resyncs = 0;
setOnHistoryTap(async () => {
	resyncs += 1;
});
afterEach(() => {
	resyncs = 0;
});

const editorAudio = { type: "audio" as const, data: "UklGRg==", mimeType: "audio/wav" };

interface Options {
	/** Content of the prompt entry on the branch, instead of the plain text. */
	promptContent?: unknown;
	streaming?: boolean;
	messages?: AgentMessage[];
	streamMessage?: AgentMessage | null;
	promptText?: string | null;
	queue?: { steering?: string[]; followUp?: string[] };
}

const user = (text: string): AgentMessage =>
	({ role: "user", content: text, timestamp: 1 }) as unknown as AgentMessage;
const assistant = (content: unknown[]): AgentMessage =>
	({ role: "assistant", content, timestamp: 2 }) as unknown as AgentMessage;
const toolResult = (text: string): AgentMessage =>
	({
		role: "toolResult",
		toolName: "read",
		content: [{ type: "text", text }],
		timestamp: 3,
	}) as unknown as AgentMessage;

function setup(options: Options = {}) {
	const aborts: unknown[] = [];
	const navigations: Array<{ targetId: string; options: unknown }> = [];
	const queue = {
		steering: [...(options.queue?.steering ?? [])],
		followUp: [...(options.queue?.followUp ?? [])],
	};
	const promptText = options.promptText === undefined ? "the question" : options.promptText;
	const branch =
		promptText === null
			? []
			: [
					{
						type: "message",
						id: "u1",
						parentId: null,
						timestamp: new Date(1).toISOString(),
						message: {
							role: "user",
							content: options.promptContent ?? promptText,
							timestamp: 1,
						},
					},
				];
	const session = {
		isStreaming: options.streaming ?? true,
		state: {
			messages: options.messages ?? [user("the question")],
			streamMessage: options.streamMessage ?? null,
		},
		settings: Settings.isolated(),
		sessionManager: {
			getSessionId: () => "sess-abort",
			getBranch: () => branch,
			getEntries: () => [],
		},
		agent: {
			peekLiveSteeredMessages: () => [],
			peekDeliveringMessages: () => [],
			peekSteeringQueue: () => [],
			peekFollowUpQueue: () => [],
		},
		buildTranscriptSessionContext: () => ({ messages: [] }),
		subscribe: () => () => undefined,
		clearQueue: () => ({
			steering: queue.steering.splice(0).map((text) => ({ text })),
			followUp: queue.followUp.splice(0).map((text) => ({ text })),
		}),
		abort: async (abortOptions: unknown) => {
			aborts.push(abortOptions);
			session.isStreaming = false;
		},
		navigateTree: async (targetId: string, navigateOptions: unknown) => {
			navigations.push({ targetId, options: navigateOptions });
			return { cancelled: false, editorText: promptText ?? undefined, editorImages };
		},
	};
	const entry = {
		handle: "s1",
		session,
		pausedQueue: [],
		queuedCommands: { commands: [], paused: false, draining: false },
		subagentSnapshots: new Map(),
	} as unknown as SessionEntry;
	const methods = createWebMethods({
		sessionLocks: { change: (_target, run) => run() },
		settings: Settings.isolated(),
		authStorage: {} as never,
		collab: {} as never,
		broker: {} as never,
		materializeSession: async () => ({ alreadyPresent: true as const }),
		sessionsDir: "/tmp/fleet-test-sessions",
		cwd: "/tmp/fleet-test-cwd",
		hasCallbackPair: () => false,
	}).methods;
	return { entry, aborts, navigations, queue, methods };
}

describe("Stop on an unstarted turn", () => {
	test("withdraws it: aborts, rewinds past the prompt, and returns the draft", async () => {
		const t = setup({ queue: { steering: ["steer me"], followUp: ["follow me"] } });
		const answer = await t.methods.abort!(t.entry, []);
		expect(t.aborts).toHaveLength(1);
		expect(t.navigations).toEqual([
			{ targetId: "u1", options: { summarize: false, requireIdle: true } },
		]);
		expect(answer).toEqual({ withdrawn: true, editorText: "the question", editorImages });
		// The browser follows the withdrawal through the transcript resync.
		expect(resyncs).toBe(1);
		// Stop still holds the queue for Resume queue.
		expect(t.entry.pausedQueue.map((item) => [item.kind, item.message.text])).toEqual([
			["steer", "steer me"],
			["follow-up", "follow me"],
		]);
	});

	test("returns the withdrawn prompt's audio, which the SDK's draft does not carry", async () => {
		const t = setup({
			promptContent: [{ type: "text", text: "the question" }, editorAudio],
		});
		const answer = await t.methods.abort!(t.entry, []);
		expect(answer).toEqual({
			withdrawn: true,
			editorText: "the question",
			editorImages,
			editorAudios: [editorAudio],
		});
	});

	test("a continue shortcut with no prompt on the branch still stops and resyncs", async () => {
		const t = setup({ promptText: null });
		const answer = await t.methods.abort!(t.entry, []);
		expect(t.navigations).toEqual([]);
		expect(resyncs).toBe(1);
		expect(answer).toMatchObject({ withdrawn: true });
	});

	test("a turn that produced text keeps the normal stop path", async () => {
		const t = setup({
			messages: [user("the question"), assistant([{ type: "text", text: "Answering" }])],
		});
		const answer = await t.methods.abort!(t.entry, []);
		expect(t.aborts).toHaveLength(1);
		expect(t.navigations).toEqual([]);
		expect(resyncs).toBe(0);
		expect(answer).toBeUndefined();
	});

	test("whitespace-only assistant text is not output", async () => {
		const t = setup({
			messages: [user("the question"), assistant([{ type: "text", text: "  \n\t" }])],
		});
		await t.methods.abort!(t.entry, []);
		expect(t.navigations).toHaveLength(1);
	});

	test("reasoning, a tool call, a tool result, or a streamed message counts as output", async () => {
		const cases: Options[] = [
			{ messages: [user("q"), assistant([{ type: "thinking", thinking: "hmm" }])] },
			{ messages: [user("q"), assistant([{ type: "toolCall", id: "c1", name: "read" }])] },
			{ messages: [user("q"), toolResult("file body")] },
			{ messages: [user("q")], streamMessage: assistant([{ type: "text", text: "first" }]) },
		];
		for (const options of cases) {
			resyncs = 0;
			const t = setup(options);
			const answer = await t.methods.abort!(t.entry, []);
			expect(t.navigations).toEqual([]);
			expect(resyncs).toBe(0);
			expect(answer).toBeUndefined();
		}
	});

	test("a stop outside a turn leaves the composer alone", async () => {
		const t = setup({ streaming: false, messages: [] });
		const answer = await t.methods.abort!(t.entry, []);
		expect(t.navigations).toEqual([]);
		expect(resyncs).toBe(0);
		expect(answer).toBeUndefined();
	});
});
