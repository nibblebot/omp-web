/**
 * Output a running background job or daemon was asked to report (`notify` on
 * `bash`, SDK 19.0.0): the session injects an `async-notify` custom message per
 * batch, one report per source. It becomes one job notify card, from the reload
 * (history) path and live (`message_end`), never also a generic custom message
 * card; the bash card names the pattern its call asked for.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { ServerFrame } from "#lib/wire/protocol";
import { BashToolCard } from "../../components/chat/tools/BashToolCard";
import { JobNotifyCard } from "../../components/chat/transcript/cards/JobNotifyCard";
import { connect, setState, state, type ToolItem } from "../../state";
import type { JobNotifyItem, JobNotifyReport } from "../../store/slices/job-notify";
import {
	FakeWebSocket,
	assistantMsg,
	attached,
	dispatch,
	installJsxShim,
	installTransportStubs,
	itemCounts,
	restoreBrowserGlobals,
	restoreJsxShim,
	userMsg,
} from "../web.testkit";

const report = (over: Partial<JobNotifyReport> = {}): JobNotifyReport => ({
	id: "bg_1",
	type: "bash",
	pattern: "ERROR|FAIL",
	lines: ["ERROR: socket closed", "FAIL web/test/reconnect.test.ts"],
	omitted: 0,
	running: true,
	stopped: false,
	...over,
});

function notice(reports: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		role: "custom",
		customType: "async-notify",
		// The model-facing notice; the card reads details.reports.
		content: "<system-notice>Background job bg_1 (bun run dev) is still running.</system-notice>",
		display: true,
		attribution: "agent",
		details: { reports },
		timestamp: 2_000,
		...extra,
	};
}

/** The assistant message of a bash call that started a job, and the result that parked it. */
const notifyCall = [
	{
		role: "assistant",
		content: [
			{
				type: "toolCall",
				id: "call_dev",
				name: "bash",
				arguments: { command: "bun run dev", notify: "ERROR|FAIL" },
			},
		],
	},
	{
		role: "toolResult",
		toolCallId: "call_dev",
		toolName: "bash",
		content: [{ type: "text", text: "Started background job bg_1" }],
		isError: false,
		details: { async: { state: "running", jobId: "bg_1", type: "bash" } },
		timestamp: 1_000,
	},
];

const ev = (event: unknown): ServerFrame => ({ type: "event", event }) as ServerFrame;
const history = (messages: unknown[]): ServerFrame =>
	({ type: "history", messages }) as ServerFrame;

const notifyItems = (): JobNotifyItem[] =>
	state.items.filter((it): it is JobNotifyItem => it.kind === "jobNotify");

describe("transcript items", () => {
	beforeEach(() => {
		installTransportStubs();
		setState("items", []);
		connect();
		FakeWebSocket.instances.at(-1)!.onopen?.();
		dispatch(attached("session-a"));
	});

	afterEach(() => {
		setState("items", []);
		restoreBrowserGlobals();
	});

	test("history: a notice becomes one card after the call that started the job, with every source", () => {
		dispatch(
			history([
				userMsg("watch the dev server"),
				...notifyCall,
				notice([
					report(),
					report({ id: "web", type: "service", pattern: "ready", lines: ["ready"] }),
				]),
				assistantMsg("it failed"),
			]),
		);
		expect(state.items.map((it) => it.kind)).toEqual([
			"user",
			"assistant",
			"tool",
			"jobNotify",
			"assistant",
		]);
		expect(notifyItems()[0]!.reports).toEqual([
			report(),
			report({ id: "web", type: "service", pattern: "ready", lines: ["ready"] }),
		]);
	});

	test("history: malformed sources are dropped, and a notice with none left draws nothing", () => {
		dispatch(
			history([
				notice([
					null,
					{ id: "", lines: ["x"] },
					{ id: "bg_2", type: "eval", lines: ["ok", 3], omitted: -4, running: "yes" },
				]),
				notice([{ lines: ["orphan"] }]),
			]),
		);
		expect(notifyItems()).toHaveLength(1);
		expect(notifyItems()[0]!.reports).toEqual([
			{
				id: "bg_2",
				type: "bash",
				pattern: "",
				lines: ["ok"],
				omitted: 0,
				running: false,
				stopped: false,
			},
		]);
		expect(itemCounts()).toEqual({ jobNotify: 1 });
	});

	test("history: a hidden notice draws nothing", () => {
		dispatch(history([userMsg("go"), notice([report()], { display: false })]));
		expect(itemCounts()).toEqual({ user: 1 });
	});

	test("live: the notice's message_end draws one card, its message_start none", () => {
		dispatch(history([]));
		const record = notice([report({ running: false, stopped: true, omitted: 7 })]);
		dispatch(ev({ type: "message_start", message: record }));
		expect(state.items).toEqual([]);
		dispatch(ev({ type: "message_end", message: record }));
		expect(itemCounts()).toEqual({ jobNotify: 1 });
		expect(notifyItems()[0]!.reports[0]).toMatchObject({
			running: false,
			stopped: true,
			omitted: 7,
		});
	});
});

