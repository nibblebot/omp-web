/**
 * Resume list families and continued copies (resume-adapter): automatic forks
 * (a conversation's rewind/edit/retry copies, whose header names the parent)
 * fold into the newest copy's row; the picker can open a family by naming its
 * root file; pinned and searched sessions stay on their own rows; each row
 * carries the last reply's `provider/model`; and a conversation that went on in
 * a newer file is opened from that copy instead of reviving the old transcript.
 *
 * Fixtures are real session journals in a scratch directory (generated
 * file names included, as the SDK's continuation lookup reads the name's time)
 * and the agent dir points at a scratch dir, so the real history.db is never
 * touched.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, setAgentDir } from "@oh-my-pi/pi-utils";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import type { SessionEntry } from "../session-entry";
import {
	createResumeHandlers,
	followSessionContinuation,
	listResumeCandidates,
	type ResumeCandidate,
	type ResumeListResult,
	resolveResumeTarget,
} from "../resume-adapter";

const previousEnv = process.env.PI_CODING_AGENT_DIR;
const previousDir = getAgentDir();
let agentDir = "";
beforeAll(() => {
	agentDir = tempDir("omp-resume-families-agent-");
	setAgentDir(agentDir);
});
afterAll(() => {
	setAgentDir(previousDir);
	if (previousEnv === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previousEnv;
	cleanupTempDirs();
});

const BASE = Date.parse("2026-02-01T10:00:00.000Z");
const MINUTE = 60_000;

interface JournalHeader {
	parentSession?: string;
	forkTrigger?: string;
	branchOf?: string;
	continuationOf?: string;
	title?: string;
}

interface Entry {
	id: string;
	role: "user" | "assistant" | "toolResult";
	text?: string;
	provider?: string;
	model?: string;
	/** Entry time in minutes after {@link BASE}. */
	atMin?: number;
}

/** A generated `<file-safe time>_<id>.jsonl` name, as the SDK writes and the continuation lookup parses. */
function sessionFile(dir: string, id: string, atMs: number): string {
	return join(dir, `${new Date(atMs).toISOString().replace(/[:.]/g, "-")}_${id}.jsonl`);
}

function messageLine(id: string, entry: Entry, atMs: number): string {
	const message =
		entry.role === "user"
			? { role: "user", content: [{ type: "text", text: entry.text ?? "" }] }
			: entry.role === "toolResult"
				? {
						role: "toolResult",
						toolCallId: "call_1",
						content: [{ type: "text", text: entry.text ?? "" }],
					}
				: {
						role: "assistant",
						provider: entry.provider ?? "anthropic",
						model: entry.model ?? "claude-sonnet-4-5",
						stopReason: "stop",
						content: [{ type: "text", text: entry.text ?? "ok" }],
					};
	return JSON.stringify({
		type: "message",
		id: entry.id ?? id,
		parentId: null,
		timestamp: new Date(atMs).toISOString(),
		message,
	});
}

/** Write one session journal with the header fields the listing reads and its message entries. */
function journal(
	dir: string,
	options: { id: string; atMin: number; header?: JournalHeader; entries: Entry[] },
): string {
	mkdirSync(dir, { recursive: true });
	const atMs = BASE + options.atMin * MINUTE;
	const lines = [
		JSON.stringify({
			type: "session",
			version: 3,
			id: options.id,
			cwd: dir,
			timestamp: new Date(atMs).toISOString(),
			...options.header,
		}),
	];
	for (const entry of options.entries) {
		lines.push(messageLine(entry.id, entry, BASE + (entry.atMin ?? options.atMin) * MINUTE));
	}
	const file = sessionFile(dir, options.id, atMs);
	writeFileSync(file, `${lines.join("\n")}\n`);
	utimesSync(file, new Date(atMs), new Date(atMs));
	return file;
}

function list(dir: string, options: Record<string, unknown> = {}): Promise<ResumeListResult> {
	return listResumeCandidates({
		cwd: dir,
		sessionDir: dir,
		sessionsRoot: dir,
		agentDir,
		pinnedIds: new Set(),
		...options,
	});
}

const byId = (candidates: Array<ResumeCandidate | { id: string }>) =>
	Object.fromEntries(candidates.map((candidate) => [candidate.id, candidate])) as Record<
		string,
		ResumeCandidate
	>;

