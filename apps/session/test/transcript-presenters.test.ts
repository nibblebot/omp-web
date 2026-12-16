/**
 * Extension transcript presenters on the session wire (apps/session/transcript-presenters.ts):
 * live `presentation` on presented events, history `presentations` per frame, and the resync
 * watch. A fake runner stands in for the SDK's: it hands out the presenters the way
 * `getTranscriptPresenters` does (none while `extensionRenderers.transcriptPresenters` is off).
 */

import { afterEach, describe, expect, jest, test } from "bun:test";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { Message } from "@oh-my-pi/pi-ai";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import type {
	TranscriptBlock,
	TranscriptPresenter,
} from "@oh-my-pi/pi-coding-agent/extensibility/extensions/render-types";
import { cfgExtensionTranscriptPresenters } from "@oh-my-pi/pi-coding-agent/extensibility/settings";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session-events";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { notifyTranscriptPresentersChanged } from "@oh-my-pi/pi-coding-agent/session/transcript/transcript-presentation";
import type { WireSessionEvent } from "#lib/wire/protocol";
import { historyFrames } from "../client-delivery";
import { transcriptHistoryFrames } from "../transcript-history";
import {
	historyPresentations,
	presentedWireEvent,
	watchTranscriptPresenters,
} from "../transcript-presenters";

/** A session whose runner hands out `presenters` while the setting is on (as the SDK runner does). */
function fakeSession(presenters: TranscriptPresenter[], on = true) {
	const settings = Settings.isolated();
	cfgExtensionTranscriptPresenters.set(settings, on);
	const suspension = new Set<() => void>();
	const extensionRunner = {
		getTranscriptPresenters: () =>
			cfgExtensionTranscriptPresenters.get(settings) ? [...presenters] : [],
		onSuspensionChange: (listener: () => void) => {
			suspension.add(listener);
			return () => suspension.delete(listener);
		},
	};
	return {
		settings,
		presenters,
		suspension,
		session: { settings, extensionRunner } as unknown as AgentSession,
	};
}

/** Hides every `read` call, compacts advisor notes, relabels the todo reminder like the kata plugin. */
const seen: TranscriptBlock[] = [];
const kataLike: TranscriptPresenter = (block) => {
	seen.push(block);
	if (block.type === "toolCall") return block.toolName === "read" ? "hidden" : undefined;
	if (block.type === "message")
		return block.message.role === "custom" && block.message.customType === "advisor"
			? "compact"
			: undefined;
	if (block.event.type !== "todo_reminder") return undefined;
	return {
		compact: {
			label: [{ t: "Kata plan " }, { t: "#42" }],
			rows: [
				...block.event.todos.map((todo) => [{ t: `${todo.status} ` }, { t: todo.content }]),
				"",
			],
		},
	};
};

const noArgs = (): unknown => undefined;

/** The event as it goes out; typed `unknown` so identity checks compare it with the SDK event itself. */
function present(session: AgentSession, event: AgentSessionEvent, callArgs = noArgs): unknown {
	// Every event under test forwards untouched by toWireEvent, so the event is its own wire form.
	return presentedWireEvent(session, event, event as WireSessionEvent, callArgs);
}

afterEach(() => {
	seen.length = 0;
});

