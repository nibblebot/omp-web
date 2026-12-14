/**
 * Interrupt-and-deliver (SDK 19.6.0): running a queued message or slash command
 * now interrupts the turn with `detachTools: true`, the SDK flag that moves a
 * running bash/eval call into a background job instead of killing it. Plain
 * Stop must not pass the flag: it is a real stop, so a running call is killed.
 */

import { describe, expect, mock, test } from "bun:test";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { USER_INTERRUPT_LABEL } from "@oh-my-pi/pi-coding-agent/session/messages";
import type { QueuedCommand } from "../command-queue";
import type { SessionEntry } from "../session-entry";

// The SDK goal controller needs a real AgentSession. Stop reaches it through the
// autonomy adapter, so it is replaced here. The dynamic import must follow the
// mock registration.
mock.module("@oh-my-pi/pi-coding-agent/modes/rpc/rpc-goal", () => ({
	RpcGoalController: class {
		constructor(_session: unknown) {}
		async reconcile(): Promise<void> {}
		observe(): void {}
		stopForHostAbort(): void {}
		async beginSessionChange(): Promise<void> {}
		async endSessionChange(_options?: { detachedRun?: boolean }): Promise<void> {}
		async settled(): Promise<void> {}
	},
}));
const { createWebMethods } = await import("../methods");

interface AbortOptions {
	reason?: string;
	detachTools?: boolean;
}

/** A streaming session whose abort and queues are observable. */
function fakeSession(
	options: {
		streaming?: boolean;
		queued?: { steering: string[]; followUp: string[] };
	} = {},
) {
	const aborts: AbortOptions[] = [];
	const steering = [...(options.queued?.steering ?? [])];
	const followUp = [...(options.queued?.followUp ?? [])];
	const session = {
		isStreaming: options.streaming ?? true,
		clearQueue: () => ({
			steering: steering.splice(0).map((text) => ({ text })),
			followUp: followUp.splice(0).map((text) => ({ text })),
		}),
		takeQueuedMessage: (text: string, queue: "steering" | "followUp") => {
			const list = queue === "steering" ? steering : followUp;
			const index = list.indexOf(text);
			if (index < 0) return undefined;
			list.splice(index, 1);
			return { text };
		},
		abort: async (abortOptions: AbortOptions) => {
			aborts.push(abortOptions);
		},
		steer: async (text: string) => {
			steering.push(text);
		},
		followUp: async (text: string) => {
			followUp.push(text);
		},
		sessionManager: {
			getSessionId: () => "s1",
			getBranch: () => [],
			appendCustomEntry: () => {},
			flush: async () => {},
		},
		subscribe: () => () => undefined,
		getQueuedMessages: () => ({
			steering: [...steering],
			followUp: [...followUp],
			liveSteered: 0,
		}),
		agent: {
			peekLiveSteeredMessages: () => [],
			peekDeliveringMessages: () => [],
			peekSteeringQueue: () => [],
			peekFollowUpQueue: () => [],
		},
	};
	return { session: session as unknown as AgentSession, aborts };
}

function entryWith(session: AgentSession): SessionEntry {
	return {
		handle: "s1",
		cwd: "/tmp",
		session,
		pausedQueue: [],
		queuedCommands: { commands: [], paused: false, draining: false },
		subagentSnapshots: new Map(),
	} as unknown as SessionEntry;
}

