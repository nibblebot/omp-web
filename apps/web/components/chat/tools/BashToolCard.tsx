import { Show, type Component } from "solid-js";
import { effectiveStatus } from "../../../chat/background-job";
import { minimizedSummary } from "../../../chat/bash-minimized";
import type { ToolItem } from "../../../state";
import { ShellCommand } from "./ShellCommand";
import { ShellVisualizer } from "./ShellVisualizer";
import { CollapsibleOutput, ToolCardShell } from "./ToolCardShell";

/**
 * Bash tool: the `$ command` header wraps to show the whole command (row-capped), output below.
 * A call's `notify` regex (SDK 19.0.0) shows in the header: its job or daemon reports the output
 * lines matching it while it runs (`JobNotifyCard`). When the SDK's output minimizer rewrote the
 * result, a Minimized fact names the filter and the bytes before and after. A Visualize control
 * (`ShellVisualizer`) draws the SDK's rendering of the call's shell trace on demand.
 */
export const BashToolCard: Component<{ item: ToolItem }> = (props) => {
	const notify = () => {
		const pattern = (props.item.args as { notify?: unknown } | null)?.notify;
		return typeof pattern === "string" && pattern.trim() !== "" ? pattern : undefined;
	};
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
			}
			status={effectiveStatus(props.item)}
			background={props.item.background}
			class="bash-tool"
		>
			<CollapsibleOutput item={props.item} output={props.item.output} tail />
			<Show when={minimizedSummary(props.item.details)}>
				{(summary) => <div class="tool-meta">Minimized: {summary()}</div>}
			</Show>
			<ShellVisualizer item={props.item} />
		</ToolCardShell>
	);
};
