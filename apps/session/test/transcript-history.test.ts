/**
 * Transcript history source for the web (apps/session/transcript-history.ts).
 * No live model: a real in-memory SessionManager holds user messages and a
 * compaction entry; the SDK's transcript builder decides what the web sees.
 */

import { describe, expect, test } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import { cfgDisplayCollapseCompacted } from "@oh-my-pi/pi-coding-agent/modes/settings";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { settingWriteReloadsHistory, transcriptHistoryFrames } from "../transcript-history";

function compactedSession() {
	const sessionManager = SessionManager.inMemory("/tmp");
	sessionManager.appendMessage({ role: "user", content: "old question", timestamp: 1 });
	const keptId = sessionManager.appendMessage({
		role: "user",
		content: "kept question",
		timestamp: 2,
	});
	sessionManager.appendCompaction("summary of the old turns", undefined, keptId, 1000);
	sessionManager.appendMessage({ role: "user", content: "new question", timestamp: 3 });
	return sessionOf(sessionManager);
}

/** A session-shaped view of one in-memory manager, as `transcriptHistoryFrames` reads it. */
function sessionOf(sessionManager: SessionManager) {
	const settings = Settings.isolated();
	const session = {
		settings,
		isStreaming: false,
		sessionManager,
		buildTranscriptSessionContext: (options: object) =>
			sessionManager.buildSessionContext({ transcript: true, ...options }),
	};
	return { settings, sessionManager, session: session as unknown as AgentSession };
}

/** Every transcript message the frames carry, in order. */
function messagesOf(session: AgentSession): unknown[] {
	return transcriptHistoryFrames(session).flatMap((frame) => frame.messages);
}

function historyText(session: AgentSession): string {
	return JSON.stringify(transcriptHistoryFrames(session));
}

describe("transcriptHistoryFrames", () => {
	test("display.collapseCompacted on shows only the compacted tail", () => {
		const { settings, session } = compactedSession();
		cfgDisplayCollapseCompacted.set(settings, true);
		const text = historyText(session);
		expect(text).not.toContain("old question");
		expect(text).toContain("kept question");
		expect(text).toContain("new question");
	});

	test("display.collapseCompacted off shows every entry with the compaction divider", () => {
		const { settings, session } = compactedSession();
		cfgDisplayCollapseCompacted.set(settings, false);
		const text = historyText(session);
		expect(text).toContain("old question");
		expect(text).toContain("kept question");
		expect(text).toContain("new question");
	});

	test("the setting is read per call, so a resync after a write shows the new view", () => {
		const { settings, session } = compactedSession();
		cfgDisplayCollapseCompacted.set(settings, true);
		expect(historyText(session)).not.toContain("old question");
		cfgDisplayCollapseCompacted.set(settings, false);
		expect(historyText(session)).toContain("old question");
		cfgDisplayCollapseCompacted.set(settings, true);
		expect(historyText(session)).not.toContain("old question");
	});

	test("frames are produced for both views (the full view is not truncated)", () => {
		const { settings, session } = compactedSession();
		cfgDisplayCollapseCompacted.set(settings, false);
		const frames = transcriptHistoryFrames(session);
		expect(frames.length).toBeGreaterThan(0);
		expect(frames.every((frame) => frame.type === "history")).toBe(true);
	});

	test("a background job's recorded final frame reaches history as its call's final result", () => {
		const sessionManager = SessionManager.inMemory("/tmp");
		const callId = "call_bg";
		sessionManager.appendMessage({ role: "user", content: "run it", timestamp: 1 });
		sessionManager.appendMessage({
			role: "assistant",
			content: [
				{ type: "toolCall", id: callId, name: "bash", arguments: { command: "make build" } },
			],
			timestamp: 2,
		} as never);
		// The call's own result is only its job's running start; the final frame is the job_result entry.
		sessionManager.appendMessage({
			role: "toolResult",
			toolCallId: callId,
			toolName: "bash",
			content: [{ type: "text", text: "[backgrounded as bg_7]" }],
			details: { async: { state: "running", jobId: "bg_7", type: "bash" } },
			isError: false,
			timestamp: 3,
		});
		sessionManager.appendCustomEntry("job_result", {
			toolCallId: callId,
			toolName: "bash",
			result: {
				content: [{ type: "text", text: "final output\n" }],
				details: {
					async: { state: "completed", jobId: "bg_7", type: "bash" },
					exitCode: 0,
					trace: { script: "make build" },
				},
				isError: false,
			},
		});
		const messages = messagesOf(sessionOf(sessionManager).session) as Array<{
			role: string;
			toolCallId?: string;
			toolName?: string;
			content?: unknown;
			details?: unknown;
			isError?: boolean;
		}>;
		const final = messages.at(-1)!;
		expect(final).toMatchObject({
			role: "toolResult",
			toolCallId: callId,
			toolName: "bash",
			isError: false,
		});
		expect(final.content).toEqual([{ type: "text", text: "final output\n" }]);
		// The trace never rides history; its marker does, so the card can ask for the visualization.
		const details = final.details as Record<string, unknown>;
		expect(details).toMatchObject({ shellTrace: true, exitCode: 0 });
		expect(details).not.toHaveProperty("trace");
	});

	test("a job result for a call the walked view does not carry adds no card", () => {
		const sessionManager = SessionManager.inMemory("/tmp");
		sessionManager.appendMessage({ role: "user", content: "hello", timestamp: 1 });
		sessionManager.appendCustomEntry("job_result", {
			toolCallId: "call_on_another_branch",
			toolName: "bash",
			result: { content: [{ type: "text", text: "ghost output" }], isError: false },
		});
		const messages = messagesOf(sessionOf(sessionManager).session) as Array<{
			toolCallId?: string;
		}>;
		expect(messages.some((message) => message.toolCallId === "call_on_another_branch")).toBe(false);
	});
});

describe("settingWriteReloadsHistory", () => {
	test("setSetting and unsetSetting on display.collapseCompacted resync history", () => {
		expect(
			settingWriteReloadsHistory("setSetting", [
				"display.collapseCompacted",
				false,
				null,
				"global",
			]),
		).toBe(true);
		expect(settingWriteReloadsHistory("unsetSetting", ["display.collapseCompacted"])).toBe(true);
	});

	test("other settings, other methods, and missing args do not resync history", () => {
		// The web applies these display rows to the transcript it already holds.
		for (const [path, value] of [
			["display.toolActivity", "hidden"],
			["display.usage.enabled", false],
			["display.usage.items", ["request.input"]],
		] as const)
			expect(settingWriteReloadsHistory("setSetting", [path, value])).toBe(false);
		expect(settingWriteReloadsHistory("getSettings", ["display.collapseCompacted"])).toBe(false);
		expect(settingWriteReloadsHistory("setSetting", [])).toBe(false);
		expect(settingWriteReloadsHistory("setSetting", undefined)).toBe(false);
		expect(settingWriteReloadsHistory("setSetting", ["constructor"])).toBe(false);
	});
});
