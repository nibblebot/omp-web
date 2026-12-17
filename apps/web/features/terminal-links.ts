import { UrlRegexProvider, type Terminal } from "ghostty-web";

/** A terminal link range and its address, matching ghostty-web's detected links. */
export interface TerminalLinkRange {
	start: { x: number; y: number };
	end: { x: number; y: number };
}

export interface TerminalLink {
	text: string;
	range: TerminalLinkRange;
}

/** A click point and a canvas box, in client coordinates. */
export interface TerminalPoint {
	clientX: number;
	clientY: number;
}

export interface TerminalCanvasRect {
	left: number;
	top: number;
	width: number;
	height: number;
}

/**
 * The buffer cell and absolute buffer row under a terminal click, using the
 * same viewport-to-buffer mapping ghostty-web uses for hover and activation.
 * Null when the point lies outside the canvas grid.
 */
export function terminalBufferPosition(
	point: TerminalPoint,
	rect: TerminalCanvasRect,
	cols: number,
	rows: number,
	viewportY: number,
	scrollbackLength: number,
): { col: number; row: number } | null {
	if (rect.width <= 0 || rect.height <= 0 || cols <= 0 || rows <= 0) return null;
	const col = Math.floor(((point.clientX - rect.left) / rect.width) * cols);
	const viewportRow = Math.floor(((point.clientY - rect.top) / rect.height) * rows);
	if (col < 0 || col >= cols || viewportRow < 0 || viewportRow >= rows) return null;
	const offset = Math.max(0, Math.floor(viewportY));
	const row =
		viewportRow < offset
			? scrollbackLength - offset + viewportRow
			: scrollbackLength + viewportRow - offset;
	return row < 0 ? null : { col, row };
}

/** The text of the detected link covering `col` on `row`, preferring one over a hyperlink cell as ghostty-web does. */
export function linkTextAt(
	links: readonly TerminalLink[] | undefined,
	col: number,
	row: number,
): string | null {
	if (links === undefined) return null;
	for (const link of links) {
		const { start, end } = link.range;
		if (row < start.y || row > end.y) continue;
		if (row === start.y && col < start.x) continue;
		if (row === end.y && col > end.x) continue;
		return link.text;
	}
	return null;
}

/**
 * The link under a terminal click, or null when the cell carries none. URL
 * regex links use ghostty-web's own provider so detection matches the
 * underlined links it draws; OSC 8 hyperlinks fall back to the cell's URI.
 */
export function terminalLinkAt(terminal: Terminal, point: TerminalPoint): string | null {
	const canvas = terminal.element?.querySelector<HTMLCanvasElement>("canvas");
	if (canvas === null || canvas === undefined) return null;
	const position = terminalBufferPosition(
		point,
		canvas.getBoundingClientRect(),
		terminal.cols,
		terminal.rows,
		terminal.getViewportY(),
		terminal.getScrollbackLength(),
	);
	if (position === null) return null;
	const line = terminal.buffer.active.getLine(position.row);
	const cell = line?.getCell(position.col);
	if (line === undefined || cell === undefined) return null;
	let regexLink: string | null = null;
	const provider = new UrlRegexProvider(terminal);
	provider.provideLinks(position.row, (links) => {
		regexLink = linkTextAt(links, position.col, position.row);
	});
	if (regexLink !== null) return regexLink;
	const hyperlinkId = cell.getHyperlinkId();
	if (hyperlinkId <= 0) return null;
	return terminal.wasmTerm?.getHyperlinkUri(hyperlinkId) ?? null;
}
