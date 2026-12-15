import {
	createEffect,
	createSignal,
	on,
	onCleanup,
	Show,
	untrack,
	type Component,
	type JSX,
} from "solid-js";
import type { ShellVizView } from "../../../chat/shell-viz";
import { commandOf } from "../../../chat/pending-call";
import { createVisibleInterval } from "../../../page-visibility";
import type { ToolItem } from "../../../state";
import {
	cachedShellViz,
	fetchShellViz,
	rememberShellViz,
	shellVizKey,
} from "../../../store/shell-viz";
import { ShellVisualization } from "./ShellVisualization";
import { toolExpanded } from "./ToolCardShell";

/** How often the visualization of a running call refreshes. */
const LIVE_REFRESH_MS = 1500;
/** While the model writes the command: the longest the drawing lags a burst of new text. */
const STREAMING_REFRESH_MS = 400;

export interface ShellVisualizerBodyProps {
	item: ToolItem;
	subagentId: string | undefined;
	/** What stands in the visualization's place until its first answer: the command as written. */
	fallback: JSX.Element;
	/** The call settled with nothing to draw: the command as written stays for good. */
	onUnavailable: () => void;
}

/**
 * A bash card's visualization: fetches the call's answer and refreshes it while the call runs (for a
 * command the model is still writing, from the script so far). Until its first answer (a remembered
 * answer draws at once), and for a running call with no trace yet, the fallback stands in its place.
 */
export const ShellVisualizerBody: Component<ShellVisualizerBodyProps> = (props) => {
	const key = untrack(() => shellVizKey(props.item.toolCallId, props.subagentId));
	const [view, setView] = createSignal<ShellVizView | undefined>(cachedShellViz(key));
	// Why the last request could not be made; the next answer clears it.
	const [failure, setFailure] = createSignal<string>();
	const running = () => props.item.status === "running";
	// Newest request wins: a slow answer to an older poll never overwrites a newer one.
	let requested = 0;

	async function refresh(): Promise<void> {
		const ordinal = ++requested;
		try {
			const answer = await fetchShellViz(props.item.toolCallId, props.subagentId);
			if (answer === null || ordinal !== requested) return;
			setFailure(undefined);
			if (answer.available) {
				setView(answer);
				rememberShellViz(key, answer);
				return;
			}
			if (!untrack(running)) props.onUnavailable();
		} catch (err) {
			if (ordinal === requested) setFailure(err instanceof Error ? err.message : String(err));
		}
	}

	// The first draw fetches, unless the remembered answer is already the settled call's final one;
	// so does the call settling (its final answer).
	createEffect(
		on(running, (isRunning, wasRunning) => {
			if (wasRunning === undefined && !isRunning && untrack(view)?.running === false) return;
			void refresh();
		}),
	);
	createVisibleInterval(() => {
		if (running() && !props.item.pending) void refresh();
	}, LIVE_REFRESH_MS);
	// A command still being written changes with every few tokens; one request covers the burst
	// (the wire already thins the frames), so the drawing follows without a request per frame.
	let streamTimer: ReturnType<typeof setTimeout> | undefined;
	onCleanup(() => clearTimeout(streamTimer));
	createEffect(
		on(
			() => (props.item.pending ? commandOf(props.item.args) : undefined),
			(command) => {
				if (command === undefined || streamTimer !== undefined) return;
				streamTimer = setTimeout(() => {
					streamTimer = undefined;
					if (untrack(() => props.item.pending)) void refresh();
				}, STREAMING_REFRESH_MS);
			},
			{ defer: true },
		),
	);
	// The call started: what the session answers now is the run, not the script being written.
	createEffect(
		on(
			() => props.item.pending,
			() => void refresh(),
			{ defer: true },
		),
	);

	return (
		<>
			<Show when={view()} fallback={props.fallback}>
				{(current) => <ShellVisualization view={current()} open={toolExpanded(props.item)} />}
			</Show>
			<Show when={failure()}>
				{(message) => (
					<p class="shell-viz-note shell-viz-error" role="alert">
						Could not load the visualization: {message()}{" "}
						<button
							type="button"
							class="tool-collapsed-note shell-viz-retry"
							onClick={() => void refresh()}
						>
							Retry
						</button>
					</p>
				)}
			</Show>
		</>
	);
};
