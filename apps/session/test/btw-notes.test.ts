/**
 * BTW transcript notes on the session side: `btwList` with `onBranch` lists only the topics
 * asked on the session's current branch, and a side turn broadcasts its saved record
 * (`btw_record`) when it opens and when it settles, with its answer text as `ephemeral_delta`
 * frames that name the record, so every attached tab can follow the note. Real
 * BtwHistoryStore on a temp dir; only the session is faked.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import {
	BtwHistoryStore,
	type BtwHistoryRecord,
} from "@oh-my-pi/pi-coding-agent/session/btw-history";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import type { ServerFrame, SessionScopedFrame } from "#lib/wire/protocol";
import { setOnFrameTap } from "../client-delivery";
import { createWebMethods } from "../methods";
import type { SessionEntry } from "../session-entry";

afterAll(cleanupTempDirs);
afterEach(() => setOnFrameTap(null));

const SESSION_ID = "sess-btw-notes";

function record(id: string, leafId: string | null, createdAt: number): BtwHistoryRecord {
	return {
		id,
		leafId,
		question: `question ${id}`,
		answer: `answer ${id}`,
		status: "complete",
		createdAt,
		updatedAt: createdAt + 1,
	};
}

type Turn = (args: { onTextDelta: (delta: string) => void }) => Promise<unknown>;

async function openFixture(runTurn?: Turn): Promise<SessionEntry> {
	const artifactsDir = tempDir("omp-btw-notes-");
	const seed = await BtwHistoryStore.open(artifactsDir, SESSION_ID);
	await seed.upsert(record("on-branch", "leaf-1", 1000));
	await seed.upsert(record("rootless", null, 2000));
	await seed.upsert(record("other-branch", "abandoned", 3000));
	await seed.flush();
	const session = {
		model: { api: "test-api", provider: "test", id: "test-model" },
		settings: Settings.isolated(),
		sessionManager: {
			getSessionId: () => SESSION_ID,
			getLeafId: () => "leaf-1",
			getArtifactsDir: () => artifactsDir,
			getBranch: () => [{ id: "root" }, { id: "leaf-1" }],
			ensureOnDisk: async () => {},
		},
		runEphemeralTurn:
			runTurn ??
			(async (args) => {
				args.onTextDelta("fresh ");
				args.onTextDelta("answer");
				return {
					replyText: "fresh answer",
					assistantMessage: {
						role: "assistant",
						content: [{ type: "text", text: "fresh answer" }],
					},
				};
			}),
	} as unknown as AgentSession;
	return { session, handle: "s1" } as unknown as SessionEntry;
}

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

describe("btwList onBranch", () => {
	test("lists every topic without the flag", async () => {
		const entry = await openFixture();
		const page = (await methods().btwList!(entry, [{ limit: 50 }])) as { total: number };
		expect(page.total).toBe(3);
	});

	test("lists only topics asked on the current branch, plus those asked before any entry", async () => {
		const entry = await openFixture();
		const page = (await methods().btwList!(entry, [{ limit: 50, onBranch: true }])) as {
			records: Array<{ id: string }>;
			total: number;
		};
		expect(page.records.map((item) => item.id).sort()).toEqual(["on-branch", "rootless"]);
		expect(page.total).toBe(2);
	});
});

describe("btwStart frames", () => {
	test("a side turn broadcasts its record running, the answer text by record id, then the settled record", async () => {
		const entry = await openFixture();
		const frames: Array<ServerFrame | SessionScopedFrame> = [];
		setOnFrameTap((frame) => frames.push(frame));
		const result = (await methods().btwStart!(entry, ["why is it so?"], 7)) as {
			record: { id: string };
		};
		const notes = frames.filter(
			(frame) => frame.type === "btw_record" || frame.type === "ephemeral_delta",
		);
		expect(notes.map((frame) => frame.type)).toEqual([
			"btw_record",
			"ephemeral_delta",
			"ephemeral_delta",
			"btw_record",
		]);
		const [opened, first, second, settled] = notes as [
			Extract<SessionScopedFrame, { type: "btw_record" }>,
			Extract<SessionScopedFrame, { type: "ephemeral_delta" }>,
			Extract<SessionScopedFrame, { type: "ephemeral_delta" }>,
			Extract<SessionScopedFrame, { type: "btw_record" }>,
		];
		expect(opened).toMatchObject({
			streamId: 7,
			record: { id: result.record.id, question: "why is it so?", status: "running", answer: "" },
		});
		expect([first, second]).toEqual([
			{ type: "ephemeral_delta", id: 7, text: "fresh ", recordId: result.record.id },
			{ type: "ephemeral_delta", id: 7, text: "answer", recordId: result.record.id },
		]);
		expect(settled).toMatchObject({
			streamId: 7,
			record: { id: result.record.id, status: "complete", answer: "fresh answer" },
		});
	});

	test("a follow-up broadcasts the same record with its new turn running", async () => {
		const entry = await openFixture();
		const frames: Array<ServerFrame | SessionScopedFrame> = [];
		setOnFrameTap((frame) => frames.push(frame));
		await methods().btwFollowUp!(entry, ["on-branch", "and then?"], 9);
		const records = frames.filter(
			(frame): frame is Extract<SessionScopedFrame, { type: "btw_record" }> =>
				frame.type === "btw_record",
		);
		expect(records).toHaveLength(2);
		expect(records[0]!.record).toMatchObject({
			id: "on-branch",
			followUps: [{ question: "and then?", status: "running" }],
		});
		expect(records[1]!.record.followUps![0]).toMatchObject({ status: "complete" });
	});
});

describe("a reader that joins mid-answer", () => {
	type Page = {
		records: Array<{
			id: string;
			answer: string;
			status: string;
			followUps?: Array<{ answer: string }>;
		}>;
	};

	test("btwList, btwSearch and btwPage carry the answer streamed so far, then the settled one", async () => {
		const streamed = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const entry = await openFixture(async (args) => {
			args.onTextDelta("The answer ");
			args.onTextDelta("so far");
			streamed.resolve();
			await release.promise;
			return {
				replyText: "The answer so far, done",
				assistantMessage: { role: "assistant", content: [{ type: "text", text: "x" }] },
			};
		});
		const table = methods();
		const asked = table.btwStart!(entry, ["a long question"], 1) as Promise<{
			record: { id: string };
		}>;
		await streamed.promise;

		const listed = (await table.btwList!(entry, [{ limit: 50 }])) as Page;
		const running = listed.records.find((item) => item.status === "running")!;
		expect(running.answer).toBe("The answer so far");

		const searched = (await table.btwSearch!(entry, ["long question", { limit: 50 }])) as Page;
		expect(searched.records[0]!.answer).toBe("The answer so far");

		const thread = (await table.btwPage!(entry, [running.id, null, 20])) as {
			turns: Array<{ answer: string }>;
		};
		expect(thread.turns[0]!.answer).toBe("The answer so far");

		release.resolve();
		const settled = (await asked).record;
		expect(settled).toMatchObject({ status: "complete", answer: "The answer so far, done" });
		const after = (await table.btwList!(entry, [{ limit: 50 }])) as Page;
		expect(after.records.find((item) => item.id === running.id)!.answer).toBe(
			"The answer so far, done",
		);
	});

	test("a follow-up's streamed text lands on its own turn, never the first", async () => {
		const streamed = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const entry = await openFixture(async (args) => {
			args.onTextDelta("second ");
			streamed.resolve();
			await release.promise;
			return {
				replyText: "second turn",
				assistantMessage: { role: "assistant", content: [{ type: "text", text: "x" }] },
			};
		});
		const table = methods();
		const asked = table.btwFollowUp!(entry, ["on-branch", "and then?"], 2);
		await streamed.promise;
		const listed = (await table.btwList!(entry, [{ limit: 50 }])) as Page;
		const record = listed.records.find((item) => item.id === "on-branch")!;
		expect(record.answer).toBe("answer on-branch");
		expect(record.followUps![0]!.answer).toBe("second ");
		release.resolve();
		await asked;
	});
});
