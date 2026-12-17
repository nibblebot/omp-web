import { createMemo, For, Show, untrack, type Component } from "solid-js";
import {
	programExit,
	programNames,
	shellVizPrograms,
	shellVizProgramsOmitted,
	type ShellVizView,
} from "../../../chat/shell-viz";
import { formatDuration } from "../../../subagents/format";
import { createLazyOpen } from "../../ui/lazy-open";

const MARK = { run: "▶", ok: "✓", err: "×" } as const;
const MARK_LABEL = { run: "running", ok: "succeeded", err: "failed" } as const;

/**
 * The Work Tape's breakdown of one bash call or job: every program its run started (a binary, a
 * native utility, a tool command, a nested shell), in the order they first ran, each with its
 * command, how often it ran, how long and how it went. Closed by default (open for a running call), summarized by the names
 * (`rg · sed · python3`); the rows mount on the first open. Draws nothing when the run started no
 * program (a script of builtins and assignments).
 */
export const ShellPrograms: Component<{
	view: ShellVizView;
	/** The list starts open: the call is running, or every tool output is expanded. Later changes leave the user's own toggling alone. */
	open?: boolean;
}> = (props) => {
	const programs = createMemo(() => shellVizPrograms(props.view));
	const startsOpen = untrack(() => props.open === true);
	const lazy = createLazyOpen(startsOpen);
	const names = () => programNames(programs());
	return (
		<Show when={programs().length > 0}>
			<details
				class="shell-programs"
				open={startsOpen}
				onClick={lazy.onClick}
				onToggle={lazy.onToggle}
			>
				<summary class="shell-programs-summary">
					<span class="shell-programs-title">Programs</span>
					<span class="shell-programs-count">
						{programs().length + shellVizProgramsOmitted(props.view)}
					</span>
					<Show when={names()}>
						<span class="shell-programs-names">{names()}</span>
					</Show>
				</summary>
				<Show when={lazy.opened()}>
					<ol class="shell-programs-list">
						<For each={programs()}>
							{(program) => (
								<li class="shell-program" data-state={program.state} data-kind={program.kind}>
									<span class="shell-program-mark" aria-hidden="true">
										{MARK[program.state]}
									</span>
									<span class="visually-hidden">{MARK_LABEL[program.state]}: </span>
									<span class="shell-program-name">{program.name ?? "(expanded)"}</span>
									<code class="shell-program-command" title={program.label}>
										{program.label}
									</code>
									<span class="shell-program-runs">
										{program.runs === undefined ? "" : `×${program.runs}`}
									</span>
									<span class="shell-program-time" title="time spent running, from its first start">
										{formatDuration(program.ms)}
										<span class="shell-program-start"> @{formatDuration(program.startMs)}</span>
									</span>
									<span class="shell-program-exit">{programExit(program)}</span>
								</li>
							)}
						</For>
					</ol>
					<Show when={shellVizProgramsOmitted(props.view) > 0}>
						<p class="shell-viz-note" role="note">
							{shellVizProgramsOmitted(props.view)} more programs are not listed.
						</p>
					</Show>
				</Show>
			</details>
		</Show>
	);
};