/** A base session and its rewind copy: same conversation, the copy holds a newer turn. */
function forkFamily(dir: string): { root: string; copy: string; rootId: string; copyId: string } {
	const rootId = crypto.randomUUID();
	const copyId = crypto.randomUUID();
	const rootModel = { provider: "anthropic", model: "claude-sonnet-4-5" };
	const root = journal(dir, {
		id: rootId,
		atMin: 0,
		header: { title: "Plan the session picker" },
		entries: [
			{ id: `${rootId}-u0`, role: "user", text: "Plan the session picker", atMin: 0 },
			{ id: `${rootId}-a0`, role: "assistant", text: "Plan drafted", ...rootModel, atMin: 1 },
		],
	});
	const copy = journal(dir, {
		id: copyId,
		atMin: 10,
		header: {
			title: "Plan the session picker",
			parentSession: root,
			forkTrigger: "rewind",
			branchOf: rootId,
		},
		entries: [
			{ id: `${copyId}-u0`, role: "user", text: "Plan the session picker", atMin: 10 },
			{
				id: `${copyId}-a0`,
				role: "assistant",
				text: "Plan revised",
				provider: "openai",
				model: "gpt-5.2",
				atMin: 11,
			},
		],
	});
	return { root, copy, rootId, copyId };
}

describe("automatic-fork families in the resume list", () => {
	test("a rewind copy folds into one row on the newest copy, carrying the last model", async () => {
		const dir = tempDir("omp-resume-families-fold-");
		const family = forkFamily(dir);
		const result = await list(dir);
		expect(result.candidates).toHaveLength(1);
		const [row] = result.candidates as ResumeCandidate[];
		expect(row?.id).toBe(family.copyId);
		expect(row?.model).toBe("openai/gpt-5.2");
		expect(row?.forkTrigger).toBe("rewind");
		expect(row?.parentSessionFile).toBe(family.root);
		expect(row?.familyRoot).toBe(family.root);
		expect(row?.foldedCount).toBe(1);
		expect(row?.familyOpen).toBeUndefined();
		expect(result.total).toBe(1);
	});

	test("opening the family by its root lists the copies, root first", async () => {
		const dir = tempDir("omp-resume-families-open-");
		const family = forkFamily(dir);
		const result = await list(dir, { openFamilies: [family.root] });
		expect(result.candidates.map((c) => c.id)).toEqual([family.rootId, family.copyId]);
		const rows = byId(result.candidates);
		expect(rows[family.rootId]?.familyOpen).toBe(true);
		expect(rows[family.rootId]?.familyRoot).toBe(family.root);
		expect(rows[family.copyId]?.familyOpen).toBe(true);
		expect(rows[family.copyId]?.foldedCount).toBeUndefined();
		expect(result.total).toBe(2);
	});

	test("naming a non-root file does not open anything", async () => {
		const dir = tempDir("omp-resume-families-nonroot-");
		const family = forkFamily(dir);
		const result = await list(dir, { openFamilies: [family.copy] });
		expect(result.candidates).toHaveLength(1);
		expect(byId(result.candidates)[family.copyId]?.foldedCount).toBe(1);
	});

	test("a search lists every copy on its own, without family fields", async () => {
		const dir = tempDir("omp-resume-families-search-");
		const family = forkFamily(dir);
		const result = await list(dir, { query: "plan the session picker" });
		expect(result.candidates.map((c) => c.id).sort()).toEqual(
			[family.rootId, family.copyId].sort(),
		);
		for (const candidate of Object.values(byId(result.candidates))) {
			expect(candidate.foldedCount).toBeUndefined();
			expect(candidate.familyRoot).toBeUndefined();
		}
		expect(result.total).toBe(2);
	});

	test("a pinned copy keeps its own row and the family does not hide it", async () => {
		const dir = tempDir("omp-resume-families-pin-");
		const family = forkFamily(dir);
		const result = await list(dir, { pinnedIds: new Set([family.copyId]) });
		expect(result.candidates.map((c) => c.id).sort()).toEqual(
			[family.rootId, family.copyId].sort(),
		);
		const rows = byId(result.candidates);
		expect(rows[family.copyId]?.pinned).toBe(true);
		expect(rows[family.copyId]?.foldedCount).toBeUndefined();
		expect(rows[family.rootId]?.foldedCount).toBeUndefined();
	});

	test("the attached session's row stands for its family instead of folding away", async () => {
		const dir = tempDir("omp-resume-families-current-");
		const family = forkFamily(dir);
		const handlers = createResumeHandlers({
			cwd: dir,
			sessionDir: dir,
			sessionsRoot: dir,
			agentDir,
		});
		const entry = {
			session: { sessionManager: { getSessionFile: () => family.root } },
		} as unknown as SessionEntry;
		const result = (await handlers.resumeList?.([{}], entry)) as ResumeListResult;
		const rows = byId(result.candidates);
		expect(rows[family.rootId]?.foldedCount).toBe(1);
		expect(rows[family.copyId]).toBeUndefined();
	});
});

