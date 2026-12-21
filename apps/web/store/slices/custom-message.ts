// Pure slice for displayable custom messages that have no card of their own:
// what an extension shows with `pi.sendMessage({ display: true })`, and the
// session's own displayable notices (a session transfer, say). Holds the
// transcript item type and the message parser that core event handlers and the
// history builder call, so state.ts and chat.ts never import the card.

import { isRecord } from "#lib/wire/type-guards";
import { ASYNC_RESULT_TYPE } from "../../chat/background-job";
import { ADVISOR_TYPE } from "./advisor";
import { IRC_INCOMING_TYPE } from "./agent-message";
import { COLLAB_PROMPT_TYPE } from "./collab";
import { ASYNC_NOTIFY_TYPE } from "./job-notify";

/**
 * The type of a `/btw` steering prompt sent to the main session (the SDK's
 * `BTW_INJECT_MESSAGE_TYPE`, 19.8.2): attributed to the user, drawn by the generic
 * card as `btw → main` instead of its type.
 */
export const BTW_INJECT_TYPE = "btw-inject";

/** A displayable custom message: its type as the label, its text as Markdown. */
export type CustomMessageItem = {
	kind: "customMessage";
	id: number;
	/** The sender's `customType`. */
	customType: string;
	/** The message's text parts, joined; images are not drawn. */
	text: string;
	/** Shown and saved, never sent to the model (`excludeFromContext`, SDK 19.0.0). */
	excludedFromContext: boolean;
};

/**
 * Displayable types the generic card never draws. Each one is a type the SDK (or
 * this app's session) marks `display: true` that the web draws on its own card,
 * shows elsewhere, or keeps out of the transcript on purpose; every other
 * displayable type, an extension's included, gets the generic card. Built from
 * the `display: true` sites and `*_MESSAGE_TYPE` constants of the pinned SDK.
 */
const NO_GENERIC_CARD: ReadonlySet<string> = new Set([
	// Their own cards: AdvisorCard, AgentMessageCard, GuestPromptCard, JobNotifyCard.
	ADVISOR_TYPE,
	IRC_INCOMING_TYPE,
	COLLAB_PROMPT_TYPE,
	ASYNC_NOTIFY_TYPE,
	// Settles the tool card parked on the job it reports (chat/background-job.ts).
	ASYNC_RESULT_TYPE,
	// A daemon's exit: the Activities panel's Daemons section reports it.
	"launch-completion",
	// IRC traffic between other agents, which the TUI draws as cards; the web shows
	// only messages sent to this session.
	"irc:relay",
	"irc:autoreply",
	"irc:workpool",
	// A `/skill:` invocation: its body is the skill file the model reads.
	"skill-prompt",
	// `/tan`'s dispatch breadcrumb, a model-facing notice; the job shows in Activities.
	"background-tan-dispatch",
	// A request the live voice model delegated (the web has no voice mode).
	"live-delegation",
	// The placeholder a collab guest gets for an entry too large to replicate.
	"collab-entry-too-large",
	// A model-facing notice the TUI folds into the edit cards it belongs to.
	"lsp-late-diagnostic",
	// A handoff document from before handoffs became compaction summaries (CompactionCard).
	"handoff",
]);

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((part) =>
			isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : [],
		)
		.join("\n");
}

/**
 * The card fields of a displayable custom message without a card of its own
 * (`role: "custom"`, or a legacy `hookMessage`, with `display: true`), or null
 * for any other message. Mirrors the TUI's `CustomMessageComponent`: the type is
 * the label and the text parts are the body.
 */
export function customMessageOf(message: unknown): Omit<CustomMessageItem, "kind" | "id"> | null {
	if (!isRecord(message) || (message.role !== "custom" && message.role !== "hookMessage"))
		return null;
	const { customType } = message;
	if (message.display !== true || typeof customType !== "string" || customType === "") return null;
	if (NO_GENERIC_CARD.has(customType)) return null;
	return {
		customType,
		text: textOf(message.content),
		excludedFromContext: message.excludeFromContext === true,
	};
}
