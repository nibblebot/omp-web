import type { ShellVizDto, ShellVizProgramDto, ShellVizRowDto } from "#lib/wire/protocol";
import type { ToolItem } from "../../web/state";
import type { CallHandlers } from "../session";
import { argRecord } from "./subagents";

/** An available `getShellVisualization` answer. */
export type ShellVizFixture = Extract<ShellVizDto, { available: true }>;

/**
 * Answers of the session's own presentation engine for two real bash runs (captured from the SDK's
 * embedded shell): a loop with variables and a failing `curl`, and a build whose
 * commands exit 1.
 */
export const shellVizRetryScript =
	'attempts=0\nfor host in api.example.test cache.example.test; do\n  attempts=$((attempts+1))\n  if ! curl -fsS --max-time 2 "https://$host/health" > /dev/null; then\n    echo "$host is down" >&2\n  fi\ndone\necho "checked $attempts hosts"';
export const shellVizRetry: ShellVizFixture = {
	available: true,
	running: false,
	status: 0,
	pseudo: [
		{
			depth: 0,
			segments: [
				{
					text: 'attempts = "0"',
					tone: "variable",
				},
			],
		},
		{
			depth: 0,
			segments: [
				{
					text: "for ",
					tone: "keyword",
				},
				{
					text: "host",
					tone: "variable",
				},
				{
					text: " in ",
					tone: "keyword",
				},
				{
					text: "[",
					tone: "operator",
				},
				{
					text: '"api.example.test"',
					tone: "string",
				},
				{
					text: ", ",
					tone: "operator",
				},
				{
					text: '"cache.example.test"',
					tone: "string",
				},
				{
					text: "]:",
					tone: "operator",
				},
			],
			meta: "↻ 2",
			variables: [
				{
					name: "host",
					value: "cache.example.test",
				},
			],
		},
		{
			depth: 1,
			segments: [
				{
					text: "attempts = (attempts + 1)",
					tone: "variable",
				},
			],
			variables: [
				{
					name: "attempts",
					value: "2",
				},
			],
		},
		{
			depth: 1,
			segments: [
				{
					text: "if not ",
					tone: "keyword",
				},
				{
					text: "curl",
					tone: "command",
					failed: true,
				},
				{
					text: ' -fsS --max-time 2 f"https://{host}/health"',
				},
				{
					text: " 🔇 out",
					tone: "accent",
				},
				{
					text: ":",
					tone: "operator",
				},
			],
			failed: true,
			effects: "⇅",
			meta: "exit 6 · ↳",
		},
		{
			depth: 2,
			segments: [
				{
					text: "print(",
					tone: "command",
				},
				{
					text: 'f"{host} is down"',
					tone: "string",
				},
				{
					text: ")",
					tone: "operator",
				},
				{
					text: " >&2",
					tone: "accent",
				},
			],
		},
		{
			depth: 0,
			segments: [
				{
					text: "print(",
					tone: "command",
				},
				{
					text: 'f"checked {attempts} hosts"',
					tone: "string",
				},
				{
					text: ")",
					tone: "operator",
				},
			],
		},
	],
	raw: [
		{
			depth: 0,
			segments: [
				{
					text: "attempts",
					tone: "variable",
				},
				{
					text: "=",
				},
				{
					text: "0",
					tone: "string",
				},
			],
		},
		{
			depth: 0,
			segments: [
				{
					text: "for",
					tone: "keyword",
				},
				{
					text: " host ",
				},
				{
					text: "in",
					tone: "keyword",
				},
				{
					text: " api.example.test cache.example.test",
				},
				{
					text: ";",
					tone: "operator",
				},
				{
					text: " ",
				},
				{
					text: "do",
					tone: "keyword",
				},
			],
			variables: [
				{
					name: "host",
					value: "cache.example.test",
				},
			],
		},
		{
			depth: 0,
			segments: [
				{
					text: "  ",
				},
				{
					text: "attempts",
					tone: "variable",
				},
				{
					text: "=",
				},
				{
					text: "$((attempts+1))",
					tone: "string",
				},
			],
			variables: [
				{
					name: "attempts",
					value: "2",
				},
			],
		},
		{
			depth: 0,
			segments: [
				{
					text: "  ",
				},
				{
					text: "if",
					tone: "keyword",
				},
				{
					text: " ! ",
				},
				{
					text: "curl",
					tone: "command",
					failed: true,
				},
				{
					text: " -fsS --max-time 2 ",
				},
				{
					text: '"https://$host/health"',
					tone: "variable",
				},
				{
					text: " > ",
				},
				{
					text: "/dev/null",
					tone: "string",
				},
				{
					text: ";",
					tone: "operator",
				},
				{
					text: " ",
				},
				{
					text: "then",
					tone: "keyword",
				},
			],
			failed: true,
			effects: "⇅",
			meta: "exit 6 · 86ms",
		},
		{
			depth: 0,
			segments: [
				{
					text: "    ",
				},
				{
					text: "echo",
					tone: "command",
				},
				{
					text: " ",
				},
				{
					text: '"$host is down"',
					tone: "variable",
				},
				{
					text: " >",
				},
				{
					text: "&",
					tone: "operator",
				},
				{
					text: "2",
					tone: "string",
				},
			],
		},
		{
			depth: 0,
			segments: [
				{
					text: "  ",
				},
				{
					text: "fi",
					tone: "keyword",
				},
			],
		},
		{
			depth: 0,
			segments: [
				{
					text: "done",
					tone: "keyword",
				},
			],
		},
		{
			depth: 0,
			segments: [
				{
					text: "echo",
					tone: "command",
				},
				{
					text: " ",
				},
				{
					text: '"checked $attempts hosts"',
					tone: "variable",
				},
			],
		},
	],
	timeline: {
		length: 49,
		cursor: 49,
		elapsedNs: 86960723,
		durationNs: 86960723,
	},
	programs: {
		rows: [
			{
				name: "curl",
				label: 'curl -fsS --max-time 2 "https://$host/health"',
				kind: "external",
				state: "err",
				startMs: 4,
				ms: 168,
				runs: 2,
				fails: 1,
				status: 0,
			},
		],
	},
};

