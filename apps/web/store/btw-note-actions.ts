import { setState, state } from "../state";
import { copyText } from "../text/clipboard";
import { followUpBtw } from "./btw";
import { btwInjectFailure, injectBtw, selectBtwRecord, stopBtwTurn } from "./btw-history";
import { asBtwObject, latestBtwTurn } from "./slices/btw";
import { pushToast } from "./toasts";
import { call, isSessionSwitchSupersession } from "./transport";

/**
 * What a transcript note's buttons do: each is the session's own side-question call (the same
 * ones the /btw sheet makes), with its outcome reported as a toast, since the note has no
 * status line of its own. The notes themselves are kept by btw-notes.ts.
 */

/** Whether a side question is answering now: the session runs one at a time. */
export function btwBusy(): boolean {
	return (
		state.btw?.streaming === true ||
		Object.values(state.btwNotes.notes).some(
			(note) => latestBtwTurn(note.record).status === "running",
		)
	);
}

/** Ask a follow-up in the note's thread. */
export function followUpNote(recordId: string, question: string): void {
	followUpBtw(recordId, question);
}

/** Stop the note's running answer; the saved turns stay, the running one settles as cancelled. */
export function stopNote(recordId: string): void {
	stopBtwTurn(recordId);
}

/** Copy the note's answer: the session resolves the text (its latest non-blank answer). */
export async function copyNote(recordId: string): Promise<void> {
	try {
		const data = await call("btwCopy", [recordId]);
		const text = asBtwObject(data)?.text;
		if (typeof text !== "string" || !text) {
			pushToast("Nothing to copy: this side question has no answer text yet.");
			return;
		}
		pushToast(
			(await copyText(text))
				? "Copied the answer to the clipboard."
				: "Copy failed: the clipboard is unavailable here.",
		);
	} catch (error) {
		if (!isSessionSwitchSupersession(error))
			pushToast(`Could not copy the answer: ${String(error)}`);
	}
}

/** Send the note's steering prompt to the main session; a refusal is reported and the same call retries. */
export async function injectNote(recordId: string): Promise<void> {
	if (await injectBtw(recordId)) return;
	const failure = btwInjectFailure();
	if (failure) pushToast(`Not sent: ${failure.message}`);
}

/**
 * Branch a new session from the note's question and answer. The session says first whether the
 * answer can still branch (one turn, held by this session, no turn running, same leaf).
 */
export async function branchNote(recordId: string): Promise<void> {
	try {
		const preview = asBtwObject(await call("btwPromotePreview", [recordId]));
		if (preview?.eligible !== true) {
			const reason = typeof preview?.reason === "string" ? preview.reason : "it cannot branch";
			pushToast(`Cannot branch this side question: ${reason}.`);
			return;
		}
		const result = asBtwObject(await call("btwPromote", [recordId], 60_000));
		pushToast(
			result?.cancelled === true
				? "A session hook cancelled the branch; the session is unchanged."
				: "Branched into a new session from this side question.",
		);
	} catch (error) {
		if (!isSessionSwitchSupersession(error))
			pushToast(`Cannot branch this side question: ${String(error)}`);
	}
}

/** Open the note's thread in the /btw history sheet. */
export function openNoteInHistory(recordId: string): void {
	selectBtwRecord(recordId);
	setState("modal", "btw");
}
