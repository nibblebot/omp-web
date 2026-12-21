/**
 * Autonomy loop wiring at the host-abort and transcript-change boundaries
 * (apps/session/autonomy-adapter.ts). The SDK goal controller is minified and
 * needs a real AgentSession, so it is replaced by a recorder; the assertions are
 * on the order of hook calls made by the real web rows and on the loop state the
 * adapter adopts after a change.
 */

import { beforeEach, describe, expect, mock, test } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import type { SessionEntry } from "../session-entry";
import { installPlanReviewHandler } from "../review-plan";

const log: string[] = [];

class RecordingGoalController {
	constructor(_session: unknown) {}
	async reconcile(): Promise<void> {}
	observe(): void {}
	stopForHostAbort(): void {
		log.push("stopForHostAbort");
	}
	async beginSessionChange(): Promise<void> {
		log.push("beginSessionChange");
	}
	async endSessionChange(options?: { detachedRun?: boolean }): Promise<void> {
		log.push(`endSessionChange:${options?.detachedRun === true}`);
	}
	async settled(): Promise<void> {
		log.push("settled");
	}
}

mock.module("@oh-my-pi/pi-coding-agent/modes/rpc/rpc-goal", () => ({
	RpcGoalController: RecordingGoalController,
}));

// Dynamic imports: the goal mock must be registered before the adapter binds to it.
const { createWebMethods } = await import("../methods");
const { getAutonomyAdapter } = await import("../autonomy-adapter");

/** The transcript records a stub session's branch holds (the fields the graph rows read). */
interface StubRecord {
	id?: string;
	parentId?: string | null;
	type?: string;
	timestamp?: string;
	customType?: string;
	data?: unknown;
	message?: { role?: string; content?: unknown; timestamp?: number };
}

/** Outcome of the stub's next switchSession: switched, refused by a hook, or thrown mid-run. */
type SwitchOutcome = "switch" | "cancel" | "throw";

/** A session stub whose transcript id and branch follow the switches the rows perform. */
function stubEntry(sessionId: string): {
	entry: SessionEntry;
	state: { id: string; switchOutcome: SwitchOutcome; streaming: boolean };
	pushRecord: (record: StubRecord) => void;
} {
	const state = { id: sessionId, switchOutcome: "switch" as SwitchOutcome, streaming: false };
	// Each transcript owns its own branch: a record written to one must not appear in another.
	const branches = new Map<string, StubRecord[]>();
	const branch = (): StubRecord[] => {
		let records = branches.get(state.id);
		if (!records) {
			records = [];
			branches.set(state.id, records);
		}
		return records;
	};
	const session = {
		settings: Settings.isolated(),
		get sessionId() {
			return state.id;
		},
		get sessionFile() {
			return `/tmp/${state.id}.jsonl`;
		},
		sessionManager: {
			getSessionId: () => state.id,
			getBranch: () => branch(),
			getEntries: () => branch(),
			getEntry: (id: string) => branch().find((record) => record.id === id),
			getLeafId: () => branch().at(-1)?.id ?? null,
			getLabel: () => undefined,
			getHeader: () => undefined,
			appendCustomEntry: (customType: string, data: unknown) => {
				branch().push({ type: "custom", customType, data });
			},
			flush: async () => {},
		},
		buildTranscriptSessionContext: () => ({ messages: [] }),
		subscribe: () => () => {},
		subscribeRunState: () => () => {},
		get isStreaming() {
			return state.streaming;
		},
		isBusyForSnapshot: false,
		isCompacting: false,
		isBashRunning: false,
		isEvalRunning: false,
		hasPostPromptWork: false,
		hasAdmittedSubmission: false,
		queuedMessageCount: 0,
		isSessionTransitioning: false,
		isDisposed: false,
		getPlanModeState: () => undefined,
		getVibeModeState: () => undefined,
		getGoalModeState: () => undefined,
		setPlanModeState: () => {},
		clearQueue: () => ({ steering: [], followUp: [] }),
		agent: {
			peekLiveSteeredMessages: () => [],
			peekDeliveringMessages: () => [],
			peekSteeringQueue: () => [],
			peekFollowUpQueue: () => [],
		},
		getEnabledToolNames: () => [],
		getMountedToolCommandNames: () => [],
		getAllToolNames: () => [],
		setPlanProposalHandler: () => {},
		abort: async () => {
			log.push("abort");
		},
		abortForRewind: async () => {
			log.push("abortForRewind");
			state.streaming = false;
		},
		navigateTree: async (targetId: string, options: Record<string, unknown>) => {
			log.push(`navigateTree:${targetId}:requireIdle=${options.requireIdle === true}`);
			return { cancelled: false, editorText: "question" };
		},
		fork: async (entryId?: string) => {
			log.push(`fork:${entryId ?? "whole"}`);
			state.id = entryId ? "s-forked-entry" : "s-forked-whole";
			return true;
		},
		waitForIdle: async () => {},
		newSession: async () => {
			log.push("newSession");
			return true;
		},
		switchSession: async (target: string) => {
			log.push(`switchSession:${target}`);
			if (state.switchOutcome === "throw") throw new Error("switch failed");
			if (state.switchOutcome === "cancel") return false;
			state.id = target;
			return true;
		},
		promptCustomMessage: async () => true,
	};
	const entry = {
		handle: "s1",
		cwd: "/tmp/fleet-test-cwd",
		session,
		pausedQueue: [],
		queuedCommands: { commands: [], paused: false },
		pendingUiRequests: new Map(),
		subagentSnapshots: new Map(),
		transcriptSessionFilesBySubagentId: new Map(),
		staleSubagentIds: new Set(),
		collab: { adapter: null, starting: false, refusal: null },
		onSubagentsChange: null,
	} as unknown as SessionEntry;
	installPlanReviewHandler(entry);
	return { entry, state, pushRecord: (record) => branch().push(record) };
}

