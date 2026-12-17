/**
 * The Work Tape's per-program breakdown over hand-built traces: the ordering, the repeated and the
 * running program, the units a callout runs for its operands, the row cap, and what counts as a program.
 */
import { describe, expect, test } from "bun:test";
import type { ShellTrace, ShellTraceNode, ShellTraceResolved } from "@oh-my-pi/pi-wire";
import {
	SHELL_PROGRAM_LABEL_CHARS,
	SHELL_PROGRAMS_MAX_ROWS,
	shellPrograms,
} from "../shell-programs";

/** A simple command over `source`'s bytes `[lo, hi)`, with the command word as its child. */
function simple(
	source: string,
	lo: number,
	hi: number,
	over: Partial<ShellTraceNode>,
): ShellTraceNode[] {
	const word = source.slice(lo, hi).split(" ")[0] ?? "";
	return [
		{
			k: "simple",
			lo,
			hi,
			state: "ok",
			res: "external",
			runs: 1,
			ns: 1_000_000,
			at: 0,
			st: 0,
			...over,
		},
		{ k: "word", lo, hi: lo + word.length, p: 0, state: "skipped" },
	];
}

/** One id-shifted node list, so `p` points at the command's own index. */
function unitNodes(commands: ShellTraceNode[][]): ShellTraceNode[] {
	const nodes: ShellTraceNode[] = [];
	for (const command of commands) {
		const id = nodes.length;
		nodes.push(...command.map((node) => (node.p === undefined ? node : { ...node, p: id })));
	}
	return nodes;
}

const trace = (
	script: string,
	nodes: ShellTraceNode[],
	over: Partial<ShellTrace> = {},
): ShellTrace => ({
	v: 1,
	seq: 1,
	status: 0,
	t_ns: 50_000_000,
	script,
	units: [{ at: 0, line: 1, nodes }],
	...over,
});

