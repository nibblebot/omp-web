import type { TerminalSnapshot } from "#lib/wire/protocol";
import { TerminalPanel } from "../../../web/components/terminal/TerminalPanel";
import { setState } from "../../../web/state";
import { answerCalls } from "../../session";
import {
	exitedTerminalSnapshot,
	runningTerminalSnapshot,
	terminalCalls,
} from "../../fixtures/terminal";
import { defineStory } from "../../registry";

const seedTerminal = (open: (args: unknown[]) => TerminalSnapshot): void => {
	answerCalls(terminalCalls(open));
	setState({
		connected: true,
		currentWorkspaceId: "ws_terminal",
		sessionScope: {
			workspaceId: "ws_terminal",
			sessionId: "sess_terminal",
			generation: "1",
		},
	});
};

export default defineStory({
	id: "terminal-terminal-panel",
	title: "TerminalPanel",
	component: {
		file: "apps/web/components/terminal/TerminalPanel.tsx",
		export: "TerminalPanel",
	},
	variants: [
		{
			name: "Running",
			description:
				"A shell attached to the session's PTY, rendered by ghostty-web: the fixture snapshot prints a prompt and a command's output.",
			seed: () =>
				seedTerminal((args) =>
					runningTerminalSnapshot(
						typeof args[0] === "number" ? args[0] : 80,
						typeof args[1] === "number" ? args[1] : 24,
					),
				),
			render: () => (
				<div class="ds-frame ds-frame-column">
					<TerminalPanel />
				</div>
			),
		},
		{
			name: "Exited",
			description:
				"The shell exited cleanly: the overlay reports the exit code and offers Restart terminal.",
			seed: () => seedTerminal(() => exitedTerminalSnapshot()),
			render: () => (
				<div class="ds-frame ds-frame-column">
					<TerminalPanel />
				</div>
			),
		},
		{
			name: "Not started",
			description:
				"No shell is running in this session yet: the overlay offers Start terminal, which opens one and shows the running snapshot.",
			seed: () => {
				let started = false;
				seedTerminal((args) => {
					if (!started) {
						started = true;
						return {
							alive: false,
							exitCode: null,
							cols: 80,
							rows: 24,
							data: "",
							offset: 0,
						};
					}
					return runningTerminalSnapshot(
						typeof args[0] === "number" ? args[0] : 80,
						typeof args[1] === "number" ? args[1] : 24,
					);
				});
			},
			render: () => (
				<div class="ds-frame ds-frame-column">
					<TerminalPanel />
				</div>
			),
		},
		{
			name: "No session",
			description: "With no session attached the terminal says so and starts no shell.",
			seed: () => {
				answerCalls(terminalCalls());
				setState({ connected: true, currentWorkspaceId: "" });
			},
			render: () => (
				<div class="ds-frame ds-frame-column">
					<TerminalPanel />
				</div>
			),
		},
	],
});
