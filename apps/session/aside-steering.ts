// `steeringTarget: aside` on the session side: a message sent while the agent works is answered
// right away in the agent's voice by a side turn, and steers the agent only with what it must act on.
//
// This is the SDK controller's working span (modes/controllers/btw-controller.ts `askWhileWorking`,
// `endWorkingSpan`, `#askInSpan`, `#spanTurnSettled`, `#pumpSpan`, `#steerHeld`, `#sendAllToMain`,
// `#handBack`) ported onto the session's BtwHistoryService, minus the TUI cards (the browser draws the
// topic as a /btw note from the `btw_record` frames the turns already publish):
//   - One span per main run: its side turns are one topic (follow-ups of the first record), each
//     replaying the earlier turns whole (`runBtwTurn` `replay`, `working: true`).
//   - A message sent while a turn answers queues; the queue is answered one message at a time.
//   - A turn's `<inject>` block steers main the moment it closes (a `btw-inject` custom message).
//   - Main finished: what the span has not judged goes to main verbatim, in order.
//   - Main was stopped (or failed): it goes back to the browser's composer (`aside_handback` frame).
//   - A turn that cannot start (a /btw question running, no model) takes nothing: the caller steers.
// Main moving to another session (a replacing call) hands the span back as stopped.

import type { ImageContent, Message } from "@oh-my-pi/pi-ai";
import { cfgSteeringTarget } from "@oh-my-pi/pi-coding-agent/modes/settings";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { getBtwLatestTurn } from "@oh-my-pi/pi-coding-agent/session/btw-history";
import { toError } from "@oh-my-pi/pi-utils";
import type { AsideHandBack } from "#lib/wire/protocol";
import type { BtwHistoryService, BtwRecordDto, BtwTurnOptions } from "./btw-history-adapter";

/** A message sent while main works, as the browser composed it. `id` is the sending tab's own, so it recognizes a hand-back even one that lands before `steerAside` answers. */
export interface AsideMessage {
	id: string;
	text: string;
	images?: ImageContent[];
}

/** What the span needs from the session process; `methods.ts` wires it per entry. */
export interface AsideHost {
	session: AgentSession;
	/** The session's durable /btw history (a span is one topic of it). */
	service(): Promise<BtwHistoryService>;
	/** The stream hooks every side turn uses: answer deltas and saved record states as frames. */
	streamHooks(): Pick<BtwTurnOptions, "onDelta" | "onRecord">;
	/** Broadcasts a record's latest state (its inject state changed). */
	publishRecord(record: BtwRecordDto): void;
	/** Returns messages to the browser composers that sent them. */
	handBack(messages: AsideHandBack[]): void;
	/** Sends the user's own message to main (a steer while it runs, a new turn when idle); rejects when refused before admission. */
	sendVerbatim(message: AsideMessage): Promise<void>;
	/** Surfaces a failure to the attached tabs. */
	error(message: string): void;
}

/** The turn a span is answering now. */
interface SpanTurn {
	message: AsideMessage;
	recordId: string;
	/** Its `<inject>` block went to main (or is on its way). */
	steered: boolean;
}

/**
 * The side topic answering what the user sends while main works: one per main run, so later answers
 * follow up on earlier ones. Main never sees it; only the `<inject>` blocks it holds reach main, each
 * as a steer the moment it closes.
 */
interface Span {
	/** Main's session when the span opened. */
	readonly sessionId: string;
	/** The topic's record, once its first turn started. */
	recordId: string | undefined;
	/** The history the topic lives in: a session replacement moves `serviceFor` to the new session, but this span's turn stays the old one's to cancel. */
	service: BtwHistoryService | undefined;
	/** A turn of the topic is starting or answering; new messages queue. */
	answering: boolean;
	/** A turn is starting: a hand-back waits for it, so the message it carries keeps its place. */
	starting: boolean;
	current: SpanTurn | undefined;
	readonly queue: AsideMessage[];
	/** The settled turns as they ran (prompt, tool rounds, reply), in order. */
	readonly replay: Message[];
	/** Main's run ended: what the span still holds goes to main, or back to the composer when stopped. */
	ended?: "finished" | "stopped";
}

export class AsideSteering {
	readonly #host: AsideHost;
	#span: Span | undefined;

