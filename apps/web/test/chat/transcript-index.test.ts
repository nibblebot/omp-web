/**
 * The transcript index answers, per item id, what the whole-list builders
 * (tool runs, wait runs, turn metadata, the Activities panel's hidden cards)
 * would answer for the list as it stands. It updates from the appends and
 * in-place patches the store makes, so these tests drive it through a real
 * store and check it against a from-scratch build after every step.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import * as solid from "solid-js";
import * as solidStore from "solid-js/store";
import type { ChatItem, ToolItem } from "../../state";
import { hiddenWhileActivitiesOpen } from "../../chat/activity-cards";
import { presentedHidden } from "../../chat/presentation";
import { indexToolRuns } from "../../chat/tool-runs";
import { buildTurnMeta, showsTurnUsage } from "../../chat/turn-usage";
import { buildWaitRuns, type WaitRun } from "../../chat/wait-runs";
import type * as IndexModule from "../../chat/transcript-index";

// bun resolves "solid-js" and its store to the SSR builds, where nothing notifies; the client builds give the
// index live signals. Same technique as activities/keyed-rows.test.ts: mock them for this suite, restore after.
const CLIENT_SOLID: string = "solid-js/dist/solid.js";
const CLIENT_STORE: string = "solid-js/store/dist/store.js";
const originalSolid = { ...solid };
const originalStore = { ...solidStore };

let clientSolid: typeof solid;
let clientStore: typeof solidStore;
let createTranscriptIndex: typeof IndexModule.createTranscriptIndex;
let isRunMember: typeof IndexModule.isRunMember;

beforeAll(async () => {
	clientSolid = { ...(await import(CLIENT_SOLID)) };
	mock.module("solid-js", () => clientSolid);
	clientStore = { ...(await import(CLIENT_STORE)) };
	mock.module("solid-js/store", () => clientStore);
	const indexPath: string = "../../chat/transcript-index.ts?fresh=transcript-index-test";
	({ createTranscriptIndex, isRunMember } = await import(indexPath));
});

afterAll(() => {
	mock.module("solid-js", () => originalSolid);
	mock.module("solid-js/store", () => originalStore);
});

let nextId = 1;
const user = (timestamp = 1000): ChatItem => ({
	kind: "user",
	id: nextId++,
	text: "go",
	timestamp,
});
const assistant = (over: Partial<Extract<ChatItem, { kind: "assistant" }>> = {}): ChatItem => ({
	kind: "assistant",
	id: nextId++,
	blocks: [],
	...over,
});
const thinking = (): ChatItem => assistant({ blocks: [{ kind: "thinking", text: "hm" }] });
const prose = (): ChatItem => assistant({ blocks: [{ kind: "text", text: "done" }] });
/** Job output a background job reported (`async-notify`). */
const notify = (): ChatItem => ({
	kind: "jobNotify",
	id: nextId++,
	reports: [
		{
			id: "bg_1",
			type: "bash",
			pattern: "error",
			lines: ["error: boom"],
			omitted: 0,
			running: true,
			stopped: false,
		},
	],
});
function tool(name: string, over: Partial<ToolItem> = {}): ToolItem {
	const id = nextId++;
	return {
		kind: "tool",
		id,
		toolCallId: `c${id}`,
		name,
		args: {},
		status: "running",
		output: "",
		...over,
	};
}

type Options = IndexModule.TranscriptIndexOptions;
const OPTIONS: Options = {
	consolidated: true,
	toolActivityHidden: false,
	hideActivityCards: false,
	hideThinking: false,
	proseOnlyThinking: true,
	usageItems: new Set(),
	cacheMiss: false,
};

/** What a from-scratch build of the list says each tool, wait and assistant item is. */
function expected(all: readonly ChatItem[], options: Options) {
	const meta = buildTurnMeta(all, {
		turnTime: options.usageItems.has("request.delta"),
		cacheMiss: options.cacheMiss,
		turnUsage: showsTurnUsage(options.usageItems),
	});
	// What an extension presenter hid takes part in nothing.
	const items = all.filter((item) => !presentedHidden(item));
	const waits: ReadonlyMap<number, WaitRun> = options.toolActivityHidden
		? new Map()
		: buildWaitRuns(items, {
				hideThinking: options.hideThinking,
				proseOnlyThinking: options.proseOnlyThinking,
				usageItems: options.usageItems,
				turnMeta: meta,
			});
	const drawn = options.hideActivityCards
		? items.filter((item) => !hiddenWhileActivitiesOpen(item))
		: items;
	const runs = indexToolRuns(drawn, {
		consolidated: options.consolidated,
		toolActivityHidden: options.toolActivityHidden,
		waitRuns: waits,
	});
	return { meta, waits, runs, drawn };
}

