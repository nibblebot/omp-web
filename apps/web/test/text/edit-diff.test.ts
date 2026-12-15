import { describe, expect, test } from "bun:test";
import {
	capDiffSections,
	cheapEditStats,
	editInputPaths,
	editMove,
	editPreview,
	editTarget,
	highlightDiffRows,
	magicEditSections,
} from "../../text/edit-diff";

describe("magicEditSections", () => {
	const input = [
		"# src/a.ts",
		"Rename `x` to `y`.",
		"",
		"- keep the export",
		"# src/b.ts",
		"Drop the retry.",
		"",
		"# src/a.ts",
		"Also update the doc comment.",
	].join("\n");

	test("names each file once, in order, with its described change", () => {
		expect(magicEditSections({ input })).toEqual([
			{
				path: "src/a.ts",
				text: "Rename `x` to `y`.\n\n- keep the export\n\nAlso update the doc comment.",
			},
			{ path: "src/b.ts", text: "Drop the retry." },
		]);
	});

	test("a `# ` line inside a code fence is code, not a file header", () => {
		const fenced = ["# a.md", "```md", "# not a file", "```", "After the fence."].join("\n");
		expect(magicEditSections({ input: fenced })).toEqual([
			{ path: "a.md", text: "```md\n# not a file\n```\nAfter the fence." },
		]);
	});

	test("a payload still streaming shows the sections it already has", () => {
		expect(magicEditSections({ input: "# src/a.ts\n- Raise" })).toEqual([
			{ path: "src/a.ts", text: "- Raise" },
		]);
		expect(magicEditSections({ input: "#" })).toEqual([]);
	});

	test("every other input dialect and non-payload args render nothing", () => {
		for (const args of [
			{ input: "@@:open src/a.ts\n@@:find\nold\n@@:rep\nnew" },
			{ input: "*** Begin Patch\n*** Update File: src/a.ts\n*** End Patch" },
			{ input: "[src/a.ts#1a2b]\nPUT 1: new" },
			{ input: "" },
			{ path: "src/a.ts", old_string: "x", new_string: "y" },
			null,
		]) {
			expect(magicEditSections(args)).toEqual([]);
		}
	});
});

describe("editPreview", () => {
	test("reads SDK replace args (old_string/new_string)", () => {
		const p = editPreview("edit", { path: "a.ts", old_string: "x\ny", new_string: "x\nz" });
		expect(p?.path).toBe("a.ts");
		expect(p?.added).toBe(1);
		expect(p?.removed).toBe(1);
		expect(p?.rows).toEqual([
			{ type: "context", text: "x" },
			{ type: "del", text: "y" },
			{ type: "add", text: "z" },
		]);
	});

	test("reads batch edits and legacy oldText/newText pairs", () => {
		const batch = editPreview("edit", {
			path: "a.ts",
			edits: [
				{ old_string: "a", new_string: "b" },
				{ old_string: "c", new_string: "d" },
			],
		});
		expect(batch?.added).toBe(2);
		expect(batch?.removed).toBe(2);
		const legacy = editPreview("edit", {
			path: "a.ts",
			edits: [{ oldText: "a", newText: "a\nb" }],
		});
		expect(legacy?.added).toBe(1);
		expect(legacy?.removed).toBe(0);
	});

	test("skips partially streamed edit entries", () => {
		const p = editPreview("edit", {
			path: "a.ts",
			edits: [{ old_string: "a", new_string: "b" }, { old_string: "half" }],
		});
		expect(p?.added).toBe(1);
		expect(p?.removed).toBe(1);
	});

	test("write renders the whole content as added lines", () => {
		const p = editPreview("write", { path: "n.txt", content: "one\ntwo" });
		expect(p).toMatchObject({ path: "n.txt", added: 2, removed: 0 });
		expect(p?.rows.every((r) => r.type === "add")).toBe(true);
	});

	test("parses compact details.diff for patch-style tools", () => {
		const details = { diff: "+12|new line\n-11|old line\n 10|same\n…" };
		const p = editPreview("apply_patch", { input: "*** Begin Patch" }, details);
		expect(p).toMatchObject({ path: null, added: 1, removed: 1 });
		expect(p?.rows).toEqual([
			{ type: "add", text: "new line" },
			{ type: "del", text: "old line" },
			{ type: "context", text: "same" },
		]);
	});

	test("counts files from perFileResults in details", () => {
		const details = { diff: "+1|a", perFileResults: [{ path: "a" }, { path: "b" }] };
		expect(editPreview("apply_patch", { input: "" }, details)?.files).toBe(2);
	});

	test("a single section carries the call's path and all rows", () => {
		const p = editPreview("edit", { path: "a.ts", old_string: "x", new_string: "y" });
		expect(p?.sections).toEqual([{ path: "a.ts", rows: p?.rows ?? [] }]);
	});

	test("splits rows per file when perFileResults cover the combined diff", () => {
		const details = {
			diff: "-1|a\n+1|b\n+1|c",
			perFileResults: [
				{ path: "x.ts", diff: "-1|a\n+1|b" },
				{ path: "y.py", diff: "+1|c" },
			],
		};
		const p = editPreview("apply_patch", { input: "" }, details);
		expect(p?.sections.map((s) => [s.path, s.rows.length])).toEqual([
			["x.ts", 2],
			["y.py", 1],
		]);
	});

	test("keeps one section when per-file results do not match the combined diff", () => {
		const details = {
			diff: "-1|a\n+1|b",
			perFileResults: [{ path: "x.ts" }, { path: "y.py", diff: "+1|c" }],
		};
		expect(editPreview("apply_patch", { input: "" }, details)?.sections).toHaveLength(1);
	});

	test("returns null when nothing is renderable (no raw-args fallback)", () => {
		expect(editPreview("edit", { path: 42 })).toBeNull();
		expect(editPreview("edit", null)).toBeNull();
		expect(editPreview("write", { path: "x" })).toBeNull();
		expect(editPreview("hashline", { input: "@@" })).toBeNull();
	});
});

