import { createEffect, For, on, onCleanup, onMount, Show, type Component } from "solid-js";
import { state } from "../../state";
import {
	closeSplitPane,
	isSplitPane,
	pruneSplitPanes,
	SPLIT_PANE_MESSAGE,
	splitPaneIds,
	splitPaneUrl,
} from "../../store/split-pane";

/**
 * Extra session panes to the right of the main pane (host window only). Each
 * pane is a same-origin iframe of the app in pane mode, attached to its own
 * session over its own browser socket; closing a pane unmounts its document.
 *
 * Pane lifecycle rules: a pane closes when its session becomes the main
 * pane's (the same transcript never shows twice), when its row leaves the
 * roster, or when the pane's own header close button posts `close`. Below
 * 1024px the panes are not rendered at all (narrow viewports switch instead).
 */
export const SplitPanes: Component = () => {
	const frames = new Map<string, HTMLIFrameElement>();

	const paneTitle = (workspaceId: string): string => {
		const entry = state.sessionRoster.find((d) => d.workspaceId === workspaceId);
		return entry?.sessionTitle ?? entry?.branch ?? entry?.name ?? "Session";
	};

	onMount(() => {
		const onMessage = (event: MessageEvent) => {
			if (event.origin !== location.origin) return;
			const data: unknown = event.data;
			if (typeof data !== "object" || data === null) return;
			const message = data as { type?: unknown; event?: unknown };
			if (message.type !== SPLIT_PANE_MESSAGE || message.event !== "close") return;
			for (const [workspaceId, frame] of frames) {
				if (frame.contentWindow === event.source) {
					closeSplitPane(workspaceId);
					return;
				}
			}
		};
		window.addEventListener("message", onMessage);
		onCleanup(() => window.removeEventListener("message", onMessage));
	});

	// A session shown in the main pane closes its split pane (no duplicate transcript).
	createEffect(
		on(
			() => state.currentWorkspaceId,
			(workspaceId) => {
				if (workspaceId !== "") closeSplitPane(workspaceId);
			},
			{ defer: true },
		),
	);

	// Panes whose session left the roster go away with it.
	createEffect(
		on(
			() => state.sessionRoster.map((d) => d.workspaceId),
			(workspaceIds) => {
				if (workspaceIds.length > 0) pruneSplitPanes(workspaceIds);
			},
			{ defer: true },
		),
	);

	return (
		<Show when={!isSplitPane && !state.drawerViewport}>
			<For each={splitPaneIds()}>
				{(workspaceId) => (
					<section class="split-pane" aria-label="Split session pane">
						<iframe
							class="split-pane-frame"
							title={paneTitle(workspaceId)}
							src={splitPaneUrl(workspaceId)}
							ref={(el) => {
								frames.set(workspaceId, el);
							}}
						/>
					</section>
				)}
			</For>
		</Show>
	);
};