describe("live presentation", () => {
	test("a hidden read call carries presentation on its start and end frames", () => {
		const { session } = fakeSession([kataLike]);
		const start = present(session, {
			type: "tool_execution_start",
			toolCallId: "c1",
			toolName: "read",
			args: { path: "a.ts" },
		});
		expect(start).toMatchObject({ type: "tool_execution_start", presentation: "hidden" });
		const end = present(
			session,
			{
				type: "tool_execution_end",
				toolCallId: "c1",
				toolName: "read",
				result: { content: [{ type: "text", text: "body" }], details: { lines: 1 } },
			},
			() => ({ path: "a.ts" }),
		);
		expect(end).toMatchObject({ type: "tool_execution_end", presentation: "hidden" });
		expect(seen).toEqual([
			{
				type: "toolCall",
				id: "c1",
				toolName: "read",
				args: { path: "a.ts" },
				isError: false,
				isPartial: true,
			},
			{
				type: "toolCall",
				id: "c1",
				toolName: "read",
				args: { path: "a.ts" },
				result: { content: [{ type: "text", text: "body" }], details: { lines: 1 } },
				isError: false,
				isPartial: false,
			},
		]);
	});

	test("events no presenter changes stay the very same object", () => {
		const { session } = fakeSession([kataLike]);
		const bash: AgentSessionEvent = {
			type: "tool_execution_start",
			toolCallId: "c2",
			toolName: "bash",
			args: { command: "ls" },
		};
		expect(present(session, bash)).toBe(bash);
		const update: AgentSessionEvent = {
			type: "tool_execution_update",
			toolCallId: "c1",
			toolName: "read",
			args: {},
			partialResult: {},
		};
		expect(present(session, update)).toBe(update);
		expect(seen).toHaveLength(1); // the bash start only: updates are never asked about
	});

	test("message_end asks only about presented messages", () => {
		const { session } = fakeSession([kataLike]);
		const advisor = {
			role: "custom",
			customType: "advisor",
			content: "note",
			display: true,
			timestamp: 77,
		} as AgentMessage;
		expect(present(session, { type: "message_end", message: advisor })).toMatchObject({
			presentation: "compact",
		});
		expect(seen[0]).toMatchObject({ type: "message", id: "77" });
		const irc = { ...advisor, customType: "irc:message" } as AgentMessage;
		const user = { role: "user", content: "hi", timestamp: 78 } as AgentMessage;
		expect(present(session, { type: "message_end", message: irc })).not.toHaveProperty(
			"presentation",
		);
		expect(present(session, { type: "message_end", message: user })).not.toHaveProperty(
			"presentation",
		);
		expect(seen).toHaveLength(1);
	});

	test("a todo reminder carries the kata label and rows as plain text", () => {
		const { session } = fakeSession([kataLike]);
		const wire = present(session, {
			type: "todo_reminder",
			todos: [{ content: "write tests", status: "pending" }],
			attempt: 1,
			maxAttempts: 3,
		});
		expect(wire).toMatchObject({
			type: "todo_reminder",
			presentation: { compact: { label: "Kata plan #42", rows: ["pending write tests"] } },
		});
		const block = seen[0];
		expect(block.type === "event" && block.id).toMatch(/^todo_reminder:\d+$/);
		expect(block).toMatchObject({ event: { type: "todo_reminder", attempt: 1, maxAttempts: 3 } });
	});

	test("the first answer other than undefined wins; full draws in full", () => {
		const { session } = fakeSession([() => undefined, () => "full", () => "hidden"]);
		const start: AgentSessionEvent = {
			type: "tool_execution_start",
			toolCallId: "c3",
			toolName: "read",
			args: {},
		};
		expect(present(session, start)).toBe(start);
	});

	test("with the setting off no presenter is asked and no field is added", () => {
		const { session } = fakeSession([kataLike], false);
		const start: AgentSessionEvent = {
			type: "tool_execution_start",
			toolCallId: "c4",
			toolName: "read",
			args: {},
		};
		expect(present(session, start)).toBe(start);
		expect(seen).toHaveLength(0);
	});
});

function assistantCalling(...calls: Array<{ id: string; name: string }>): Message {
	return {
		role: "assistant",
		content: calls.map((call) => ({
			type: "toolCall",
			id: call.id,
			name: call.name,
			arguments: {},
		})),
		api: "openai-responses",
		provider: "openai",
		model: "test",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "toolUse",
		timestamp: 1,
	} as Message;
}

function resultOf(id: string, name: string, text: string): Message {
	return {
		role: "toolResult",
		toolCallId: id,
		toolName: name,
		content: [{ type: "text", text }],
		isError: false,
		timestamp: 2,
	} as Message;
}