export const shellVizBuildScript =
	"bun run build 2>&1 | tail -n 5\ntest -f dist/index.js && echo built";
export const shellVizBuild: ShellVizFixture = {
	available: true,
	running: false,
	status: 1,
	pseudo: [
		{
			depth: 0,
			segments: [
				{
					text: "bun",
					tone: "command",
					failed: true,
				},
				{
					text: " run build",
				},
				{
					text: " +err ⇣ last 5",
					tone: "accent",
				},
			],
			failed: true,
			meta: "exit 1",
		},
		{
			depth: 0,
			segments: [
				{
					text: 'is_file("dist/index.js")',
					tone: "variable",
					failed: true,
				},
			],
			failed: true,
			meta: "exit 1",
		},
		{
			depth: 0,
			segments: [
				{
					text: " && echo built",
					tone: "string",
				},
			],
		},
	],
	raw: [
		{
			depth: 0,
			segments: [
				{
					text: "bun",
					tone: "command",
					failed: true,
				},
				{
					text: " run build 2>",
				},
				{
					text: "&",
					tone: "operator",
				},
				{
					text: "1",
					tone: "string",
				},
				{
					text: " ",
				},
				{
					text: "|",
					tone: "operator",
				},
				{
					text: " ",
				},
				{
					text: "tail",
					tone: "command",
				},
				{
					text: " -n 5",
				},
			],
			meta: "exit 1",
		},
		{
			depth: 0,
			segments: [
				{
					text: "test",
					tone: "command",
					failed: true,
				},
				{
					text: " -f ",
				},
				{
					text: "dist/index.js",
					tone: "string",
				},
				{
					text: " ",
				},
				{
					text: "&&",
					tone: "operator",
				},
				{
					text: " echo built",
				},
			],
			failed: true,
			meta: "exit 1",
		},
	],
	timeline: {
		length: 19,
		cursor: 19,
		elapsedNs: 3715555,
		durationNs: 3715555,
	},
	programs: {
		rows: [
			{
				name: "bun",
				label: "bun run build",
				kind: "external",
				state: "err",
				startMs: 0,
				ms: 3_120,
				fails: 1,
				status: 1,
			},
			{
				name: "tail",
				label: "tail -n 5",
				kind: "native",
				state: "ok",
				startMs: 1,
				ms: 3_118,
				status: 0,
			},
			{
				name: "test",
				label: "test -f dist/index.js",
				kind: "native",
				state: "err",
				startMs: 3_124,
				ms: 1,
				fails: 1,
				status: 1,
			},
		],
	},
};

/** A cut answer: rows past the budget left out of both renderings, replay history trimmed. */
export const shellVizTruncated: ShellVizFixture = {
	...structuredClone(shellVizRetry),
	omittedRows: { pseudo: 2840, raw: 2 },
	historyTrimmed: true,
};

