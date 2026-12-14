import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { BranchesGraph } from "../../features/branches";
import {
	branchRowFor,
	branchRowsMatching,
	branchSummary,
	type BranchRow,
} from "../../store/branches";
import { installJsxShim, restoreJsxShim } from "../web.testkit";

/** Rows as the server composes them: one split at `a1`, two branch ends. */
const rows: BranchRow[] = [
	{
		kind: "split",
		at: "a1",
		keys: [],
		shape: { depth: 0, top: false, parent: true, cells: ["node", "corner"], below: [true, true] },
		label: "after “first question”",
		current: true,
	},
	{
		kind: "leaf",
		at: "a3",
		keys: ["a3"],
		shape: { depth: 1, top: true, parent: false, cells: ["rail", "node"], below: [true] },
		label: "another question",
		detail: "→ another answer",
		entryLabel: "Draft B",
		current: false,
	},
	{
		kind: "leaf",
		at: "a2",
		keys: ["a2"],
		shape: { depth: 0, top: true, parent: false, cells: ["node"], below: [] },
		label: "second question",
		detail: "→ second answer",
		current: true,
	},
];

beforeEach(() => {
	restoreJsxShim();
	installJsxShim();
});

afterAll(restoreJsxShim);

describe("branchSummary", () => {
	test("counts each branch end once and each split once", () => {
		expect(branchSummary(rows)).toEqual({ branches: 2, splits: 1 });
	});

	test("counts the ends a split folded in as branches", () => {
		const folded: BranchRow[] = [{ ...rows[0]!, keys: ["a1"] }, rows[1]!];
		expect(branchSummary(folded)).toEqual({ branches: 2, splits: 1 });
	});

	test("a linear session is one branch and no split", () => {
		expect(branchSummary([rows[2]!])).toEqual({ branches: 1, splits: 0 });
	});
});

describe("branchRowsMatching", () => {
	const ats = (query: string) => branchRowsMatching(rows, query).map((row) => row.at);

	test("a blank search shows every row", () => {
		expect(ats("")).toEqual(["a1", "a3", "a2"]);
		expect(ats("   ")).toEqual(["a1", "a3", "a2"]);
	});

	test("every token must occur, in any order and case, across label and detail", () => {
		expect(ats("QUESTION second")).toEqual(["a2"]);
		expect(ats("another answer")).toEqual(["a3"]);
		expect(ats("question")).toEqual(["a1", "a3", "a2"]);
		expect(ats("second nowhere")).toEqual([]);
	});

	test("a row's entry label is searched too", () => {
		expect(ats("draft")).toEqual(["a3"]);
		expect(ats("draft another")).toEqual(["a3"]);
	});
});

describe("branchRowFor", () => {
	test("lands on the row standing on the entry", () => {
		expect(branchRowFor(rows, "a3", "a2")?.at).toBe("a3");
	});

	test("an entry no row stands on lands on the current branch's own row", () => {
		expect(branchRowFor(rows, "n7", "a2")?.at).toBe("a2");
		expect(branchRowFor(rows, null, "a2")?.at).toBe("a2");
	});

	test("without a row on the leaf, the last row the current branch runs through", () => {
		expect(branchRowFor(rows, null, "gone")?.at).toBe("a2");
		const offBranch = rows.map((row) => ({ ...row, current: row.at === "a1" }));
		expect(branchRowFor(offBranch, null, null)?.at).toBe("a1");
	});

	test("no rows, no selection", () => {
		expect(branchRowFor([], "a1", "a1")).toBeUndefined();
	});
});

describe("BranchesGraph", () => {
	const render = (selectedAt: string | null = null) =>
		renderToString(() =>
			createComponent(BranchesGraph, {
				rows,
				selectedAt,
				detail: () => "ROW ACTIONS",
			}),
		);

	test("labels each split and branch end with its own row copy and entry label", () => {
		const html = render();
		expect(html).toContain("after “first question”");
		expect(html).toContain("another question");
		expect(html).toContain("→ second answer");
		expect(html).toContain("Draft B");
		expect(html).toContain('data-kind="split"');
	});

	test("marks only the rows the current branch runs through", () => {
		expect(render().match(/data-current="true"/g)).toHaveLength(2);
	});

	test("shows the detail block under the selected row only", () => {
		expect(render()).not.toContain("ROW ACTIONS");
		const html = render("a3");
		expect(html.match(/ROW ACTIONS/g)).toHaveLength(1);
		// Between the selected row and the next one.
		expect(html.indexOf("ROW ACTIONS")).toBeGreaterThan(html.indexOf('data-at="a3"'));
		expect(html.indexOf("ROW ACTIONS")).toBeLessThan(html.indexOf('data-at="a2"'));
		expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
	});

	test("draws a lane gutter as wide as the row's lanes", () => {
		const html = render();
		// The split opens a second lane; its marker and branch-out live in a 2-lane gutter.
		expect(html).toContain('width="36"');
		expect(html).toContain("branches-rail");
		expect(html).toContain("branches-marker-ring");
	});
});
