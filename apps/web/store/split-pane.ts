/**
 * Split view state: sessions opened in extra panes to the right of the main
 * pane. Each pane is a same-origin iframe of the app running in pane mode
 * (`?split-pane=1#/w/<workspaceId>`): the page's store is single-session by
 * construction, so a pane is its own document with its own browser socket and
 * attachment, while the host owns the pane list and the sidebar highlights.
 *
 * The store holds only the ordered workspace ids of the open panes; it is
 * session-scoped (sessionStorage) so a reload restores the split and a new tab
 * starts clean. The host writes it; a pane never does.
 */
import { createSignal } from "solid-js";

/** Extra panes beside the main pane; together with main, at most 3 transcripts side by side. */
export const MAX_SPLIT_PANES = 2;

/** Query parameter marking a page as a split pane document. */
export const SPLIT_PANE_PARAM = "split-pane";

/** Message type between a pane and its host (`postMessage`). */
export const SPLIT_PANE_MESSAGE = "omp-split-pane";

/** sessionStorage key holding the host's ordered pane workspace ids. */
const SPLIT_PANES_KEY = "omp.splitPanes";

/**
 * True when this document is a split pane iframe. Read once at module load:
 * the URL never changes its role.
 */
export const isSplitPane: boolean =
	typeof location !== "undefined" && new URLSearchParams(location.search).has(SPLIT_PANE_PARAM);

function readStoredPanes(): string[] {
	if (isSplitPane || typeof sessionStorage === "undefined") return [];
	try {
		const raw = sessionStorage.getItem(SPLIT_PANES_KEY);
		if (raw === null) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		const ids: string[] = [];
		for (const value of parsed) {
			if (typeof value !== "string" || value === "" || ids.includes(value)) continue;
			ids.push(value);
			if (ids.length >= MAX_SPLIT_PANES) break;
		}
		return ids;
	} catch {
		return [];
	}
}

const [splitPaneIds, setSplitPaneIds] = createSignal<string[]>(readStoredPanes());

function persist(ids: readonly string[]): void {
	if (isSplitPane || typeof sessionStorage === "undefined") return;
	try {
		if (ids.length === 0) sessionStorage.removeItem(SPLIT_PANES_KEY);
		else sessionStorage.setItem(SPLIT_PANES_KEY, JSON.stringify(ids));
	} catch {
		// Storage full or blocked: the split still works for this page.
	}
}

function commit(ids: string[]): void {
	setSplitPaneIds(ids);
	persist(ids);
}

export { splitPaneIds };

/** True when `workspaceId` is shown in one of the host's split panes. */
export function isInSplitPane(workspaceId: string): boolean {
	return splitPaneIds().includes(workspaceId);
}

/** Add a pane for `workspaceId`; false when full or already open. */
export function addSplitPane(workspaceId: string): boolean {
	const ids = splitPaneIds();
	if (workspaceId === "" || ids.includes(workspaceId) || ids.length >= MAX_SPLIT_PANES)
		return false;
	commit([...ids, workspaceId]);
	return true;
}

/** Close the pane showing `workspaceId` (no-op when absent). */
export function closeSplitPane(workspaceId: string): void {
	const ids = splitPaneIds();
	if (!ids.includes(workspaceId)) return;
	commit(ids.filter((id) => id !== workspaceId));
}

/**
 * Retarget the last pane to another session (the limit case): keeps the count
 * bounded and replaces the least recently opened pane instead of refusing.
 */
export function retargetLastSplitPane(workspaceId: string): boolean {
	const ids = splitPaneIds();
	if (ids.length === 0 || workspaceId === "" || ids.includes(workspaceId)) return false;
	commit([...ids.slice(0, -1), workspaceId]);
	return true;
}

/** Drop panes whose sessions are no longer in the roster. */
export function pruneSplitPanes(knownWorkspaceIds: readonly string[]): void {
	const ids = splitPaneIds();
	const kept = ids.filter((id) => knownWorkspaceIds.includes(id));
	if (kept.length === ids.length) return;
	commit(kept);
}

/** Clear every pane and its stored copy (design system stories start fresh). */
export function resetSplitPanes(): void {
	commit([]);
}

/** The URL a split pane iframe loads: the same page, marked as a pane, at the workspace route. */
export function splitPaneUrl(workspaceId: string): string {
	const params = new URLSearchParams(location.search);
	params.set(SPLIT_PANE_PARAM, "1");
	return `${location.pathname}?${params.toString()}#/w/${encodeURIComponent(workspaceId)}`;
}

/** True for a Ctrl+click (Cmd+click on macOS) on a sidebar session row. */
export function isSplitClick(event: MouseEvent | KeyboardEvent | undefined): boolean {
	// Pointer events only carry `button`; Enter/Space activation is never a split click.
	if (event === undefined || !("button" in event)) return false;
	return (
		(event.ctrlKey === true || event.metaKey === true) &&
		!event.shiftKey &&
		!event.altKey &&
		event.button === 0
	);
}

/** Pane side: ask the host to close this pane. */
export function requestCloseSplitPane(): void {
	if (!isSplitPane || typeof window === "undefined") return;
	window.parent?.postMessage({ type: SPLIT_PANE_MESSAGE, event: "close" }, location.origin);
}
