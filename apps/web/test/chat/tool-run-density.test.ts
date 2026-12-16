/**
 * The two tool-card axes are independent: Consolidated chooses the run summary row
 * layout, while Collapsed/Expanded still governs the card bodies inside a run.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { groupToolRuns } from "../../chat/tool-runs";
import { ToolRunRow } from "../../components/chat/transcript/cards/ToolRunRow";
import { ToolCard } from "../../components/chat/tools/ToolCard";
import { setState, state, type ToolItem } from "../../state";
import { installJsxShim, restoreJsxShim } from "../web.testkit";

const original = {
	toolsExpanded: state.toolsExpanded,
	toolCards: state.display.toolCards,
	toolLayout: state.display.toolLayout,
};

beforeEach(() => {
	installJsxShim({ onElement: () => undefined });
	setState("toolsExpanded", false);
	setState("display", { toolCards: "expanded", toolLayout: "consolidated" });
});

afterAll(() => {
	restoreJsxShim();
	setState("toolsExpanded", original.toolsExpanded);
	setState("display", { toolCards: original.toolCards, toolLayout: original.toolLayout });
});

const bash = (status: ToolItem["status"]): ToolItem => ({
	kind: "tool",
	id: 1,
	toolCallId: "call_bash_1",
	name: "bash",
	args: { command: "echo body" },
	status,
	output: "ZZ-BODY",
});

const renderRun = (item: ToolItem) => {
	const run = groupToolRuns([item])[0]!;
	return renderToString(() => createComponent(ToolRunRow, { run, waitRuns: new Map() }));
};

const renderCard = (item: ToolItem) => renderToString(() => createComponent(ToolCard, { item }));

describe("tool layout and card density", () => {
	test("a running call under a closed consolidated run follows Expanded density (card, not header-only)", () => {
		const expanded = renderRun(bash("running"));
		expect(expanded).toContain("ZZ-BODY");
		expect(expanded).not.toContain('<details class="card tool-card');

		setState("display", "toolCards", "collapsed");
		const collapsed = renderRun(bash("running"));
		expect(collapsed).toContain('<details class="card tool-card');
	});

	test("Ctrl+O still shows every card body in every layout and density", () => {
		setState("toolsExpanded", true);
		for (const toolLayout of ["full", "consolidated"] as const) {
			for (const toolCards of ["expanded", "collapsed"] as const) {
				setState("display", { toolCards, toolLayout });
				const html = toolLayout === "full" ? renderCard(bash("done")) : renderRun(bash("done"));
				expect(html).toContain("ZZ-BODY");
			}
		}
	});
});
