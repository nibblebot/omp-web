import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { AudioContent } from "@oh-my-pi/pi-ai";
import type { RestoredQueuedMessage } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import {
	transcriptEntryMessage,
	type TranscriptEntryLike,
} from "@oh-my-pi/pi-coding-agent/session/transcript/transcript-entry";

/**
 * Audio clips of a queued or recorded user message. The SDK's editor-restore shape
 * (`RestoredQueuedMessage`, a rewind's draft) carries images only, so a clip comes back only
 * where the host reads it from the raw message and hands it along itself.
 */

/** The audio blocks of a message's content, or undefined when it has none. */
export function messageAudios(message: AgentMessage | undefined): AudioContent[] | undefined {
	if (message?.role !== "user" && message?.role !== "custom") return undefined;
	const { content } = message;
	if (typeof content === "string") return undefined;
	const blocks: readonly { type: string }[] = content;
	const audios = blocks.filter((block): block is AudioContent => block.type === "audio");
	return audios.length > 0 ? audios : undefined;
}

/** The audio blocks of a transcript entry's message (a prompt entry on the branch); undefined for any other entry. */
export function entryAudios(
	entry: TranscriptEntryLike | { type: string },
): AudioContent[] | undefined {
	if (entry.type === "message" && "message" in entry) return messageAudios(entry.message);
	if (entry.type === "custom_message" && "content" in entry)
		return messageAudios(transcriptEntryMessage(entry));
	return undefined;
}

/** `restored` with the clips of the raw queued message it was made from. */
export function withAudios(
	restored: RestoredQueuedMessage,
	raw: AgentMessage | undefined,
): RestoredQueuedMessage {
	const audios = messageAudios(raw);
	return audios ? { ...restored, audios } : restored;
}
