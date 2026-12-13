import { describe, expect, test } from "bun:test";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import type { SessionStats } from "@oh-my-pi/pi-coding-agent/session/agent-session-types";
import type { SessionSpend } from "@oh-my-pi/pi-coding-agent/session/session-entries";
import { webSessionStats } from "../session-stats";

const stats = {
	totalMessages: 3,
	tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 },
	premiumRequests: 0,
	cost: 0.5,
	contextUsage: { tokens: 100, contextWindow: 1000, percent: 10 },
} as unknown as SessionStats;

function session(
	baseline: SessionSpend | undefined,
): Pick<AgentSession, "getSessionStats" | "sessionManager"> {
	return {
		getSessionStats: () => stats,
		sessionManager: { getForkBaseline: () => baseline },
	} as unknown as Pick<AgentSession, "getSessionStats" | "sessionManager">;
}

describe("webSessionStats", () => {
	test("an unforked session's stats pass through unchanged", () => {
		expect(webSessionStats(session(undefined))).toBe(stats);
	});

	test("a fork's spend arrives as the additive forkBaseline field", () => {
		const forkBaseline: SessionSpend = {
			own: 1.25,
			subagents: 0.5,
			aiu: { nano: 500_000_000, unknownCalls: 1 },
		};
		const result = webSessionStats(session(forkBaseline));
		expect(result).toEqual({ ...stats, forkBaseline });
		expect(result.cost).toBe(0.5);
		// The SDK stats the caller would otherwise read again are not mutated.
		expect(stats).not.toHaveProperty("forkBaseline");
	});
});
