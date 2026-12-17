import { describe, expect, test } from "bun:test";
import { stepCaptionAnchors } from "../../chat/step-captions";
import type { ChatItem, ToolItem } from "../../state";

const tool = (id: number): ToolItem => ({
	kind: "tool",
	id,
	toolCallId: `t${id}`,
	name: "bash",
	args: null,
	status: "done",
	output: "",
});
const assistant = (id: number, timestamp?: number): ChatItem => ({
	kind: "assistant",
	id,
	blocks: [],
	...(timestamp === undefined ? {} : { timestamp }),
});
const user = (id: number): ChatItem => ({ kind: "user", id, text: "" });
const own = (id: number): number => id;

describe("stepCaptionAnchors", () => {
	test("a step's caption anchors at the last call it made", () => {
		const anchors = stepCaptionAnchors(
			[user(1), assistant(2, 100), tool(3), tool(4), assistant(5, 200), tool(6)],
			own,
		);
		expect([...anchors]).toEqual([
			[4, [100]],
			[6, [200]],
		]);
	});

	test("the answer that ends a turn, and a step without a timestamp, anchor nothing", () => {
		const anchors = stepCaptionAnchors(
			[user(1), assistant(2), tool(3), assistant(4, 100), user(5), assistant(6, 200)],
			own,
		);
		expect(anchors.size).toBe(0);
	});

	test("steps whose calls draw as one card all caption that card", () => {
		// Two waits fold into one card at the first call (3): both steps end there.
		const anchors = stepCaptionAnchors(
			[user(1), assistant(2, 100), tool(3), assistant(4, 200), tool(5)],
			(id) => (id === 5 ? 3 : id),
		);
		expect([...anchors]).toEqual([[3, [100, 200]]]);
	});

	test("items other than assistant and user leave a step open", () => {
		const notice: ChatItem = { kind: "notice", id: 4, level: "info", message: "" };
		const anchors = stepCaptionAnchors([assistant(1, 100), tool(2), notice, tool(3)], own);
		expect([...anchors]).toEqual([[3, [100]]]);
	});
});