describe("history presentations", () => {
	test("a frame maps its hidden calls and presented messages by presentationKey", () => {
		const { session, settings } = fakeSession([kataLike]);
		const sessionManager = SessionManager.inMemory("/tmp");
		sessionManager.appendMessage({ role: "user", content: "go", timestamp: 1 });
		sessionManager.appendMessage(
			assistantCalling({ id: "r1", name: "read" }, { id: "b1", name: "bash" }),
		);
		sessionManager.appendMessage(resultOf("r1", "read", "file body"));
		sessionManager.appendMessage(resultOf("b1", "bash", "ok"));
		sessionManager.appendCustomMessageEntry("advisor", "note", true, undefined);
		const view = {
			...(session as object),
			settings,
			isStreaming: false,
			sessionManager,
			buildTranscriptSessionContext: (options: object) =>
				sessionManager.buildSessionContext({ transcript: true, ...options }),
		} as unknown as AgentSession;
		const frames = transcriptHistoryFrames(view);
		expect(frames).toHaveLength(1);
		const advisor = frames[0].messages.find((m) => m.role === "custom");
		expect(advisor).toBeDefined();
		expect(frames[0].presentations).toEqual({
			"tool:r1": "hidden",
			[`msg:${advisor?.timestamp}`]: "compact",
		});
		// The call is asked with its recorded result, settled.
		expect(seen.find((block) => block.type === "toolCall" && block.id === "r1")).toMatchObject({
			result: { content: [{ type: "text", text: "file body" }] },
			isPartial: false,
		});
	});

	test("chunked frames each carry only their own messages' entries", () => {
		const big = "x".repeat(300 * 1024);
		const messages: AgentMessage[] = [];
		for (const id of ["r1", "r2", "r3"]) {
			messages.push(assistantCalling({ id, name: "read" }), resultOf(id, "read", big));
		}
		const frames = historyFrames(messages, historyPresentations([kataLike], messages));
		expect(frames.length).toBeGreaterThan(1);
		for (const frame of frames) {
			const calls = frame.messages.flatMap((m) =>
				m.role === "assistant"
					? m.content.flatMap((block) => (block.type === "toolCall" ? [`tool:${block.id}`] : []))
					: [],
			);
			expect(Object.keys(frame.presentations ?? {}).sort()).toEqual(calls.sort());
		}
		expect(frames.flatMap((frame) => Object.keys(frame.presentations ?? {})).sort()).toEqual([
			"tool:r1",
			"tool:r2",
			"tool:r3",
		]);
	});

	test("no presenter leaves every frame without the field", () => {
		const messages = [assistantCalling({ id: "r1", name: "read" }), resultOf("r1", "read", "x")];
		expect(historyPresentations([], messages)).toBeUndefined();
		const frames = historyFrames(messages, historyPresentations([() => undefined], messages));
		expect(frames[0]).not.toHaveProperty("presentations");
	});
});

/** Lets the setting listener's microtask run, then fires the resync timer, without real waiting. */
async function settle(): Promise<void> {
	for (let i = 0; i < 3; i++) await Promise.resolve();
	jest.advanceTimersByTime(1000);
}

describe("watchTranscriptPresenters", () => {
	test("a setting flip or a registration resyncs once per burst; an unchanged set does not", async () => {
		jest.useFakeTimers();
		const presenters: TranscriptPresenter[] = [];
		const { session, settings } = fakeSession(presenters, false);
		let resyncs = 0;
		const unwatch = watchTranscriptPresenters(session, () => resyncs++);
		try {
			// On with none registered: the set is still empty.
			cfgExtensionTranscriptPresenters.set(settings, true);
			await settle();
			expect(resyncs).toBe(0);
			presenters.push(kataLike, () => undefined);
			notifyTranscriptPresentersChanged();
			notifyTranscriptPresentersChanged();
			await settle();
			expect(resyncs).toBe(1);
			cfgExtensionTranscriptPresenters.set(settings, false);
			await settle();
			expect(resyncs).toBe(2);
			unwatch();
			presenters.pop();
			cfgExtensionTranscriptPresenters.set(settings, true);
			notifyTranscriptPresentersChanged();
			await settle();
			expect(resyncs).toBe(2);
		} finally {
			unwatch();
			jest.useRealTimers();
		}
	});
});