describe("editInputPaths", () => {
	const sloppy = [
		"@@:open src/a.ts",
		"@@:find",
		"old",
		"@@:rep",
		"new",
		'@@:open "dir with space/b.ts"',
		"@@:find",
		"x",
		"@@:rep",
		"y",
		"@@:open src/a.ts",
		"@@:find",
		"more",
		"@@:rep",
		"",
	].join("\n");

	test("a sloppy payload names each opened file once, in order", () => {
		expect(editInputPaths({ input: sloppy })).toEqual(["src/a.ts", "dir with space/b.ts"]);
	});

	test("an apply_patch payload names its file headers", () => {
		const input = "*** Begin Patch\n*** Update File: lib/x.ts\n@@\n-a\n+b\n*** End Patch";
		expect(editInputPaths({ input })).toEqual(["lib/x.ts"]);
	});

	test("a magic payload names its `# path` files", () => {
		const input = "# src/a.ts\nRaise the timeout.\n# src/b.ts\nDrop the retry.";
		expect(editInputPaths({ input })).toEqual(["src/a.ts", "src/b.ts"]);
		expect(editPreview("edit", { input })).toBeNull();
	});

	test("args without a recognized payload name nothing", () => {
		expect(editInputPaths({ path: "a.ts", old_string: "x", new_string: "y" })).toEqual([]);
		expect(editInputPaths({ input: "*** Begin Patch" })).toEqual([]);
		expect(editInputPaths(null)).toEqual([]);
	});

	test("the payload's file fills in the path only when neither args nor details name one", () => {
		const input = "@@:open src/a.ts\n@@:find\nold\n@@:rep\nnew";
		expect(editPreview("edit", { input }, { diff: "-1|old\n+1|new" })?.path).toBe("src/a.ts");
		expect(cheapEditStats("edit", { input }, { diff: "-1|old\n+1|new" })?.path).toBe("src/a.ts");
		// The result's path is the file after a rename, so it wins once the call settles.
		expect(editPreview("edit", { input }, { diff: "+1|new", path: "src/renamed.ts" })?.path).toBe(
			"src/renamed.ts",
		);
	});
});

