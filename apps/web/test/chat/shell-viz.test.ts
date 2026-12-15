/** The pure helpers of the bash card's shell visualization: row access. */
import { describe, expect, test } from "bun:test";
import type { ShellVizRowDto } from "#lib/wire/protocol";
import {
	shellVizOmitted,
	shellVizRowText,
	shellVizRows,
	type ShellVizView,
} from "../../chat/shell-viz";

const row = (...texts: string[]): ShellVizRowDto => ({
	depth: 0,
	segments: texts.map((text) => ({ text })),
});

const view = (over: Partial<ShellVizView> = {}): ShellVizView => ({
	available: true,
	running: false,
	status: 0,
	pseudo: [row("a = ", '"1"')],
	raw: [row("a=1"), row("b=2")],
	timeline: { length: 65, cursor: 65, elapsedNs: 31_883_506, durationNs: 31_883_506 },
	...over,
});

describe("rows", () => {
	test("rows follow the chosen rendering", () => {
		expect(shellVizRows(view(), "pseudo")).toHaveLength(1);
		expect(shellVizRows(view(), "raw")).toHaveLength(2);
	});

	test("omitted rows are counted per rendering", () => {
		expect(shellVizOmitted(view(), "raw")).toBe(0);
		expect(shellVizOmitted(view({ omittedRows: { pseudo: 7, raw: 2 } }), "pseudo")).toBe(7);
		expect(shellVizOmitted(view({ omittedRows: { pseudo: 7, raw: 2 } }), "raw")).toBe(2);
	});

	test("a row's text joins its runs", () => {
		expect(shellVizRowText(row("a = ", '"1"'))).toBe('a = "1"');
	});
});
