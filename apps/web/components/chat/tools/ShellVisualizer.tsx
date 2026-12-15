import {
	createContext,
	createSignal,
	ErrorBoundary,
	onCleanup,
	onMount,
	Show,
	untrack,
	useContext,
	type Component,
	type JSX,
} from "solid-js";
import { commandOf } from "../../../chat/pending-call";
import { shellVizOffered } from "../../../chat/shell-viz";
import type { ToolItem } from "../../../state";
import {
	cachedShellViz,
	rememberShellVizUnavailable,
	shellVizKey,
	shellVizUnavailable,
} from "../../../store/shell-viz";
import { lazyComponent } from "../../ui/lazy";
import { ShellCommand } from "./ShellCommand";
import type { ShellVisualizerBodyProps } from "./ShellVisualizerBody";

/** The subagent whose transcript a bash card belongs to; absent in the session's own transcript. */
export const ShellVizSubagentContext = createContext<string>();

/** The body (the visualization view and the session fetch) loads with its own chunk, fetched when the first card mounts. */
const ShellVisualizerBody = lazyComponent<ShellVisualizerBodyProps>(() =>
	import("./ShellVisualizerBody").then((module) => module.ShellVisualizerBody),
);

/** How far outside the visible part of its transcript a card starts asking for its visualization. */
const NEAR_MARGIN = "600px 0px";

const nearCallbacks = new Map<Element, () => void>();
let nearObserver: IntersectionObserver | undefined;

/**
 * Call `onNear` once `el` comes within {@link NEAR_MARGIN} of what its scroll container shows; the
 * returned function stops watching. One observer serves every card, so the transcript backfill
 * mounting a long session's cards asks the session for none of them until they are scrolled toward.
 */
function watchNear(el: Element, onNear: () => void): () => void {
	nearObserver ??= new IntersectionObserver(
		(entries) => {
			for (const entry of entries) {
				const callback = entry.isIntersecting ? nearCallbacks.get(entry.target) : undefined;
				if (callback === undefined) continue;
				nearCallbacks.delete(entry.target);
				nearObserver?.unobserve(entry.target);
				callback();
			}
		},
		// The transcript scrolls in its own box, which clips the root margin: scrollMargin widens that box.
		{ rootMargin: NEAR_MARGIN, scrollMargin: NEAR_MARGIN },
	);
	nearCallbacks.set(el, onNear);
	nearObserver.observe(el);
	return () => {
		nearCallbacks.delete(el);
		nearObserver?.unobserve(el);
	};
}

/** The command as written (`$ command`, highlighted, row-capped), where the TUI draws it when it has no presentation. */
const WrittenCommand: Component<{ item: ToolItem }> = (props) => (
	<div class="bash-input">
		{/* "…" while the command is still streaming in, as the TUI shows it. */}
		<ShellCommand command={commandOf(props.item.args) || "…"} lang="bash" />
	</div>
);

/** The visualization's place in the card: the command as written until it nears the viewport and its answer draws. */
const ShellVisualizerSlot: Component<{
	item: ToolItem;
	subagentId: string | undefined;
	written: () => JSX.Element;
}> = (props) => {
	let slot!: HTMLDivElement;
	const key = untrack(() => shellVizKey(props.item.toolCallId, props.subagentId));
	// A card that mounts anew with a remembered answer draws it at once, without waiting for the observer.
	const [near, setNear] = createSignal(cachedShellViz(key) !== undefined);
	onMount(() => {
		// The chunk is on its way before the card nears the viewport, so the swap never shows a gap.
		ShellVisualizerBody.preload().catch(() => undefined);
		if (!near()) onCleanup(watchNear(slot, () => setNear(true)));
	});
	return (
		<div class="shell-viz" ref={slot}>
			<Show when={near()} fallback={props.written()}>
				<ErrorBoundary
					fallback={(error, reset) => (
						<>
							{props.written()}
							<p class="shell-viz-note shell-viz-error" role="alert">
								Could not load the visualization:{" "}
								{error instanceof Error ? error.message : String(error)}{" "}
								<button type="button" class="tool-collapsed-note shell-viz-retry" onClick={reset}>
									Retry
								</button>
							</p>
						</>
					)}
				>
					<ShellVisualizerBody
						item={props.item}
						subagentId={props.subagentId}
						fallback={props.written()}
						onUnavailable={() => rememberShellVizUnavailable(key)}
					/>
				</ErrorBoundary>
			</Show>
		</div>
	);
};

/**
 * The command of a bash card drawn the TUI's way (`display.shellVisualization` on): the SDK's Pseudo
 * rendering of the call's shell trace in the command's place, else the command as written. The
 * browser frames carry no shell trace; the session renders it on demand once the card nears the
 * viewport (for a command the model is still writing, from the script so far, redrawn as it grows),
 * and the command as written stands in until the answer draws. A rendering is asked for a running
 * call of the session's own (a subagent's only once its result is written) and for a settled result
 * that carries the session's `details.shellTrace` marker; a settled call the session has no
 * visualization for keeps the command as written.
 */
export const ShellVisualizer: Component<{ item: ToolItem }> = (props) => {
	const subagentId = useContext(ShellVizSubagentContext);
	const written = () => <WrittenCommand item={props.item} />;
	return (
		<Show
			when={
				props.item.toolCallId &&
				shellVizOffered(props.item, subagentId) &&
				!shellVizUnavailable(shellVizKey(props.item.toolCallId, subagentId))
			}
			fallback={written()}
		>
			<ShellVisualizerSlot item={props.item} subagentId={subagentId} written={written} />
		</Show>
	);
};
