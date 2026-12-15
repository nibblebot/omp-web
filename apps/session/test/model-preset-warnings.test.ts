/**
 * A session can land on a model preset with role edits never saved back: the SDK rebinds the
 * preset a resumed or forked file recorded, edits included. As the TUI does, the web rows that
 * move the session onto a transcript (resume, fork, a tree rewind, a turn's Edit) then warn once,
 * as a notice held until the call's history resync, which would otherwise drop it from every
 * browser's transcript (the dispatch releases it: omp-session.test.ts checks the frame order).
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import type { SessionModelPreset } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import type { ServerFrame, SessionScopedFrame } from "#lib/wire/protocol";
import { releaseHistoryNotices, setOnFrameTap } from "../client-delivery";
import type { WebMethods } from "../methods";
import { installPlanReviewHandler } from "../review-plan";
import type { SessionEntry } from "../session-entry";

// The transcript rows construct the SDK goal controller, which needs a real AgentSession.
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
// Dynamic import: it must follow the mock above, which a static import would hoist past.
const { createWebMethods } = await import("../methods");

const EDITED: SessionModelPreset = { preset: "fast", roles: { smol: "a/small" } };
const WARNING =
	'Session is on unsaved edits to model preset "fast": /modelpreset save fast keeps them, /modelpreset switch fast drops them';

let notices: Array<{ level: string; message: string }> = [];
beforeAll(() => {
	setOnFrameTap((frame: ServerFrame | SessionScopedFrame) => {
		if (frame.type === "event" && frame.event.type === "notice")
			notices.push({ level: frame.event.level, message: frame.event.message });
	});
});
afterAll(() => setOnFrameTap(null));

/**
 * A session on `startsOn` whose transcript changes put it on `landsOn`, as the SDK rebinds a
 * recorded preset; `cancelRewind` makes a tree navigation come back cancelled.
 */
function stubEntry(
	landsOn: SessionModelPreset | undefined,
	options: { startsOn?: SessionModelPreset; cancelRewind?: boolean } = {},
): SessionEntry {
	const settings = Settings.isolated({
		modelPresets: { fast: { modelRoles: { smol: "b/small" } } },
	});
	settings.setSessionModelPreset(options.startsOn);
	let id = "s-old";
	const land = (next: string) => {
		id = next;
		settings.setSessionModelPreset(landsOn);
	};
	const records = [
		{
			type: "message",
			id: "u1",
			parentId: null,
			timestamp: "2026-01-01T00:00:00.000Z",
			message: { role: "user", content: "question", timestamp: 1000 },
		},
		{
			type: "message",
			id: "a1",
			parentId: "u1",
			timestamp: "2026-01-01T00:00:01.000Z",
			message: { role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: 1001 },
		},
	];
	const session = {
		settings,
		get sessionId() {
			return id;
		},
		get sessionFile() {
			return `/tmp/${id}.jsonl`;
		},
		sessionManager: {
			getSessionId: () => id,
			getBranch: () => records,
			getEntries: () => records,
			getEntry: (entryId: string) => records.find((record) => record.id === entryId),
			getLeafId: () => records.at(-1)?.id ?? null,
			getLabel: () => undefined,
			getHeader: () => undefined,
			appendCustomEntry: () => {},
			flush: async () => {},
		},
		buildTranscriptSessionContext: () => ({ messages: [] }),
		subscribe: () => () => {},
		subscribeRunState: () => () => {},
		isStreaming: false,
		isBusyForSnapshot: false,
		isCompacting: false,
		isSessionTransitioning: false,
		isDisposed: false,
		queuedMessageCount: 0,
		getPlanModeState: () => undefined,
		getVibeModeState: () => undefined,
		getGoalModeState: () => undefined,
		setPlanModeState: () => {},
		clearQueue: () => ({ steering: [], followUp: [] }),
		getEnabledToolNames: () => [],
		getMountedToolCommandNames: () => [],
		getAllToolNames: () => [],
		setPlanProposalHandler: () => {},
		abort: async () => {},
		abortForRewind: async () => {},
		navigateTree: async () => {
			if (options.cancelRewind) return { cancelled: true };
			settings.setSessionModelPreset(landsOn);
			return { cancelled: false, editorText: "question" };
		},
		fork: async () => {
			land("s-forked");
			return true;
		},
		switchSession: async (target: string) => {
			land(target);
			return true;
		},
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
	return entry;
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

type Methods = WebMethods["methods"];

/**
 * Run one call as the dispatch does: the notices that reach clients while it runs, then the
 * ones released after its history resync.
 */
async function dispatch(entry: SessionEntry, call: (methods: Methods) => Promise<unknown>) {
	notices = [];
	await call(methodsTable());
	const during = notices;
	notices = [];
	releaseHistoryNotices(entry);
	return { during, after: notices };
}

/** A session-tree pick of `u1` (`undo`: the rewind toast's Undo, which never stops work). */
async function treePick(methods: Methods, entry: SessionEntry, undo = false): Promise<void> {
	const page = (await methods.getSessionGraph!(entry, [{ limit: 1 }])) as { revision: string };
	await methods.navigateTree!(entry, [
		"u1",
		{ revision: page.revision, ...(undo ? { abortBusy: false } : {}) },
	]);
}

const WARNED = { during: [], after: [{ level: "warning", message: WARNING }] };
const SILENT = { during: [], after: [] };

describe("unsaved model preset edits after a transcript change", () => {
	test("resuming a session on unsaved edits to its preset warns once, after the history resync", async () => {
		const entry = stubEntry(EDITED);
		expect(await dispatch(entry, (m) => m.switchSession!(entry, ["/tmp/s-new.jsonl"]))).toEqual(
			WARNED,
		);
	});

	test("resuming a session on its preset as saved, or on none, warns nothing", async () => {
		const saved = stubEntry({ preset: "fast" });
		const none = stubEntry(undefined);
		expect(await dispatch(saved, (m) => m.switchSession!(saved, ["/tmp/s-new.jsonl"]))).toEqual(
			SILENT,
		);
		expect(await dispatch(none, (m) => m.switchSession!(none, ["/tmp/s-new.jsonl"]))).toEqual(
			SILENT,
		);
	});

	test("a fork onto unsaved edits warns after the resync", async () => {
		const entry = stubEntry(EDITED);
		expect(await dispatch(entry, (m) => m.fork!(entry, ["u1"]))).toEqual(WARNED);
	});

	test("a session-tree rewind that lands warns; a cancelled one and the rewind's Undo do not", async () => {
		const landed = stubEntry(EDITED);
		expect(await dispatch(landed, (m) => treePick(m, landed))).toEqual(WARNED);
		const cancelled = stubEntry(EDITED, { startsOn: EDITED, cancelRewind: true });
		expect(await dispatch(cancelled, (m) => treePick(m, cancelled))).toEqual(SILENT);
		const undo = stubEntry(EDITED, { startsOn: EDITED });
		expect(await dispatch(undo, (m) => treePick(m, undo, true))).toEqual(SILENT);
	});

	test("a turn's Edit & resend warns; a Retry, which resends at once, does not", async () => {
		const turn = { role: "user", at: 1000 };
		const edit = stubEntry(EDITED);
		expect(await dispatch(edit, (m) => m.rewindTurn!(edit, [turn, { act: "edit" }]))).toEqual(
			WARNED,
		);
		const retry = stubEntry(EDITED, { startsOn: EDITED });
		expect(await dispatch(retry, (m) => m.rewindTurn!(retry, [turn, { act: "retry" }]))).toEqual(
			SILENT,
		);
	});
});
