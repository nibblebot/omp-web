/**
 * Precise mode, Ultrafast and `/sampling` session methods: the terminal's
 * exclusivity and journaling rules for `/precise`, the Ultrafast tier's
 * supported answer, and sampling values validated with the SDK's own rules
 * before they reach the SDK override.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { createWebMethods } from "../methods";
import type { SessionEntry } from "../session-entry";
import { cleanupTempDirs } from "#lib/testkit/temp-dir.testkit";

afterAll(cleanupTempDirs);

function methods() {
	return createWebMethods({
		sessionLocks: { change: (_target, run) => run() },
		settings: {} as never,
		authStorage: {} as never,
		collab: {} as never,
		broker: {} as never,
		materializeSession: async () => ({ alreadyPresent: true as const }),
		sessionsDir: "/tmp/fleet-test-sessions",
		cwd: "/tmp/fleet-test-cwd",
		hasCallbackPair: () => false,
	}).methods;
}

type PreciseState = { enabled: boolean } | undefined;

function modeEntry(options: {
	precise?: boolean;
	plan?: boolean;
	vibe?: boolean;
	goal?: { enabled: boolean; goal: { status: string } };
}) {
	const journal: string[] = [];
	let precise: PreciseState = options.precise ? { enabled: true } : undefined;
	const plans: unknown[] = [];
	const session = {
		getPreciseModeState: () => precise,
		setPreciseModeState: (next: PreciseState) => {
			precise = next;
		},
		getPlanModeState: () => (options.plan ? { enabled: true } : undefined),
		setPlanModeState: (next: unknown) => {
			plans.push(next);
		},
		getPlanReferencePath: () => "local://PLAN.md",
		getVibeModeState: () => (options.vibe ? { enabled: true } : undefined),
		getGoalModeState: () => options.goal,
		sessionManager: {
			appendModeChange: (mode: string) => {
				journal.push(mode);
				return `entry-${journal.length}`;
			},
		},
	};
	return {
		entry: { session } as unknown as SessionEntry,
		journal,
		plans,
		precise: () => precise,
	};
}

describe("setPreciseModeState", () => {
	test("enabling sets the SDK state and journals the mode as the terminal does", async () => {
		const h = modeEntry({});
		await methods().setPreciseModeState!(h.entry, [{ enabled: true }]);
		expect(h.precise()).toEqual({ enabled: true });
		expect(h.journal).toEqual(["precise"]);
	});

	test("disabling clears the state and journals none", async () => {
		const h = modeEntry({ precise: true });
		await methods().setPreciseModeState!(h.entry, [{ enabled: false }]);
		expect(h.precise()).toBeUndefined();
		expect(h.journal).toEqual(["none"]);
	});

	test("a bare enabled:false on an inactive session journals nothing", async () => {
		const h = modeEntry({});
		await methods().setPreciseModeState!(h.entry, [{ enabled: false }]);
		expect(h.journal).toEqual([]);
	});

	test("refuses to enter over plan, vibe or goal mode with the terminal's messages", async () => {
		const plan = modeEntry({ plan: true });
		await expect(methods().setPreciseModeState!(plan.entry, [{ enabled: true }])).rejects.toThrow(
			"Exit plan mode first",
		);
		const vibe = modeEntry({ vibe: true });
		await expect(methods().setPreciseModeState!(vibe.entry, [{ enabled: true }])).rejects.toThrow(
			"Exit vibe mode first",
		);
		const goal = modeEntry({ goal: { enabled: true, goal: { status: "active" } } });
		await expect(methods().setPreciseModeState!(goal.entry, [{ enabled: true }])).rejects.toThrow(
			"Exit goal mode first",
		);
		const paused = modeEntry({ goal: { enabled: false, goal: { status: "paused" } } });
		await expect(methods().setPreciseModeState!(paused.entry, [{ enabled: true }])).rejects.toThrow(
			"Exit goal mode first",
		);
	});
});

describe("setPlanModeState precise exclusion", () => {
	test("enabling plan while precise mode is on is refused", async () => {
		const h = modeEntry({ precise: true });
		await expect(methods().setPlanModeState!(h.entry, [{ enabled: true }])).rejects.toThrow(
			"Exit precise mode first",
		);
		expect(h.plans).toEqual([]);
	});
});

describe("setUltrafastMode", () => {
	test("answers the SDK's supported result for the requested state", async () => {
		const calls: boolean[] = [];
		const entry = {
			session: {
				setUltrafastMode: (enabled: boolean) => {
					calls.push(enabled);
					return enabled;
				},
			},
		} as unknown as SessionEntry;
		expect(await methods().setUltrafastMode!(entry, [true])).toBe(true);
		expect(calls).toEqual([true]);
		expect(await methods().setUltrafastMode!(entry, [false])).toBe(false);
		expect(calls).toEqual([true, false]);
	});

	test("an unsupported model answers false so the toggle can report it", async () => {
		const entry = { session: { setUltrafastMode: () => false } } as unknown as SessionEntry;
		expect(await methods().setUltrafastMode!(entry, [true])).toBe(false);
	});
});

function samplingEntry() {
	const writes: Array<[string, number | undefined]> = [];
	const entry = {
		session: {
			agent: { temperature: 0.7, topP: 0.9, topK: 40 },
			sessionManager: { getSamplingOverrides: () => ({ temperature: 0.5 }) },
			setSamplingOverride: async (parameter: string, value: number | undefined) => {
				writes.push([parameter, value]);
			},
		},
	} as unknown as SessionEntry;
	return { entry, writes };
}

describe("setSamplingOverride", () => {
	test("writes a valid value and answers the effective values with the overrides", async () => {
		const h = samplingEntry();
		const state = await methods().setSamplingOverride!(h.entry, ["temperature", 0.3]);
		expect(h.writes).toEqual([["temperature", 0.3]]);
		expect(state).toEqual({
			temperature: 0.7,
			topP: 0.9,
			topK: 40,
			overrides: { temperature: 0.5 },
		});
	});

	test("null clears the session override", async () => {
		const h = samplingEntry();
		await methods().setSamplingOverride!(h.entry, ["topP", null]);
		expect(h.writes).toEqual([["topP", undefined]]);
	});

	test("refuses values the SDK's /sampling would refuse, before the SDK call", async () => {
		const h = samplingEntry();
		await expect(methods().setSamplingOverride!(h.entry, ["topP", 1.5])).rejects.toThrow(
			"top_p expects a number from 0 to 1.",
		);
		await expect(methods().setSamplingOverride!(h.entry, ["topK", 2.5])).rejects.toThrow(
			"top_k expects a non-negative integer.",
		);
		await expect(methods().setSamplingOverride!(h.entry, ["temperature", -1])).rejects.toThrow(
			"temperature expects a finite non-negative number.",
		);
		await expect(methods().setSamplingOverride!(h.entry, ["minP", 0.5])).rejects.toThrow(
			"Unknown sampling parameter: minP",
		);
		expect(h.writes).toEqual([]);
	});
});
