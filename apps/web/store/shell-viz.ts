import { createSignal } from "solid-js";
import type { ShellVizDto } from "#lib/wire/protocol";
import type { ShellVizView } from "../chat/shell-viz";
import { state } from "../state";
import { call } from "./transport";

/**
 * The bash card's shell visualization. The browser frames never carry a bash result's shell
 * trace (up to MBs); `getShellVisualization` (read-only) answers the session's own rendering of
 * one call on demand, so a card fetches only once it nears the viewport. An answer is stamped
 * with the workspace it was asked of and dropped when the attached workspace changed meanwhile.
 * A settled call the session reports unavailable keeps the command as written for the rest of
 * the page (the answer does not change).
 */

/** Calls remembered as having no visualization; the oldest go first. */
const UNAVAILABLE_LIMIT = 500;
/** Calls whose latest answer is kept for a card that mounts anew; the oldest go first. */
const VIEW_LIMIT = 32;

const [unavailable, setUnavailable] = createSignal<ReadonlySet<string>>(new Set());

/** Identity of one call's visualization: workspace, owning subagent (empty for the session's own call) and call id. */
export const shellVizKey = (toolCallId: string, subagentId?: string): string =>
	`${state.currentWorkspaceId}\n${subagentId ?? ""}\n${toolCallId}`;

/** The session answered that this settled call has no visualization. */
export const shellVizUnavailable = (key: string): boolean => unavailable().has(key);

/** Remember that `key` has no visualization, so its card stops offering one. */
export function rememberShellVizUnavailable(key: string): void {
	setUnavailable((previous) => {
		if (previous.has(key)) return previous;
		const next = new Set(previous).add(key);
		const oldest = next.values().next();
		if (next.size > UNAVAILABLE_LIMIT && !oldest.done) next.delete(oldest.value);
		return next;
	});
}

/** The latest answer per call. Read once when a card mounts, so not reactive. */
const views = new Map<string, ShellVizView>();

/**
 * The latest answer for `key`. A card that mounts anew (a bash call's card leaves the live
 * message for the transcript when its message ends) draws it at once instead of after a round trip.
 */
export const cachedShellViz = (key: string): ShellVizView | undefined => views.get(key);

/** Keep `view` as the latest answer for `key`. */
export function rememberShellViz(key: string, view: ShellVizView): void {
	views.delete(key);
	views.set(key, view);
	const oldest = views.keys().next();
	if (views.size > VIEW_LIMIT && !oldest.done) views.delete(oldest.value);
}

/** Forget every remembered miss and answer (the design system re-seeds each story variant from scratch). */
export function forgetShellVizUnavailable(): void {
	setUnavailable(new Set<string>());
	views.clear();
}

/**
 * Ask the session for a call's visualization. Resolves null when the attached workspace changed
 * meanwhile; rejects with the transport error when the call could not be made.
 */
export async function fetchShellViz(
	toolCallId: string,
	subagentId: string | undefined,
): Promise<ShellVizDto | null> {
	const workspaceId = state.currentWorkspaceId;
	const answer = (await call("getShellVisualization", [
		{ toolCallId, ...(subagentId === undefined ? {} : { subagentId }) },
	])) as ShellVizDto;
	return workspaceId === state.currentWorkspaceId ? answer : null;
}
