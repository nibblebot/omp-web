/**
 * Sending a message while the ask tool's form waits skips the form (SDK 19.0.0): the message
 * steers into the running turn, the session closes the form, and the model gets the answers
 * given so far with the interruption. The composer warns before that happens, with the SDK's
 * wording (`ASK_SKIP_NOTICE` in its extension UI controller).
 */

import { parseInput } from "./commands";

export const ASK_SKIP_NOTICE = "Sending your message skips these questions";

/**
 * Whether sending the composer's draft with Enter skips the request shown above it: only the
 * ask tool's form (`formDialog`) gives way to a message, and only a plain one does, which
 * reaches the agent as the user's (text, attachments alone, or `-> ` steering). A `/` command,
 * a `!`/`$` shell or python run, a `=> ` follow-up (queued for the turn's end) and any other
 * composer sigil leave the form waiting, as does an empty draft.
 */
export function draftSkipsAsk(
	request: { method: string } | null,
	draft: { text: string; attachments: boolean },
): boolean {
	if (request?.method !== "formDialog") return false;
	const text = draft.text.trim();
	if (text === "") return draft.attachments;
	const parsed = parseInput(text);
	if (parsed.kind === "text") return true;
	return (
		parsed.kind === "queue" && parsed.steering && (parsed.text.trim() !== "" || draft.attachments)
	);
}
