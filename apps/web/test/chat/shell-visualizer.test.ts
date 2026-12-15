/**
 * The bash card's shell visualization, rendered through solid's SSR runtime: an empty slot until the
 * card nears the viewport (nothing fetched or mounted before), none while `display.shellVisualization`
 * is off; a call the session reported unavailable draws none; a subagent's card keys that memory by
 * the subagent the transcript pane provides.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { BashToolCard } from "../../components/chat/tools/BashToolCard";
import { ShellVizSubagentContext } from "../../components/chat/tools/ShellVisualizer";
import { setState, state, type ToolItem } from "../../state";
import {
	forgetShellVizUnavailable,
	rememberShellVizUnavailable,
	shellVizKey,
} from "../../store/shell-viz";
import { installJsxShim, restoreJsxShim } from "../web.testkit";

const original = {
	workspaceId: state.currentWorkspaceId,
	toolsExpanded: state.toolsExpanded,
	settingValues: state.settingValues,
};

beforeEach(() => {
	installJsxShim({ onElement: () => undefined });
	setState("currentWorkspaceId", "sess-a");
	setState("toolsExpanded", false);
	setState("settingValues", {});
	forgetShellVizUnavailable();
});

afterAll(() => {
	restoreJsxShim();
	forgetShellVizUnavailable();
	setState("currentWorkspaceId", original.workspaceId);
	setState("toolsExpanded", original.toolsExpanded);
	setState("settingValues", original.settingValues);
});

const bashCall = (over: Partial<ToolItem> = {}): ToolItem => ({
	kind: "tool",
	id: 2,
	toolCallId: "call_2",
	name: "bash",
	args: { command: "echo hi" },
	status: "done",
	output: "hi",
	details: { exitCode: 0, shellTrace: true },
	...over,
});

const render = (item: ToolItem, subagentId?: string) =>
	renderToString(() =>
		subagentId === undefined
			? createComponent(BashToolCard, { item })
			: createComponent(ShellVizSubagentContext.Provider, {
					value: subagentId,
					get children() {
						return createComponent(BashToolCard, { item });
					},
				}),
	);

/** The card holds the visualization's slot. */
const SLOT = /class="shell-viz\s*"/;

describe("shell visualization", () => {
	test("the slot holds the command as written until the card nears the viewport, with no tabs or control", () => {
		const html = render(bashCall());
		expect(html).toMatch(SLOT);
		expect(html).toMatch(/class="bash-input\s*"/);
		expect(html).not.toContain("shell-viz-body");
		expect(html).not.toContain("Loading");
		expect(html).not.toContain("Visualize");
		expect(html).not.toContain(">Raw<");
		expect(html).not.toContain("<details");
	});

	test("a running call has it: its updates carry no details", () => {
		expect(render(bashCall({ status: "running", details: undefined }))).toMatch(SLOT);
	});

	test("a settled result has it only with the session's shellTrace marker", () => {
		expect(render(bashCall({ details: { exitCode: 0 } }))).not.toMatch(SLOT);
		expect(render(bashCall({ details: undefined }))).not.toMatch(SLOT);
		expect(render(bashCall({ details: { shellTrace: false } }))).not.toMatch(SLOT);
	});

	test("display.shellVisualization off keeps the `$ command` header and the raw output", () => {
		setState("settingValues", { "display.shellVisualization": false });
		const off = render(bashCall({ output: "hi\n\n\n[took 3.42s]", details: settled }));
		expect(off).not.toMatch(SLOT);
		expect(off).not.toContain("bash-input");
		expect(off).not.toContain("bash-section-label");
		expect(off).not.toContain("bash-run-foot");
		expect(off).toContain("[took 3.42s]");
		expect(render(bashCall({ status: "running" }))).not.toMatch(SLOT);
		setState("settingValues", { "display.shellVisualization": true });
		expect(render(bashCall())).toMatch(SLOT);
	});

	test("a call the session had no visualization for keeps the command as written", () => {
		rememberShellVizUnavailable(shellVizKey("call_2"));
		const html = render(bashCall());
		expect(html).not.toMatch(SLOT);
		expect(html).toMatch(/class="bash-input\s*"/);
		expect(render(bashCall({ toolCallId: "call_3" }))).toMatch(SLOT);
	});

	test("a subagent's running call waits for its result: its transcript holds no trace before", () => {
		expect(render(bashCall({ status: "running", details: undefined }), "agent-1")).not.toMatch(
			SLOT,
		);
		expect(render(bashCall(), "agent-1")).toMatch(SLOT);
	});

	test("a subagent's card is keyed by its subagent", () => {
		rememberShellVizUnavailable(shellVizKey("call_2", "agent-1"));
		expect(render(bashCall(), "agent-1")).not.toMatch(SLOT);
		expect(render(bashCall(), "agent-2")).toMatch(SLOT);
		expect(render(bashCall())).toMatch(SLOT);
	});
});

/** A failed run's details: time against the timeout, exit code, and the trace marker. */
const settled = {
	exitCode: 1,
	wallTimeMs: 3420,
	wallTimeNoticeEmitted: true,
	timeoutSeconds: 300,
	shellTrace: true,
};

describe("the TUI's frame", () => {
	test("the header names the call's intent and the command takes its place in the body", () => {
		const html = render(
			bashCall({ args: { command: "echo hi", i: "Greeting: say hi to the user" } }),
		);
		expect(html).toMatch(/class="tool-arg\s*"\s*>Greeting</);
		expect(html.indexOf("shell-command")).toBeGreaterThan(html.indexOf("bash-input"));
	});

	test("a call without an intent names its command's first line in the header", () => {
		const html = render(bashCall({ args: { command: "git status --short\ngit log -1" } }));
		expect(html).toMatch(/class="tool-arg\s*"\s*>git status --short</);
	});

	test("the output sits under an Output label, its notices moved to the foot", () => {
		const html = render(
			bashCall({
				status: "error",
				output: "hi\n\n\n[took 3.42s]\n[exit code 1]",
				details: settled,
			}),
		);
		expect(html).toMatch(/class="bash-section-label\s*"\s*>Output</);
		expect(html).toMatch(/<pre class="terminal\s*"\s*>hi<\/pre>/);
		expect(html).not.toContain("[took");
		expect(html).not.toContain("[exit code");
		expect(html).toContain("3.4s/5m");
		expect(html).toMatch(/class="bash-run-exit\s*"\s*>exit (<!--!\$-->)?1/);
	});

	test("no output draws no Output label", () => {
		expect(render(bashCall({ output: "" }))).not.toContain("bash-section-label");
	});
});
