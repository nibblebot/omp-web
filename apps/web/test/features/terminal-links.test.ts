import { describe, expect, test } from "bun:test";
import type { Terminal } from "ghostty-web";
import {
	linkTextAt,
	terminalBufferPosition,
	terminalLinkAt,
	type TerminalLink,
} from "../../features/terminal-links";
import { httpUrlForPreview } from "../../store/split-pane";

const rect = { left: 10, top: 20, width: 800, height: 480 };

describe("terminalBufferPosition", () => {
	test("maps a click to its column and buffer row at the top of a full buffer", () => {
		expect(terminalBufferPosition({ clientX: 35, clientY: 20 }, rect, 80, 24, 0, 100)).toEqual({
			col: 2,
			row: 100,
		});
		expect(
			terminalBufferPosition({ clientX: 10 + 799, clientY: 20 + 479 }, rect, 80, 24, 0, 100),
		).toEqual({ col: 79, row: 123 });
	});

	test("maps visible rows through a scrolled-back viewport and floors fractional scroll", () => {
		// viewportY 5: viewport row 0 is buffer row 95, row 5 is buffer row 100.
		expect(terminalBufferPosition({ clientX: 15, clientY: 22 }, rect, 80, 24, 5.9, 100)).toEqual({
			col: 0,
			row: 95,
		});
		expect(
			terminalBufferPosition({ clientX: 15, clientY: 20 + 5 * 20 }, rect, 80, 24, 5.9, 100),
		).toEqual({ col: 0, row: 100 });
		expect(
			terminalBufferPosition({ clientX: 15, clientY: 20 + 23 * 20 }, rect, 80, 24, 5, 100),
		).toEqual({ col: 0, row: 118 });
	});

	test("rejects clicks outside the canvas grid or an empty canvas", () => {
		expect(terminalBufferPosition({ clientX: 9, clientY: 25 }, rect, 80, 24, 0, 0)).toBeNull();
		expect(terminalBufferPosition({ clientX: 35, clientY: 19 }, rect, 80, 24, 0, 0)).toBeNull();
		expect(terminalBufferPosition({ clientX: 810, clientY: 25 }, rect, 80, 24, 0, 0)).toBeNull();
		expect(terminalBufferPosition({ clientX: 35, clientY: 500 }, rect, 80, 24, 0, 0)).toBeNull();
		expect(
			terminalBufferPosition({ clientX: 11, clientY: 21 }, { ...rect, width: 0 }, 80, 24, 0, 0),
		).toBeNull();
	});
});

describe("linkTextAt", () => {
	const link: TerminalLink = {
		text: "https://example.com/app",
		range: { start: { x: 6, y: 4 }, end: { x: 30, y: 4 } },
	};

	test("matches every column inside the range and none outside", () => {
		expect(linkTextAt([link], 6, 4)).toBe(link.text);
		expect(linkTextAt([link], 30, 4)).toBe(link.text);
		expect(linkTextAt([link], 5, 4)).toBeNull();
		expect(linkTextAt([link], 31, 4)).toBeNull();
		expect(linkTextAt([link], 10, 5)).toBeNull();
		expect(linkTextAt(undefined, 10, 4)).toBeNull();
	});
});

function fakeTerminal(
	lines: Record<number, Array<{ char: string; hyperlinkId?: number }>>,
	uri: string | null = null,
): Terminal {
	const canvas = {
		getBoundingClientRect: () => rect,
	};
	return {
		cols: 80,
		rows: 24,
		element: { querySelector: () => canvas },
		getViewportY: () => 0,
		getScrollbackLength: () => 0,
		buffer: {
			active: {
				getLine: (row: number) => {
					const cells = lines[row];
					if (cells === undefined) return undefined;
					return {
						length: cells.length,
						getCell: (col: number) => {
							const cell = cells[col];
							if (cell === undefined) return undefined;
							return {
								getCodepoint: () => cell.char.codePointAt(0) ?? 0,
								getHyperlinkId: () => cell.hyperlinkId ?? 0,
							};
						},
					};
				},
			},
		},
		wasmTerm: { getHyperlinkUri: () => uri },
	} as unknown as Terminal;
}

function cellsOf(text: string): Array<{ char: string; hyperlinkId?: number }> {
	return [...text].map((char) => ({ char }));
}

describe("terminalLinkAt", () => {
	test("finds a regex URL under the pointer, trimming trailing punctuation", () => {
		const terminal = fakeTerminal({ 0: cellsOf("→ https://example.com/docs.") });
		// Column 18 is inside the URL; column 31 holds the trailing period.
		expect(terminalLinkAt(terminal, { clientX: 10 + 18 * 10 + 2, clientY: 20 + 2 })).toBe(
			"https://example.com/docs",
		);
		expect(terminalLinkAt(terminal, { clientX: 10 + 31 * 10 + 2, clientY: 20 + 2 })).toBeNull();
	});

	test("falls back to an OSC 8 hyperlink URI off a plain URL", () => {
		const line = [...cellsOf("open docs").map((cell) => ({ ...cell, hyperlinkId: 7 }))];
		const terminal = fakeTerminal({ 0: line }, "mailto:dev@example.com");
		expect(terminalLinkAt(terminal, { clientX: 10 + 2 * 10 + 1, clientY: 21 })).toBe(
			"mailto:dev@example.com",
		);
		expect(httpUrlForPreview("mailto:dev@example.com")).toBeNull();
	});

	test("returns null on blank cells and outside the grid", () => {
		const terminal = fakeTerminal({ 0: cellsOf("https://example.com") });
		expect(terminalLinkAt(terminal, { clientX: 10 + 75 * 10, clientY: 21 })).toBeNull();
		expect(terminalLinkAt(terminal, { clientX: 5, clientY: 21 })).toBeNull();
	});
});
