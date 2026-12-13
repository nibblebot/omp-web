// `/handoff --local` (SDK 19.5.0) saves a model-free continuation brief beside
// the session journal and prints its host path. The web keeps that path from
// the session's own notice so the browser can save the file through the
// realpath-jailed download route; the browser never sends a path.
//
// The notice shape is the SDK's `saveLocalHandoff` output
// (pi-coding-agent slash-commands/builtin-lifecycle.ts): a first line
// `Local handoff: <file>` then the review advice. A wording change only loses
// the download action; the notice itself still renders.

/** The first line the SDK's saved-handoff notice prints, before the host path. */
const LOCAL_HANDOFF_PREFIX = "Local handoff: ";

/**
 * The brief path the SDK's saved-handoff notice names, or null for any other
 * text (including the "No recorded task to hand off." answer).
 */
export function localHandoffBriefPath(message: string): string | null {
	const [firstLine = ""] = message.split("\n", 1);
	if (!firstLine.startsWith(LOCAL_HANDOFF_PREFIX)) return null;
	const path = firstLine.slice(LOCAL_HANDOFF_PREFIX.length).trim();
	return path === "" ? null : path;
}
