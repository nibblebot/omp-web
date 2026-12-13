/**
 * The session state frame's sampling view: the effective values the SDK applies
 * (`session.agent.*`) and the session-scoped overrides only. The terminal
 * `/sampling` command prints the effective values, so the browser shows the
 * same numbers and can offer a reset to the saved defaults.
 */
import type { SamplingState } from "#lib/wire/protocol";

export function buildSamplingState(session: {
	agent: { temperature?: number; topP?: number; topK?: number };
	sessionManager: { getSamplingOverrides(): SamplingState["overrides"] };
}): SamplingState {
	const overrides = session.sessionManager.getSamplingOverrides();
	const state: SamplingState = {};
	if (session.agent.temperature !== undefined) state.temperature = session.agent.temperature;
	if (session.agent.topP !== undefined) state.topP = session.agent.topP;
	if (session.agent.topK !== undefined) state.topK = session.agent.topK;
	if (overrides && Object.keys(overrides).length > 0) state.overrides = { ...overrides };
	return state;
}
