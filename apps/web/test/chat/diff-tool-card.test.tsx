/**
 * The diff card through the real `ToolCard` dispatch, rendered with solid's SSR runtime: an
 * `edit.mode: magic` call shows its described changes as Markdown through the sanitized renderer
 * while the apply model writes the patches, and the result's diff takes over once it arrives. A
 * renamed file's card reads `from → to`.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { renameEditToolItem } from "../../../design-system/fixtures/tools";
import { ToolCard } from "../../components/chat/tools/ToolCard";
import { Markdown } from "../../components/ui/Markdown";
import { setState, state, type ToolItem } from "../../state";
import { installJsxShim, restoreJsxShim } from "../web.testkit";

const original = { toolsExpanded: state.toolsExpanded, toolCards: state.display.toolCards };

beforeEach(() => {
	installJsxShim({
		onElement: (type, props) =>
			type === Markdown ? { value: `<div class="md">${String(props.src)}</div>` } : undefined,
	});
	setState("toolsExpanded", true);
	setState("display", "toolCards", "expanded");
});

afterAll(() => {
	restoreJsxShim();
	setState("toolsExpanded", original.toolsExpanded);
	setState("display", "toolCards", original.toolCards);
});

const magicInput = [
	"# apps/web/store/toasts.ts",
	"Raise `TOAST_DISMISS_MS` from 4000 to 5000.",
	"",
	"- keep the exported name",
	"",
	"# apps/web/components/ui/Toast.tsx",
	"Pause the dismiss timeout while the toast is hovered.",
].join("\n");

const edit = (over: Partial<ToolItem>): ToolItem => ({
	kind: "tool",
	id: 1,
	toolCallId: "call_edit_1",
	name: "edit",
	args: { input: magicInput },
	status: "running",
	output: "",
	...over,
});

const render = (item: ToolItem) => renderToString(() => createComponent(ToolCard, { item }));

describe("DiffToolCard magic edit", () => {
	test("a running magic call renders each file's described change as Markdown", () => {
		const html = render(edit({}));
		expect(html).toContain("magic-view");
		expect(html).toContain(`>apps/web/store/toasts.ts</div>`);
		expect(html).toContain("Raise `TOAST_DISMISS_MS` from 4000 to 5000.");
		expect(html).toContain("- keep the exported name");
		expect(html).toContain(`>apps/web/components/ui/Toast.tsx</div>`);
		expect(html).toContain("Pause the dismiss timeout while the toast is hovered.");
		// The header names the file count, since the sections live in the body.
		expect(html).toContain("2 files");
		expect(html).not.toContain("preparing…");
	});

	test("a single-file magic call leaves the path to the header", () => {
		const html = render(
			edit({ args: { input: "# apps/web/store/toasts.ts\nRaise the timeout." } }),
		);
		expect(html).not.toContain("magic-path");
		expect(html).toContain("Raise the timeout.");
		expect(html).toContain(">apps/web/store/toasts.ts</span>");
	});

	test("a result's diff replaces the described changes", () => {
		const html = render(
			edit({
				status: "done",
				output: "Applied 2 edits",
				details: {
					diff: "-12|export const TOAST_DISMISS_MS = 4000;\n+12|export const TOAST_DISMISS_MS = 5000;",
				},
			}),
		);
		expect(html).toContain("diff-view");
		expect(html).toContain("export const TOAST_DISMISS_MS = 5000;");
		expect(html).not.toContain("magic-view");
	});

	test("another freeform payload never renders as described changes", () => {
		const sloppy = render(
			edit({
				args: { input: "@@:open apps/web/store/toasts.ts\n@@:find\nold\n@@:rep\nnew" },
			}),
		);
		expect(sloppy).not.toContain("magic-view");
		expect(sloppy).toContain("preparing…");
		const applyPatch = render(
			edit({
				name: "apply_patch",
				args: {
					input: "*** Begin Patch\n*** Update File: apps/web/store/toasts.ts\n*** End Patch",
				},
			}),
		);
		expect(applyPatch).not.toContain("magic-view");
	});

	test("a failed magic call shows its error output, not the description", () => {
		const html = render(
			edit({
				status: "error",
				output: "[apps/web/store/toasts.ts] not applied: no match",
			}),
		);
		expect(html).toContain("not applied: no match");
		expect(html).not.toContain("magic-view");
	});
});

describe("DiffToolCard move", () => {
	test("an edit that renamed its file heads the card from → to and shows its diff", () => {
		const html = render(renameEditToolItem);
		expect(html).toContain("apps/web/store/toasts.ts → apps/web/store/notices.ts");
		expect(html).toContain("diff-stats");
		// The diff lines may be syntax-highlighted (once hljs has loaded): compare their text.
		expect(html.replace(/<[^>]+>/g, "")).toContain("export const NOTICE_DISMISS_MS = 4000;");
		expect(html).not.toContain("content unchanged");
	});
});
