/**
 * Step captions (apps/session/step-summaries.ts): the trigger that mirrors the SDK TUI's, the gates that
 * keep a disabled or stopped session from spending a request, and the captions a history frame carries.
 * No live model: the host is a fake and the history comes from a real in-memory SessionManager.
 */

import { describe, expect, test } from "bun:test";
import type { AssistantMessage, ToolResultMessage } from "@oh-my-pi/pi-ai";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import {
	cfgDisplayStepSummaries,
	cfgDisplayUsageEnabled,
	cfgDisplayUsageItems,
} from "@oh-my-pi/pi-coding-agent/modes/settings";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { journalCompletion } from "@oh-my-pi/pi-coding-agent/session/model-usage-journal";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { STEP_SUMMARY_PURPOSE } from "@oh-my-pi/pi-coding-agent/step-summary/step-summarizer";
import { stepSummaryKey } from "#lib/wire/protocol";
import { historyFrames } from "../client-delivery";
import {
	captionStep,
	savedStepSummaries,
	stepSummariesEnabled,
	type StepCaptionHost,
} from "../step-summaries";
import { settingWriteReloadsHistory, transcriptHistoryFrames } from "../transcript-history";

function stepMessage(timestamp: number, stopReason: AssistantMessage["stopReason"] = "toolUse") {
	return {
		role: "assistant",
		content: [
			{ type: "toolCall", id: `call_${timestamp}`, name: "bash", arguments: { command: "ls" } },
		],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason,
		timestamp,
	} as AssistantMessage;
}

function resultFor(step: AssistantMessage): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: `call_${step.timestamp}`,
		toolName: "bash",
		content: [{ type: "text", text: "a.ts" }],
		isError: false,
		timestamp: step.timestamp + 1,
	};
}

function turnEnd(step: AssistantMessage, results: ToolResultMessage[] = [resultFor(step)]) {
	return { type: "turn_end" as const, message: step, toolResults: results };
}

/** A host whose model answers `reply`; `calls` records what reached each stage. */
function fakeHost(
	overrides: Partial<StepCaptionHost> = {},
	reply: string | null = "2 files listed",
) {
	const calls = { digests: [] as string[], written: 0, frames: [] as unknown[] };
	const host: StepCaptionHost = {
		enabled: () => true,
		aborting: () => false,
		digest: (_step, results) => `digest of ${results.length} result(s)`,
		settle: async () => {},
		write: async (digest) => {
			calls.digests.push(digest);
			calls.written++;
			return reply ?? undefined;
		},
		emit: (frame) => calls.frames.push(frame),
		...overrides,
	};
	return { host, calls };
}

describe("captionStep", () => {
	test("a tool-calling step is captioned under its assistant message's timestamp", async () => {
		const { host, calls } = fakeHost();
		await captionStep(turnEnd(stepMessage(10)), host);
		expect(calls.digests).toEqual(["digest of 1 result(s)"]);
		expect(calls.frames).toEqual([
			{ type: "step_summary", timestamp: 10, summary: "2 files listed" },
		]);
	});

	test("the step's entries are saved before the caption's request", async () => {
		const order: string[] = [];
		const { host } = fakeHost({
			settle: async () => {
				order.push("settle");
			},
			write: async () => {
				order.push("write");
				return "done";
			},
		});
		await captionStep(turnEnd(stepMessage(10)), host);
		expect(order).toEqual(["settle", "write"]);
	});

	test("a step that called no tool, was aborted or failed spends no request", async () => {
		const { host, calls } = fakeHost();
		await captionStep(turnEnd(stepMessage(10), []), host);
		await captionStep(turnEnd(stepMessage(11, "aborted")), host);
		await captionStep(turnEnd(stepMessage(12, "error")), host);
		await captionStep(
			{
				type: "turn_end",
				message: { role: "user", content: "hi", timestamp: 1 },
				toolResults: [resultFor(stepMessage(1))],
			},
			host,
		);
		expect(calls.written).toBe(0);
		expect(calls.frames).toEqual([]);
	});

	test("captions off or a Stop in flight spend no request", async () => {
		const off = fakeHost({ enabled: () => false });
		await captionStep(turnEnd(stepMessage(10)), off.host);
		const stopping = fakeHost({ aborting: () => true });
		await captionStep(turnEnd(stepMessage(10)), stopping.host);
		expect(off.calls.written + stopping.calls.written).toBe(0);
	});

	test("a setting flipped off while the model writes drops the caption", async () => {
		let on = true;
		const { host, calls } = fakeHost({
			write: async () => {
				on = false;
				return "late";
			},
			enabled: () => on,
		});
		await captionStep(turnEnd(stepMessage(10)), host);
		expect(calls.frames).toEqual([]);
	});

	test("a model that wrote nothing, or a failed request, leaves the step uncaptioned and never rejects", async () => {
		const silent = fakeHost({}, null);
		await captionStep(turnEnd(stepMessage(10)), silent.host);
		expect(silent.calls.frames).toEqual([]);
		const failing = fakeHost({
			write: async () => {
				throw new Error("timed out");
			},
		});
		const errors = console.error;
		console.error = () => {};
		try {
			await captionStep(turnEnd(stepMessage(10)), failing.host);
		} finally {
			console.error = errors;
		}
		expect(failing.calls.frames).toEqual([]);
	});
});

