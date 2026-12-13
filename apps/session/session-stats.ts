import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import type { WebSessionStats } from "#lib/wire/protocol";

/**
 * The session's stats as the web shows them: the SDK's `SessionStats` plus the spend the session
 * held when it was forked (`SessionManager.getForkBaseline`, SDK 19.4.0), which its counters start
 * from zero above. An unforked session has no baseline, so its stats pass through unchanged.
 */
export function webSessionStats(
	session: Pick<AgentSession, "getSessionStats" | "sessionManager">,
): WebSessionStats {
	const stats = session.getSessionStats();
	const forkBaseline = session.sessionManager.getForkBaseline();
	return forkBaseline ? { ...stats, forkBaseline } : stats;
}