describe("JobNotifyCard", () => {
	const original = { toolsExpanded: state.toolsExpanded, toolRows: state.display.toolRows };
	beforeEach(() => {
		installJsxShim();
		setState("toolsExpanded", false);
		setState("display", "toolRows", "20");
	});
	afterAll(() => {
		restoreJsxShim();
		setState("toolsExpanded", original.toolsExpanded);
		setState("display", "toolRows", original.toolRows);
	});

	const origin: ToolItem = {
		kind: "tool",
		id: 7,
		toolCallId: "call_dev",
		name: "bash",
		args: { command: "bun run dev\n# second line", notify: "ERROR|FAIL" },
		status: "done",
		output: "",
	};
	const render = (
		reports: JobNotifyReport[],
		originOf?: (id: string) => ToolItem | undefined,
		drawn?: (card: ToolItem) => boolean,
	) =>
		renderToString(() =>
			createComponent(JobNotifyCard, {
				item: { kind: "jobNotify", id: 1, reports },
				originOf,
				drawn,
			}),
		);

	test("a job names its id, the pattern, its state and the command of the card that started it", () => {
		const html = render([report()], (id) => (id === "bg_1" ? origin : undefined));
		expect(html).toContain("Background job");
		expect(html).toContain("bg_1");
		expect(html).toContain("2 lines matching");
		expect(html).toContain("/ERROR|FAIL/");
		expect(html).toContain("still running");
		// One line of the command; the whole command is its tooltip.
		expect(html).toContain("$ bun run dev</div>");
		expect(html).toContain("Jump to the card that started bg_1");
		expect(html).toContain("ERROR: socket closed\nFAIL web/test/reconnect.test.ts");
	});

	test("a starting card the transcript does not draw (Activities open) keeps the command, offers no jump", () => {
		const html = render(
			[report()],
			() => origin,
			(card) => card.id !== origin.id,
		);
		expect(html).toContain("$ bun run dev</div>");
		expect(html).not.toContain("Jump to the card");
	});

	test("a job whose starting card is gone shows no command and no jump", () => {
		const html = render([report()], () => undefined);
		expect(html).not.toContain("job-notify-command");
		expect(html).not.toContain("Jump to the card");
	});

	test("a daemon is named, never looked up as a job, and says when it ended or stopped reporting", () => {
		let asked = false;
		const html = render(
			[
				report({
					id: "web",
					type: "service",
					running: false,
					stopped: true,
					omitted: 3,
					lines: ["x"],
				}),
			],
			() => {
				asked = true;
				return origin;
			},
		);
		expect(asked).toBe(false);
		expect(html).toContain("Daemon");
		expect(html).toContain("ended");
		expect(html).toContain("4 lines matching");
		expect(html).toContain("3 more lines matched and");
		expect(html).toContain("notify is off for this daemon");
		expect(html).not.toContain("job-notify-command");
	});

	test("lines past the row cap hide behind the hidden-lines note; Ctrl+O shows them all", () => {
		setState("display", "toolRows", "10");
		const lines = Array.from({ length: 14 }, (_, i) => `ERROR ${i + 1}`);
		const capped = render([report({ lines })]);
		expect(capped).toContain("ERROR 10");
		expect(capped).not.toContain("ERROR 11");
		expect(capped).toContain("Show 4 hidden lines");
		setState("toolsExpanded", true);
		const all = render([report({ lines })]);
		expect(all).toContain("ERROR 14");
		expect(all).not.toContain("hidden lines");
	});
});

describe("BashToolCard notify pattern", () => {
	beforeEach(() => installJsxShim());
	afterAll(restoreJsxShim);

	const bash = (args: Record<string, unknown>): ToolItem => ({
		kind: "tool",
		id: 1,
		toolCallId: "call_1",
		name: "bash",
		args,
		status: "done",
		output: "Started background job bg_1",
	});
	const render = (item: ToolItem) => renderToString(() => createComponent(BashToolCard, { item }));

	test("a call with a notify regex names it in the header", () => {
		const html = render(bash({ command: "bun run dev", notify: "ERROR|FAIL" }));
		expect(html).toContain("bash-notify");
		expect(html).toContain("/ERROR|FAIL/");
	});

	test("a call without one, or with a blank one the session ignores, shows none", () => {
		expect(render(bash({ command: "ls" }))).not.toContain("bash-notify");
		expect(render(bash({ command: "ls", notify: "  " }))).not.toContain("bash-notify");
	});
});
