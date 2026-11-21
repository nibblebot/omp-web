/**
 * The agent mesh of a web session's directory (SDK 19.0.0, `task.crossInstance`): omp instances
 * bound to one folder list each other at agent://peers and message each other's agents through
 * the per-user daemon's room. The CLI binds it for its interactive session (main.ts); a web
 * session is user-driven the same way, so the boot session binds it too. The SDK keeps one mesh
 * per process and follows the setting live.
 *
 * Peers read this instance's agents from the transcript Main's registry ref names: the mesh
 * publishes that `sessionFile` (irc/mesh.ts #publishState). The SDK sets it once, when the session
 * is created, and omp-session resumes by switching its fresh boot session to the resumed
 * transcript, so every transcript change points Main at the current file here.
 */
import { agentMesh, bindAgentMesh } from "@oh-my-pi/pi-coding-agent/irc/mesh";
import { MAIN_AGENT_ID } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import type { SessionEntry } from "./session-entry";

/** Leaves and rejoins the mesh through an entry's binding. */
const rejoins = new WeakMap<SessionEntry, () => void>();

/** Join the mesh while `task.crossInstance` is on; leave it when the session is disposed. */
export function bindSessionMesh(entry: SessionEntry): void {
	const { session } = entry;
	let unbind = bindAgentMesh(entry.cwd, session.settings);
	rejoins.set(entry, () => {
		unbind();
		unbind = bindAgentMesh(entry.cwd, session.settings);
	});
	session.addDisposer(() => {
		rejoins.delete(entry);
		unbind();
	});
}

/**
 * Point Main's registry ref at the session's current transcript after a transcript change
 * (resume, new, switch, branch, fork, delete, a relocation); a no-op when it already does.
 */
export function followMainTranscript(entry: SessionEntry): void {
	const { session, agentRegistry } = entry;
	const ref = agentRegistry.get(MAIN_AGENT_ID);
	const sessionFile = session.sessionFile ?? null;
	if (!ref || ref.session !== session || ref.sessionFile === sessionFile) return;
	agentRegistry.attachSession(MAIN_AGENT_ID, session, sessionFile, ref);
	// The mesh publishes its state when it joins and on registry events other than metadata.
	// attachSession emits none and the mesh offers no republish, so a joined mesh rejoins.
	if (agentMesh()) rejoins.get(entry)?.();
}
