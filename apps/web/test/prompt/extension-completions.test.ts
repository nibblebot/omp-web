import { describe, expect, test } from "bun:test";
import {
	applyExtensionEdit,
	EXTENSION_CONTEXT_CHARS,
	extensionQueryWindow,
	extensionRows,
	extensionToken,
} from "../../prompt/extension-completions";

const hash = { triggers: ["#"] };

describe("extensionToken", () => {
	test("never asks a session that advertises no provider", () => {
		expect(extensionToken("#ab", 3, undefined)).toBeNull();
	});

	test("asks for a token holding a trigger, with the caret at its end", () => {
		expect(extensionToken("fix (#ab", 8, hash)).toEqual({
			mode: "extension",
			query: "(#ab",
			start: 4,
			end: 8,
		});
		expect(extensionToken("#ab rest", 3, hash)?.query).toBe("#ab");
	});

	test("skips a token without a trigger, a caret mid-token, a space before the caret and a code fence", () => {
		expect(extensionToken("abc", 3, hash)).toBeNull();
		expect(extensionToken("#abc", 2, hash)).toBeNull();
		expect(extensionToken("#ab ", 4, hash)).toBeNull();
		expect(extensionToken("```\n#ab", 7, hash)).toBeNull();
	});

	test("without advertised triggers any word token qualifies", () => {
		expect(extensionToken("hello wor", 9, {})?.query).toBe("wor");
	});
});

describe("extension edits", () => {
	test("a long draft sends a window near the caret and the edit lands at the same draft offsets", () => {
		const head = `${"x".repeat(EXTENSION_CONTEXT_CHARS + 50)}\n`;
		const draft = `${head}see #ab now\nnext line`;
		const caret = draft.indexOf(" now");
		const { args, offset } = extensionQueryWindow(draft, caret);
		expect(args).toEqual(["see #ab now", 7]);
		expect(offset).toBe(head.length);

		// The session's edit is relative to the window it got.
		const rows = extensionRows(
			{
				prefix: "#ab",
				items: [
					{
						label: "omp-web#abcd",
						description: "Title",
						edit: { start: 4, end: 7, insert: "omp-web#abcd ", caret: 17 },
					},
				],
			},
			offset,
			args[0].length,
		);
		expect(rows.map((r) => [r.label, r.description])).toEqual([["omp-web#abcd", "Title"]]);
		expect(applyExtensionEdit(draft, rows[0]!.edit)).toEqual({
			text: `${head}see omp-web#abcd  now\nnext line`,
			caret: head.length + "see omp-web#abcd ".length,
		});
	});

	test("malformed rows and answers are dropped", () => {
		expect(extensionRows(null, 0, 3)).toEqual([]);
		expect(extensionRows({ items: "x" }, 0, 3)).toEqual([]);
		const rows = extensionRows(
			{
				prefix: "#a",
				items: [
					{ label: "past end", edit: { start: 0, end: 9, insert: "", caret: 0 } },
					{ label: "reversed", edit: { start: 2, end: 1, insert: "", caret: 0 } },
					{ label: 3, edit: { start: 0, end: 2, insert: "#abc", caret: 4 } },
					{ label: "caret past text", edit: { start: 0, end: 2, insert: "#abc", caret: 9 } },
					{ label: "ok", edit: { start: 0, end: 2, insert: "#abc", caret: 4 } },
				],
			},
			0,
			2,
		);
		expect(rows.map((r) => r.label)).toEqual(["ok"]);
	});
});
