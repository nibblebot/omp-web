import { createMemo, Show, type Component, type JSX } from "solid-js";
import { createNow } from "../../../activities/clock";
import { effectiveStatus } from "../../../chat/background-job";
import { minimizedSummary } from "../../../chat/bash-minimized";
import {
	bashRequestedTimeout,
	bashRunFoot,
	bashRunOutput,
	formatRunDuration,
} from "../../../chat/bash-run";
import { shellVisualization } from "../../../chat/display-prefs";
import { commandOf } from "../../../chat/pending-call";
import { toolCallIntent } from "../../../chat/tool-concise";
import {
	bashAccessOf,
	changesOmittedCount,
	formatChangesOmitted,
	toolCommandChanges,
	toolCommandDispatches,
	type BashAccess,
} from "../../../chat/tool-commands";
import type { ToolItem } from "../../../state";
import { ClockIcon } from "../../ui/icons";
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

/** A running call's clock in the foot, from its first second: run time so far against the timeout it asked for. */
const RunningClock: Component<{ startedAt: number; timeout: string | undefined }> = (props) => {
	const now = createNow();
	const seconds = () => Math.floor(Math.max(0, now() - props.startedAt) / 1000);
	return (
		<Show when={seconds() > 0}>
			<div class="bash-run-foot">
				<span class="bash-run-time">
					<ClockIcon />
					{formatRunDuration(seconds() * 1000)}
					{props.timeout === undefined ? "" : `/${props.timeout}`}
				</span>
			</div>
		</Show>
	);
};

/** The foot the TUI's frame closes with: run time against the timeout, and a failed run's exit code. */
function BashRunFootLine(props: { item: ToolItem }): JSX.Element {
	const foot = createMemo(() => bashRunFoot(props.item.details));
	const startedAt = () =>
		props.item.status === "running" && !props.item.pending ? props.item.startedAt : undefined;
	return (
		<Show
			when={foot().time !== undefined || foot().exitCode !== undefined}
			fallback={
				<Show when={startedAt()}>
					{(at) => (
						<RunningClock startedAt={at()} timeout={bashRequestedTimeout(props.item.args)} />
					)}
				</Show>
			}
		>
			<div class="bash-run-foot">
				<Show when={foot().time}>
					{(time) => (
						<span class="bash-run-time">
							<ClockIcon />
							{time()}
						</span>
					)}
				</Show>
				<Show when={foot().exitCode}>
					{(code) => <span class="bash-run-exit">exit {code()}</span>}
				</Show>
			</div>
		</Show>
	);
}

/**
 * Bash tool. With `display.shellVisualization` on (the default) the card is the TUI's frame: the
 * call's intent in the header, the SDK's Pseudo rendering of its shell trace where the command goes
 * (`ShellVisualizer`; the command as written until it draws, or when there is none), the output
 * under an Output label without the `[took …]`/`[exit code N]` notices, and a foot with the run time
 * against the timeout and a failed run's exit code. Off, the `$ command` header wraps to show the
 * whole command (row-capped) with the raw output below.
 * A call's `notify` regex (SDK 19.0.0) shows in the header: its job or daemon reports the output
 * lines matching it while it runs (`JobNotifyCard`). When the SDK's output minimizer rewrote the
 * result, a Minimized fact names the filter and the bytes before and after.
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
	const framed = () => shellVisualization();
	const output = () =>
		framed() ? bashRunOutput(props.item.output, props.item.details) : props.item.output;
	return (
		<ToolCardShell
			item={props.item}
			name="bash"
			// A call without an intent (older transcripts, intent tracing off) names its command's
			// first line, so header-only cards (Collapsed mode, a run row) still tell calls apart.
			arg={
				framed()
					? (toolCallIntent(props.item.args) ?? commandOf(props.item.args).split("\n")[0]) ||
						undefined
					: undefined
			}
			title={
				framed() ? undefined : (
					<ShellCommand
						// "…" while the command is still streaming in, as the TUI shows it.
						command={(props.item.args as { command?: string } | null)?.command || "…"}
						lang="bash"
					/>
				)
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
			class={framed() ? "bash-tool bash-tool--framed" : "bash-tool"}
		>
			<Show when={framed()}>
				<ShellVisualizer item={props.item} />
			</Show>
			<Show when={commands().length > 0}>
				<ToolCommandCards item={props.item} dispatches={commands()} kind="command" />
			</Show>
			<Show when={framed() && output()}>
				<div class="bash-section-label">Output</div>
			</Show>
			<CollapsibleOutput item={props.item} output={output()} tail />
			<Show when={minimizedSummary(props.item.details)}>
				{(summary) => <div class="tool-meta">Minimized: {summary()}</div>}
			</Show>
			<Show when={changes().length > 0}>
				<div class="tool-meta tool-changes-label">Changed files</div>
				<ToolCommandCards item={props.item} dispatches={changes()} kind="change" />
			</Show>
			<Show when={framed()}>
				<BashRunFootLine item={props.item} />
			</Show>
		</ToolCardShell>
	);
}
