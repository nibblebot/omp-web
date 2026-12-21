/**
 * A transcript turn's Edit & resend / Retry (`rewindTurn`) and the rewind picker's lookup
 * (`findTurnEntry`): the browser names a turn by role and message timestamp, as the SDK's
 * `runTurnAction` does, and the session resolves it on the current branch. The session is a
 * fake with the SDK's navigate contract.
 */
import { describe, expect, test } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import type { SessionEntry as SdkEntry } from "@oh-my-pi/pi-coding-agent/session/session-entries";
import { createGraphModelHandlers } from "../graph-model-adapter";
import { createWebMethods } from "../methods";
import type { SessionEntry } from "../session-entry";

function message(id: string, parentId: string | null, role: string, at: number, text: string) {
	return {
		type: "message",
		id,
		parentId,
		timestamp: new Date(at).toISOString(),
		message:
			role === "assistant"
				? { role, content: [{ type: "text", text }], timestamp: at }
				: { role, content: text, timestamp: at },
	};
}

const clip = { type: "audio" as const, data: "UklGRg==", mimeType: "audio/wav" };

function setup(opts: { busy?: boolean; audioPrompt?: boolean } = {}) {
	const second = message("u2", "a1", "user", 2000, "second question");
	// A prompt sent with a clip: the SDK's draft restores its text and images, never the clip.
	if (opts.audioPrompt)
		second.message.content = [{ type: "text", text: "second question" }, clip] as never;
	const entries = [
		message("u1", null, "user", 1000, "first question"),
		message("a1", "u1", "assistant", 1001, "first answer"),
		second,
		message("a2", "u2", "assistant", 2001, "second answer"),
	] as unknown as SdkEntry[];
	const drafts: Record<string, string> = { u1: "first question", u2: "second question" };
	let leafId: string | null = "a2";
	let busy = opts.busy === true;
	const log: string[] = [];
	const navigations: Array<{ targetId: string; options: Record<string, unknown> }> = [];
	const rebuilds: string[] = [];
	const byId = (id: string) => entries.find((e) => e.id === id);
	const session = {
		settings: Settings.isolated(),
		sessionId: "sess-turns",
		get isBusyForSnapshot() {
			return busy;
		},
		sessionManager: {
			getEntries: () => entries,
			getEntry: byId,
			getLeafId: () => leafId,
			getBranch: () => {
				const branch: SdkEntry[] = [];
				for (let cur = leafId ? byId(leafId) : undefined; cur;) {
					branch.unshift(cur);
					cur = cur.parentId ? byId(cur.parentId) : undefined;
				}
				return branch;
			},
			getLabel: () => undefined,
			getHeader: () => undefined,
		},
		abortForRewind: async () => {
			log.push("abort");
			busy = false;
		},
		navigateTree: async (targetId: string, options: Record<string, unknown>) => {
			log.push(`navigate:${targetId}`);
			navigations.push({ targetId, options });
			if (options.requireIdle === true && busy)
				throw new Error("Cannot navigate the session tree while it is busy");
			const target = byId(targetId)!;
			const userRequest = target.type === "message" && target.message.role === "user";
			// A user request lands on its parent (rewinds past itself); any other target is kept,
			// and picking the current leaf is a no-op.
			leafId = userRequest ? target.parentId : targetId;
			return { cancelled: false, editorText: drafts[targetId] };
		},
	};
	const entry = {
		handle: "s1",
		session,
		pausedQueue: [{ kind: "follow-up", message: { text: "queued", images: [] } }],
		queuedCommands: { commands: [{ text: "/compact" }], paused: false },
	} as unknown as SessionEntry;
	const handlers = createGraphModelHandlers({
		rebuildTranscript: async () => {
			rebuilds.push("rebuild");
		},
		notifyAfterHistory: () => {},
		uiContext: () => {
			throw new Error("no ask in these tests");
		},
		bracketChange: (_entry, _cancelled, change) => change(),
	});
	return { handlers, entry, navigations, rebuilds, log };
}

