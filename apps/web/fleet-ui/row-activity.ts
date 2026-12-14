import type { RosterEntry } from "#lib/wire/protocol";
import { state } from "../state";
import { sessionActivity, type SessionActivity } from "./session-activity";
import { unreadIds } from "./unread";

/**
 * Session activity of one roster entry, read from the live store: the
 * attached session's own signals (streaming, pending extension dialog,
 * unviewed answer), the edge's per-session realtime activity and the
 * client-side unread set. Shared by the workspace rows and the collapsed
 * project summary so both always agree. Null unless the entry is ready
 * (see `sessionActivity`).
 *
 * Reactive: call it inside a memo or JSX expression; every signal and store
 * field it reads is per-session (`state.sessionActivity[workspaceId]`,
 * `unreadIds().has(workspaceId)`), so a roster broadcast or an unrelated
 * session's activity does not refire it.
 */
export function rowActivity(
	session: Pick<RosterEntry, "workspaceId" | "status">,
): SessionActivity | null {
	return sessionActivity(session, {
		attached: session.workspaceId === state.currentWorkspaceId,
		// A run paused on outside work still counts as working (the composer stays usable),
		// on a session that reports the run lifecycle: an older one may never end the pause.
		streaming: state.streaming || (state.awaitingAsyncWork && state.runReported),
		uiPending: state.uiRequest !== null,
		unreviewed: state.answerUnviewed,
		unread: unreadIds().has(session.workspaceId),
		// Undefined for the attached row and any session with no reading yet.
		remote: state.sessionActivity[session.workspaceId],
	});
}

/**
 * Whether a roster row is the selected one: the switch target while its switch is
 * waking, attaching or failed (the old session is still attached underneath a failed
 * one, so currentWorkspaceId alone would snap the highlight back); otherwise the
 * attached session. A superseded or cancelled switch clears the target and the
 * highlight returns to the attached row. Reactive: call it inside a memo.
 */
export function rowSelected(workspaceId: string): boolean {
	const phase = state.transcriptPhase;
	const target = state.transcriptTarget;
	if (target !== null && (phase === "waking" || phase === "attaching" || phase === "failed"))
		return target === workspaceId;
	return workspaceId === state.currentWorkspaceId;
}
