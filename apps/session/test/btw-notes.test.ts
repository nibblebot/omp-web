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

async function openFixture(): Promise<SessionEntry> {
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
		runEphemeralTurn: async (args: { onTextDelta: (delta: string) => void }) => {
			args.onTextDelta("fresh ");
			args.onTextDelta("answer");
			return {
				replyText: "fresh answer",
				assistantMessage: { role: "assistant", content: [{ type: "text", text: "fresh answer" }] },
			};
		},
	} as unknown as AgentSession;
	return { session, handle: "s1" } as unknown as SessionEntry;
}

function methods() {
	return createWebMethods({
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
