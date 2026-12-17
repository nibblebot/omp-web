import { TerminalPanel } from "../components/terminal/TerminalPanel";
import { pushNotice } from "../state";
import { openDock } from "../store/dock";
import type { FeatureCommand, FeatureModule } from "./registry";
import "./terminal.css";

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
