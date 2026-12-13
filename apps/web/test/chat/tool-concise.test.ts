/**
 * display.toolActivity: concise: the TUI's one status row per tool call (clock, status,
 * tool, intent, elapsed) and the call time the transcript records for it. The row's
 * DOM (one line closed, the full card when opened) is covered by lazy-bodies.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { WireSessionEvent } from "#lib/wire/protocol";
import { createHistoryBuilder } from "../../chat/history-items";
import {
	callElapsedMs,
	conciseClock,
	conciseRow,
	conciseStatus,
	conciseSummary,
	toolIntentLabel,
} from "../../chat/tool-concise";
import { setState, state, type ToolItem } from "../../state";
import { applyEvent } from "../../store/chat";

const call = (over: Partial<ToolItem> = {}): ToolItem => ({
	kind: "tool",
	id: 1,
	toolCallId: "call_1",
	name: "bash",
	args: { command: "bun test" },
	status: "done",
	output: "",
	...over,
});

const START = Date.UTC(2026, 4, 6, 21, 59, 20);

function historyMsg(value: Record<string, unknown>): AgentMessage {
	return value as unknown as AgentMessage;
}

function event(value: unknown): void {
	applyEvent(value as WireSessionEvent);
}

afterEach(() => {
	setState({ items: [], live: { active: false, blocks: [] }, liveCalls: [] });
});

describe("conciseRow", () => {
	test("draws the clock, status, tool, intent and elapsed of a settled call", () => {
		const row = conciseRow(
			call({
				name: "read",
				args: { i: "README: reflow the intro", path: "README.md" },
				startedAt: START,
			}),
			START + 60_000,
			"done",
			4_200,
		);
		expect(row.clock).toBe(conciseClock(START));
		expect(row.clock).toMatch(/^\d{2}:\d{2}:\d{2}$/);
		expect(row.status).toBe("success");
		expect(row.name).toBe("read");
		expect(row.summary).toBe("README");
		expect(row.elapsed).toBe("4s");
	});

	test("a running call counts whole seconds from its start", () => {
		const row = conciseRow(call({ status: "running", startedAt: START }), START + 5_900);
		expect(row.status).toBe("pending");
		expect(row.elapsed).toBe("5s");
	});

	test("a failed call appends the last line it reported", () => {
		const longIntent = "Rename every caller of fetchUser across the web app";
		const row = conciseRow(
			call({
				status: "error",
				args: { i: longIntent },
				output: "old text\nfetchUser is not exported",
				startedAt: START,
			}),
			START + 2_000,
		);
		expect(row.status).toBe("error");
		expect(row.summary.startsWith("Rename every caller of fetchUser across the web")).toBe(true);
		expect(row.summary.endsWith("\u2014 fetchUser is not exported")).toBe(true);
	});

	test("falls back to an argument summary without an intent, one line", () => {
		expect(conciseSummary("bash", { command: "git status" })).toBe("git status");
		expect(conciseSummary("read", { path: "src/app.ts" })).toBe("src/app.ts");
		expect(conciseSummary("grep", { pattern: "TODO", path: "apps" })).toBe("TODO · apps");
		expect(conciseSummary("web_search", { query: "sdk\nconcise" })).toBe("sdk concise");
		expect(conciseSummary("todo", {})).toBe("todo");
	});

	test("keeps URL and file:line references in an intent label", () => {
		expect(toolIntentLabel("https://example.com: fix the copy")).toBe("https://example.com");
		expect(toolIntentLabel("src/app.ts:12: rename the export")).toBe("src/app.ts:12");
		expect(toolIntentLabel("Tighten the copy")).toBe("Tighten the copy");
	});

	test("maps every tool status to the TUI's activity status", () => {
		expect(conciseStatus("running")).toBe("pending");
		expect(conciseStatus("done")).toBe("success");
		expect(conciseStatus("error")).toBe("error");
		expect(conciseStatus("interrupted")).toBe("aborted");
	});

	test("no clock or elapsed without a start stamp", () => {
		const row = conciseRow(call(), Date.now());
		expect(row.clock).toBeUndefined();
		expect(row.elapsed).toBeUndefined();
	});
});

describe("call elapsed", () => {
	test("a history rebuild takes the run time from the toolResult stamp", () => {
		const built = createHistoryBuilder().append([
			historyMsg({
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "c1",
						name: "read",
						arguments: { path: "README.md" },
					},
				],
				completedAt: 1_000,
				timestamp: 900,
			}),
			historyMsg({
				role: "toolResult",
				toolCallId: "c1",
				toolName: "read",
				content: [{ type: "text", text: "body" }],
				isError: false,
				timestamp: 6_100,
			}),
		]);
		const item = built.items.find((it): it is ToolItem => it.kind === "tool")!;
		expect(item.startedAt).toBe(1_000);
		expect(callElapsedMs(item)).toBe(5_100);
		expect(conciseRow(item, 0, "done", callElapsedMs(item)).elapsed).toBe("5s");
	});

	test("the live store records a call's run time when its result lands", () => {
		const startedAt = Date.now() - 5_000;
		event({ type: "message_start", message: { role: "assistant", content: [] } });
		event({
			type: "message_end",
			message: {
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "c1",
						name: "bash",
						arguments: { command: "ls" },
					},
				],
				stopReason: "toolUse",
				completedAt: startedAt,
			},
		});
		event({
			type: "tool_execution_start",
			toolCallId: "c1",
			toolName: "bash",
			args: { command: "ls" },
		});
		const item = state.items.find((it): it is ToolItem => it.kind === "tool")!;
		event({
			type: "tool_execution_end",
			toolCallId: "c1",
			toolName: "bash",
			isError: false,
			result: { content: [{ type: "text", text: "out" }] },
		});
		expect(callElapsedMs(item)).toBeGreaterThanOrEqual(4_000);
		expect(conciseRow(item, Date.now(), "done", callElapsedMs(item)).elapsed).not.toBe("0ms");
	});
});
