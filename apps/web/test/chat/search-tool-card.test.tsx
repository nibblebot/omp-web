/**
 * The grep card through the real `ToolCard` dispatch, rendered with solid's SSR runtime: a result whose
 * details name binary files shows one warning row (zero-match or matching), an older result shows none.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { ToolCard } from "../../components/chat/tools/ToolCard";
import { setState, state, type ToolItem } from "../../state";
import { installJsxShim, restoreJsxShim } from "../web.testkit";

const original = { toolsExpanded: state.toolsExpanded, toolCards: state.display.toolCards };

beforeEach(() => {
	installJsxShim();
	setState("toolsExpanded", false);
	setState("display", "toolCards", "expanded");
});

afterAll(() => {
	restoreJsxShim();
	setState("toolsExpanded", original.toolsExpanded);
	setState("display", "toolCards", original.toolCards);
});

const NOTE =
	"Binary files also match (name one as `path` to search it as text): a.bin, b.bin, c.bin, d.bin, e.bin and 1 more file";
const grep = (output: string, details?: unknown): ToolItem => ({
	kind: "tool",
	id: 1,
	toolCallId: "call_grep_1",
	name: "grep",
	args: { pattern: "x", path: "dist" },
	status: "done",
	output,
	...(details === undefined ? {} : { details }),
});
const render = (item: ToolItem) => renderToString(() => createComponent(ToolCard, { item }));

describe("SearchToolCard binary matches", () => {
	test("a zero-match result names the binary files once, in place of the SDK's note", () => {
		const html = render(
			grep(`No matches in text files\n${NOTE}`, {
				matchCount: 0,
				binaryMatches: ["a.bin", "b.bin", "c.bin", "d.bin", "e.bin", "f.bin"],
			}),
		);
		expect(html).toContain("search-binary");
		expect(html).toContain(
			"Binary files also match: a.bin, b.bin, c.bin, d.bin, e.bin and 1 more file",
		);
		expect(html).toContain("No matches in text files");
		expect(html).not.toContain("name one as");
	});

	test("a matching result keeps its hits and gets the warning row", () => {
		const html = render(
			grep(`[src/a.ts#abcd]\n*3:const ZZ-HIT = 1;\n\n${NOTE}`, { binaryMatches: ["a.bin"] }),
		);
		expect(html).toContain("ZZ-HIT");
		expect(html).toContain("Binary files also match: a.bin");
		expect(html).not.toContain("name one as");
	});

	test("without details, or with malformed ones, the SDK's note stays as text and no warning row shows", () => {
		for (const details of [undefined, { binaryMatches: "a.bin" }, { binaryMatches: [] }]) {
			const html = render(grep(`No matches in text files\n${NOTE}`, details));
			expect(html).not.toContain("search-binary");
			expect(html).toContain("name one as");
		}
	});
});