/** The same run caught mid-flight: no status yet, the loop body executing, every other row faint. */
export const shellVizRunning: ShellVizFixture = (() => {
	const view = structuredClone(shellVizRetry);
	const active = 2;
	const mark = (rows: ShellVizRowDto[]): ShellVizRowDto[] =>
		rows.map((row, index) => {
			const { failed: _failed, gutter: _gutter, meta: _meta, ...rest } = row;
			return index === active
				? { ...rest, gutter: "active" as const }
				: { ...rest, dim: true as const };
		});
	const { status: _status, programs: _programs, ...rest } = view;
	return {
		...rest,
		running: true,
		programs: {
			rows: [
				{
					name: "curl",
					label: 'curl -fsS --max-time 2 "https://$host/health"',
					kind: "external",
					state: "run",
					startMs: 4,
					ms: 31,
				},
			],
		},
		pseudo: mark(view.pseudo),
		raw: view.raw.map((row) => ({ ...row, dim: true as const })),
		timeline: { ...view.timeline, cursor: 21, elapsedNs: 31_000_000 },
	};
})();

/**
 * A run that started many kinds of program: a named binary and utilities, a nested shell, a command
 * word that expands at run time, one that is not installed, a loop body that ran many times, and one
 * still running.
 */
export const shellVizPrograms: ShellVizFixture = (() => {
	const view = structuredClone(shellVizRunning);
	return {
		...view,
		programs: {
			rows: [
				{
					name: "rg",
					label: "rg -n 'fn main' src",
					kind: "external",
					state: "ok",
					startMs: 3,
					ms: 41,
					status: 0,
				},
				{
					name: "sed",
					label: "sed -n '1,40p'",
					kind: "native",
					state: "ok",
					startMs: 4,
					ms: 40,
					status: 0,
				},
				{
					label: "$formatter --check src",
					kind: "external",
					state: "err",
					startMs: 61,
					ms: 1_240,
					fails: 1,
					status: 2,
				},
				{
					name: "bun",
					label: "bun test apps/web/test/chat",
					kind: "tool",
					state: "ok",
					startMs: 1_320,
					ms: 7_480,
					runs: 3,
					status: 0,
				},
				{
					name: "ripgrep-all",
					label: "ripgrep-all todo",
					kind: "not_found",
					state: "err",
					startMs: 8_840,
					ms: 22,
					fails: 1,
					status: 127,
				},
				{
					name: "python3",
					label: "python3 scripts/report.py --since yesterday",
					kind: "external",
					state: "run",
					startMs: 8_880,
					ms: 12_400,
				},
			],
		},
	};
})();

/** A call that started more programs than the answer lists. */
export const shellVizProgramsOmitted: ShellVizFixture = (() => {
	const view = structuredClone(shellVizPrograms);
	return { ...view, programs: { rows: view.programs?.rows.slice(0, 4) ?? [], omitted: 96 } };
})();

/**
 * The same script while the model is still writing it: the engine's streaming rendering of the
 * first lines, no trace, nothing run (no replay clock), the open loop drawn as it will continue.
 */
export const shellVizStreaming: ShellVizFixture = (() => {
	const view = structuredClone(shellVizRetry);
	const { status: _status, historyTrimmed: _trimmed, programs: _programs, ...rest } = view;
	return {
		...rest,
		running: true,
		streaming: true,
		pseudo: view.pseudo
			.slice(0, 3)
			.map(({ failed: _f, gutter: _g, meta: _m, variables: _v, ...row }) => row),
		raw: view.raw
			.slice(0, 3)
			.map(({ failed: _f, gutter: _g, meta: _m, variables: _v, ...row }) => row),
		timeline: { length: 0, cursor: 0, elapsedNs: 0, durationNs: 0 },
	};
})();

/** The answer for a call the session has no visualization for (a result from before SDK 18.17.0). */
export const shellVizUnavailable: ShellVizDto = { available: false, reason: "no_trace" };

/** Words that start a shell builtin or construct, not a program. */
const SHELL_WORDS = new Set([
	"echo",
	"cd",
	"export",
	"set",
	"if",
	"then",
	"else",
	"fi",
	"for",
	"do",
	"done",
	"while",
	"case",
	"esac",
	"test",
	"[",
]);

/**
 * A plausible visualization of any command, for the demo: one row per script line, the command word
 * and quoted strings toned, finished with exit status 0. The demo's calls carry no real trace.
 */
