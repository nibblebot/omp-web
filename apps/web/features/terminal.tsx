import { ErrorBoundary, type Component } from "solid-js";
import { lazyComponent } from "../components/ui/lazy";
import { TerminalIcon } from "../components/ui/icons";
import { pushNotice, state } from "../state";
import { dismissDock, openDock } from "../store/dock";
import type { FeatureCommand, FeatureModule, HeaderAction } from "./registry";
import "./terminal.css";

/**
 * Loaded on the first mount of the dock body, never when the feature is merely
 * enabled: the ghostty-web bundle carries the libghostty-vt WASM (~640 KB), so
 * the feature entry stays tiny and the emulator chunk arrives only when the
 * terminal pane opens. `lazyComponent` forgets a failed fetch, so Retry in the
 * boundary below re-requests a chunk that failed (for example an open tab
 * after a deploy replaced the hashed asset).
 */
const TerminalPanel = lazyComponent(() =>
	import("../components/terminal/TerminalPanel").then((module) => module.TerminalPanel),
);

/** Dock body wrapper: keeps a failed chunk fetch inside the terminal panel with a retry. */
const TerminalDockBody: Component = () => (
	<ErrorBoundary
		fallback={(error, reset) => (
			<div class="terminal-failure" role="alert">
				<p class="terminal-failure-title">The terminal failed to load.</p>
				<p class="terminal-failure-detail">
					{error instanceof Error ? error.message : String(error)}
				</p>
				<button type="button" class="terminal-failure-retry" onClick={reset}>
					Retry
				</button>
			</div>
		)}
	>
		<TerminalPanel />
	</ErrorBoundary>
);

function toggleTerminal(): void {
	if (state.dock?.kind === "terminal") dismissDock();
	else openDock("terminal");
}

/** Bare `/terminal` opens the terminal panel in the right dock; it takes no arguments. */
const terminal: FeatureCommand = {
	detail: "Terminal pane",
	run(args) {
		if (args.trim()) pushNotice("error", "/terminal takes no arguments.");
		else openDock("terminal");
	},
};

const terminalHeaderActions: readonly HeaderAction[] = [
	{
		label: "Terminal",
		title: "Toggle terminal pane",
		icon: TerminalIcon,
		run: toggleTerminal,
		active: () => state.dock?.kind === "terminal",
	},
];

export default {
	id: "terminal",
	docks: { terminal: { title: "Terminal", body: TerminalDockBody, flush: true } },
	headerActions: terminalHeaderActions,
	commands: { terminal },
} satisfies FeatureModule;
