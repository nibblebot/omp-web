/**
 * Host-side split view actions. Split panes are extra panes beside the attached
 * session; the main pane always keeps one session attached. Opening a pane
 * never switches the main pane; below 1024px the app has no room for a split,
 * so the request falls back to switching the main pane.
 */
import { closeDrawers, state } from "../state";
import { switchToSession } from "./roster";
import { clearUserStopped } from "./user-stopped";
import {
	addSplitPane,
	httpUrlForPreview,
	isSplitPane,
	MAX_SPLIT_PANES,
	openUrlPreviewPane,
	requestOpenUrlPreview,
	retargetLastSplitPane,
	splitPaneIds,
} from "./split-pane";

/** Open `workspaceId` in a pane to the right of the main pane (Ctrl/Cmd+click a sidebar session). */
export function openSplitPane(workspaceId: string): void {
	if (isSplitPane || workspaceId === "") return;
	// Narrow viewports have no room for a split: behave like a plain row click.
	if (state.drawerViewport || state.currentWorkspaceId === "") {
		closeDrawers();
		void switchToSession(workspaceId);
		return;
	}
	// Already the main pane or already open in a pane: nothing to split.
	if (workspaceId === state.currentWorkspaceId || splitPaneIds().includes(workspaceId)) return;
	// Opening a user-stopped session wakes it, like a plain row click: the pane's
	// route restore (or its retarget navigation) must not treat it as stopped.
	clearUserStopped(workspaceId);
	if (splitPaneIds().length >= MAX_SPLIT_PANES) {
		retargetLastSplitPane(workspaceId);
		return;
	}
	addSplitPane(workspaceId);
}

/**
 * Open an http(s) terminal link in the sandboxed URL preview pane at the right
 * end of the row, after the dock so it opens to the right of the terminal.
 * Non-http(s) links are refused, so the terminal keeps its existing handling
 * for them. Inside a split session pane the host opens the preview beside the
 * whole row; below 1024px, where no split fits, the URL opens in a new tab as
 * links always did.
 */
export function openUrlPreview(rawUrl: string): void {
	const url = httpUrlForPreview(rawUrl);
	if (url === null) return;
	if (isSplitPane) {
		if (typeof window !== "undefined" && window.parent !== window) {
			requestOpenUrlPreview(url);
			return;
		}
		if (typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
		return;
	}
	if (state.drawerViewport) {
		if (typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
		return;
	}
	openUrlPreviewPane(url);
}