	constructor(host: AsideHost) {
		this.#host = host;
	}

	/** Whether `steeringTarget: aside` applies to a message arriving now: main works, and the user chose aside. */
	applies(): boolean {
		const { session } = this.#host;
		return session.isStreaming && cfgSteeringTarget.get(session.settings) === "aside";
	}

	/**
	 * Answers a message sent while main works in the run's side topic: opened by the first message,
	 * followed up by later ones, which wait while it answers. False when no turn started and nothing
	 * queued behind it (a /btw question of its own runs, no model): the caller steers the message.
	 */
	async ask(message: AsideMessage): Promise<boolean> {
		// A command (`/name`) is a local action, never a side question.
		if (!message.text.trim() || message.text.startsWith("/") || !this.applies()) return false;
		const sessionId = this.#host.session.sessionManager.getSessionId();
		if (this.#span && this.#span.sessionId !== sessionId) this.endRun("stopped");
		this.#span ??= {
			sessionId,
			recordId: undefined,
			service: undefined,
			answering: false,
			starting: false,
			current: undefined,
			queue: [],
			replay: [],
		};
		const span = this.#span;
		if (span.answering) {
			span.queue.push(message);
			return true;
		}
		if (await this.#askInSpan(span, message)) return true;
		if (span.queue.length === 0) return false;
		// Messages queued while this one tried to start follow it to main, in order.
		void this.#sendAllToMain([message, ...span.queue.splice(0)]);
		return true;
	}

	/**
	 * Main's run ended. Finished: a turn still answering without having sent a block is cancelled and
	 * its message sent to main, then every queued message, in order. Stopped (the user interrupted it, or
	 * it failed): those messages go back to the composer instead. The next run's messages open a new topic.
	 */
	endRun(outcome: "finished" | "stopped"): void {
		const span = this.#span;
		if (!span) return;
		this.#span = undefined;
		span.ended = outcome;
		this.#handBack(span);
		const current = span.current;
		if (current) void this.#cancel(span, current.recordId);
	}

	async #cancel(span: Span, recordId: string): Promise<void> {
		try {
			await span.service?.cancelBtwTurn(recordId);
		} catch {
			// Already settled, or another writer's turn: nothing of this span's to stop.
		}
	}