describe("continued sessions", () => {
	/** An old file whose conversation moved on into a generated sibling with a newer turn. */
	function continued(dir: string): {
		oldFile: string;
		oldId: string;
		newFile: string;
		newId: string;
	} {
		const oldId = crypto.randomUUID();
		const newId = crypto.randomUUID();
		const oldFile = journal(dir, {
			id: oldId,
			atMin: 0,
			header: { title: "Long refactor" },
			entries: [
				{ id: "entry-u0", role: "user", text: "Start the refactor", atMin: 0 },
				{ id: "entry-a0", role: "assistant", text: "Started", atMin: 1 },
			],
		});
		// The copy holds the old file's newest entry and continues after it; the
		// generated name's time is later, as a session moved off its file writes.
		const newFile = journal(dir, {
			id: newId,
			atMin: 60,
			header: { title: "Long refactor", continuationOf: oldId },
			entries: [
				{ id: "entry-u0", role: "user", text: "Start the refactor", atMin: 0 },
				{ id: "entry-a0", role: "assistant", text: "Started", atMin: 1 },
				{ id: "entry-u1", role: "user", text: "Keep going", atMin: 60 },
				{
					id: "entry-a1",
					role: "assistant",
					text: "Done",
					provider: "openai",
					model: "gpt-5.2",
					atMin: 61,
				},
			],
		});
		return { oldFile, oldId, newFile, newId };
	}

	test("the resolver opens the newer copy and reports the file that was asked for", async () => {
		const dir = tempDir("omp-resume-families-continued-");
		const copy = continued(dir);
		const outcome = await resolveResumeTarget(copy.oldId, {
			cwd: dir,
			sessionDir: dir,
			agentDir,
		});
		expect(outcome.kind).toBe("unique");
		if (outcome.kind !== "unique") return;
		expect(outcome.session.id).toBe(copy.newId);
		expect(outcome.session.sessionFile).toBe(copy.newFile);
		expect(outcome.session.continuedFrom).toEqual({
			id: copy.oldId,
			sessionFile: copy.oldFile,
			copies: 2,
		});
	});

	test("a path-shaped resume follows the move too", async () => {
		const dir = tempDir("omp-resume-families-continued-path-");
		const copy = continued(dir);
		const outcome = await resolveResumeTarget(copy.oldFile, {
			cwd: dir,
			sessionDir: dir,
			agentDir,
		});
		expect(outcome.kind).toBe("unique");
		if (outcome.kind !== "unique") return;
		expect(outcome.session.sessionFile).toBe(copy.newFile);
	});

	test("the newer copy resolves to itself, without a continued-from note", async () => {
		const dir = tempDir("omp-resume-families-newest-");
		const copy = continued(dir);
		const outcome = await resolveResumeTarget(copy.newId, {
			cwd: dir,
			sessionDir: dir,
			agentDir,
		});
		expect(outcome.kind).toBe("unique");
		if (outcome.kind !== "unique") return;
		expect(outcome.session.sessionFile).toBe(copy.newFile);
		expect(outcome.session.continuedFrom).toBeUndefined();
	});

	test("the list marks the old copy with the newer file's path", async () => {
		const dir = tempDir("omp-resume-families-continued-list-");
		const copy = continued(dir);
		const result = await list(dir);
		const rows = byId(result.candidates);
		expect(rows[copy.oldId]?.continuedInFile).toBe(copy.newFile);
		expect(rows[copy.oldId]?.continuationOf).toBeUndefined();
		expect(rows[copy.newId]?.continuationOf).toBe(copy.oldId);
		expect(rows[copy.newId]?.continuedInFile).toBeUndefined();
		expect(rows[copy.newId]?.model).toBe("openai/gpt-5.2");
	});

	test("a deliberate fork is not followed", async () => {
		const dir = tempDir("omp-resume-families-fork-");
		const rootId = crypto.randomUUID();
		const root = journal(dir, {
			id: rootId,
			atMin: 0,
			entries: [{ id: "f-u0", role: "user", text: "Fork me", atMin: 0 }],
		});
		journal(dir, {
			id: crypto.randomUUID(),
			atMin: 10,
			header: { parentSession: root, forkTrigger: "fork" },
			entries: [{ id: "f-u0", role: "user", text: "Fork me", atMin: 0 }],
		});
		expect(await followSessionContinuation(root)).toBeUndefined();
		const outcome = await resolveResumeTarget(rootId, { cwd: dir, sessionDir: dir, agentDir });
		expect(outcome.kind).toBe("unique");
		if (outcome.kind !== "unique") return;
		expect(outcome.session.sessionFile).toBe(root);
		expect(outcome.session.continuedFrom).toBeUndefined();
	});
});
