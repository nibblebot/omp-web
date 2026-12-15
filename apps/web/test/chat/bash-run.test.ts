/** The TUI frame's run facts: durations as its footer writes them, the notices the foot replaces, and the foot itself. */
import { describe, expect, test } from "bun:test";
import {
	bashRequestedTimeout,
	bashRunFoot,
	bashRunOutput,
	formatRunDuration,
} from "../../chat/bash-run";

describe("formatRunDuration", () => {
	test("writes ms, tenths of seconds, minutes and hours as the TUI's footer does", () => {
		expect(formatRunDuration(0)).toBe("0ms");
		expect(formatRunDuration(Number.NaN)).toBe("0ms");
		expect(formatRunDuration(152.7)).toBe("152ms");
		expect(formatRunDuration(6_080)).toBe("6.1s");
		expect(formatRunDuration(59_960)).toBe("1m");
		expect(formatRunDuration(150_000)).toBe("2m30s");
		expect(formatRunDuration(300_000)).toBe("5m");
		expect(formatRunDuration(3_900_000)).toBe("1h5m");
	});
});

describe("bashRunOutput", () => {
	const failed = { exitCode: 1, wallTimeMs: 3_296.8, wallTimeNoticeEmitted: true };

	test("drops the trailing exit code and wall time notices with the blank lines before them", () => {
		expect(bashRunOutput("tick\nliftoff\n\n\n[took 3.30s]\n[exit code 1]", failed)).toBe(
			"tick\nliftoff",
		);
	});

	test("keeps text that only resembles a notice, and output the session added none to", () => {
		expect(bashRunOutput("[took 9.99s]", failed)).toBe("[took 9.99s]");
		expect(
			bashRunOutput("ok\n[took 3.30s]", { wallTimeMs: 3_296.8, wallTimeNoticeEmitted: false }),
		).toBe("ok\n[took 3.30s]");
		expect(bashRunOutput("partial line", undefined)).toBe("partial line");
	});
});

describe("bashRunFoot", () => {
	test("the run time against the timeout, and a failed run's exit code", () => {
		expect(bashRunFoot({ wallTimeMs: 6_080, timeoutSeconds: 300, exitCode: 0 })).toEqual({
			time: "6.1s/5m",
		});
		expect(bashRunFoot({ wallTimeMs: 150, timeoutDisabled: true, exitCode: 2 })).toEqual({
			time: "150ms/disabled",
			exitCode: 2,
		});
		expect(bashRunFoot({ wallTimeMs: 150 })).toEqual({ time: "150ms" });
	});

	test("a result without a run time (aborted, older session) has no clock", () => {
		expect(bashRunFoot({})).toEqual({});
		expect(bashRunFoot(undefined)).toEqual({});
	});
});

describe("bashRequestedTimeout", () => {
	test("the timeout a running call asked for, 0 meaning none", () => {
		expect(bashRequestedTimeout({ command: "sleep 9", timeout: 600 })).toBe("10m");
		expect(bashRequestedTimeout({ timeout: 0 })).toBe("disabled");
		expect(bashRequestedTimeout({ command: "ls" })).toBeUndefined();
	});
});
