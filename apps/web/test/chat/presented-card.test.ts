/**
 * What an extension transcript presenter's answer draws: a compact row (the web's summary, or
 * the presenter's label) with the presenter's rows below it, unfolding into the full card, or
 * nothing at all. Rendered through solid's SSR runtime, so the HTML is what the card puts in
 * the DOM: a closed row's full card is not there.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { WireTranscriptPresentation } from "#lib/wire/protocol";
import { ToolCard } from "../../components/chat/tools/ToolCard";
import { PresentedCard } from "../../components/chat/transcript/cards/PresentedCard";
import { TodoReminderCard } from "../../components/chat/transcript/cards/TodoReminderCard";
import { UserCommandCard } from "../../components/chat/transcript/cards/UserCommandCard";
import { setState, state, type BashItem, type TodoReminderItem, type ToolItem } from "../../state";
import { installJsxShim, restoreJsxShim } from "../web.testkit";

const original = state.toolsExpanded;

beforeEach(() => {
	installJsxShim({ onElement: () => undefined });
	setState("toolsExpanded", false);
});

afterAll(() => {
	restoreJsxShim();
	setState("toolsExpanded", original);
});

const KATA: WireTranscriptPresentation = {
	compact: { label: "Kata plan K-12", rows: ["[ ] wire the presenter", "[x] read the SDK"] },
};

const reminder = (presentation?: WireTranscriptPresentation): TodoReminderItem => ({
	kind: "todoReminder",
	id: 1,
	todos: [
		{ content: "wire the presenter", status: "in_progress" },
		{ content: "write the story", status: "pending" },
	],
	attempt: 1,
	maxAttempts: 3,
	...(presentation !== undefined ? { presentation } : {}),
});

const bashCall = (presentation?: WireTranscriptPresentation): ToolItem => ({
	kind: "tool",
	id: 2,
	toolCallId: "call_2",
	name: "bash",
	args: { command: "ls src/app.ts" },
	status: "done",
	output: "ZZ-BASH-BODY",
	...(presentation !== undefined ? { presentation } : {}),
});

const FULL_HEADER = "2 incomplete todos - reminder 1/3";

describe("presented blocks", () => {
	test("a kata-style reminder draws one row with the label and the rows, unfolding into the full card", () => {
		const row = renderToString(() => createComponent(TodoReminderCard, { item: reminder(KATA) }));
		expect(row).toContain("Kata plan K-12");
		expect(row).toContain("[ ] wire the presenter");
		expect(row).toContain("[x] read the SDK");
		expect(row).not.toContain("1 open todo");
		// The full card is not in the DOM until the row unfolds.
		expect(row).not.toContain(FULL_HEADER);

		setState("toolsExpanded", true);
		const open = renderToString(() => createComponent(TodoReminderCard, { item: reminder(KATA) }));
		expect(open).toContain(FULL_HEADER);
		expect(open).toContain("write the story");
	});

	test("a reminder draws in full without an answer, with the web's summary when compact, and not at all when hidden", () => {
		const full = renderToString(() => createComponent(TodoReminderCard, { item: reminder() }));
		expect(full).toContain(FULL_HEADER);
		expect(full).toContain("wire the presenter");
		expect(full).toContain("in progress");

		const compact = renderToString(() =>
			createComponent(TodoReminderCard, { item: reminder("compact") }),
		);
		expect(compact).toContain("2 open todos · attempt 1/3");
		expect(compact).not.toContain(FULL_HEADER);

		expect(
			renderToString(() => createComponent(TodoReminderCard, { item: reminder("hidden") })),
		).not.toContain("todo");
	});

	test("a compact tool call draws its concise row; a labelled one shows the label and rows instead of the summary", () => {
		const compact = renderToString(() => createComponent(ToolCard, { item: bashCall("compact") }));
		expect(compact).toContain("tool-concise-row");
		expect(compact).toContain("src/app.ts");
		expect(compact).not.toContain("ZZ-BASH-BODY");

		const labelled = renderToString(() => createComponent(ToolCard, { item: bashCall(KATA) }));
		expect(labelled).toContain("Kata plan K-12");
		expect(labelled).toContain("[x] read the SDK");
		expect(labelled).not.toContain("src/app.ts");
		expect(labelled).not.toContain("ZZ-BASH-BODY");

		// Without an answer the card is the full one.
		expect(renderToString(() => createComponent(ToolCard, { item: bashCall() }))).not.toContain(
			"tool-concise-row",
		);
	});

	test("a compact run row folds the command card it unfolds into", () => {
		const run: BashItem = {
			kind: "bash",
			id: 3,
			command: "bun run lint",
			dimmed: false,
			lang: "bash",
			status: "done",
			output: "ZZ-RUN-OUTPUT",
			exitCode: 2,
			truncated: false,
			presentation: "compact",
		};
		const html = renderToString(() =>
			createComponent(PresentedCard, {
				item: run,
				get children() {
					return createComponent(UserCommandCard, { item: run });
				},
			}),
		);
		expect(html).toContain("$ bun run lint exit 2");
		expect(html).not.toContain("ZZ-RUN-OUTPUT");
	});
});
