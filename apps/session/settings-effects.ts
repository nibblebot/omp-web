import type { Settings } from "@oh-my-pi/pi-coding-agent";
import type { TodoPhase } from "@oh-my-pi/pi-coding-agent/tools/details/todo";
import { cfgTodoBackend, NATIVE_TODO_BACKEND } from "@oh-my-pi/pi-coding-agent/tools/settings";

/** Structural slice of AgentSession needed for explicit settings-panel actions. */
export interface AgentSessionLike {
	settleMemoryBackend(): Promise<void>;
	readonly settings: Settings;
	getTodoPhases(): TodoPhase[];
	readonly extensionRunner?: { syncTodoBackend(backend: string, phases: TodoPhase[]): void };
}

/**
 * The registered setting is already persisted by the caller. The SDK owns
 * live setting listeners for modes, sampling, advisor, prompt and memory; the
 * default thinking level only seeds new sessions, so editing it never changes
 * the attached one. A memory backend switch needs a wait here, and a todo
 * backend switch hands the current list to the newly selected backend at once,
 * as the TUI's settings panel does (modes/controllers/selector-controller.ts:530);
 * the SDK itself only mirrors the list at its next change.
 */
export async function applySettingSideEffects(
	session: AgentSessionLike,
	path: string,
): Promise<void> {
	if (path === "memory.backend") {
		// Wait for the SDK-owned transition, without starting it a second time.
		await session.settleMemoryBackend();
	} else if (path === cfgTodoBackend.id) {
		// The effective value decides: a project or runtime layer can keep another backend selected.
		const backend = cfgTodoBackend.get(session.settings);
		if (backend !== NATIVE_TODO_BACKEND)
			session.extensionRunner?.syncTodoBackend(backend, session.getTodoPhases());
	}
}