/** The index's answers for every item, in the shape of the expected build. */
function expectMatches(
	index: IndexModule.TranscriptIndex,
	items: readonly ChatItem[],
	options: Options,
) {
	const want = expected(items, options);
	for (const item of items) {
		if (item.kind === "assistant") {
			expect(index.consumed(item.id)).toBe(want.runs.consumedAssistantIds.has(item.id));
			expect(index.turnMeta(item.id)).toEqual(want.meta.get(item.id));
		}
		if (item.kind === "jobNotify") {
			// Output a run absorbed is a member, except while the open panel hides the run's card.
			const lead = want.waits.get(item.id)?.items[0];
			const drawsAlone =
				lead === undefined || (options.hideActivityCards && hiddenWhileActivitiesOpen(lead));
			expect(index.waitSlot(item.id)).toEqual(drawsAlone ? undefined : { lead: lead.id });
		}
		if (item.kind !== "tool") continue;
		expect(index.hidden(item.id)).toBe(
			presentedHidden(item) || (options.hideActivityCards && hiddenWhileActivitiesOpen(item)),
		);
		const run = want.runs.runOf.get(item.id);
		const slot = index.toolSlot(item.id);
		if (run === undefined) expect(slot).toBeUndefined();
		else if (run.key !== item.id) expect(slot).toEqual({ lead: run.key });
		else {
			expect(slot !== undefined && !isRunMember(slot)).toBe(true);
			if (slot === undefined || isRunMember(slot)) continue;
			expect(slot.key).toBe(run.key);
			expect(slot.tools.map((t) => t.id)).toEqual(run.tools.map((t) => t.id));
			expect(slot.thinking).toEqual(run.thinking);
			expect(slot.consumedAssistantIds).toEqual(run.consumedAssistantIds);
			expect(slot.running).toBe(run.running);
			expect(slot.errorCount).toBe(run.errorCount);
			expect(slot.requestCount).toBe(run.requestCount);
			expect(slot.turnCount).toBe(run.turnCount);
		}
		const wait = want.waits.get(item.id);
		const waitSlot = index.waitSlot(item.id);
		if (wait === undefined) expect(waitSlot).toBeUndefined();
		else if (wait.items[0]!.id !== item.id) expect(waitSlot).toEqual({ lead: wait.items[0]!.id });
		else {
			expect(waitSlot !== undefined && !isRunMember(waitSlot)).toBe(true);
			if (waitSlot === undefined || isRunMember(waitSlot)) continue;
			expect(waitSlot.items.map((t) => t.id)).toEqual(wait.items.map((t) => t.id));
			expect(waitSlot.notices.map((n) => n.id)).toEqual(wait.notices.map((n) => n.id));
			expect(waitSlot.woken).toEqual(wait.woken);
		}
	}
}

const background = {
	jobId: "j1",
	type: "bash",
	state: "running" as const,
	jobIds: ["j1"],
	startedAt: 0,
};

