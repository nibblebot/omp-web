import { produce, unwrap } from "solid-js/store";
import { placeBtwNotes } from "../chat/btw-notes";
import { setState, state, type ChatItem } from "../state";
import { nextChatId, pushItem } from "./chat";
import {
	btwTurnsOf,
	createBtwNotesState,
	latestBtwTurn,
	normalizeBtwRecord,
	type BtwNote,
	type BtwRecordView,
} from "./slices/btw";
import { call, pushDebug } from "./transport";

/**
 * The transcript's /btw notes: the saved side questions of the attached session, shown where
 * they were asked. The session keeps no transcript entry for a side question, so the notes
 * come from two places: `btwList` (asked with `onBranch`) when a history loads, and the
 * session's `btw_record` / `ephemeral_delta` frames while a question runs, so every tab and a
 * reload see the same notes. This module is the reducer side core code calls (state.ts); the
 * actions a note offers are in btw-note-actions.ts.
 */

/** Records the live frames named since the last read began: a read that started earlier does not know them, so it must not drop them. */
let framed = new Set<string>();
/** Bumped by every read and reset; an answer of an older one is dropped. */
let readEpoch = 0;
/** Answer text buffered for the next flush, by record id (frames append). */
const pendingDeltas = new Map<string, string>();
let flushScheduled = false;

/** Every note's record, for placing notes into a transcript. */
function noteRecords(): BtwRecordView[] {
	return Object.values(unwrap(state.btwNotes.notes)).map((note) => note.record);
}

/**
 * A just-built history with the notes placed in. A history load resets the item ids, so the
 * notes get fresh ones after the history's own (the same ones each load of an unchanged
 * transcript, which keeps its cards mounted).
 */
export function withBtwNotes(items: ChatItem[]): ChatItem[] {
	return state.btwNotes.loaded ? placeBtwNotes(items, noteRecords(), nextChatId) : items;
}

/**
 * A running answer keeps the text already streamed: a record read while it runs holds none
 * (the session saves a turn when it starts and when it settles), so replacing the note's
 * record with it would blank the answer.
 */
function keepStreamedAnswer(
	incoming: BtwRecordView,
	existing: BtwRecordView | undefined,
): BtwRecordView {
	if (!existing) return incoming;
	const turns = btwTurnsOf(incoming);
	const before = btwTurnsOf(existing);
	if (turns.length !== before.length) return incoming;
	const latest = latestBtwTurn(incoming);
	const streamed = latestBtwTurn(existing);
	if (latest.status !== "running" || streamed.status !== "running") return incoming;
	if (streamed.answer.length <= latest.answer.length) return incoming;
	return incoming.followUps?.length
		? {
				...incoming,
				followUps: [...incoming.followUps.slice(0, -1), { ...latest, answer: streamed.answer }],
			}
		: { ...incoming, answer: streamed.answer };
}

function storeRecord(record: BtwRecordView, open: boolean): void {
	const existing = state.btwNotes.notes[record.id];
	const note: BtwNote = {
		record: keepStreamedAnswer(record, existing && unwrap(existing).record),
		open: existing?.open ?? open,
	};
	setState("btwNotes", "notes", record.id, note);
}

/**
 * A `btw_record` frame: the record's latest saved state. A question this tab has not seen
 * becomes a new note at the transcript's end (open: it was asked just now); every later
 * state replaces the note's record in place, so the card follows the answer to its end.
 */
export function applyBtwRecordFrame(frame: { record: unknown }): void {
	const record = normalizeBtwRecord(frame.record);
	if (!record) return;
	// The saved record supersedes text still waiting for a flush.
	pendingDeltas.delete(record.id);
	framed.add(record.id);
	const known = state.btwNotes.notes[record.id] !== undefined;
	storeRecord(record, true);
	// Before the notes were read, the read places this one with the rest.
	if (!known && state.btwNotes.loaded) {
		pushItem({ kind: "btw", id: nextChatId(), recordId: record.id });
	}
}

/** An `ephemeral_delta` frame that names its record: more answer text for the note, coalesced into one write per frame of the page. */
export function applyBtwNoteDelta(recordId: string, text: string): void {
	if (!text || state.btwNotes.notes[recordId] === undefined) return;
	pendingDeltas.set(recordId, (pendingDeltas.get(recordId) ?? "") + text);
	if (flushScheduled) return;
	flushScheduled = true;
	// Bun's test environment has no rAF; a microtask lands the write there.
	if (typeof requestAnimationFrame === "function") requestAnimationFrame(flushNoteDeltas);
	else queueMicrotask(flushNoteDeltas);
}

function flushNoteDeltas(): void {
	flushScheduled = false;
	for (const [recordId, text] of pendingDeltas) {
		const note = state.btwNotes.notes[recordId];
		if (!note || latestBtwTurn(note.record).status !== "running") continue;
		const followUps = note.record.followUps;
		if (followUps?.length) {
			setState(
				"btwNotes",
				"notes",
				recordId,
				"record",
				"followUps",
				followUps.length - 1,
				"answer",
				(answer) => answer + text,
			);
		} else {
			setState("btwNotes", "notes", recordId, "record", "answer", (answer) => answer + text);
		}
	}
	pendingDeltas.clear();
}

/**
 * Read the attached session's notes (`btwList` with `onBranch`: the topics asked on its
 * current branch) and place them into the transcript. A note the session no longer lists
 * (another branch now, a new session) leaves; notes restored here start folded. The notes of
 * a session process that predates the call stay as they are.
 */
export function loadBtwNotes(): void {
	const epoch = ++readEpoch;
	framed = new Set();
	void call("btwList", [{ limit: 200, onBranch: true }])
		.then((data) => {
			if (epoch !== readEpoch) return;
			const list = (data as { records?: unknown } | null)?.records;
			const records: BtwRecordView[] = [];
			for (const raw of Array.isArray(list) ? list : []) {
				const record = normalizeBtwRecord(raw);
				if (record) records.push(record);
			}
			const listed = new Set(records.map((record) => record.id));
			setState(
				"btwNotes",
				"notes",
				produce((notes) => {
					for (const id of Object.keys(notes)) {
						if (!listed.has(id) && !framed.has(id)) delete notes[id];
					}
				}),
			);
			for (const record of records) storeRecord(record, false);
			setState("btwNotes", "loaded", true);
			const shown = unwrap(state.items);
			const placed = placeBtwNotes(shown, noteRecords(), nextChatId);
			if (placed !== shown) setState("items", placed);
		})
		.catch((error: unknown) => {
			if (epoch !== readEpoch) return;
			pushDebug("warn", "transport", `BTW notes not loaded: ${String(error)}`);
		});
}

/** Forget every note (another session is attached). */
export function clearBtwNotes(): void {
	readEpoch++;
	framed = new Set();
	pendingDeltas.clear();
	setState("btwNotes", createBtwNotesState());
}

/** Fold a note to its heading, or open its thread. */
export function setBtwNoteOpen(recordId: string, open: boolean): void {
	if (state.btwNotes.notes[recordId] !== undefined) {
		setState("btwNotes", "notes", recordId, "open", open);
	}
}
