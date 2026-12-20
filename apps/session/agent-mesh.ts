/**
 * The agent mesh of a web session's directory (`task.crossInstance`, on by default): omp instances
 * bound to one folder list each other at agent://peers and message each other's agents through
 * the per-user daemon's room. The CLI binds it for its interactive and RPC sessions (main.ts); a
 * web session is user-driven the same way, so the boot session binds it too. The SDK keeps one
 * mesh per process and follows the setting live.
 *
 * The mesh advertises the bound session's own transcript (`sessionManager.getSessionFile()`) and
 * republishes when the session changes, is renamed or moves (irc/mesh-link.ts), so a resume, new
 * session or relocation reaches peers without help from here. Main's registry ref still has to name
 * the current transcript: omp-session resumes by switching its fresh boot session to the resumed
 * transcript, while the SDK sets the ref once, when the session is created.
 */
import { agentMesh, bindAgentMesh } from "@oh-my-pi/pi-coding-agent/irc/mesh";
import { MAIN_AGENT_ID } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import type { SessionEntry } from "./session-entry";

/** Join the mesh while `task.crossInstance` is on; leave it when the session is disposed. */
export function bindSessionMesh(entry: SessionEntry): void {
	const { session } = entry;
	session.addDisposer(bindAgentMesh(entry.cwd, session.settings, session));
}

/**
 * A person submitted input from a browser: peers this session is talking to get a fresh wake
 * budget, as the SDK's hosts note it for every non-empty submission (modes/rpc/rpc-mode.ts,
 * modes/controllers/input-controller.ts). Without it a peer's budget never resets.
 */
export function noteUserInput(
	text: string,
	images: readonly unknown[] | undefined,
	audios?: readonly unknown[],
): void {
	if (text.trim() || images?.length || audios?.length) agentMesh()?.noteUserInput();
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
}