describe("editMove and editTarget", () => {
	test("a bash or eval run's move card reads from → to, with no rows to diff", () => {
		// The SDK's `moveCard` (tools/file-changes.ts): an edit dispatch that renamed the file unchanged.
		const args = { path: "/repo/a.ts", rename: "/repo/lib/a.ts" };
		const details = {
			diff: "",
			path: "/repo/lib/a.ts",
			sourcePath: "/repo/a.ts",
			move: "/repo/lib/a.ts",
		};
		const move = editMove(args, details);
		expect(move).toEqual({ from: "/repo/a.ts", to: "/repo/lib/a.ts" });
		expect(editTarget(args, cheapEditStats("edit", args, details), move)).toBe(
			"/repo/a.ts → /repo/lib/a.ts",
		);
		expect(editPreview("edit", args, details)?.rows).toEqual([]);
	});

	test("the edit tool's own rename reads its source from the result, not the payload's files", () => {
		const input = [
			"*** Begin Patch",
			"*** Update File: src/a.ts",
			"*** Move to: src/b.ts",
			"@@",
			"-old",
			"+new",
			"*** End Patch",
		].join("\n");
		const details = {
			diff: "-1|old\n+1|new",
			path: "src/b.ts",
			sourcePath: "src/a.ts",
			move: "src/b.ts",
		};
		const move = editMove({ input }, details);
		expect(move).toEqual({ from: "src/a.ts", to: "src/b.ts" });
		expect(editTarget({ input }, cheapEditStats("edit", { input }, details), move)).toBe(
			"src/a.ts → src/b.ts",
		);
	});

	test("a patch-mode entry's rename names the destination before the result arrives", () => {
		const args = { path: "src/a.ts", edits: [{ op: "update", rename: "src/b.ts" }] };
		const move = editMove(args);
		expect(move).toEqual({ from: "src/a.ts", to: "src/b.ts" });
		expect(editTarget(args, undefined, move)).toBe("src/a.ts → src/b.ts");
	});

	test("a call that keeps its file heads the card with its file, its file count, or its payload's files", () => {
		const args = { path: "a.ts", old_string: "x", new_string: "y" };
		expect(editMove(args, { diff: "-1|x\n+1|y", path: "a.ts" })).toBeUndefined();
		const stats = { path: "a.ts", files: 1, added: 1, removed: 1 };
		expect(editTarget(args, stats, undefined)).toBe("a.ts");
		expect(editTarget(args, { ...stats, files: 3 }, undefined)).toBe("3 files");
		const sloppy = "@@:open a.ts\n@@:find\nx\n@@:rep\ny\n@@:open b.ts\n@@:find\nx\n@@:rep\ny";
		expect(editTarget({ input: sloppy }, undefined, undefined)).toBe("2 files");
		expect(editTarget({ input: "@@:open a.ts" }, undefined, undefined)).toBe("a.ts");
	});
});

/**
 * Stand-in for highlightLines with whole-text semantics: lines inside a
 * block comment (across lines) become `<c>`, the rest `<p>`.
 */
function fakeHighlight(code: string): string[] {
	let inComment = false;
	return code.split("\n").map((line) => {
		const startsInComment = inComment;
		if (line.includes("/*")) inComment = true;
		if (line.includes("*/")) inComment = false;
		const tag = startsInComment || line.includes("/*") ? "c" : "p";
		return `<${tag}>${line}</${tag}>`;
	});
}

