import { createEffect, createSignal, on, onCleanup, onMount, Show, type Component } from "solid-js";
import { FitAddon, init, Terminal, type ITheme } from "ghostty-web";
import type { TerminalSnapshot } from "#lib/wire/protocol";
import { call } from "../../store/transport";
import {
	decodeTerminalData,
	subscribeTerminalExit,
	subscribeTerminalOutput,
	type TerminalOutputChunk,
} from "../../store/terminal";
import { httpUrlForPreview } from "../../store/split-pane";
import { openUrlPreview } from "../../store/split-view";
import { terminalLinkAt } from "../../features/terminal-links";
import { setState, state } from "../../state";

/**
 * The dock's terminal body: a real shell on the session process's PTY
 * (`terminalOpen`/`terminalAttach`/…), rendered and driven by ghostty-web's
 * libghostty-vt WASM terminal. Closing the dock only unmounts this renderer;
 * the shell keeps running in the session and re-opening attaches a snapshot
 * of its recent output. Output frames carry byte offsets, so a gap (dropped
 * under backpressure or across a reconnect) triggers a fresh attach.
 */

let ghosttyReady: Promise<void> | null = null;

const FONT_SIZE = 13;
const SCROLLBACK_LINES = 10_000;
/** The hidden renderer probe for normalizing arbitrary CSS colors (oklch, 8-digit hex). */
let colorProbe: CanvasRenderingContext2D | null = null;