export function shellVizOfCommand(command: string): ShellVizFixture {
	const rows: ShellVizRowDto[] = command.split("\n").map((line) => {
		const depth = Math.floor((line.length - line.trimStart().length) / 2);
		const parts = line.trim().split(/(\s+)/);
		const segments = parts.map((text, index) => ({
			text,
			...(index === 0 && text !== "" ? { tone: "command" as const } : {}),
			...(/^["\x27]/.test(text) ? { tone: "string" as const } : {}),
		}));
		return { depth, segments };
	});
	const last = rows[rows.length - 1];
	if (last) last.meta = "exit 0 · 12ms";
	const programs: ShellVizProgramDto[] = command
		.split(/\n|\||&&|;/)
		.map((part) => part.trim())
		.filter(
			(part) =>
				part !== "" && !part.startsWith("#") && !SHELL_WORDS.has(part.split(/\s+/)[0] ?? ""),
		)
		.slice(0, 12)
		.map((part, index) => ({
			name: part.split(/\s+/)[0]?.replace(/^.*\//, ""),
			label: part,
			kind: "external",
			state: "ok",
			startMs: index * 2,
			ms: 3 + index,
			status: 0,
		}));
	return {
		available: true,
		running: false,
		status: 0,
		pseudo: rows,
		raw: rows,
		timeline: { length: 12, cursor: 12, elapsedNs: 12_000_000, durationNs: 12_000_000 },
		...(programs.length === 0 ? {} : { programs: { rows: programs } }),
	};
}

/**
 * A bash card with the model's intent; a settled one carries its run time against the timeout and
 * the `details.shellTrace` marker the session leaves where it dropped the trace.
 */
const bashItem = (
	id: number,
	toolCallId: string,
	command: string,
	intent: string,
	status: ToolItem["status"],
	output: string,
	marked = true,
): ToolItem => ({
	kind: "tool",
	id,
	toolCallId,
	name: "bash",
	args: { command, i: intent, timeout: 300 },
	status,
	output,
	...(status !== "running"
		? {
				details: {
					exitCode: status === "error" ? 1 : 0,
					wallTimeMs: 3_420,
					wallTimeNoticeEmitted: true,
					timeoutSeconds: 300,
					...(marked ? { shellTrace: true } : {}),
				},
			}
		: {}),
});

/** Bash cards whose `getShellVisualization` the stories answer (see `shellVizCalls`). */
export const shellVizDoneTool = bashItem(
	9101,
	"call_viz_retry",
	shellVizRetryScript,
	"Checking API host health",
	"done",
	"api.example.test is down\nchecked 2 hosts\n\n\n[took 3.42s]",
);
export const shellVizFailedTool = bashItem(
	9102,
	"call_viz_build",
	shellVizBuildScript,
	"Building the bundle",
	"error",
	"error: build failed\n\n\n[took 3.42s]\n[exit code 1]",
);
export const shellVizTruncatedTool = bashItem(
	9103,
	"call_viz_truncated",
	shellVizRetryScript,
	"Checking API host health",
	"done",
	"checked 2 hosts\n\n\n[took 3.42s]",
);
export const shellVizRunningTool = bashItem(
	9104,
	"call_viz_running",
	shellVizRetryScript,
	"Checking API host health",
	"running",
	"api.example.test is down",
);
/** A bash card whose command the model is still writing: pending, the command cut mid-loop. */
export const shellVizStreamingTool: ToolItem = {
	...bashItem(
		9107,
		"call_viz_streaming",
		shellVizRetryScript.split("\n").slice(0, 3).join("\n"),
		"Checking API host health",
		"running",
		"",
	),
	pending: true,
};
/** Marked, yet the session has nothing to show (the call left the transcript): the card keeps the command as written. */
export const shellVizNoTraceTool = bashItem(
	9105,
	"call_viz_notrace",
	"git status --short",
	"Listing changed files",
	"done",
	" M apps/web/styles/chat.css",
);
/** A result from before SDK 18.17.0: no marker, so the command as written and nothing asked. */
export const shellVizUnmarkedTool = bashItem(
	9106,
	"call_viz_unmarked",
	"git status --short",
	"Listing changed files",
	"done",
	" M apps/web/styles/chat.css",
	false,
);

/** `getShellVisualization` answers by tool call id: an unlisted id is the session's `unknown_call`. */
export function shellVizCalls(answers: Record<string, ShellVizDto>): CallHandlers {
	return {
		getShellVisualization: (args) => {
			const { toolCallId } = argRecord(args);
			const answer = typeof toolCallId === "string" ? answers[toolCallId] : undefined;
			return answer === undefined
				? ({ available: false, reason: "unknown_call" } satisfies ShellVizDto)
				: structuredClone(answer);
		},
	};
}

/** The answers every story of the shell visualization installs. */
export const shellVizAnswers: Record<string, ShellVizDto> = {
	[shellVizDoneTool.toolCallId]: shellVizRetry,
	[shellVizFailedTool.toolCallId]: shellVizBuild,
	[shellVizTruncatedTool.toolCallId]: shellVizTruncated,
	[shellVizRunningTool.toolCallId]: shellVizRunning,
	[shellVizNoTraceTool.toolCallId]: shellVizUnavailable,
	[shellVizStreamingTool.toolCallId]: shellVizStreaming,
};
