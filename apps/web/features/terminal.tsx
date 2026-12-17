import { lazy } from "solid-js";
import { pushNotice } from "../state";
import { openDock } from "../store/dock";
import type { FeatureCommand, FeatureModule } from "./registry";
import "./terminal.css";

/**
 * Loaded on the first mount of the dock body, never when the feature is merely
 * enabled: the ghostty-web bundle carries the libghostty-vt WASM (~640 KB), so
 * the feature entry stays tiny and the emulator chunk arrives only when the
 * terminal pane opens.
 */
const TerminalPanel = lazy(() =>
	import("../components/terminal/TerminalPanel").then((module) => ({
		default: module.TerminalPanel,
	})),
);

/** Bare `/terminal` opens the terminal panel in the right dock; it takes no arguments. */
const terminal: FeatureCommand = {
	detail: "Terminal pane",
	run(args) {
		if (args.trim()) pushNotice("error", "/terminal takes no arguments.");
		else openDock("terminal");
	},
};

export default {
	id: "terminal",
	docks: { terminal: { title: "Terminal", body: TerminalPanel, flush: true } },
	commands: { terminal },
} satisfies FeatureModule;
