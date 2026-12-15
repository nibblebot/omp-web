/**
 * A bash or eval card draws the tool commands and file changes the SDK records on its result
 * inside its own body: each dispatch through the wrapped tool's renderer, each change as the
 * edit/write card that would have made it. One call stays one transcript card.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import {
	bashFileChangesTool,
	bashToolCommandsTool,
	evalFileChangesTool,
	moveEditToolItem,
} from "../../../design-system/fixtures/tools";
import { BashToolCard } from "../../components/chat/tools/BashToolCard";
import { EvalToolCard } from "../../components/chat/tools/EvalToolCard";
import { Markdown } from "../../components/ui/Markdown";
import { setState, state, type ToolItem } from "../../state";
import { installJsxShim, restoreJsxShim } from "../web.testkit";

const original = {
	toolsExpanded: state.toolsExpanded,
	toolCards: state.display.toolCards,
};

beforeEach(() => {
	installJsxShim({
		onElement: (type) => (type === Markdown ? { value: "" } : undefined),
	});
	setState("toolsExpanded", true);
	setState("display", "toolCards", "expanded");
});

afterAll(() => {
	restoreJsxShim();
	setState("toolsExpanded", original.toolsExpanded);
	setState("display", "toolCards", original.toolCards);
});

const bash = (item: ToolItem) => renderToString(() => createComponent(BashToolCard, { item }));
const evaluate = (item: ToolItem) => renderToString(() => createComponent(EvalToolCard, { item }));

describe("BashToolCard nested tool commands", () => {
	test("each dispatch renders through its own card inside the bash card, beside the command's access", () => {
		const html = bash(bashToolCommandsTool);
		// One bash card, with the nested cards inside it rather than as extra transcript rows.
		expect(html).toContain("tool-card bash-tool");
		expect(html).toContain('aria-label="Tool commands"');
		// github: the run watch's jobs.
		expect(html).toContain("github-tool");
		expect(html).toContain("CI");
		expect(html).toContain("lint");
		expect(html).toContain("test");
		// lsp: the action header.
		expect(html).toContain("lsp-tool");
		expect(html).toContain("diagnostics");
		expect(html).toContain("apps/web/state.ts");
		// read: path header and the display content as its body.
		expect(html).toContain("read-tool");
		expect(html).toContain("package.json");
		expect(html).toContain('"name": "omp-web"');
		// --help stays a one-line row, as in the terminal.
		expect(html).toContain("lsp --help");
		// The header carries what the run touched.
		expect(html).toContain("bash-access");
		expect(html).toContain('data-access="read"');
	});

	test("a header-only card does not mount the nested bodies", () => {
		setState("toolsExpanded", false);
		setState("display", "toolCards", "collapsed");
		const html = bash(bashToolCommandsTool);
		expect(html).not.toContain("github-tool");
		expect(html).not.toContain("read-tool");
		expect(html).toContain("bash-tool");
		setState("display", "toolCards", "expanded");
	});

	test("a failed dispatch renders its error status", () => {
		const failed: ToolItem = {
			...bashToolCommandsTool,
			details: {
				toolCommands: [
					{
						tool: "lsp",
						mode: "execute",
						exitCode: 1,
						args: { action: "diagnostics", file: "apps/web/missing.ts" },
						inner: { action: "diagnostics", success: false },
					},
				],
			},
		};
		const html = bash(failed);
		expect(html).toContain('data-status="error"');
		expect(html).toContain("missing.ts");
	});
});

describe("BashToolCard and EvalToolCard file changes", () => {
	test("a bash run's changes draw as edit and write cards, with the omitted count in the header", () => {
		const html = bash(bashFileChangesTool);
		expect(html).toContain("tool-changes-label");
		expect(html).toContain("Changed files");
		expect(html).toContain("apps/web/store/toasts.ts");
		expect(html).toContain("docs/notes/bash-access.md");
		expect(html).toContain("Shell access");
		expect(html).toContain("+2 more files changed");
		expect(html).toContain('data-access="write"');
	});

	test("a moved file draws as one edit card headed from → to, its content unchanged", () => {
		const html = bash({
			...bashFileChangesTool,
			args: { command: "mv apps/web/store/toasts.ts apps/web/store/notices.ts" },
			details: {
				access: "write",
				changes: [
					{
						tool: "edit",
						mode: "execute",
						exitCode: 0,
						args: moveEditToolItem.args,
						inner: moveEditToolItem.details,
					},
				],
			},
		});
		expect(html).toContain("apps/web/store/toasts.ts → apps/web/store/notices.ts");
		expect(html).toContain("moved, content unchanged");
		expect(html).not.toContain("no changes");
		expect(html).not.toContain("diff-stats");
	});

	test("an eval cell's changes draw inside the eval card", () => {
		const html = evaluate(evalFileChangesTool);
		expect(html).toContain("tool-card bash-tool");
		expect(html).toContain("Changed files");
		expect(html).toContain("docs/notes/eval-output.md");
		expect(html).toContain("Written by a cell.");
		expect(html).not.toContain('aria-label="Tool commands"');
	});
});