describe("createTranscriptIndex", () => {
	test("follows appends and in-place patches of a streaming agentic transcript", () => {
		clientSolid.createRoot((dispose) => {
			const [state, setState] = clientStore.createStore<{ items: ChatItem[] }>({ items: [] });
			const [options, setOptions] = clientSolid.createSignal<Options>({
				...OPTIONS,
				usageItems: new Set(["request.delta", "request.input", "request.output"]),
			});
			const index = createTranscriptIndex(() => state.items, options);
			const push = (item: ChatItem) => {
				setState("items", state.items.length, item);
				expectMatches(index, state.items, options());
			};
			// Patches one field of an item in place, as the store's tool updates do.
			const set = setState as (...path: unknown[]) => void;
			const patch = (at: number, field: "status" | "background", value: unknown) => {
				set("items", at, field, value);
				expectMatches(index, state.items, options());
			};

			const calls = [tool("read"), tool("bash"), tool("wait"), tool("wait"), tool("edit")];
			push(user());
			push(thinking());
			push(calls[0]!);
			push(thinking());
			push(calls[1]!);
			push(calls[2]!);
			push(assistant());
			push(calls[3]!);
			push(prose());
			push(calls[4]!);
			// Calls settle one by one, a wait run's first call among them.
			for (const [i, item] of state.items.entries()) {
				if (item.kind === "tool") patch(i, "status", i % 4 === 0 ? "error" : "done");
			}
			patch(
				state.items.findIndex((it) => it.id === calls[1]!.id),
				"background",
				background,
			);
			push(user(5000));
			push(
				assistant({
					blocks: [{ kind: "text", text: "x" }],
					completedAt: 9000,
					usage: {
						input: 1,
						output: 1,
						cacheRead: 5000,
						cacheWrite: 0,
						totalTokens: 5002,
					},
				}),
			);

			// Display settings recompute the same answers a from-scratch build gives.
			for (const change of [
				{ consolidated: false },
				{ consolidated: true, hideActivityCards: true },
				{ hideActivityCards: false, toolActivityHidden: true },
				{ toolActivityHidden: false, hideThinking: true },
				{ usageItems: new Set() },
				{ usageItems: new Set(["turn.tokens"]) },
				{ hideThinking: false },
			] as Partial<Options>[]) {
				setOptions((was) => ({ ...was, ...change }));
				expectMatches(index, state.items, options());
			}
			dispose();
		});
	});

	test("folds the job output that woke a wait as its status settles, and draws it alone while the panel hides the run", () => {
		clientSolid.createRoot((dispose) => {
			const [state, setState] = clientStore.createStore<{ items: ChatItem[] }>({ items: [] });
			const [options, setOptions] = clientSolid.createSignal<Options>({
				...OPTIONS,
				consolidated: false,
			});
			const index = createTranscriptIndex(() => state.items, options);
			const set = setState as (...path: unknown[]) => void;
			const push = (item: ChatItem) => {
				setState("items", state.items.length, item);
				expectMatches(index, state.items, options());
			};
			const settle = (item: ChatItem, details: Record<string, unknown>) => {
				const at = state.items.findIndex((it) => it.id === item.id);
				set("items", at, { status: "done", details: { op: "wait", ...details } });
				expectMatches(index, state.items, options());
			};
			const jobs = [{ id: "bg_1", type: "bash", status: "running", label: "dev", durationMs: 5 }];

			const [first, second] = [tool("wait"), tool("wait")];
			const [woke, late] = [notify(), notify()];
			push(user());
			push(first);
			// Output landing while the wait runs joins it, and stays once the wait reads interrupted.
			push(woke);
			expect(index.waitSlot(woke.id)).toEqual({ lead: first.id });
			settle(first, { interrupted: true, jobs });
			push(assistant());
			push(second);
			settle(second, { jobs: [{ ...jobs[0], status: "completed" }] });
			// After a wait that settled on its own, output draws alone and ends the run.
			push(late);
			expect(index.waitSlot(late.id)).toBeUndefined();
			const run = index.waitSlot(first.id);
			expect(run !== undefined && !isRunMember(run) && run.notices.map((n) => n.id)).toEqual([
				woke.id,
			]);

			setOptions((was) => ({ ...was, hideActivityCards: true }));
			expectMatches(index, state.items, options());
			expect(index.waitSlot(woke.id)).toBeUndefined();
			setOptions((was) => ({ ...was, hideActivityCards: false, consolidated: true }));
			expectMatches(index, state.items, options());
			expect(index.waitSlot(woke.id)).toEqual({ lead: first.id });
			dispose();
		});
	});

	test("a call an extension presenter hides at its end leaves its run and draws nothing", () => {
		clientSolid.createRoot((dispose) => {
			const [state, setState] = clientStore.createStore<{ items: ChatItem[] }>({ items: [] });
			const index = createTranscriptIndex(
				() => state.items,
				() => OPTIONS,
			);
			const set = setState as (...path: unknown[]) => void;
			const calls = [tool("read"), tool("bash"), tool("edit", { presentation: "compact" })];
			for (const item of [user(), ...calls]) setState("items", state.items.length, item);
			expect(index.toolSlot(calls[1]!.id)).toEqual({ lead: calls[0]!.id });
			// The presenters' answer at the call's end replaces the one given at its start.
			set("items", 2, "presentation", "hidden");
			expect(index.hidden(calls[1]!.id)).toBe(true);
			expectMatches(index, state.items, OPTIONS);
			const lead = index.toolSlot(calls[0]!.id);
			expect(lead !== undefined && !isRunMember(lead) && lead.tools.map((t) => t.id)).toEqual([
				calls[0]!.id,
				calls[2]!.id,
			]);
			// A later answer that draws it again restores it.
			set("items", 2, "presentation", undefined);
			expect(index.hidden(calls[1]!.id)).toBe(false);
			expectMatches(index, state.items, OPTIONS);
			dispose();
		});
	});

	test("a replaced list is answered afresh, a wholesale rebuild included", () => {
		clientSolid.createRoot((dispose) => {
			const [state, setState] = clientStore.createStore<{ items: ChatItem[] }>({ items: [] });
			const index = createTranscriptIndex(
				() => state.items,
				() => OPTIONS,
			);
			setState("items", [user(), thinking(), tool("read", { status: "done" }), tool("bash")]);
			expectMatches(index, state.items, OPTIONS);
			setState("items", [tool("grep", { status: "done" }), tool("bash", { status: "done" })]);
			expectMatches(index, state.items, OPTIONS);
			setState("items", []);
			expectMatches(index, state.items, OPTIONS);
			dispose();
		});
	});

	test("finds the card that started a job once its result lands", () => {
		clientSolid.createRoot((dispose) => {
			const [state, setState] = clientStore.createStore<{ items: ChatItem[] }>({ items: [] });
			const index = createTranscriptIndex(
				() => state.items,
				() => OPTIONS,
			);
			const bash = tool("bash");
			setState("items", [user(), bash]);
			const seen: (ToolItem | undefined)[] = [];
			clientSolid.createComputed(() => seen.push(index.originOf("bg_1")));
			expect(seen).toEqual([undefined]);
			(setState as (...path: unknown[]) => void)("items", 1, "details", {
				async: { state: "running", jobId: "bg_1" },
			});
			expect(seen.at(-1)?.id).toBe(bash.id);
			dispose();
		});
	});

	describe("the active tail of a turn", () => {
		const IDLE = { turnActive: false, liveStarted: false, liveProse: false };
		const TURN = { ...IDLE, turnActive: true };
		const setup = (consolidated: boolean) => {
			const [state, setState] = clientStore.createStore<{ items: ChatItem[] }>({ items: [] });
			const [tail, setTail] = clientSolid.createSignal<IndexModule.TranscriptTail>(TURN);
			const index = createTranscriptIndex(
				() => state.items,
				() => ({ ...OPTIONS, consolidated }),
				tail,
			);
			const push = (item: ChatItem) => setState("items", state.items.length, item);
			const settle = (at: number) =>
				(setState as (...path: unknown[]) => void)("items", at, "status", "done");
			return { index, push, settle, setTail, state };
		};

		test("Consolidated: the run stays active across calls, through prose-less messages, until prose follows", () => {
			clientSolid.createRoot((dispose) => {
				const { index, push, settle, setTail } = setup(true);
				const first = tool("read");
				const second = tool("bash");
				// The run's row subscribes to its first call's answer: it hears the run start, and no change while it goes on.
				const seen: boolean[] = [];
				clientSolid.createComputed(() => seen.push(index.activeRun(first.id)));
				push(user());
				push(first);
				expect(seen).toEqual([false, true]);
				settle(1);
				// The next message starts, still prose-less: the run is not over.
				push(thinking());
				expect(index.activeRun(first.id)).toBe(true);
				push(second);
				expect(index.activeRun(first.id)).toBe(true);
				expect(index.activeRun(second.id)).toBe(false);
				settle(3);
				expect(index.activeRun(first.id)).toBe(true);
				// The reply starts streaming: the run is over before its message lands.
				setTail({ ...TURN, liveStarted: true, liveProse: true });
				expect(index.activeRun(first.id)).toBe(false);
				setTail(TURN);
				expect(index.activeRun(first.id)).toBe(true);
				push(prose());
				expect(index.activeRun(first.id)).toBe(false);
				// Settling and the second call changed nothing for the row: it heard true, false (live prose), true, false.
				expect(seen).toEqual([false, true, false, true, false]);
				dispose();
			});
		});

		test("Full: only the most recent call's card is active, until an assistant message starts after it", () => {
			clientSolid.createRoot((dispose) => {
				const { index, push, settle, setTail } = setup(false);
				const first = tool("read");
				const second = tool("bash");
				push(user());
				push(first);
				expect(index.activeCard(first.id)).toBe(true);
				settle(1);
				expect(index.activeCard(first.id)).toBe(true);
				// The next message starts streaming: the settled card folds before its message lands.
				setTail({ ...TURN, liveStarted: true });
				expect(index.activeCard(first.id)).toBe(false);
				setTail(TURN);
				push(assistant());
				expect(index.activeCard(first.id)).toBe(false);
				push(second);
				expect(index.activeCard(second.id)).toBe(true);
				expect(index.activeCard(first.id)).toBe(false);
				// A run is no unit in this layout.
				expect(index.activeRun(first.id)).toBe(false);
				dispose();
			});
		});

		test("Full: a folded wait run's card is active at its first call", () => {
			clientSolid.createRoot((dispose) => {
				const { index, push } = setup(false);
				const first = tool("wait");
				const second = tool("wait");
				push(user());
				push(first);
				push(assistant());
				push(second);
				expect(index.activeCard(first.id)).toBe(true);
				expect(index.activeCard(second.id)).toBe(false);
				dispose();
			});
		});

		test("nothing is active once the turn is over", () => {
			clientSolid.createRoot((dispose) => {
				const consolidated = setup(true);
				const full = setup(false);
				for (const { index, push, settle, setTail } of [consolidated, full]) {
					const call = tool("read");
					push(user());
					push(call);
					settle(1);
					expect(index.activeRun(call.id) || index.activeCard(call.id)).toBe(true);
					setTail(IDLE);
					expect(index.activeRun(call.id) || index.activeCard(call.id)).toBe(false);
				}
				dispose();
			});
		});
	});
});
