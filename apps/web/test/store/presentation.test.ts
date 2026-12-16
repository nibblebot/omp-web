/**
 * Extension transcript presenters: the session sets `presentation` on the events of a presented
 * block and on history frames (`presentationKey`). These drive the web's real reducers and check
 * the items carry what the transcript draws from.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { unwrap } from "solid-js/store";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { WireSessionEvent, WireTranscriptPresentation } from "#lib/wire/protocol";
import { addBashItem, loadHistory, setState, state } from "../../state";
import { applyEvent } from "../../store/chat";

afterEach(() => {
	setState("items", []);
	setState("streaming", false);
});

const apply = (event: unknown): void => applyEvent(event as WireSessionEvent);

const KATA: WireTranscriptPresentation = {
	compact: { label: "Kata plan K-12", rows: ["[ ] wire the presenter", "[x] read the SDK"] },
};

function started(toolCallId: string, presentation?: WireTranscriptPresentation): void {
	apply({
		type: "tool_execution_start",
		toolCallId,
		toolName: "read",
		args: { path: "a.ts" },
		...(presentation !== undefined ? { presentation } : {}),
	});
}

function ended(toolCallId: string, presentation?: WireTranscriptPresentation): void {
	apply({
		type: "tool_execution_end",
		toolCallId,
		toolName: "read",
		result: { content: [{ type: "text", text: "ok" }] },
		isError: false,
		...(presentation !== undefined ? { presentation } : {}),
	});
}

const toolOf = (toolCallId: string) =>
	state.items.find((item) => item.kind === "tool" && item.toolCallId === toolCallId);

describe("live presentations", () => {
	test("a tool call takes its presentation at start and the end's answer replaces it", () => {
		started("c1", "compact");
		expect(toolOf("c1")).toMatchObject({ presentation: "compact" });
		ended("c1", KATA);
		expect(toolOf("c1")).toMatchObject({ status: "done", presentation: KATA });

		started("c2", "hidden");
		ended("c2");
		// No answer at the end: the call draws in full again.
		const c2 = toolOf("c2");
		expect(c2?.kind === "tool" && c2.status).toBe("done");
		expect(c2?.kind === "tool" ? c2.presentation : "no call").toBeUndefined();

		started("c3");
		expect(toolOf("c3")).not.toHaveProperty("presentation");
	});

	test("a todo_reminder pushes a reminder item carrying its presentation; a history load drops it", () => {
		apply({
			type: "todo_reminder",
			todos: [
				{ id: "t1", content: "wire the presenter", status: "in_progress" },
				{ id: "t2", content: "write the story", status: "pending" },
			],
			attempt: 1,
			maxAttempts: 3,
			presentation: KATA,
		});
		expect(state.items).toHaveLength(1);
		expect(state.items[0]).toEqual({
			kind: "todoReminder",
			id: expect.any(Number),
			todos: [
				{ content: "wire the presenter", status: "in_progress" },
				{ content: "write the story", status: "pending" },
			],
			attempt: 1,
			maxAttempts: 3,
			presentation: KATA,
		});

		loadHistory([{ role: "user", content: "go", timestamp: 1 } as AgentMessage]);
		expect(state.items.map((item) => item.kind)).toEqual(["user"]);
	});

	test("a run's message_end replaces its card with one carrying the answer", () => {
		const id = addBashItem("echo hi", false);
		const before = unwrap(state.items)[0];
		apply({
			type: "message_end",
			message: {
				role: "bashExecution",
				command: "echo hi",
				output: "hi\n",
				exitCode: 0,
				cancelled: false,
				truncated: false,
				timestamp: 5,
			},
			presentation: "hidden",
		});
		const after = unwrap(state.items)[0];
		expect(after).not.toBe(before);
		expect(after).toMatchObject({ kind: "bash", id, command: "echo hi", presentation: "hidden" });
	});

	test("a presented advisor message keeps its presentation on the pushed card", () => {
		apply({
			type: "message_end",
			message: {
				role: "custom",
				customType: "advisor",
				display: true,
				content: "",
				details: { notes: [{ note: "check the tests", severity: "blocker" }] },
				timestamp: 9,
			},
			presentation: "compact",
		});
		expect(state.items).toEqual([
			expect.objectContaining({ kind: "advisor", presentation: "compact" }),
		]);
	});
});

describe("history presentations", () => {
	test("a history load applies the frame's map to calls, their results and runs", () => {
		loadHistory(
			[
				{ role: "user", content: "go", timestamp: 1 },
				{
					role: "assistant",
					content: [
						{ type: "toolCall", id: "h1", name: "read", arguments: {} },
						{ type: "toolCall", id: "h2", name: "read", arguments: {} },
					],
					stopReason: "toolUse",
					timestamp: 2,
				},
				{
					role: "toolResult",
					toolCallId: "h1",
					toolName: "read",
					content: [{ type: "text", text: "ok" }],
					isError: false,
					timestamp: 3,
				},
				{
					role: "bashExecution",
					command: "ls",
					output: "",
					exitCode: 0,
					cancelled: false,
					truncated: false,
					timestamp: 77,
				},
			] as unknown as AgentMessage[],
			{ "tool:h1": "hidden", "msg:77": KATA },
		);
		expect(toolOf("h1")).toMatchObject({ status: "done", presentation: "hidden" });
		expect(toolOf("h2")).not.toHaveProperty("presentation");
		expect(state.items.find((item) => item.kind === "bash")).toMatchObject({
			command: "ls",
			presentation: KATA,
		});
	});
});
