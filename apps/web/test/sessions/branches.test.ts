import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { BranchesGraph } from "../../features/branches";
import { branchSummary, type BranchRow } from "../../store/branches";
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
		const folded: BranchRow[] = [
			{
				...rows[0]!,
				keys: ["a1"],
			},
			rows[1]!,
		];
		expect(branchSummary(folded)).toEqual({ branches: 2, splits: 1 });
	});

	test("a linear session is one branch and no split", () => {
		expect(branchSummary([rows[2]!])).toEqual({ branches: 1, splits: 0 });
	});
});

describe("BranchesGraph", () => {
	const render = () => renderToString(() => createComponent(BranchesGraph, { rows }));

	test("labels each split and branch end with its own row copy", () => {
		const html = render();
		expect(html).toContain("2 branches");
		expect(html).toContain("1 split point");
		expect(html).toContain("after “first question”");
		expect(html).toContain("another question");
		expect(html).toContain("second question");
		expect(html).toContain("→ second answer");
		expect(html).toContain("split");
	});

	test("marks only the rows the current branch runs through", () => {
		const html = render();
		expect(html.match(/data-current="true"/g)).toHaveLength(2);
		expect(html).toContain('data-kind="leaf"');
	});

	test("draws a lane gutter as wide as the row's lanes", () => {
		const html = render();
		// The split opens a second lane; its marker and branch-out live in a 2-lane gutter.
		expect(html).toContain('width="36"');
		expect(html).toContain("branches-rail");
		expect(html).toContain("branches-marker-ring");
	});
});
