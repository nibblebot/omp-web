/**
 * SDK 19.0.0 made handoff a `/compact` mode that runs in the background: it never interrupts the
 * live turn, and while it runs `isCompacting` stays false and `isBackgroundCompacting` is true.
 * The adapter's eligibility, snapshot and run shaping follow that.
 */
import { describe, expect, test } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { COMPACT_MODES } from "@oh-my-pi/pi-coding-agent/session/compaction/registry";
import {
	compactionSnapshot,
	eligibilityFor,
	executeCompaction,
	type CompactionEligibilityContext,
} from "../compaction-adapter";

const settings = Settings.isolated({});

function fakeSession(overrides: Record<string, unknown> = {}) {
	const compacts: unknown[][] = [];
	const session = {
		settings,
		model: { api: "openai-completions", provider: "openai", input: ["text"], compat: {} },
		sessionId: "s1",
		messages: [],
		isStreaming: false,
		hasPostPromptWork: false,
		isCompacting: false,
		isBackgroundCompacting: false,
		autoCompactionEnabled: true,
		getContextBreakdown: () => undefined,
		getContextUsage: () => undefined,
		sessionManager: { getLeafId: () => "leaf" },
		compact: async (...args: unknown[]) => {
			compacts.push(args);
			return { summary: "## Goal\nship it", firstKeptEntryId: "e1", tokensBefore: 10 };
		},
		...overrides,
	};
	return { session: session as unknown as AgentSession, compacts };
}

const streamingCtx: CompactionEligibilityContext = {
	hasModel: true,
	streaming: true,
	hasPostPromptWork: false,
	compacting: false,
};

describe("handoff compaction mode", () => {
	test("is eligible during a turn without interrupting it; foreground modes interrupt", () => {
		expect(eligibilityFor("handoff", streamingCtx)).toEqual({
			eligible: true,
			interruptsTurn: false,
		});
		expect(eligibilityFor("soft", streamingCtx)).toEqual({ eligible: true, interruptsTurn: true });
	});

	test("a running background handoff is maintenance in progress for every mode and the snapshot", () => {
		const { session } = fakeSession({ isBackgroundCompacting: true });
		const snapshot = compactionSnapshot(session);
		expect(Object.keys(snapshot.eligibility).sort()).toEqual(
			COMPACT_MODES.map(({ name }) => name).sort(),
		);
		for (const gate of Object.values(snapshot.eligibility)) {
			expect(gate).toEqual({
				eligible: false,
				reason: "Context maintenance is already in progress.",
			});
		}
		expect(snapshot.active).toBe(true);
		expect(snapshot.eligibility.handoff).toEqual({
			eligible: false,
			reason: "Context maintenance is already in progress.",
		});
		expect(snapshot.handoff).toMatchObject({
			handoffActive: true,
			eligible: false,
			reason: "Context maintenance is already in progress.",
		});
	});

	test("an idle session offers handoff in the snapshot", () => {
		const { session } = fakeSession();
		const snapshot = compactionSnapshot(session);
		expect(snapshot.active).toBe(false);
		expect(snapshot.eligibility.handoff).toEqual({ eligible: true, interruptsTurn: false });
		expect(snapshot.handoff).toMatchObject({ handoffActive: false, eligible: true });
		expect(snapshot.handoff.reason).toBeUndefined();
	});

	test("executeCompaction runs compact(focus, { mode: handoff }) and reports the turn as not interrupted", async () => {
		const { session, compacts } = fakeSession({ isStreaming: true });
		const outcome = await executeCompaction(session, { mode: "handoff", instructions: " focus " });
		expect(compacts).toEqual([["focus", { mode: "handoff" }]]);
		expect(outcome.ok).toBe(true);
		expect(outcome.data).toMatchObject({ mode: "handoff", interruptedTurn: false });
	});
});
