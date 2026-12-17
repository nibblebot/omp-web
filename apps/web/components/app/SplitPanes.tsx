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
	closeUrlPreviewPane,
	isSplitPane,
	pruneSplitPanes,
	registerSplitPaneFrame,
	setPaneWorkspace,
	SPLIT_PANE_MESSAGE,
	splitPaneUrl,
	splitPanes,
	URL_PREVIEW_SANDBOX,
	urlPreviewLabel,
	urlPreviewPane,
} from "../../store/split-pane";
import { openUrlPreview } from "../../store/split-view";
import { ExternalLinkIcon, XIcon } from "../ui/icons";

/**
 * Extra session panes to the right of the main pane (host window only). Each
 * session pane is a same-origin iframe of the app in pane mode, attached to its
 * own session over its own browser socket; closing a pane unmounts its
 * document. Beside them, the single URL preview pane renders an http(s)
 * terminal link in a sandboxed iframe under a toolbar that dismisses it, opens
 * it in a new tab, or shows its host and path.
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
			<Show when={urlPreviewPane()}>
				{(pane) => (
					<section class="split-pane split-pane--url" aria-label="URL preview pane">
						<header class="split-pane-url-header">
							<span class="split-pane-url-title" title={pane().url}>
								{urlPreviewLabel(pane().url)}
							</span>
							<a
								class="split-pane-url-action"
								href={pane().url}
								target="_blank"
								rel="noopener noreferrer"
								title="Open in new tab"
								aria-label="Open URL in new tab"
							>
								<ExternalLinkIcon />
							</a>
							<button
								type="button"
								class="split-pane-url-close"
								onClick={() => closeUrlPreviewPane()}
								title="Close URL preview"
								aria-label="Close URL preview"
							>
								<XIcon />
							</button>
						</header>
						<iframe
							class="split-pane-frame"
							title={`URL preview: ${urlPreviewLabel(pane().url)}`}
							sandbox={URL_PREVIEW_SANDBOX}
							referrerpolicy="no-referrer"
							src={pane().url}
						/>
					</section>
				)}
			</Show>
		</Show>
	);
};