function toHexColor(value: string, fallback: string, underlay = "#000000"): string {
	const raw = value.trim() || fallback;
	if (/^#[0-9a-f]{6}$/i.test(raw)) return raw;
	try {
		colorProbe ??= document
			.createElement("canvas")
			.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | null;
		if (colorProbe === null) return fallback;
		colorProbe.clearRect(0, 0, 1, 1);
		// Composite a translucent token over the terminal background, and give
		// an invalid value a valid starting fillStyle so it falls back cleanly.
		colorProbe.fillStyle = underlay;
		colorProbe.fillStyle = raw;
		colorProbe.fillRect(0, 0, 1, 1);
		const [red, green, blue] = colorProbe.getImageData(0, 0, 1, 1).data;
		return `#${[red ?? 0, green ?? 0, blue ?? 0].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
	} catch {
		return fallback;
	}
}

/** Map the active omp-web theme's tokens onto the terminal palette. */
function readTerminalTheme(): ITheme {
	const style = getComputedStyle(document.documentElement);
	const background = toHexColor(style.getPropertyValue("--bg-deep"), "#11111b");
	const token = (name: string, fallback: string): string =>
		toHexColor(style.getPropertyValue(name), fallback, background);
	const foreground = token("--text", "#cdd6f4");
	return {
		background,
		foreground,
		cursor: token("--accent", "#89b4fa"),
		cursorAccent: background,
		selectionBackground: token("--accent", "#89b4fa"),
		selectionForeground: background,
		black: token("--panel-2", "#181825"),
		red: token("--error", "#f38ba8"),
		green: token("--success", "#a6e3a1"),
		yellow: token("--warning", "#f9e2af"),
		blue: token("--accent", "#89b4fa"),
		magenta: token("--purple", "#cba6f7"),
		cyan: token("--tool-search", "#46c6cd"),
		white: token("--text", "#cdd6f4"),
		brightBlack: token("--muted-2", "#979db6"),
		brightRed: token("--error-text", "#f6c3d2"),
		brightGreen: token("--success", "#a6e3a1"),
		brightYellow: token("--warning", "#f9e2af"),
		brightBlue: token("--accent", "#89b4fa"),
		brightMagenta: token("--purple", "#cba6f7"),
		brightCyan: token("--tool-search", "#46c6cd"),
		brightWhite: token("--muted-3", "#bac2de"),
	};
}

function terminalFontFamily(): string {
	const declared = getComputedStyle(document.documentElement)
		.getPropertyValue("--font-mono")
		.trim();
	return declared || 'ui-monospace, "Fira Code", monospace';
}

export const TerminalPanel: Component = () => {
	const [overlayText, setOverlayText] = createSignal<string | null>(null);
	let container!: HTMLDivElement;
	let term: Terminal | null = null;
	let fitAddon: FitAddon | null = null;
	let themeObserver: MutationObserver | null = null;
	let unsubOutput: (() => void) | null = null;
	let unsubExit: (() => void) | null = null;
	let disposed = false;
	/** The shell is alive and accepts input. */
	let active = false;
	/** The pane is waiting for a snapshot answer; live chunks queue instead of applying. */
	let syncing = false;
	/** Next byte the terminal expects; -1 until the first snapshot. */
	let expectedOffset = -1;
	let bufferedChunks: TerminalOutputChunk[] = [];
	/** Bumped per snapshot request so a superseded answer is ignored. */
	let attachSeq = 0;
	/** Input coalesced to one call per animation frame. */
	let inputQueue = "";
	let inputFrame = 0;
	/** The workspace+generation key the current snapshot was requested for. */
	let currentKey = "";
	let wasConnected = false;

	const writeBytes = (bytes: Uint8Array): void => {
		if (term === null || bytes.length === 0) return;
		term.write(bytes);
	};

	const flushInput = (): void => {
		inputFrame = 0;
		const text = inputQueue;
		inputQueue = "";
		if (text === "" || !active) return;
		void call("terminalInput", [text]).catch(() => {});
	};

	const queueInput = (data: string): void => {
		if (!active) return;
		inputQueue += data;
		if (inputFrame === 0) inputFrame = requestAnimationFrame(flushInput);
	};

	const updateOverlay = (): void => {
		const { status, exitCode, error } = state.terminal;
		if (status === "error") {
			setOverlayText(error ?? "Terminal failed");
			return;
		}
		if (status === "exited") {
			setOverlayText(`Terminal exited${exitCode !== null ? ` (code ${exitCode})` : ""}`);
			return;
		}
		if (status === "idle") {
			setOverlayText(
				state.currentWorkspaceId === ""
					? "Open a session to use the terminal"
					: "Terminal not started",
			);
			return;
		}
		setOverlayText(null);
	};

	const applyChunk = (chunk: TerminalOutputChunk): void => {
		if (syncing || expectedOffset < 0) {
			bufferedChunks.push(chunk);
			return;
		}
		const bytes = decodeTerminalData(chunk.data);
		const end = chunk.offset + bytes.length;
		if (end <= expectedOffset) return;
		if (chunk.offset > expectedOffset) {
			// A chunk was missed (dropped under backpressure, or across a
			// reconnect): ask for a fresh snapshot to rebuild the screen.
			void requestSnapshot("terminalAttach");
			return;
		}
		writeBytes(bytes.subarray(expectedOffset - chunk.offset));
		expectedOffset = end;
	};

	const applySnapshot = (snapshot: TerminalSnapshot): void => {
		if (term === null) return;
		term.reset();
		writeBytes(decodeTerminalData(snapshot.data));
		expectedOffset = snapshot.offset;
		syncing = false;
		if (snapshot.alive) {
			active = true;
			setState("terminal", { status: "running", exitCode: null, error: null });
		} else {
			active = false;
			setState("terminal", {
				status: snapshot.exitCode !== null ? "exited" : "idle",
				exitCode: snapshot.exitCode,
				error: null,
			});
		}
		const queued = bufferedChunks;
		bufferedChunks = [];
		for (const chunk of queued) applyChunk(chunk);
	};

	const requestSnapshot = async (method: "terminalOpen" | "terminalAttach"): Promise<void> => {
		if (term === null || disposed) return;
		const seq = ++attachSeq;
		syncing = true;
		bufferedChunks = [];
		setState("terminal", {
			status: method === "terminalOpen" ? "starting" : "attaching",
			error: null,
		});
		// Read the fitted size after fit(); the terminal keeps the renderer's
		// dimensions so the PTY starts at the pane's shape.
		const cols = Math.max(2, term.cols);
		const rows = Math.max(1, term.rows);
		try {
			const snapshot = (await call(method, [cols, rows])) as TerminalSnapshot;
			if (disposed || seq !== attachSeq) return;
			applySnapshot(snapshot);
			if (snapshot.alive && (snapshot.cols !== cols || snapshot.rows !== rows)) {
				void call("terminalResize", [cols, rows]).catch(() => {});
			}
		} catch (err) {
			if (disposed || seq !== attachSeq) return;
			syncing = false;
			active = false;
			const message = err instanceof Error ? err.message : String(err);
			const unsupported = message.includes("Unknown method");
			setState("terminal", {
				status: "error",
				error: unsupported
					? "This session does not support the terminal; restart the session to update it"
					: message,
			});
		}
	};

	const handleExit = (exitCode: number): void => {
		active = false;
		syncing = false;
		bufferedChunks = [];
		setState("terminal", { status: "exited", exitCode, error: null });
	};

	const syncFromState = (): void => {
		if (term === null) return;
		if (!state.connected) {
			wasConnected = false;
			return;
		}
		if (state.currentWorkspaceId === "") {
			wasConnected = false;
			currentKey = "";
			active = false;
			setState("terminal", { status: "idle", exitCode: null, error: null });
			return;
		}
		const key = `${state.currentWorkspaceId}|${state.sessionScope?.generation ?? ""}`;
		const reconnected = !wasConnected;
		wasConnected = true;
		if (key === currentKey && !reconnected) return;
		const first = currentKey === "";
		currentKey = key;
		// First attach starts a shell; reconnects and session switches re-attach
		// without spawning one (the shell, if alive, is the session process's).
		void requestSnapshot(first ? "terminalOpen" : "terminalAttach");
	};

	const disposeTerminalInstance = (): void => {
		attachSeq++;
		fitAddon?.dispose();
		fitAddon = null;
		term?.dispose();
		term = null;
		active = false;
		syncing = false;
		expectedOffset = -1;
		bufferedChunks = [];
	};

	const createTerminalInstance = (): void => {
		const terminal = new Terminal({
			fontSize: FONT_SIZE,
			fontFamily: terminalFontFamily(),
			cursorBlink: true,
			scrollback: SCROLLBACK_LINES,
			theme: readTerminalTheme(),
		});
		term = terminal;
		const fit = new FitAddon();
		fitAddon = fit;
		terminal.loadAddon(fit);
		terminal.open(container);
		terminal.onData((data) => queueInput(data));
		terminal.onResize(({ cols, rows }) => {
			if (!active || term !== terminal) return;
			void call("terminalResize", [cols, rows]).catch(() => {});
		});
		fit.observeResize();
		fit.fit();
	};

	// The palette is baked into the ghostty WASM terminal config at creation
	// (and its renderer caches cells' resolved colors), so a theme swap rebuilds
	// the WASM terminal and re-attaches a fresh snapshot of the shell.
	const rebuildForTheme = (): void => {
		if (disposed || term === null) return;
		try {
			disposeTerminalInstance();
			createTerminalInstance();
		} catch (err) {
			// Retry restarts the whole attach, as for a first renderer failure.
			currentKey = "";
			wasConnected = false;
			setState("terminal", {
				status: "error",
				error: `Terminal failed to reopen: ${err instanceof Error ? err.message : String(err)}`,
			});
			return;
		}
		if (state.currentWorkspaceId !== "") void requestSnapshot("terminalAttach");
		else setState("terminal", { status: "idle", exitCode: null, error: null });
	};

	createEffect(
		on(
			() => [state.connected, state.currentWorkspaceId, state.sessionScope?.generation] as const,
			() => syncFromState(),
		),
	);
	createEffect(() => {
		// Re-read the status fields so the overlay follows store updates.
		void state.terminal.status;
		void state.terminal.exitCode;
		void state.terminal.error;
		void state.currentWorkspaceId;
		updateOverlay();
	});

	const handleLinkClick = (event: MouseEvent): void => {
		// Match ghostty-web's own link activation gesture (Ctrl/Cmd+click).
		if (event.button !== 0 || (!event.ctrlKey && !event.metaKey) || term === null) return;
		const link = terminalLinkAt(term, event);
		if (link === null) return;
		const url = httpUrlForPreview(link);
		if (url === null) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		openUrlPreview(url);
	};

	const initialize = async (): Promise<void> => {
		if (disposed) return;
		setState("terminal", { status: "starting", exitCode: null, error: null });
		try {
			ghosttyReady ??= init().catch((err) => {
				ghosttyReady = null;
				throw err;
			});
			await ghosttyReady;
		} catch (err) {
			if (!disposed) {
				setState("terminal", {
					status: "error",
					error: `Terminal renderer failed to load: ${err instanceof Error ? err.message : String(err)}`,
				});
			}
			return;
		}
		if (disposed || term !== null) return;
		try {
			createTerminalInstance();
			unsubOutput = subscribeTerminalOutput((chunk) => applyChunk(chunk));
			unsubExit = subscribeTerminalExit((code) => handleExit(code));
			themeObserver = new MutationObserver(() => rebuildForTheme());
			themeObserver.observe(document.documentElement, {
				attributes: true,
				attributeFilter: ["data-theme-variant", "data-scheme"],
			});
		} catch (err) {
			disposeTerminalInstance();
			if (!disposed) {
				setState("terminal", {
					status: "error",
					error: `Terminal failed to open: ${err instanceof Error ? err.message : String(err)}`,
				});
			}
			return;
		}
		syncFromState();
	};

	onMount(() => {
		// Registered before initialize() opens the terminal, so this bubble listener
		// runs ahead of ghostty-web's click handler and can suppress its window.open
		// for http(s) links only; other schemes keep the renderer's behavior.
		container.addEventListener("click", handleLinkClick);
		void initialize();
	});

	onCleanup(() => {
		disposed = true;
		attachSeq++;
		if (inputFrame !== 0) cancelAnimationFrame(inputFrame);
		container.removeEventListener("click", handleLinkClick);
		unsubOutput?.();
		unsubExit?.();
		themeObserver?.disconnect();
		disposeTerminalInstance();
	});

	const startTerminal = (): void => {
		if (!state.connected || state.currentWorkspaceId === "") return;
		if (term === null) {
			void initialize();
			return;
		}
		const key = `${state.currentWorkspaceId}|${state.sessionScope?.generation ?? ""}`;
		currentKey = key;
		wasConnected = true;
		void requestSnapshot("terminalOpen");
	};

	return (
		<div class="terminal-panel">
			{/*
			 * ghostty-web owns this element's children (canvas, textarea). Keep it
			 * free of Solid-managed dynamic nodes: Solid's insert cleanup removes
			 * every following sibling when a dynamic child becomes empty, which
			 * would delete the renderer's canvas.
			 */}
			<div
				class="terminal-pane"
				ref={(el) => {
					container = el;
				}}
				onKeyDown={(event) => event.stopPropagation()}
			/>
			<Show when={overlayText() !== null}>
				<div class="terminal-overlay">
					<p class="terminal-overlay-text">{overlayText()}</p>
					<Show when={state.currentWorkspaceId !== ""}>
						<button type="button" class="terminal-overlay-button" onClick={startTerminal}>
							{state.terminal.status === "exited"
								? "Restart terminal"
								: state.terminal.status === "error"
									? "Retry"
									: "Start terminal"}
						</button>
					</Show>
				</div>
			</Show>
		</div>
	);
};