function methodsTable() {
	return createWebMethods({
		sessionLocks: { change: (_target, run) => run() },
		settings: {} as never,
		authStorage: {} as never,
		collab: { stopRoom: async () => {}, abortSubagent: async () => {} } as never,
		broker: { broadcastAvailableCommands: async () => {} } as never,
		materializeSession: async () => ({ alreadyPresent: true as const }),
		sessionsDir: "/tmp/fleet-test-sessions",
		cwd: "/tmp/fleet-test-cwd",
		hasCallbackPair: () => false,
	}).methods;
}

beforeEach(() => {
	log.length = 0;
});

describe("autonomy hooks at the web rows", () => {
	test("a host abort stops goal continuation before the abort starts", async () => {
		const { entry } = stubEntry("s-old");
		await methodsTable().abort!(entry, []);
		expect(log).toEqual(["stopForHostAbort", "abort"]);
	});

	test("switching sessions brackets the transcript change and answers once the goal settles", async () => {
		const { entry } = stubEntry("s-old");
		await methodsTable().switchSession!(entry, ["/tmp/s-new.jsonl"]);
		expect(log).toEqual([
			"beginSessionChange",
			"switchSession:/tmp/s-new.jsonl",
			"endSessionChange:true",
			"settled",
		]);
	});

	test("a switch a hook cancels detaches no run", async () => {
		const { entry, state } = stubEntry("s-old");
		state.switchOutcome = "cancel";
		await methodsTable().switchSession!(entry, ["/tmp/s-new.jsonl"]);
		expect(log).toEqual([
			"beginSessionChange",
			"switchSession:/tmp/s-new.jsonl",
			"endSessionChange:false",
			"settled",
		]);
	});

	test("a switch that throws detaches the run only when no turn streams any more", async () => {
		const { entry, state } = stubEntry("s-old");
		state.switchOutcome = "throw";
		state.streaming = true;
		await expect(methodsTable().switchSession!(entry, ["/tmp/s-new.jsonl"])).rejects.toThrow(
			"switch failed",
		);
		expect(log.slice(-2)).toEqual(["endSessionChange:false", "settled"]);

		log.length = 0;
		state.streaming = false;
		await expect(methodsTable().switchSession!(entry, ["/tmp/s-new.jsonl"])).rejects.toThrow(
			"switch failed",
		);
		expect(log.slice(-2)).toEqual(["endSessionChange:true", "settled"]);
	});

	test("a new session stops the run, then brackets the transcript change", async () => {
		const { entry } = stubEntry("s-old");
		await methodsTable().newSession!(entry, []);
		expect(log).toEqual([
			"abort",
			"beginSessionChange",
			"newSession",
			"endSessionChange:true",
			"settled",
		]);
	});

	test("a rewind stops the run and brackets its tree move with the goal hooks", async () => {
		const { entry, pushRecord } = stubEntry("s-old");
		pushRecord({
			type: "message",
			id: "u1",
			parentId: null,
			timestamp: "2026-01-01T00:00:00.000Z",
			message: { role: "user", content: "question", timestamp: 1000 },
		});
		pushRecord({
			type: "message",
			id: "a1",
			parentId: "u1",
			timestamp: "2026-01-01T00:00:01.000Z",
			message: { role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: 1001 },
		});
		await methodsTable().rewindTurn!(entry, [{ role: "user", at: 1000 }]);
		// The abort and navigation sit inside the bracket; a same-session change detaches no run.
		expect(log).toEqual([
			"beginSessionChange",
			"abortForRewind",
			"navigateTree:u1:requireIdle=true",
			"endSessionChange:false",
			"settled",
		]);
	});

	test("a session-tree rewind is bracketed too", async () => {
		const { entry, pushRecord } = stubEntry("s-old");
		pushRecord({
			type: "message",
			id: "u1",
			parentId: null,
			timestamp: "2026-01-01T00:00:00.000Z",
			message: { role: "user", content: "question", timestamp: 1000 },
		});
		pushRecord({
			type: "message",
			id: "a1",
			parentId: "u1",
			timestamp: "2026-01-01T00:00:01.000Z",
			message: { role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: 1001 },
		});
		const methods = methodsTable();
		const page = (await methods.getSessionGraph!(entry, [{ limit: 1 }])) as { revision: string };
		log.length = 0;
		await methods.navigateTree!(entry, ["a1", { revision: page.revision }]);
		expect(log).toEqual([
			"beginSessionChange",
			"navigateTree:a1:requireIdle=true",
			"endSessionChange:false",
			"settled",
		]);
	});

	test("an entry fork brackets the new session and names the file the user left", async () => {
		const { entry } = stubEntry("s-old");
		const answer = await methodsTable().fork!(entry, ["u1"]);
		expect(log).toEqual(["beginSessionChange", "fork:u1", "endSessionChange:true", "settled"]);
		expect(answer).toEqual({
			cancelled: false,
			sessionFile: "/tmp/s-forked-entry.jsonl",
			previousSessionFile: "/tmp/s-old.jsonl",
		});
	});

	test("a whole-session fork keeps the live run and answers where the old file went", async () => {
		const { entry } = stubEntry("s-old");
		const answer = await methodsTable().fork!(entry, []);
		expect(log).toEqual(["beginSessionChange", "fork:whole", "endSessionChange:false", "settled"]);
		expect(answer).toMatchObject({
			cancelled: false,
			previousSessionFile: "/tmp/s-old.jsonl",
		});
	});
});

describe("autonomy loop state across a transcript change", () => {
	test("a running loop pauses at the change and the new transcript never inherits it", async () => {
		const { entry, state } = stubEntry("s-old");
		const adapter = getAutonomyAdapter(entry);
		adapter.start({ argsText: "3 keep going", consent: true });
		expect(adapter.snapshot().status).toBe("running");

		await adapter.beginSessionChange();
		expect(adapter.snapshot().status).toBe("paused");

		state.id = "s-new";
		await adapter.endSessionChange({ detachedRun: true });
		expect(adapter.snapshot().status).toBe("inactive");

		// Switching back restores the paused loop recorded in the original transcript.
		state.id = "s-old";
		await adapter.endSessionChange({ detachedRun: true });
		expect(adapter.snapshot().status).toBe("paused");
		adapter.dispose();
	});
});