describe("shellPrograms", () => {
	test("rows keep the order programs first ran in, by the journal when it holds their start", () => {
		const script = "sed p; rg x";
		// `sed` ran last (its node's own start is the later one) but its first run is the journal's earliest.
		const nodes = unitNodes([
			simple(script, 0, 5, { at: 9_000_000, runs: 2, ns: 4_000_000 }),
			simple(script, 7, 11, { at: 3_000_000 }),
		]);
		const programs = shellPrograms(
			trace(script, nodes, {
				history: [
					{ seq: 1, t_ns: 1_000_000, kind: "CmdStart", u: 0, n: 0 },
					{ seq: 2, t_ns: 3_000_000, kind: "CmdStart", u: 0, n: 2 },
					{ seq: 3, t_ns: 9_000_000, kind: "CmdStart", u: 0, n: 0 },
				],
			}),
		);
		expect(programs?.rows.map((row) => row.name)).toEqual(["sed", "rg"]);
		expect(programs?.rows[0]).toMatchObject({ runs: 2, ms: 4, startMs: 1, label: "sed p" });
		expect(programs?.rows[1]?.runs).toBeUndefined();
	});

	test("without a journal, rows follow each node's own start", () => {
		const script = "b; a";
		const nodes = unitNodes([
			simple(script, 0, 1, { at: 8_000_000 }),
			simple(script, 3, 4, { at: 2_000_000 }),
		]);
		expect(shellPrograms(trace(script, nodes))?.rows.map((row) => row.name)).toEqual(["a", "b"]);
	});

	test("a running program counts its open run up to the trace clock and has no status", () => {
		const script = "sleep 99";
		const nodes = unitNodes([
			simple(script, 0, 8, { at: 10_000_000, live: 1, ns: undefined, st: undefined }),
		]);
		const programs = shellPrograms(trace(script, nodes, { status: undefined, t_ns: 70_000_000 }));
		expect(programs?.rows).toEqual([
			{ name: "sleep", label: "sleep 99", kind: "external", state: "run", startMs: 10, ms: 60 },
		]);
	});

	test("failed runs make the row an error, whatever the last run's status", () => {
		const script = "t";
		const nodes = unitNodes([simple(script, 0, 1, { runs: 3, fails: 1, st: 0 })]);
		expect(shellPrograms(trace(script, nodes))?.rows[0]).toMatchObject({
			state: "err",
			runs: 3,
			fails: 1,
			status: 0,
		});
	});

	test("only programs count: builtins, functions and assignments are left out", () => {
		const script = "a b c d e f g h";
		const kinds: ShellTraceResolved[] = [
			"intrinsic",
			"function",
			"none",
			"native",
			"tool",
			"device",
			"self_shell",
			"not_found",
		];
		const nodes = unitNodes(
			kinds.map((res, index) => simple(script, index * 2, index * 2 + 1, { res, at: index })),
		);
		const programs = shellPrograms(trace(script, nodes));
		expect(programs?.rows.map((row) => row.kind)).toEqual([
			"native",
			"tool",
			"device",
			"shell",
			"not_found",
		]);
		expect(programs?.rows.map((row) => row.name)).toEqual(["d", "e", "f", "g", "h"]);
	});

	test("a run that started no program has no breakdown", () => {
		const script = "x=1";
		const nodes = unitNodes([simple(script, 0, 3, { res: "none" })]);
		expect(shellPrograms(trace(script, nodes))).toBeUndefined();
	});

	test("a callout's script stands for its calling command, which is the row", () => {
		const script = "timeout 5 sleep 1";
		const calling = unitNodes([simple(script, 0, 17, { res: "tool" })]);
		const inner = "sleep 1";
		const result = shellPrograms({
			...trace(script, calling),
			units: [
				{ at: 0, line: 1, nodes: calling },
				{ line: 1, source: inner, callout: true, nodes: unitNodes([simple(inner, 0, 7, {})]) },
			],
		});
		expect(result?.rows.map((row) => row.label)).toEqual(["timeout 5 sleep 1"]);
	});

	test("an eval or function body's programs read from its own source", () => {
		const script = 'eval "$x"';
		const body = "git status";
		const result = shellPrograms({
			...trace(script, []),
			units: [
				{ at: 0, line: 1, nodes: [] },
				{
					line: 1,
					source: body,
					runner: { unit: 0, node: 0 },
					nodes: unitNodes([simple(body, 0, 10, { at: 1_000_000 })]),
				},
			],
		});
		expect(result?.rows).toMatchObject([{ name: "git", label: "git status" }]);
	});

	test("a command word that is quoted or expands has no name", () => {
		const script = '"$P" x; ./bin/tool y';
		const nodes = unitNodes([simple(script, 0, 6, { at: 1 }), simple(script, 8, 20, { at: 2 })]);
		const rows = shellPrograms(trace(script, nodes))?.rows;
		// The test builder gives the first command's word the whole `"$P"` text, which is not a literal word.
		expect(rows?.[0]?.name).toBeUndefined();
		expect(rows?.[1]?.name).toBe("tool");
	});

	test("rows are capped, a label is one bounded line", () => {
		const script = `${"p ".repeat(SHELL_PROGRAMS_MAX_ROWS + 25)}`.trim();
		const nodes = unitNodes(
			Array.from({ length: SHELL_PROGRAMS_MAX_ROWS + 25 }, (_, index) =>
				simple(script, index * 2, index * 2 + 1, { at: index }),
			),
		);
		const capped = shellPrograms(trace(script, nodes));
		expect(capped?.rows).toHaveLength(SHELL_PROGRAMS_MAX_ROWS);
		expect(capped?.omitted).toBe(25);

		const long = `cmd ${"x\n\t".repeat(2000)}`;
		const label = shellPrograms(trace(long, unitNodes([simple(long, 0, long.length, {})])))?.rows[0]
			?.label;
		expect(label?.length).toBe(SHELL_PROGRAM_LABEL_CHARS);
		expect(label?.endsWith("…")).toBe(true);
		expect(label).not.toMatch(/[\n\t]/);
	});
});
