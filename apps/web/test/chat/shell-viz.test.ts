/** The pure helpers of the bash card's shell visualization: row access. */
import { describe, expect, test } from "bun:test";
import type { ShellVizProgramDto, ShellVizRowDto } from "#lib/wire/protocol";
import {
	programExit,
	programNames,
	shellVizPrograms,
	shellVizProgramsOmitted,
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

const program = (over: Partial<ShellVizProgramDto> = {}): ShellVizProgramDto => ({
	name: "rg",
	label: "rg x",
	kind: "external",
	state: "ok",
	startMs: 0,
	ms: 12,
	status: 0,
	...over,
});

describe("programs", () => {
	test("a view without a breakdown lists none", () => {
		expect(shellVizPrograms(view())).toEqual([]);
		expect(shellVizProgramsOmitted(view())).toBe(0);
	});

	test("rows and the count left out come from the answer", () => {
		const answer = view({ programs: { rows: [program()], omitted: 4 } });
		expect(shellVizPrograms(answer)).toHaveLength(1);
		expect(shellVizProgramsOmitted(answer)).toBe(4);
	});

	test("the summary names each program once, in the order they first ran", () => {
		expect(
			programNames([
				program({ name: "rg" }),
				program({ name: "sed" }),
				program({ name: "rg" }),
				program({ name: undefined, label: "$cmd" }),
				program({ name: "python3" }),
			]),
		).toBe("rg · sed · python3");
		expect(programNames([program({ name: undefined })])).toBe("");
	});

	test("a long summary folds the names past six into a count", () => {
		const names = ["a", "b", "c", "d", "e", "f", "g", "h"].map((name) => program({ name }));
		expect(programNames(names)).toBe("a · b · c · d · e · f · +2");
	});

	test("how a program went reads in short words", () => {
		expect(programExit(program())).toBe("exit 0");
		expect(programExit(program({ state: "err", status: 2, fails: 1 }))).toBe("exit 2");
		expect(programExit(program({ state: "err", runs: 5, fails: 2, status: 0 }))).toBe(
			"2 of 5 failed",
		);
		expect(programExit(program({ runs: 3 }))).toBe("exit 0");
		expect(programExit(program({ state: "err", kind: "not_found", status: 127 }))).toBe(
			"not found",
		);
		expect(programExit(program({ state: "run", status: undefined }))).toBe("running");
	});
});
