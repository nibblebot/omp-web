import type { TerminalSnapshot } from "#lib/wire/protocol";
import type { CallHandlers } from "../session";

/** Base64 of UTF-8 text, as terminal snapshots carry their scrollback bytes. */
function base64Text(text: string): string {
	const bytes = new TextEncoder().encode(text);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

/** A running shell's snapshot showing a prompt and a command's output. */
export function runningTerminalSnapshot(cols = 80, rows = 24): TerminalSnapshot {
	const screen =
		"Last login: Tue Dec 16 09:12:44 on pts/0\r\n" +
		"demo@omp-web:~/project$ ls\r\n" +
		"apps  lib  docs  package.json  README.md\r\n" +
		"demo@omp-web:~/project$ ";
	const bytes = new TextEncoder().encode(screen);
	return {
		alive: true,
		exitCode: null,
		cols,
		rows,
		data: base64Text(screen),
		offset: bytes.length,
	};
}

/** A running shell whose output prints an http(s) URL the terminal detects as a link. */
export function linkedTerminalSnapshot(
	cols = 80,
	rows = 24,
	url = "http://localhost:5173/",
): TerminalSnapshot {
	const screen = `demo@omp-web:~/project$ bun run dev\r\n${url}\r\ndemo@omp-web:~/project$ `;
	const bytes = new TextEncoder().encode(screen);
	return {
		alive: true,
		exitCode: null,
		cols,
		rows,
		data: base64Text(screen),
		offset: bytes.length,
	};
}

/** A terminal whose shell exited cleanly. */
export function exitedTerminalSnapshot(cols = 80, rows = 24): TerminalSnapshot {
	return { alive: false, exitCode: 0, cols, rows, data: "", offset: 0 };
}

/**
 * Call answers for the terminal methods: opening or attaching returns a fixed
 * running snapshot by default; callers override the handler for exited/idle
 * variants. Input and resize succeed without changing the fixture.
 */
export function terminalCalls(
	open: (args: unknown[]) => TerminalSnapshot = (args) => {
		const cols = typeof args[0] === "number" ? args[0] : 80;
		const rows = typeof args[1] === "number" ? args[1] : 24;
		return runningTerminalSnapshot(cols, rows);
	},
): CallHandlers {
	return {
		terminalOpen: (args) => open(args),
		terminalAttach: (args) => open(args),
		terminalInput: () => true,
		terminalResize: (args) => ({
			cols: typeof args[0] === "number" ? args[0] : 80,
			rows: typeof args[1] === "number" ? args[1] : 24,
		}),
		terminalClose: () => ({ ok: true }),
	};
}
