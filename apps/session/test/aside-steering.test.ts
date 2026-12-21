/**
 * `steeringTarget: aside` on the session side: the span answering messages sent while main works.
 * Real BtwHistoryStore on a temp dir; only the session is faked (its side turns are scripted).
 */

import { afterAll, describe, expect, test } from "bun:test";
import type { ImageContent, Message } from "@oh-my-pi/pi-ai";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { BTW_INJECT_MESSAGE_TYPE } from "@oh-my-pi/pi-coding-agent/session/messages";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import type { AsideHandBack } from "#lib/wire/protocol";
import {
	AsideSteering,
	asideSteeringFor,
	type AsideHost,
	type AsideMessage,
} from "../aside-steering";
import { serviceFor, type BtwRecordDto } from "../btw-history-adapter";

afterAll(cleanupTempDirs);

interface EphemeralArgs {
	promptText: string;
	history?: Message[];
	onTextDelta: (delta: string) => void;
	signal: AbortSignal;
}

/** A scripted side turn: stream `deltas`, then answer once `release` resolves (or reject when aborted). */
interface Script {
	deltas: string[];
	reply: string;
	release?: Promise<void>;
}

let nextSession = 0;

function fixture(
	options: {
		target?: "steer" | "aside";
		streaming?: boolean;
		model?: boolean;
		failTurns?: boolean;
		/** Holds every `ensureOnDisk` (a side turn opening) until it resolves. */
		diskGate?: Promise<void>;
	} = {},
) {
	const artifactsDir = tempDir("omp-aside-");
	const sessionId = `sess-aside-${nextSession++}`;
	const scripts: Script[] = [];
	const ephemeralCalls: EphemeralArgs[] = [];
	const injected: Array<{ customType: string; content: unknown }> = [];
	const runStateListeners: Array<(state: "running" | "idle") => void> = [];
	const eventListeners: Array<(event: unknown) => void> = [];
	const session = {
		model: options.model === false ? undefined : { api: "test-api", provider: "test", id: "m" },
		settings: Settings.isolated({ steeringTarget: options.target ?? "aside" }),
		isStreaming: options.streaming ?? true,
		isRunActive: true,
		hasPendingDeferredExtensions: false,
		messages: [],
		sessionManager: {
			getSessionId: () => sessionId,
			getLeafId: () => "leaf",
			getArtifactsDir: () => artifactsDir,
			ensureOnDisk: async () => {
				await options.diskGate;
			},
		},
		subscribeRunState: (listener: (state: "running" | "idle") => void) => {
			runStateListeners.push(listener);
			return () => {};
		},
		subscribe: (listener: (event: unknown) => void) => {
			eventListeners.push(listener);
			return () => {};
		},
		runEphemeralTurn: async (args: EphemeralArgs) => {
			ephemeralCalls.push(args);
			if (options.failTurns) throw new Error("provider down");
			const script = scripts.shift() ?? { deltas: [], reply: "ok" };
			for (const delta of script.deltas) args.onTextDelta(delta);
			if (script.release) {
				const aborted = new Promise<never>((_, reject) =>
					args.signal.addEventListener("abort", () => reject(new Error("aborted")), {
						once: true,
					}),
				);
				await Promise.race([script.release, aborted]);
			}
			return {
				replyText: script.reply,
				assistantMessage: { role: "assistant", content: [{ type: "text", text: script.reply }] },
				messages: [{ role: "assistant", content: [{ type: "text", text: script.reply }] }],
			};
		},
		promptCustomMessage: async (
			message: { customType: string; content: unknown },
			delivery: { onPromptAdmitted?: () => void },
		) => {
			injected.push(message);
			delivery.onPromptAdmitted?.();
		},
	} as unknown as AgentSession;
	const verbatim: AsideMessage[] = [];
	const handedBack: AsideHandBack[] = [];
	const records: BtwRecordDto[] = [];
	const saved: BtwRecordDto[] = [];
	const errors: string[] = [];
	const watchers = new Set<() => void>();
	const changed = (): void => {
		for (const watcher of watchers) watcher();
	};
	/** Resolves once `condition` holds, checked after every event the host sees. */
	const until = (condition: () => boolean): Promise<void> => {
		const done = Promise.withResolvers<void>();
		const check = (): void => {
			if (!condition()) return;
			watchers.delete(check);
			done.resolve();
		};
		watchers.add(check);
		check();
		return done.promise;
	};
	const host: AsideHost = {
		session,
		service: () => serviceFor(session),
		// Every checkpoint of a side turn, including the one that settles it.
		streamHooks: () => ({
			onRecord: (record) => {
				saved.push(record);
				changed();
			},
		}),
		publishRecord: (record) => {
			records.push(record);
			changed();
		},
		handBack: (messages) => {
			handedBack.push(...messages);
			changed();
		},
		sendVerbatim: async (message) => {
			verbatim.push(message);
			changed();
		},
		error: (message) => errors.push(message),
	};
	return {
		host,
		aside: new AsideSteering(host),
		runStateListeners,
		eventListeners,
		session: session as unknown as { isStreaming: boolean; isRunActive: boolean },
		scripts,
		ephemeralCalls,
		injected,
		verbatim,
		handedBack,
		records,
		saved,
		errors,
		until,
	};
}