	#handBack(span: Span): void {
		// `#askInSpan` hands back once the turn it starts settles, so the message it carries stays first.
		if (span.starting || !span.ended) return;
		const pending: AsideMessage[] = [];
		const current = span.current;
		if (current && !current.steered) {
			pending.push(current.message);
			// Its turn is cancelled below; the block it never sent must not also reach main as an error fallback.
			current.steered = true;
			void this.#cancel(span, current.recordId);
		}
		pending.push(...span.queue.splice(0));
		if (pending.length === 0) return;
		if (span.ended === "stopped") this.#host.handBack(pending.map(handBackOf));
		else void this.#sendAllToMain(pending);
	}

	/** Starts a span turn for `message`; true once it is the span's to answer (or hand back), false when no turn started. */
	async #askInSpan(span: Span, message: AsideMessage): Promise<boolean> {
		span.answering = true;
		span.starting = true;
		let started = false;
		try {
			started = await this.#startTurn(span, message);
		} finally {
			span.starting = false;
			if (!started) span.answering = false;
		}
		if (!span.ended) return started;
		// Main's run ended while the turn was starting: hand back now, this message first.
		if (!started) span.queue.unshift(message);
		this.#handBack(span);
		return true;
	}

	async #startTurn(span: Span, message: AsideMessage): Promise<boolean> {
		const host = this.#host;
		let service: BtwHistoryService;
		try {
			service = await host.service();
		} catch {
			return false;
		}
		span.service = service;
		const opened = Promise.withResolvers<boolean>();
		let began = false;
		const turn = service.startBtwTurn(host.session, message.text, {
			...(span.recordId ? { recordId: span.recordId } : {}),
			...host.streamHooks(),
			onStart: (record) => {
				began = true;
				span.recordId = record.id;
				span.current = { message, recordId: record.id, steered: false };
				opened.resolve(true);
			},
			aside: {
				replay: span.replay,
				...(message.images?.length ? { images: message.images } : {}),
				onBlock: (block) => {
					const current = span.current;
					if (!current || current.recordId !== block.recordId) return;
					current.steered = true;
					void this.#steerHeld(service, current, block);
				},
			},
		});
		turn.then(
			() => {
				opened.resolve(true);
				this.#turnSettled(span, service, message, false);
			},
			() => {
				opened.resolve(false);
				// A turn that never opened says nothing: its message still reaches main the usual way.
				if (began) this.#turnSettled(span, service, message, true);
			},
		);
		return opened.promise;
	}

	/**
	 * A span turn settled. A turn that failed before its block closed sends the user's message as is, so a
	 * request never vanishes with the side turn; then the next queued message gets its turn.
	 */
	#turnSettled(
		span: Span,
		service: BtwHistoryService,
		message: AsideMessage,
		failed: boolean,
	): void {
		const current = span.current;
		span.answering = false;
		span.current = undefined;
		const record = span.recordId ? service.findRecord(span.recordId) : undefined;
		if (
			failed &&
			current?.message === message &&
			!current.steered &&
			record !== undefined &&
			getBtwLatestTurn(record).status === "error"
		) {
			void this.#sendAllToMain([message]);
		}
		void this.#pump(span);
	}

	/** Answers the span's queued messages one at a time; one no turn takes goes to main as is. */
	async #pump(span: Span): Promise<void> {
		while (!span.answering && !span.ended) {
			// Main moved to another session: the span's messages go nowhere.
			if (span.sessionId !== this.#host.session.sessionManager.getSessionId()) return;
			const next = span.queue.shift();
			if (!next) return;
			if (await this.#askInSpan(span, next)) return;
			await this.#sendAllToMain([next]);
		}
	}

	/** Steers main with the block a span turn holds, as soon as it closes; a failed send stays pending for the note's own inject action. */
	async #steerHeld(
		service: BtwHistoryService,
		current: SpanTurn,
		block: { key: string; text: string; recordId: string },
	): Promise<void> {
		const host = this.#host;
		const publish = (): void => {
			const record = service.currentRecord(block.recordId);
			if (record) host.publishRecord(record);
		};
		const sent = await service.sendHeldInject(host.session, block, {
			...(current.message.images?.length ? { images: current.message.images } : {}),
			onChange: publish,
			onLateError: (error) =>
				host.error(`Aside could not steer the agent: ${toError(error).message}`),
		});
		if (!sent) host.error("Aside could not steer the agent: the message was not sent");
	}

	/** Sends messages to main as the user's own, each once the one before was admitted, so they keep their order. */
	async #sendAllToMain(messages: readonly AsideMessage[]): Promise<void> {
		for (const message of messages) {
			try {
				await this.#host.sendVerbatim(message);
			} catch (error) {
				this.#host.handBack([handBackOf(message)]);
				this.#host.error(`Message not sent: ${toError(error).message}`);
			}
		}
	}
}

function handBackOf(message: AsideMessage): AsideHandBack {
	return {
		id: message.id,
		text: message.text,
		...(message.images?.length
			? { images: message.images.map((image) => ({ ...image, type: "image" as const })) }
			: {}),
	};
}

const spans = new WeakMap<AgentSession, AsideSteering>();

/**
 * The session's aside steering, created on first use with its run subscriptions: a run opens once
 * (its loops each emit `agent_start`), so a span left by a run that ended without `agent_end` (a
 * transition) is handed back as stopped when the next one starts; `agent_end` closes the run's span,
 * handing back as stopped on an abort or a provider failure rather than sending into the same failure.
 */
export function asideSteeringFor(host: AsideHost): AsideSteering {
	const existing = spans.get(host.session);
	if (existing) return existing;
	const aside = new AsideSteering(host);
	spans.set(host.session, aside);
	host.session.subscribeRunState((state) => {
		if (state === "running") aside.endRun("stopped");
	});
	host.session.subscribe((event) => {
		if (event.type !== "agent_end" || host.session.isRunActive) return;
		const last = event.messages.findLast((message) => message.role === "assistant");
		const stop = last?.role === "assistant" ? last.stopReason : undefined;
		aside.endRun(stop === "aborted" || stop === "error" ? "stopped" : "finished");
	});
	return aside;
}

/** The session's aside steering when it was ever used, for a session replacement to retire. */
export function retireAside(session: AgentSession): void {
	spans.get(session)?.endRun("stopped");
}
