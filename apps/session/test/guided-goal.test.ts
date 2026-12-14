/**
 * `/guided-goal` interview relay (apps/session/goal-service.ts + the web methods
 * row): the SDK's hidden kickoff is sent as a synthetic prompt, the `goal` tool is
 * exposed for the interview's final `goal create`, a running turn gets the kickoff
 * as a synthetic follow-up, and mode/goal guards refuse before any turn starts.
 */

import { describe, expect, test } from "bun:test";
import { AgentBusyError } from "@oh-my-pi/pi-agent-core";
import { renderGuidedGoalInterview } from "@oh-my-pi/pi-coding-agent/goals/guided-interview";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import { startGuidedGoal } from "../goal-service";
import { createWebMethods } from "../methods";
import type { SessionEntry } from "../session-entry";

interface PromptCall {
	text: string;
	options: unknown;
}

interface Calls {
	prompts: PromptCall[];
	followUps: PromptCall[];
	tools: string[][];
}

interface StubOptions {
	streaming?: boolean;
	tools?: string[];
	goalState?: unknown;
	planMode?: boolean;
	vibeMode?: boolean;
	preciseMode?: boolean;
	settings?: Record<string, unknown>;
	promptError?: Error;
	followUpError?: Error;
}

function goalRecord(status: string) {
	const now = Date.now();
	return {
		id: "goal-1",
		objective: "Ship the export",
		status,
		tokensUsed: 0,
		timeUsedSeconds: 0,
		createdAt: now,
		updatedAt: now,
	};
}

function stub(options: StubOptions = {}): { entry: SessionEntry; calls: Calls } {
	const calls: Calls = { prompts: [], followUps: [], tools: [] };
	const session = {
		settings: Settings.isolated(options.settings),
		get isStreaming() {
			return options.streaming === true;
		},
		getGoalModeState: () => options.goalState,
		getPlanModeState: () => (options.planMode ? { enabled: true } : undefined),
		getVibeModeState: () => (options.vibeMode ? { enabled: true } : undefined),
		getPreciseModeState: () => (options.preciseMode ? { enabled: true } : undefined),
		getEnabledToolNames: () => [...(options.tools ?? ["read", "bash"])],
		setActiveToolsByName: async (names: string[]) => {
			calls.tools.push([...names]);
		},
		prompt: async (text: string, promptOptions: unknown) => {
			calls.prompts.push({ text, options: promptOptions });
			if (options.promptError) throw options.promptError;
			return true;
		},
		followUp: async (text: string, _images: unknown, followUpOptions: unknown) => {
			calls.followUps.push({ text, options: followUpOptions });
			if (options.followUpError) throw options.followUpError;
		},
	};
	return { entry: { session } as unknown as SessionEntry, calls };
}

