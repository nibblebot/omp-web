/**
 * Split view state: sessions opened in extra panes to the right of the main
 * pane. Each pane is a same-origin iframe of the app running in pane mode
 * (`?split-pane=1#/w/<workspaceId>`): the page's store is single-session by
 * construction, so a pane is its own document with its own browser socket and
 * attachment, while the host owns the pane list and the sidebar highlights.
 *
 * A pane has a stable per-page id (the iframe's identity) and a workspaceId
 * that may change: navigating inside the pane (palette, resume picker, session
 * tree) or a host retarget reports the new workspace through `postPaneAttached`
 * and `setPaneWorkspace`, so the iframe is never remounted for a session change.
 * The list is session-scoped (sessionStorage) so a reload restores the split
 * and a new tab starts clean. The host writes it; a pane never does.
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

// Pane documents follow the host's desktop breakpoint, not the iframe's own
// width (see styles rule `:root:not([data-split-pane])`): mark the root before
// the app renders so width-based responsive rules stay off in a pane.
if (isSplitPane && typeof document !== "undefined") {
	document.documentElement.dataset.splitPane = "";
}

/** One open split pane: its stable id and the session it currently shows. */
export interface SplitPane {
	id: string;
	workspaceId: string;
}

let paneSeq = 0;
const nextPaneId = (): string => `pane-${++paneSeq}`;

function readStoredPanes(): SplitPane[] {
	if (isSplitPane || typeof sessionStorage === "undefined") return [];
	try {
		const raw = sessionStorage.getItem(SPLIT_PANES_KEY);
		if (raw === null) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		const panes: SplitPane[] = [];
		const seen = new Set<string>();
		for (const value of parsed) {
			if (typeof value !== "string" || value === "" || seen.has(value)) continue;
			seen.add(value);
			panes.push({ id: nextPaneId(), workspaceId: value });
			if (panes.length >= MAX_SPLIT_PANES) break;
		}
		return panes;
	} catch {
		return [];
	}
}

const [splitPanes, setSplitPanes] = createSignal<SplitPane[]>(readStoredPanes());

/** The host's pane iframes (pane id -> iframe element), for sending an open request. */
const paneFrames = new Map<string, HTMLIFrameElement>();

function persist(panes: readonly SplitPane[]): void {
	if (isSplitPane || typeof sessionStorage === "undefined") return;
	try {
		if (panes.length === 0) sessionStorage.removeItem(SPLIT_PANES_KEY);
		else sessionStorage.setItem(SPLIT_PANES_KEY, JSON.stringify(panes.map((p) => p.workspaceId)));
	} catch {
		// Storage full or blocked: the split still works for this page.
	}
}

function commit(panes: SplitPane[]): void {
	setSplitPanes(panes);
	persist(panes);
}

export { splitPanes };

/** The workspace ids shown in the host's split panes, in pane order. */
export function splitPaneIds(): string[] {
	return splitPanes().map((pane) => pane.workspaceId);
}

/** True when `workspaceId` is shown in one of the host's split panes. */
export function isInSplitPane(workspaceId: string): boolean {
	return splitPaneIds().includes(workspaceId);
}

/** Register the iframe of a pane so the host can ask it to navigate. */
export function registerSplitPaneFrame(paneId: string, frame: HTMLIFrameElement | null): void {
	if (frame === null) paneFrames.delete(paneId);
	else paneFrames.set(paneId, frame);
}

/** Add a pane for `workspaceId`; false when full or already open. */
export function addSplitPane(workspaceId: string): boolean {
	const panes = splitPanes();
	if (
		workspaceId === "" ||
		panes.some((pane) => pane.workspaceId === workspaceId) ||
		panes.length >= MAX_SPLIT_PANES
	)
		return false;
	commit([...panes, { id: nextPaneId(), workspaceId }]);
	return true;
}

/** Close the pane showing `workspaceId` (no-op when absent). */
export function closeSplitPane(workspaceId: string): void {
	const panes = splitPanes();
	const pane = panes.find((p) => p.workspaceId === workspaceId);
	if (pane !== undefined) closeSplitPaneById(pane.id);
}

/** Close one pane by its stable id (no-op when absent). */
export function closeSplitPaneById(paneId: string): void {
	const panes = splitPanes();
	if (!panes.some((pane) => pane.id === paneId)) return;
	paneFrames.delete(paneId);
	commit(panes.filter((pane) => pane.id !== paneId));
}

/** Record the session a pane attached to after navigating inside it. */
export function setPaneWorkspace(paneId: string, workspaceId: string): void {
	const panes = splitPanes();
	const index = panes.findIndex((pane) => pane.id === paneId);
	if (index < 0 || panes[index]!.workspaceId === workspaceId) return;
	const next = [...panes];
	next[index] = { ...panes[index]!, workspaceId };
	commit(next);
}

/**
 * Retarget the last pane to another session (the limit case): keeps the count
 * bounded and replaces the least recently opened pane instead of refusing. The
 * pane navigates over `postMessage` (never by changing its `src`, which would
 * reload the document).
 */
export function retargetLastSplitPane(workspaceId: string): boolean {
	const panes = splitPanes();
	if (
		panes.length === 0 ||
		workspaceId === "" ||
		panes.some((pane) => pane.workspaceId === workspaceId)
	)
		return false;
	const last = panes[panes.length - 1]!;
	const next: SplitPane[] = [...panes.slice(0, -1), { ...last, workspaceId }];
	commit(next);
	paneFrames
		.get(last.id)
		?.contentWindow?.postMessage(
			{ type: SPLIT_PANE_MESSAGE, event: "open", workspaceId },
			location.origin,
		);
	return true;
}

/** Drop panes whose sessions are no longer in the roster. */
export function pruneSplitPanes(knownWorkspaceIds: readonly string[]): void {
	const panes = splitPanes();
	const kept = panes.filter((pane) => knownWorkspaceIds.includes(pane.workspaceId));
	if (kept.length === panes.length) return;
	commit(kept);
}

/** Clear every pane and its stored copy (design system stories start fresh). */
export function resetSplitPanes(): void {
	paneFrames.clear();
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

/** Pane side: report the session this pane attached to after navigating or on first attach. */
export function postPaneAttached(workspaceId: string): void {
	if (!isSplitPane || typeof window === "undefined") return;
	window.parent?.postMessage(
		{ type: SPLIT_PANE_MESSAGE, event: "attached", workspaceId },
		location.origin,
	);
}
