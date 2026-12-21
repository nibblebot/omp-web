import { describe, expect, test } from "bun:test";
import { clampMaxVisible } from "../../components/chat/composer/usePromptAutocomplete";
import { MAX_COMMAND_BYTES } from "#lib/wire/command-limits";
import {
	insertAtSelection,
	PASTE_AUTO_FILE_DEFAULT,
	PASTE_LARGE_MENU_DEFAULT,
	shouldAutoFilePaste,
	shouldFoldPaste,
} from "../../prompt/paste";

const lines = (count: number): string =>
	Array.from({ length: count }, (_, i) => `line ${i}`).join("\n");

describe("clampMaxVisible (autocompleteMaxVisible)", () => {
	test("falls back to the TUI default of 10 when unset or not finite", () => {
		expect(clampMaxVisible(undefined)).toBe(10);
		expect(clampMaxVisible(Number.NaN)).toBe(10);
		expect(clampMaxVisible(Number.POSITIVE_INFINITY)).toBe(10);
	});

	test("clamps to the TUI editor range 3..20", () => {
		expect(clampMaxVisible(0)).toBe(3);
		expect(clampMaxVisible(1)).toBe(3);
		expect(clampMaxVisible(50)).toBe(20);
	});

	test("rounds fractional values and keeps in-range values", () => {
		expect(clampMaxVisible(7.6)).toBe(8);
		expect(clampMaxVisible(7)).toBe(7);
	});
});

describe("shouldFoldPaste (paste.largeMenuThreshold)", () => {
	test("default threshold is the TUI default of 100 lines", () => {
		expect(PASTE_LARGE_MENU_DEFAULT).toBe(100);
		expect(shouldFoldPaste(lines(99), PASTE_LARGE_MENU_DEFAULT)).toBe(false);
		expect(shouldFoldPaste(lines(100), PASTE_LARGE_MENU_DEFAULT)).toBe(true);
	});

	test("0 disables folding entirely", () => {
		expect(shouldFoldPaste(lines(500), 0)).toBe(false);
	});

	test("a lower threshold folds shorter pastes", () => {
		expect(shouldFoldPaste(lines(5), 5)).toBe(true);
		expect(shouldFoldPaste(lines(4), 5)).toBe(false);
	});
});

describe("shouldAutoFilePaste (paste.autoFileThreshold)", () => {
	test("default threshold is the SDK default of 2000 lines, strictly exceeded", () => {
		expect(PASTE_AUTO_FILE_DEFAULT).toBe(2000);
		expect(shouldAutoFilePaste(lines(2000), PASTE_AUTO_FILE_DEFAULT)).toBe(false);
		expect(shouldAutoFilePaste(lines(2001), PASTE_AUTO_FILE_DEFAULT)).toBe(true);
	});

	test("0 disables auto-saving", () => {
		expect(shouldAutoFilePaste(lines(50_000), 0)).toBe(false);
	});

	test("a paste too big for one session command stays inline", () => {
		const huge = `${"x".repeat(MAX_COMMAND_BYTES)}\n\n\n`;
		expect(shouldAutoFilePaste(huge, 2)).toBe(false);
	});

	test("JSON escaping counts toward the command size", () => {
		// Under the limit as UTF-8, over it once every quote is escaped.
		const quotes = `${'"'.repeat(MAX_COMMAND_BYTES - 128 * 1024)}\n\n\n`;
		expect(shouldAutoFilePaste(quotes, 2)).toBe(false);
	});
});

describe("insertAtSelection", () => {
	test("replaces the selection and puts the caret after the insert", () => {
		expect(insertAtSelection("ab[old]cd", 2, 7, "local://paste-1.md ")).toEqual({
			text: "ablocal://paste-1.md cd",
			caret: 2 + "local://paste-1.md ".length,
		});
	});

	test("a collapsed caret inserts and a stale range clamps to the text", () => {
		expect(insertAtSelection("abc", 1, 1, "X").text).toBe("aXbc");
		expect(insertAtSelection("abc", 99, 99, "X")).toEqual({ text: "abcX", caret: 4 });
	});
});
