import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { AudioContent } from "@oh-my-pi/pi-ai";
import type { RestoredQueuedMessage } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { toRestoredQueuedMessage } from "@oh-my-pi/pi-coding-agent/session/queued-messages";
import type { QueuedMessageKind, QueuedMessageRef } from "#lib/wire/protocol";
import type { QueuedCommandState } from "./command-queue";
import { withAudios } from "./queued-audio";

/**
 * User messages a Stop withdrew from the live queues. They stay here, paused,
 * until the operator resumes the queue, runs one now, edits it, or deletes it.
 */
export interface HeldQueuedMessage {
	kind: QueuedMessageKind;
	message: RestoredQueuedMessage;
}

/** The slice of AgentSession the queue helpers drive. */
export interface QueueHost {
	clearQueue(options: { forInterrupt: boolean }): {
		steering: RestoredQueuedMessage[];
		followUp: RestoredQueuedMessage[];
	};
	takeQueuedMessage(
		text: string,
		queue: "steering" | "followUp",
	): RestoredQueuedMessage | undefined;
	steer(
		text: string,
		images?: RestoredQueuedMessage["images"],
		options?: { audios: AudioContent[] },
	): Promise<void>;
	followUp(
		text: string,
		images?: RestoredQueuedMessage["images"],
		options?: { audios: AudioContent[] },
	): Promise<void>;
	/**
	 * The user-authored messages `clearQueue({ forInterrupt })` is about to withdraw, in the order it
	 * returns them. The SDK's restore shape drops audio, so the clips are read from these raw messages.
	 */
	withdrawableQueues?(): { steering: readonly AgentMessage[]; followUp: readonly AgentMessage[] };
	/** The user-authored messages waiting in one live queue, in queue order (their clips are read from here). */
	peekQueue?(queue: "steering" | "followUp"): readonly AgentMessage[];
}

/**
 * Withdraw every user-authored queued message, live steers included, into
 * `held` in resume order: steers first, then follow-ups. Call before aborting
 * so the aborted turn cannot auto-run a steer or follow-up.
 */
export function holdQueuedMessages(
	host: Pick<QueueHost, "clearQueue" | "withdrawableQueues">,
	held: HeldQueuedMessage[],
): void {
	const raw = host.withdrawableQueues?.();
	const { steering, followUp } = host.clearQueue({ forInterrupt: true });
	steering.forEach((message, i) =>
		held.push({ kind: "steer", message: withAudios(message, raw?.steering[i]) }),
	);
	followUp.forEach((message, i) =>
		held.push({ kind: "follow-up", message: withAudios(message, raw?.followUp[i]) }),
	);
}

/**
 * Re-send held messages in order through the normal steer/follow-up path. A
 * failed send keeps the unsent tail held so nothing is silently dropped.
 */
export async function resumeHeldQueue(host: QueueHost, held: HeldQueuedMessage[]): Promise<void> {
	const items = held.splice(0);
	let index = 0;
	try {
		for (; index < items.length; index++) {
			const { kind, message } = items[index];
			const options = message.audios?.length ? { audios: message.audios } : undefined;
			if (kind === "steer") await host.steer(message.text, message.images, options);
			else await host.followUp(message.text, message.images, options);
		}
	} catch (err) {
		held.unshift(...items.slice(index));
		throw err;
	}
}

/**
 * Remove the chip a ref names and return its message. Paused refs must match
 * kind and text at the given index, so a stale index never removes a different
 * message. Live refs go through the SDK's text match on the matching queue.
 */
export function takeQueuedMessage(
	host: Pick<QueueHost, "takeQueuedMessage" | "peekQueue">,
	held: HeldQueuedMessage[],
	ref: QueuedMessageRef,
): RestoredQueuedMessage | undefined {
	if (ref.paused !== undefined) {
		const item = held[ref.paused];
		if (!item || item.kind !== ref.kind || item.message.text !== ref.text) return undefined;
		held.splice(ref.paused, 1);
		return item.message;
	}
	const queue = ref.kind === "steer" ? "steering" : "followUp";
	// The SDK's restore carries images only: the clips come from the raw message, found by its chip text.
	const raw = host
		.peekQueue?.(queue)
		.find((message) => toRestoredQueuedMessage(message).text === ref.text);
	const taken = host.takeQueuedMessage(ref.text, queue);
	return taken ? withAudios(taken, raw) : undefined;
}

/**
 * Forget everything a Stop held when the session's transcript is replaced (new,
 * switched, branched): held steers and slash commands belong to the old session
 * and must never resume into the new one. The command pause is also reset so
 * commands queued in the new session run normally.
 */
export function dropHeldQueue(entry: {
	pausedQueue: HeldQueuedMessage[];
	queuedCommands: QueuedCommandState;
}): void {
	entry.pausedQueue.length = 0;
	entry.queuedCommands.commands.length = 0;
	entry.queuedCommands.paused = false;
}
