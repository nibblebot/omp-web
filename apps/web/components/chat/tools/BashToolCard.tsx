import { Show, type JSX } from "solid-js";
import { effectiveStatus } from "../../../chat/background-job";
import { minimizedSummary } from "../../../chat/bash-minimized";
import {
	bashAccessOf,
	changesOmittedCount,
	formatChangesOmitted,
	toolCommandChanges,
	toolCommandDispatches,
	type BashAccess,
} from "../../../chat/tool-commands";
import type { ToolItem } from "../../../state";
import { ShellCommand } from "./ShellCommand";
import { ShellVisualizer } from "./ShellVisualizer";
import { CollapsibleOutput, ToolCardShell } from "./ToolCardShell";
import { ToolCommandCards } from "./ToolCommandCards";

/** What a run's `access` fact means, as the header's tooltip says it. */
const ACCESS_TITLES: Record<BashAccess, string> = {
	read: "Read files or listed directories",
	write: "Created, changed or removed files",
	execute: "Ran a program outside the shell",
};

/**
 * Bash tool: the `$ command` header wraps to show the whole command (row-capped), output below.
 * A call's `notify` regex (SDK 19.0.0) shows in the header: its job or daemon reports the output
 * lines matching it while it runs (`JobNotifyCard`). When the SDK's output minimizer rewrote the
 * result, a Minimized fact names the filter and the bytes before and after. A Visualize control
 * (`ShellVisualizer`) draws the SDK's rendering of the call's shell trace on demand.
 *
 * Discoverable tools run as commands of this shell (SDK 19.1.0): each dispatch renders as the
 * wrapped tool's own card inside this body, in invocation order, and files the run changed
 * through builtins or redirections render as the edit/write cards that would have made them.
 * The header carries what the run did (`access`) and how many changed files got no card
 * (`changesOmitted`). One bash call stays one transcript item.
 */
export function BashToolCard(props: { item: ToolItem }): JSX.Element {
	const notify = () => {
		const pattern = (props.item.args as { notify?: unknown } | null)?.notify;
		return typeof pattern === "string" && pattern.trim() !== "" ? pattern : undefined;
	};
	const commands = () => toolCommandDispatches(props.item.details);
	const changes = () => toolCommandChanges(props.item.details);
	const omitted = () => changesOmittedCount(props.item.details);
	const access = () => bashAccessOf(props.item.details);
	return (
		<ToolCardShell
			item={props.item}
			name="bash"
			title={
				<ShellCommand
					// "…" while the command is still streaming in, as the TUI shows it.
					command={(props.item.args as { command?: string } | null)?.command || "…"}
					lang="bash"
				/>
			}
			meta={
				<>
					<Show when={notify()}>
						{(pattern) => (
							<span
								class="bash-notify"
								title={`Reports output lines matching /${pattern()}/ while it runs`}
							>
								notify <code>/{pattern()}/</code>
							</span>
						)}
					</Show>
					<Show when={access()}>
						{(kind) => (
							<span class="bash-access" data-access={kind()} title={ACCESS_TITLES[kind()]}>
								{kind()}
							</span>
						)}
					</Show>
					<Show when={omitted()}>
						{(count) => (
							<span class="tool-meta" title="Changed files past the per-card caps">
								{formatChangesOmitted(count())}
							</span>
						)}
					</Show>
				</>
			}
			status={effectiveStatus(props.item)}
			background={props.item.background}
			class="bash-tool"
		>
			<Show when={commands().length > 0}>
				<ToolCommandCards item={props.item} dispatches={commands()} kind="command" />
			</Show>
			<CollapsibleOutput item={props.item} output={props.item.output} tail />
			<Show when={minimizedSummary(props.item.details)}>
				{(summary) => <div class="tool-meta">Minimized: {summary()}</div>}
			</Show>
			<Show when={changes().length > 0}>
				<div class="tool-meta tool-changes-label">Changed files</div>
				<ToolCommandCards item={props.item} dispatches={changes()} kind="change" />
			</Show>
			<ShellVisualizer item={props.item} />
		</ToolCardShell>
	);
}
