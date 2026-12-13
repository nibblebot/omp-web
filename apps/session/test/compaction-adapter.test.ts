/**
 * SDK 19.0.0 made handoff a `/compact` mode that runs in the background: it never interrupts the
 * live turn, and while it runs `isCompacting` stays false and `isBackgroundCompacting` is true.
 * The adapter's eligibility, snapshot and run shaping follow that.
 */
import { describe, expect, test } from "bun:test";
import type { Model } from "@oh-my-pi/pi-ai";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { COMPACT_MODES } from "@oh-my-pi/pi-coding-agent/session/compaction/registry";
import {
	cancelPendingColdCompactionRun,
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
		getAvailableModels: () => [],
		isSpotlightCompactionAvailable: () => true,
		getPendingColdCompaction: () => undefined,
		cancelPendingColdCompaction: () => false,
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

describe("spotlight and smolscan availability", () => {
	test("spotlight takes the SDK's Spotlight verdict, not the shared checks alone", () => {
		const off = fakeSession({ isSpotlightCompactionAvailable: () => false });
		const blocked = compactionSnapshot(off.session);
		expect(blocked.eligibility.spotlight.eligible).toBe(false);
		expect(blocked.eligibility.spotlight.reason).toContain("confirmed Stencil access");

		const on = fakeSession();
		const available = compactionSnapshot(on.session);
		expect(available.eligibility.spotlight).toEqual({
			eligible: true,
			interruptsTurn: false,
		});
	});

	test("smolscan needs the @smol role to resolve to an available model", () => {
		const roleSettings = Settings.isolated({});
		const withoutRole = fakeSession({ settings: roleSettings });
		const blocked = compactionSnapshot(withoutRole.session);
		expect(blocked.eligibility.smolscan.eligible).toBe(false);
		expect(blocked.eligibility.smolscan.reason).toContain("smol");

		roleSettings.setModelRole("smol", "test/smol");
		const smol = { provider: "test", id: "smol", name: "smol" } as Model;
		const withRole = fakeSession({
			settings: roleSettings,
			getAvailableModels: () => [smol],
		});
		const available = compactionSnapshot(withRole.session);
		expect(available.eligibility.smolscan).toEqual({
			eligible: true,
			interruptsTurn: false,
		});
	});

	test("executeCompaction refuses an unavailable spotlight or smolscan without running it", async () => {
		const spotlight = fakeSession({ isSpotlightCompactionAvailable: () => false });
		const spotlightOutcome = await executeCompaction(spotlight.session, { mode: "spotlight" });
		expect(spotlightOutcome).toMatchObject({ ok: false, failureKind: "unavailable" });
		expect(spotlightOutcome.error).toContain("Spotlight");
		expect(spotlight.compacts).toEqual([]);

		const roleSettings = Settings.isolated({});
		const smolscan = fakeSession({ settings: roleSettings });
		const smolscanOutcome = await executeCompaction(smolscan.session, { mode: "smolscan" });
		expect(smolscanOutcome).toMatchObject({ ok: false, failureKind: "unavailable" });
		expect(smolscanOutcome.error).toContain("smol");
		expect(smolscan.compacts).toEqual([]);
	});
});

describe("pending cold-resume/model-switch compaction", () => {
	const pending = {
		method: "spotlight",
		methods: ["spotlight", "shake"],
		reason: "model-switch",
		targetTokens: 60_000,
		contextTokens: 148_000,
		thresholdTokens: 120_000,
	} as const;

	test("the snapshot carries the deferred pass queued for the next user turn", () => {
		const { session } = fakeSession({ getPendingColdCompaction: () => pending });
		expect(compactionSnapshot(session).pendingColdCompaction).toEqual(pending);

		const idle = fakeSession();
		expect(compactionSnapshot(idle.session).pendingColdCompaction).toBeNull();
	});

	test("cancelPendingColdCompactionRun answers whether a pass was cleared", () => {
		const queued = fakeSession({ cancelPendingColdCompaction: () => true });
		expect(cancelPendingColdCompactionRun(queued.session)).toEqual({ cancelled: true });

		const nothing = fakeSession({ cancelPendingColdCompaction: () => false });
		expect(cancelPendingColdCompactionRun(nothing.session)).toEqual({ cancelled: false });
	});

	test("a snapshot still answers when the pending preview throws", () => {
		const { session } = fakeSession({
			getPendingColdCompaction: () => {
				throw new Error("no session");
			},
		});
		expect(compactionSnapshot(session).pendingColdCompaction).toBeNull();
	});
});