/** Let a detached kickoff's rejection handlers run: every step is a plain microtask. */
async function flush(): Promise<void> {
	for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe("guided goal kickoff", () => {
	test("sends the SDK's hidden interview prompt with the rough objective and enables the goal tool", async () => {
		const { entry, calls } = stub();
		const result = await startGuidedGoal(entry, "  make CI green  ");
		expect(result).toEqual({ delivery: "prompt" });
		expect(calls.tools).toEqual([["read", "bash", "goal"]]);
		expect(calls.prompts).toHaveLength(1);
		expect(calls.prompts[0]?.text).toBe(renderGuidedGoalInterview("make CI green"));
		expect(calls.prompts[0]?.text).toContain("make CI green");
		expect(calls.prompts[0]?.options).toEqual({ synthetic: true });
		expect(calls.followUps).toHaveLength(0);
	});

	test("a bare command leaves the objective for the agent to ask about", async () => {
		const { entry, calls } = stub();
		await startGuidedGoal(entry, "");
		expect(calls.prompts[0]?.text).toBe(renderGuidedGoalInterview(""));
		expect(calls.prompts[0]?.text).toContain("No objective stated");
	});

	test("keeps a goal tool the session already exposes", async () => {
		const { entry, calls } = stub({ tools: ["read", "goal"] });
		await startGuidedGoal(entry, "rough");
		expect(calls.tools).toEqual([]);
	});

	test("a running turn receives the kickoff as a synthetic follow-up, not a new turn", async () => {
		const { entry, calls } = stub({ streaming: true });
		const result = await startGuidedGoal(entry, "rough");
		expect(result).toEqual({ delivery: "followUp" });
		expect(calls.prompts).toHaveLength(0);
		expect(calls.followUps).toHaveLength(1);
		expect(calls.followUps[0]?.text).toBe(renderGuidedGoalInterview("rough"));
		expect(calls.followUps[0]?.options).toEqual({ synthetic: true });
	});

	test("a busy race on an idle-looking session queues the kickoff instead of failing", async () => {
		const { entry, calls } = stub({ promptError: new AgentBusyError() });
		await startGuidedGoal(entry, "rough");
		expect(calls.prompts).toHaveLength(1);
		await flush();
		expect(calls.followUps).toHaveLength(1);
		expect(calls.followUps[0]?.options).toEqual({ synthetic: true });
	});

	test("a late failure reaches the hook instead of vanishing with the detached turn", async () => {
		const failure = new Error("provider not ready");
		const seen: unknown[] = [];
		const { entry, calls } = stub({ promptError: failure });
		await startGuidedGoal(entry, "rough", { onLateError: (error) => seen.push(error) });
		await flush();
		expect(seen).toEqual([failure]);
		expect(calls.followUps).toHaveLength(0);
	});
});

describe("guided goal guards", () => {
	test("goal mode disabled refuses before any prompt", async () => {
		const { entry, calls } = stub({ settings: { "goal.enabled": false } });
		await expect(startGuidedGoal(entry, "rough")).rejects.toThrow(
			"Goal mode is disabled (goal.enabled)",
		);
		expect(calls.prompts).toHaveLength(0);
		expect(calls.tools).toHaveLength(0);
	});

	test("plan mode refuses before any prompt", async () => {
		const { entry, calls } = stub({ planMode: true });
		await expect(startGuidedGoal(entry, "rough")).rejects.toThrow("Exit plan mode first");
		expect(calls.prompts).toHaveLength(0);
	});

	test("vibe mode refuses before any prompt", async () => {
		const { entry, calls } = stub({ vibeMode: true });
		await expect(startGuidedGoal(entry, "rough")).rejects.toThrow("Exit vibe mode first");
		expect(calls.prompts).toHaveLength(0);
	});

	test("precise mode refuses before any prompt", async () => {
		const { entry, calls } = stub({ preciseMode: true });
		await expect(startGuidedGoal(entry, "rough")).rejects.toThrow("Exit precise mode first");
		expect(calls.prompts).toHaveLength(0);
	});

	test("an active goal refuses before any prompt", async () => {
		const { entry, calls } = stub({
			goalState: { enabled: true, mode: "active", goal: goalRecord("active") },
		});
		await expect(startGuidedGoal(entry, "rough")).rejects.toThrow("Goal mode is already active");
		expect(calls.prompts).toHaveLength(0);
	});

	test("a paused goal refuses before any prompt", async () => {
		const { entry, calls } = stub({
			goalState: { enabled: false, mode: "active", goal: goalRecord("paused") },
		});
		await expect(startGuidedGoal(entry, "rough")).rejects.toThrow("Resume the current goal first");
		expect(calls.prompts).toHaveLength(0);
	});
});

describe("guidedGoal wire row", () => {
	function methodsTable() {
		return createWebMethods({
			sessionLocks: { change: (_target, run) => run() },
			settings: {} as never,
			authStorage: {} as never,
			collab: {} as never,
			broker: {} as never,
			materializeSession: async () => ({ alreadyPresent: true as const }),
			sessionsDir: "/tmp/guided-goal-test-sessions",
			cwd: "/tmp/guided-goal-test-cwd",
			hasCallbackPair: () => false,
		}).methods;
	}

	test("passes the command's objective through to the interview kickoff", async () => {
		const { entry, calls } = stub();
		await methodsTable().guidedGoal!(entry, ["make CI green"]);
		expect(calls.prompts).toHaveLength(1);
		expect(calls.prompts[0]?.text).toBe(renderGuidedGoalInterview("make CI green"));
	});
});