/** The methods table with the collab surfaces these rows touch recorded, not run. */
function methodsWith() {
	const drained: QueuedCommand[][] = [];
	const ran: string[] = [];
	const delivered: Array<{ text: string; images?: unknown }> = [];
	const methods = createWebMethods({
		sessionLocks: { change: (_target, run) => run() },
		settings: {} as never,
		authStorage: {} as never,
		collab: {
			drainCommands: async (entry: SessionEntry) => {
				drained.push([...entry.queuedCommands.commands]);
			},
			runCommandNow: async (_entry: SessionEntry, command: QueuedCommand) => {
				ran.push(command.text);
			},
			fireAndForgetPrompt: async (_entry: SessionEntry, text: string, images?: unknown) => {
				delivered.push({ text, images });
			},
			abortSubagent: async () => {},
		} as never,
		broker: { broadcastState: async () => {} } as never,
		materializeSession: async () => ({ alreadyPresent: true as const }),
		sessionsDir: "/tmp/fleet-test-sessions",
		cwd: "/tmp/fleet-test-cwd",
		hasCallbackPair: () => false,
	}).methods;
	return { methods, drained, ran, delivered };
}

describe("interrupt-and-deliver detaches running tools", () => {
	test("running a queued message now aborts with detachTools, then sends it", async () => {
		const fake = fakeSession({ queued: { steering: ["look here"], followUp: [] } });
		const entry = entryWith(fake.session);
		const { methods, delivered } = methodsWith();

		await methods.runQueuedNow!(entry, [{ kind: "steer", text: "look here" }]);

		// detachTools raises the SDK's detach signal: a running bash/eval call
		// backgrounds instead of being cancelled by the abort that follows.
		expect(fake.aborts).toEqual([{ reason: USER_INTERRUPT_LABEL, detachTools: true }]);
		expect(delivered).toEqual([{ text: "look here", images: undefined }]);
	});

	test("running a queued command now during a turn detaches tools and drains it", async () => {
		const fake = fakeSession();
		const entry = entryWith(fake.session);
		entry.queuedCommands.commands.push({ text: "/skill:probe" });
		const { methods, drained } = methodsWith();

		await methods.runQueuedCommandNow!(entry, [{ index: 0, text: "/skill:probe" }]);

		expect(fake.aborts).toEqual([{ reason: USER_INTERRUPT_LABEL, detachTools: true }]);
		expect(drained).toEqual([[{ text: "/skill:probe" }]]);
	});

	test("running a paused queued command now during a new turn detaches tools", async () => {
		const fake = fakeSession();
		const entry = entryWith(fake.session);
		entry.queuedCommands.paused = true;
		entry.queuedCommands.commands.push({ text: "/skill:one" }, { text: "/skill:two" });
		const { methods, ran } = methodsWith();

		await methods.runQueuedCommandNow!(entry, [{ index: 1, text: "/skill:two" }]);

		expect(fake.aborts).toEqual([{ reason: USER_INTERRUPT_LABEL, detachTools: true }]);
		expect(ran).toEqual(["/skill:two"]);
		expect(entry.queuedCommands.commands).toEqual([{ text: "/skill:one" }]);
	});

	test("an idle session runs a queued command without aborting anything", async () => {
		const fake = fakeSession({ streaming: false });
		const entry = entryWith(fake.session);
		entry.queuedCommands.commands.push({ text: "/skill:probe" });
		const { methods, drained } = methodsWith();

		await methods.runQueuedCommandNow!(entry, [{ index: 0, text: "/skill:probe" }]);

		expect(fake.aborts).toEqual([]);
		expect(drained).toEqual([[{ text: "/skill:probe" }]]);
	});
});

describe("Stop remains a kill", () => {
	test("Stop aborts without detachTools and holds the queue", async () => {
		const fake = fakeSession({ queued: { steering: ["s1"], followUp: ["f1"] } });
		const entry = entryWith(fake.session);
		const { methods } = methodsWith();

		await methods.abort!(entry, []);

		// No detach flag: the SDK cancels a running bash/eval call on Stop.
		expect(fake.aborts).toEqual([{ reason: USER_INTERRUPT_LABEL }]);
		expect(entry.pausedQueue.map(({ kind, message }) => [kind, message.text])).toEqual([
			["steer", "s1"],
			["follow-up", "f1"],
		]);
		expect(entry.queuedCommands.paused).toBe(true);
	});
});