describe("cheapEditStats", () => {
	const details = {
		diff: "+1|a\n-2|b\n 3|c\n+4|d",
		perFileResults: [
			{ path: "a.ts", diff: "+1|a\n-2|b" },
			{ path: "b.ts", diff: " 3|c\n+4|d" },
		],
	};

	test("a write counts its lines the way the diff rows do", () => {
		for (const content of [
			"",
			"x",
			"x\n",
			"a\nb",
			"a\nb\n",
			"\n",
			"a\n\nb\n\n",
			"one\ntwo\nthree",
		]) {
			const args = { path: "n.txt", content };
			const full = editPreview("write", args);
			const cheap = cheapEditStats("write", args);
			expect(cheap).toEqual({
				path: full?.path ?? null,
				files: full?.files ?? 0,
				added: full?.added ?? 0,
				removed: full?.removed ?? 0,
			});
		}
	});

	test("a compact diff result counts the way the parsed rows do", () => {
		const full = editPreview("apply_patch", { input: "" }, details);
		expect(cheapEditStats("apply_patch", { input: "" }, details)).toEqual({
			path: full?.path ?? null,
			files: full?.files ?? 0,
			added: full?.added ?? 0,
			removed: full?.removed ?? 0,
		});
	});

	test("declines replacements and calls with nothing to count", () => {
		expect(
			cheapEditStats("edit", { path: "a.ts", old_string: "x", new_string: "y" }),
		).toBeUndefined();
		expect(cheapEditStats("write", { path: "x" })).toBeUndefined();
		expect(cheapEditStats("hashline", { input: "@@" })).toBeUndefined();
	});
});

describe("capDiffSections", () => {
	const row = (text: string) => ({ type: "add" as const, text });
	const files = [
		{ path: "a.ts", rows: [row("a1"), row("a2"), row("a3")] },
		{ path: "b.ts", rows: [row("b1"), row("b2")] },
	];

	test("keeps whole sections within the cap and cuts the one it lands in", () => {
		expect(capDiffSections(files, 99)).toEqual(files);
		expect(capDiffSections(files, 4)).toEqual([files[0], { path: "b.ts", rows: [row("b1")] }]);
		expect(capDiffSections(files, 2)).toEqual([{ path: "a.ts", rows: [row("a1"), row("a2")] }]);
		expect(capDiffSections(files, 0)).toEqual([]);
	});

	test("an uncapped section keeps its identity", () => {
		expect(capDiffSections(files, 3)[0]).toBe(files[0]);
	});
});

describe("highlightDiffRows", () => {
	test("del rows take the old side, add rows the new side, context the new side", () => {
		const seen: string[] = [];
		const html = highlightDiffRows(
			[
				{ type: "context", text: "a" },
				{ type: "del", text: "old" },
				{ type: "add", text: "new1" },
				{ type: "add", text: "new2" },
				{ type: "context", text: "z" },
			],
			(code) => {
				seen.push(code);
				return code.split("\n").map((l) => `[${l}]`);
			},
		);
		expect(seen).toEqual(["a\nold\nz", "a\nnew1\nnew2\nz"]);
		expect(html).toEqual(["[a]", "[old]", "[new1]", "[new2]", "[z]"]);
	});

	test("a block comment spanning context and add rows stays colored", () => {
		const html = highlightDiffRows(
			[
				{ type: "context", text: "/* header" },
				{ type: "add", text: " added note" },
				{ type: "context", text: " end */" },
				{ type: "add", text: "code()" },
			],
			fakeHighlight,
		);
		expect(html).toEqual([
			"<c>/* header</c>",
			"<c> added note</c>",
			"<c> end */</c>",
			"<p>code()</p>",
		]);
	});

	test("a comment opened only on the deleted side does not color added rows", () => {
		const html = highlightDiffRows(
			[
				{ type: "del", text: "/* gone" },
				{ type: "del", text: "still gone */" },
				{ type: "add", text: "live()" },
			],
			fakeHighlight,
		);
		expect(html).toEqual(["<c>/* gone</c>", "<c>still gone */</c>", "<p>live()</p>"]);
	});

	test("collapse rows map to null and an add-only diff highlights one side", () => {
		const calls: string[] = [];
		const html = highlightDiffRows(
			[
				{ type: "add", text: "a" },
				{ type: "collapse", count: 5 },
				{ type: "add", text: "b" },
			],
			(code) => {
				calls.push(code);
				return code.split("\n");
			},
		);
		expect(calls).toEqual(["a\nb"]);
		expect(html).toEqual(["a", null, "b"]);
	});

	test("returns null when the highlighter declines or returns a mismatched line count", () => {
		const rows = [{ type: "add", text: "a" }] as const;
		expect(highlightDiffRows([...rows], () => null)).toBeNull();
		expect(highlightDiffRows([...rows], () => ["x", "y"])).toBeNull();
	});
});