/** A session-shaped view of one in-memory manager holding two captioned-or-not steps. */
function captionedSession() {
	const sessionManager = SessionManager.inMemory("/tmp");
	sessionManager.appendMessage({ role: "user", content: "list files", timestamp: 1 });
	const first = stepMessage(2);
	sessionManager.appendMessage(first);
	sessionManager.appendMessage(resultFor(first));
	const second = stepMessage(5);
	sessionManager.appendMessage(second);
	sessionManager.appendMessage(resultFor(second));
	// Only the first step got a caption, journaled the way the session writes one.
	journalCompletion(sessionManager, { purpose: STEP_SUMMARY_PURPOSE, role: "tiny" })?.(
		{ ...stepMessage(9, "stop"), content: [{ type: "text", text: "**Listed** `a.ts`." }] },
		"digest",
	);
	const settings = Settings.isolated();
	const session = {
		settings,
		isStreaming: false,
		sessionManager,
		obfuscator: undefined,
		buildTranscriptSessionContext: (options: object) =>
			sessionManager.buildSessionContext({ transcript: true, ...options }),
	};
	return { settings, session: session as unknown as AgentSession };
}

function captionsIn(session: AgentSession): Record<string, string> {
	return Object.assign({}, ...transcriptHistoryFrames(session).map((frame) => frame.stepSummaries));
}

describe("history captions", () => {
	test("with the setting on, a frame carries the saved captions by step timestamp", () => {
		const { settings, session } = captionedSession();
		cfgDisplayStepSummaries.set(settings, true);
		cfgDisplayUsageItems.set(settings, ["request.duration"]);
		// The reply is normalized the SDK's way: marks stripped, trailing period dropped.
		expect(captionsIn(session)).toEqual({ [stepSummaryKey(5)]: "Listed a.ts" });
	});

	test("the setting off, or no request usage facts showing, sends none", () => {
		const { settings, session } = captionedSession();
		cfgDisplayUsageItems.set(settings, ["request.duration"]);
		expect(transcriptHistoryFrames(session)[0]).not.toHaveProperty("stepSummaries");
		cfgDisplayStepSummaries.set(settings, true);
		cfgDisplayUsageItems.set(settings, ["turn.time"]);
		expect(stepSummariesEnabled(settings)).toBe(false);
		expect(transcriptHistoryFrames(session)[0]).not.toHaveProperty("stepSummaries");
		cfgDisplayUsageItems.set(settings, ["request.duration"]);
		cfgDisplayUsageEnabled.set(settings, false);
		expect(savedStepSummaries(session)).toBeUndefined();
	});

	test("chunked frames each carry only their own steps' captions", () => {
		const big = "x".repeat(300 * 1024);
		const messages = [3, 6, 9].flatMap((timestamp) => {
			const step = stepMessage(timestamp);
			return [step, { ...resultFor(step), content: [{ type: "text" as const, text: big }] }];
		});
		const captions = new Map([
			[3, "first"],
			[9, "third"],
		]);
		const frames = historyFrames(messages, undefined, captions);
		expect(frames.length).toBeGreaterThan(1);
		for (const frame of frames) {
			const own = frame.messages.flatMap((m) =>
				m.role === "assistant" && captions.has(m.timestamp) ? [stepSummaryKey(m.timestamp)] : [],
			);
			expect(Object.keys(frame.stepSummaries ?? {}).sort()).toEqual(own.sort());
		}
		expect(Object.assign({}, ...frames.map((frame) => frame.stepSummaries))).toEqual({
			"3": "first",
			"9": "third",
		});
	});
});

describe("caption settings resync history", () => {
	test("writing a setting that gates captions reloads the transcript", () => {
		for (const path of ["display.stepSummaries", "display.usage.enabled", "display.usage.items"])
			expect(settingWriteReloadsHistory("setSetting", [path, true])).toBe(true);
	});
});