const message = (id: string, text = `message ${id}`, images?: ImageContent[]): AsideMessage => ({
	id,
	text,
	...(images ? { images } : {}),
});

/** Whether the latest saved state of a topic shows its latest turn settled as `status`. */
function settledAs(f: { saved: BtwRecordDto[] }, status: string, turns: number): boolean {
	const record = f.saved.at(-1);
	if (!record) return false;
	const all = [record, ...(record.followUps ?? [])];
	return all.length === turns && all.at(-1)!.status === status;
}

describe("aside steering span", () => {
	test("a finished run sends every unjudged message to main verbatim, in order", async () => {
		const f = fixture();
		const gate = Promise.withResolvers<void>();
		f.scripts.push({ deltas: ["Looking."], reply: "Looking.", release: gate.promise });
		expect(await f.aside.ask(message("a"))).toBe(true);
		// Queued while the first answers.
		expect(await f.aside.ask(message("b"))).toBe(true);
		expect(await f.aside.ask(message("c"))).toBe(true);
		f.aside.endRun("finished");
		await f.until(() => f.verbatim.length === 3);
		expect(f.verbatim.map((sent) => sent.id)).toEqual(["a", "b", "c"]);
		expect(f.handedBack).toEqual([]);
		expect(f.injected).toEqual([]);
	});

	test("a stopped run gives them back to the composer, with their images", async () => {
		const f = fixture();
		const image: ImageContent = { type: "image", data: "AAAA", mimeType: "image/png" };
		const gate = Promise.withResolvers<void>();
		f.scripts.push({ deltas: [], reply: "x", release: gate.promise });
		await f.aside.ask(message("a", "first", [image]));
		await f.aside.ask(message("b", "second"));
		f.aside.endRun("stopped");
		await f.until(() => f.handedBack.length === 2);
		expect(f.verbatim).toEqual([]);
		expect(f.handedBack).toEqual([
			{ id: "a", text: "first", images: [image] },
			{ id: "b", text: "second" },
		]);
	});

	test("a block steers main the moment it closes, and is not sent again when the run finishes", async () => {
		const f = fixture();
		const gate = Promise.withResolvers<void>();
		const image: ImageContent = { type: "image", data: "AAAA", mimeType: "image/png" };
		f.scripts.push({
			deltas: ["<inject>Also add tests.</inject>", " On it."],
			reply: "<inject>Also add tests.</inject> On it.",
			release: gate.promise,
		});
		await f.aside.ask(message("a", "also add tests", [image]));
		// The turn is still answering: the block already went.
		expect(f.injected).toHaveLength(1);
		expect(f.injected[0]!.customType).toBe(BTW_INJECT_MESSAGE_TYPE);
		expect(f.injected[0]!.content).toEqual([{ type: "text", text: "Also add tests." }, image]);
		gate.resolve();
		await f.until(() => settledAs(f, "complete", 1));
		f.aside.endRun("finished");
		expect(f.verbatim).toEqual([]);
		expect(f.injected).toHaveLength(1);
		// Its record shows the block as sent.
		const last = f.records.at(-1)!;
		expect(last.inject).toBe("sent");
	});

	test("follow-up turns share one topic and replay the earlier turn", async () => {
		const f = fixture();
		f.scripts.push({ deltas: [], reply: "Running the tests." });
		f.scripts.push({ deltas: [], reply: "Still running." });
		await f.aside.ask(message("a", "what are you doing?"));
		await f.until(() => settledAs(f, "complete", 1));
		await f.aside.ask(message("b", "and now?"));
		await f.until(() => settledAs(f, "complete", 2));
		expect(f.ephemeralCalls).toHaveLength(2);
		const replayed = (f.ephemeralCalls[1]!.history ?? []).map((m) => m.role);
		expect(replayed).toEqual(["user", "assistant"]);
		expect(f.ephemeralCalls[1]!.promptText).toContain("and now?");
		const service = await serviceFor(f.session as unknown as AgentSession);
		const topics = service.listBtwRecords().records;
		expect(topics).toHaveLength(1);
		expect(topics[0]!.followUps).toHaveLength(1);
	});

	test("a turn that cannot start takes nothing: the caller steers", async () => {
		const f = fixture({ model: false });
		expect(await f.aside.ask(message("a"))).toBe(false);
		expect(f.verbatim).toEqual([]);
	});

	test("nothing applies while the setting is steer, the agent is idle, or the message is a command", async () => {
		expect(await fixture({ target: "steer" }).aside.ask(message("a"))).toBe(false);
		expect(await fixture({ streaming: false }).aside.ask(message("a"))).toBe(false);
		expect(await fixture().aside.ask(message("a", "/compact"))).toBe(false);
		expect(await fixture().aside.ask(message("a", "   "))).toBe(false);
	});

	test("a turn that failed before its block sends the user's message as typed", async () => {
		const f = fixture({ failTurns: true });
		expect(await f.aside.ask(message("a", "please also lint"))).toBe(true);
		await f.until(() => f.verbatim.length === 1);
		expect(f.verbatim.map((sent) => sent.text)).toEqual(["please also lint"]);
	});

	test("a Stop that lands while its side turn is starting still hands the message back", async () => {
		const disk = Promise.withResolvers<void>();
		const f = fixture({ diskGate: disk.promise });
		f.scripts.push({ deltas: [], reply: "x", release: new Promise<void>(() => {}) });
		const asking = f.aside.ask(message("a", "first"));
		// The turn is still opening when the run is stopped.
		f.aside.endRun("stopped");
		disk.resolve();
		expect(await asking).toBe(true);
		await f.until(() => f.handedBack.length === 1);
		expect(f.handedBack).toEqual([{ id: "a", text: "first" }]);
		expect(f.verbatim).toEqual([]);
		// Its side turn was stopped too: nothing is left running to answer it.
		await f.until(() => settledAs(f, "cancelled", 1));
	});

	describe("run subscriptions", () => {
		test("a new run starting hands back what a run that never ended still held", async () => {
			const f = fixture();
			const aside = asideSteeringFor(f.host);
			expect(aside).toBe(asideSteeringFor(f.host));
			f.scripts.push({ deltas: [], reply: "x", release: new Promise<void>(() => {}) });
			expect(await aside.ask(message("a"))).toBe(true);
			for (const listener of f.runStateListeners) listener("running");
			await f.until(() => f.handedBack.length === 1);
			expect(f.handedBack.map((handed) => handed.id)).toEqual(["a"]);
		});

		test("agent_end finishes the run (messages go to main) unless it was aborted or failed (back to the composer)", async () => {
			const end = (stopReason: string) => ({
				type: "agent_end",
				messages: [{ role: "assistant", stopReason }],
			});
			const finished = fixture();
			const finishedAside = asideSteeringFor(finished.host);
			finished.scripts.push({ deltas: [], reply: "x", release: new Promise<void>(() => {}) });
			await finishedAside.ask(message("a"));
			finished.session.isRunActive = false;
			for (const listener of finished.eventListeners) listener(end("stop"));
			await finished.until(() => finished.verbatim.length === 1);
			expect(finished.handedBack).toEqual([]);

			const stopped = fixture();
			const stoppedAside = asideSteeringFor(stopped.host);
			stopped.scripts.push({ deltas: [], reply: "x", release: new Promise<void>(() => {}) });
			await stoppedAside.ask(message("a"));
			stopped.session.isRunActive = false;
			for (const listener of stopped.eventListeners) listener(end("aborted"));
			await stopped.until(() => stopped.handedBack.length === 1);
			expect(stopped.verbatim).toEqual([]);
		});

		test("an agent_end of a loop that goes on (run still active) ends nothing", async () => {
			const f = fixture();
			const aside = asideSteeringFor(f.host);
			f.scripts.push({ deltas: [], reply: "x", release: new Promise<void>(() => {}) });
			await aside.ask(message("a"));
			for (const listener of f.eventListeners) {
				listener({ type: "agent_end", messages: [{ role: "assistant", stopReason: "stop" }] });
			}
			expect(f.verbatim).toEqual([]);
			expect(f.handedBack).toEqual([]);
		});
	});
});
