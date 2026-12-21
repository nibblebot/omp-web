import {
	createEffect,
	createMemo,
	For,
	on,
	onCleanup,
	onMount,
	Show,
	type Component,
} from "solid-js";
import { state } from "../../state";
import {
	closeSplitPane,
	closeSplitPaneById,
	isSplitPane,
	pruneSplitPanes,
	registerSplitPaneFrame,
	setPaneWorkspace,
	SPLIT_PANE_MESSAGE,
	splitPaneUrl,
	splitPanes,
} from "../../store/split-pane";
import { openUrlPreview } from "../../store/split-view";

/**
 * Extra session panes to the right of the main pane (host window only). Each
 * session pane is a same-origin iframe of the app in pane mode, attached to its
 * own session over its own browser socket; closing a pane unmounts its
 * document. A terminal link activated inside a split pane asks the host to open
 * the host's URL preview pane (`UrlPreviewPane`), which renders after the dock.
 *
 * Session panes keep a stable id across session changes: navigating inside a
 * pane (or a host retarget) posts `attached` or receives `open` over
 * `postMessage`, never a changed `src`, so the iframe document is not reloaded.
 * A session pane closes when its session becomes the main pane's or another
 * pane's, when its row leaves the roster, or when the pane's own header close
 * button posts `close`. Below 1024px the panes are not rendered at all (narrow
 * viewports fall back).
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
			const message = data as {
				type?: unknown;
				event?: unknown;
				workspaceId?: unknown;
				url?: unknown;
			};
			if (message.type !== SPLIT_PANE_MESSAGE) return;
			let paneId: string | undefined;
			for (const [id, frame] of frames) {
				if (frame.contentWindow === event.source) {
					paneId = id;
					break;
				}
			}
			if (paneId === undefined) return;
			if (message.event === "close") {
				closeSplitPaneById(paneId);
				return;
			}
			if (message.event === "open-url") {
				if (typeof message.url === "string") openUrlPreview(message.url);
				return;
			}
			if (message.event !== "attached" || typeof message.workspaceId !== "string") return;
			const workspaceId = message.workspaceId;
			const panes = splitPanes();
			if (workspaceId === "" || !panes.some((pane) => pane.id === paneId)) return;
			// The same transcript never shows twice: a pane that navigated to the
			// main pane's or another pane's session closes instead.
			if (
				workspaceId === state.currentWorkspaceId ||
				panes.some((pane) => pane.id !== paneId && pane.workspaceId === workspaceId)
			) {
				closeSplitPaneById(paneId);
				return;
			}
			setPaneWorkspace(paneId, workspaceId);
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
			<For each={splitPanes().map((pane) => pane.id)}>
				{(paneId) => {
					const pane = createMemo(() => splitPanes().find((p) => p.id === paneId));
					const initialSrc = splitPaneUrl(pane()?.workspaceId ?? "");
					let frameEl: HTMLIFrameElement | undefined;
					onCleanup(() => {
						if (frameEl !== undefined && frames.get(paneId) === frameEl) frames.delete(paneId);
						registerSplitPaneFrame(paneId, null);
					});
					return (
						<section class="split-pane" aria-label="Split session pane">
							<iframe
								class="split-pane-frame"
								title={paneTitle(pane()?.workspaceId ?? "")}
								src={initialSrc}
								ref={(el) => {
									frameEl = el;
									frames.set(paneId, el);
									registerSplitPaneFrame(paneId, el);
								}}
							/>
						</section>
					);
				}}
			</For>
		</Show>
	);
};
