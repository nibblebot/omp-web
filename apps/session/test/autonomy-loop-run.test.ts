/**
 * The `/loop` scheduler under the run lifecycle (SDK 18.21.0): a model loop that stops while
 * the run goes on is an `agent_pause` and must not arm the next iteration; the run's single
 * `agent_end` does, unless the run's last assistant message failed or was aborted. The session
 * is a stub that records the loop's prompt submissions; the SDK goal controller is a no-op.
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from "bun:test";
import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import type { SessionEntry } from "../session-entry";

mock.module("@oh-my-pi/pi-coding-agent/modes/rpc/rpc-goal", () => ({
	RpcGoalController: class {
		constructor(_session: unknown) {}
		async reconcile(): Promise<void> {}
		observe(): void {}
		stopForHostAbort(): void {}
		async beginSessionChange(): Promise<void> {}
		async endSessionChange(): Promise<void> {}
		async settled(): Promise<void> {}
	},
}));

// Dynamic import: the goal mock must be registered before the adapter binds to it.
const { createAutonomyAdapter } = await import("../autonomy-adapter");

function stub() {
	const listeners = new Set<(event: AgentSessionEvent) => void>();
	const prompts: unknown[] = [];
	const flags = { isRunActive: false };
	const session = {
		sessionManager: {
			getSessionId: () => "loop-run",
			getBranch: () => [],
			appendCustomEntry: () => {},
		},
		subscribe: (listener: (event: AgentSessionEvent) => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		get isRunActive() {
			return flags.isRunActive;
		},
		isStreaming: false,
		isCompacting: false,
		hasPostPromptWork: false,
		hasAdmittedSubmission: false,
		queuedMessageCount: 0,
		isSessionTransitioning: false,
		isDisposed: false,
		getPlanModeState: () => undefined,
		getVibeModeState: () => undefined,
		getGoalModeState: () => undefined,
		promptCustomMessage: async (message: unknown) => {
			prompts.push(message);
			return true;
		},
	};
	const adapter = createAutonomyAdapter({ cwd: "/tmp", session } as unknown as SessionEntry);
	const emit = (event: unknown) => {
		for (const listener of [...listeners]) listener(event as AgentSessionEvent);
	};
	return { adapter, emit, prompts, flags };
}

const assistant = (stopReason: string) => ({ role: "assistant", stopReason, content: [] });

/** The scheduler's own timer (800 ms) fires and the run it started reaches the prompt. */
async function fireTimer(): Promise<void> {
	vi.advanceTimersByTime(800);
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("/loop under the run lifecycle", () => {
	test("only the run's agent_end arms the next iteration; an agent_pause does not", async () => {
		const { adapter, emit, prompts } = stub();
		adapter.start({ argsText: "3 keep going", consent: true });
		await fireTimer();
		expect(prompts).toHaveLength(1);
		expect(adapter.snapshot().nextRunAt).toBeUndefined();

		emit({ type: "agent_pause", messages: [assistant("stop")], yielded: true, awaiting: false });
		expect(adapter.snapshot().nextRunAt).toBeUndefined();

		emit({ type: "agent_end", messages: [assistant("stop")] });
		expect(adapter.snapshot().nextRunAt).toBeDefined();
		await fireTimer();
		expect(prompts).toHaveLength(2);
		expect(adapter.snapshot()).toMatchObject({ status: "running", iteration: 2 });
		adapter.dispose();
	});

	test("a run that ends in an error or an abort pauses the loop instead of re-arming it", async () => {
		for (const stopReason of ["error", "aborted"]) {
			const { adapter, emit, prompts } = stub();
			adapter.start({ argsText: "3 keep going", consent: true });
			await fireTimer();
			expect(prompts).toHaveLength(1);
			emit({ type: "agent_end", messages: [assistant(stopReason)] });
			expect(adapter.snapshot()).toMatchObject({
				status: "paused",
				stopReason: "Main interrupted or failed",
			});
			expect(adapter.snapshot().nextRunAt).toBeUndefined();
			adapter.dispose();
		}
	});

	test("an iteration waits while the run is still active", async () => {
		const { adapter, emit, prompts, flags } = stub();
		adapter.start({ argsText: "3 keep going", consent: true });
		await fireTimer();
		expect(prompts).toHaveLength(1);
		flags.isRunActive = true;
		emit({ type: "agent_end", messages: [assistant("stop")] });
		await fireTimer();
		expect(prompts).toHaveLength(1);
		flags.isRunActive = false;
		await fireTimer();
		expect(prompts).toHaveLength(2);
		adapter.dispose();
	});
});