describe("transcript turn actions", () => {
	test("a rewound prompt's audio comes back beside the SDK's draft, for Retry and Edit alike", async () => {
		for (const act of ["retry", "edit"] as const) {
			const t = setup({ audioPrompt: true });
			const answer = await t.handlers.rewindTurn(t.entry, { role: "user", at: 2000 }, { act });
			expect(answer).toMatchObject({ entryId: "u2", editorText: "second question" });
			expect(answer.editorAudios).toEqual([clip]);
		}
		const plain = setup();
		const answer = await plain.handlers.rewindTurn(plain.entry, { role: "user", at: 2000 });
		expect(answer.editorAudios).toBeUndefined();
	});

	test("a prompt's rewind goes past it without a summary and reports what an Undo needs", async () => {
		const t = setup();
		const answer = await t.handlers.rewindTurn(t.entry, { role: "user", at: 1000 });
		expect(t.navigations).toEqual([
			{ targetId: "u1", options: { summarize: false, requireIdle: true } },
		]);
		expect(t.rebuilds).toEqual(["rebuild"]);
		expect(answer).toMatchObject({
			entryId: "u1",
			previousLeafId: "a2",
			rewoundTurns: 2,
			editorText: "first question",
		});
	});

	test("an answer's rewind resends the last prompt before it", async () => {
		const t = setup();
		const answer = await t.handlers.rewindTurn(t.entry, { role: "assistant", at: 1001 });
		expect(t.navigations[0]?.targetId).toBe("u1");
		expect(answer).toMatchObject({ entryId: "u1", rewoundTurns: 2 });
		const later = setup();
		const last = await later.handlers.rewindTurn(later.entry, { role: "assistant", at: 2001 });
		expect(last).toMatchObject({ entryId: "u2", previousLeafId: "a2", rewoundTurns: 1 });
	});

	test("a busy Edit & resend stops the response and drops the queued input before rewinding", async () => {
		const t = setup({ busy: true });
		const answer = await t.handlers.rewindTurn(t.entry, { role: "user", at: 2000 });
		// The abort owns the transcript: it settles before the turn is resolved and navigated.
		expect(t.log).toEqual(["abort", "navigate:u2"]);
		expect(t.navigations).toEqual([
			{ targetId: "u2", options: { summarize: false, requireIdle: true } },
		]);
		expect(t.entry.pausedQueue).toEqual([]);
		expect(t.entry.queuedCommands.commands).toEqual([]);
		expect(t.entry.queuedCommands.paused).toBe(false);
		expect(answer).toMatchObject({ entryId: "u2", rewoundTurns: 1, moved: true });
	});

	test("an idle Edit & resend still clears held input and queued commands", async () => {
		const t = setup();
		await t.handlers.rewindTurn(t.entry, { role: "user", at: 2000 });
		// abortForRewind is the TUI's own prelude for every turn action, not only a busy one.
		expect(t.log).toEqual(["abort", "navigate:u2"]);
		expect(t.entry.pausedQueue).toEqual([]);
		expect(t.entry.queuedCommands.commands).toEqual([]);
	});

	test("a tree pick rewinds with an Undo point and counts the turns it drops", async () => {
		const t = setup();
		const page = t.handlers.getSessionGraph(t.entry, { limit: 1 });
		const answer = await t.handlers.navigateTree(t.entry, "u1", {
			revision: page.revision,
		});
		expect(t.navigations).toEqual([{ targetId: "u1", options: { requireIdle: true } }]);
		expect(answer).toMatchObject({
			previousLeafId: "a2",
			rewoundTurns: 2,
			moved: true,
		});
	});

	test("a busy tree pick stops the response first; an Undo never does", async () => {
		const t = setup({ busy: true });
		const page = t.handlers.getSessionGraph(t.entry, { limit: 1 });
		await t.handlers.navigateTree(t.entry, "a1", { revision: page.revision });
		expect(t.log).toEqual(["abort", "navigate:a1"]);

		const undo = setup({ busy: true });
		const undoPage = undo.handlers.getSessionGraph(undo.entry, { limit: 1 });
		await expect(
			undo.handlers.navigateTree(undo.entry, "a1", {
				revision: undoPage.revision,
				abortBusy: false,
			}),
		).rejects.toThrow();
		expect(undo.log).toEqual(["navigate:a1"]);
	});

	test("landing on the current entry reports no move, so the toast does not offer Undo", async () => {
		const t = setup();
		const page = t.handlers.getSessionGraph(t.entry, { limit: 1 });
		const answer = await t.handlers.navigateTree(t.entry, "a2", {
			revision: page.revision,
		});
		expect(answer.moved).toBe(false);
		expect(answer.rewoundTurns).toBe(0);
	});

	test("a turn that is not on the current branch is refused", async () => {
		const t = setup();
		await expect(t.handlers.rewindTurn(t.entry, { role: "user", at: 1234 })).rejects.toThrow(
			"no longer on this branch",
		);
		expect(() => t.handlers.findTurnEntry(t.entry, { role: "assistant", at: 9 })).toThrow(
			"no longer on this branch",
		);
		expect(t.navigations).toEqual([]);
	});

	test("findTurnEntry names the turn's own entry", () => {
		const t = setup();
		expect(t.handlers.findTurnEntry(t.entry, { role: "assistant", at: 1001 })).toEqual({
			entryId: "a1",
		});
		expect(t.handlers.findTurnEntry(t.entry, { role: "user", at: 2000 })).toEqual({
			entryId: "u2",
		});
	});

	test("rewindTurn reloads the transcript; findTurnEntry is read-only", () => {
		const web = createWebMethods({
			sessionLocks: { change: (_target, run) => run() },
			settings: {} as never,
			authStorage: {} as never,
			collab: {} as never,
			broker: {} as never,
			materializeSession: async () => ({ alreadyPresent: true as const }),
			sessionsDir: "/tmp/fleet-test-sessions",
			cwd: "/tmp/fleet-test-cwd",
			hasCallbackPair: () => false,
		});
		expect(web.methods.rewindTurn).toBeFunction();
		expect(web.readOnly.rewindTurn).toBeUndefined();
		expect(web.historyReload.rewindTurn).toBe(true);
		expect(web.notReadyGated.rewindTurn).toBeUndefined();
		expect(web.methods.findTurnEntry).toBeFunction();
		expect(web.readOnly.findTurnEntry).toBe(true);
		expect(web.historyReload.findTurnEntry).toBeUndefined();
	});
});
