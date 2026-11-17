// Pure slice for /btw. Holds only the state shapes, their initial values,
// the payload normalizers and the reducers core event handlers call, so
// state.ts and chat.ts never import the btw UI or actions.

import type { BtwInjectState } from "../../text/btw-inject";

// ---------------------------------------------------------------------------
// Saved side questions as the session answers them (btwList, btwPage,
// btw_record frames). Normalized from untrusted payloads, never thrown.
// ---------------------------------------------------------------------------

export type BtwTurnStatus = "running" | "complete" | "cancelled" | "error" | "interrupted";

export interface BtwTurnView {
	question: string;
	answer: string;
	status: BtwTurnStatus;
	createdAt: number;
	updatedAt: number;
	error?: string;
	inject?: BtwInjectState;
}

export interface BtwRecordView extends BtwTurnView {
	id: string;
	leafId: string | null;
	/** Heads a topic a command asked (`/sitrep`) instead of its question. */
	title?: string;
	followUps?: BtwTurnView[];
}

const TURN_STATUSES: ReadonlyArray<BtwTurnStatus> = [
	"running",
	"complete",
	"cancelled",
	"error",
	"interrupted",
];

const INJECT_STATES: ReadonlyArray<BtwInjectState> = ["pending", "sending", "sent"];

export function asBtwObject(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

export function normalizeBtwTurn(value: unknown): BtwTurnView | null {
	const record = asBtwObject(value);
	if (!record || typeof record.question !== "string" || typeof record.answer !== "string") {
		return null;
	}
	const status =
		typeof record.status === "string" &&
		(TURN_STATUSES as ReadonlyArray<string>).includes(record.status)
			? (record.status as BtwTurnStatus)
			: "error";
	const turn: BtwTurnView = {
		question: record.question,
		answer: record.answer,
		status,
		createdAt: typeof record.createdAt === "number" ? record.createdAt : 0,
		updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0,
	};
	if (typeof record.error === "string" && record.error) turn.error = record.error;
	if ((INJECT_STATES as ReadonlyArray<unknown>).includes(record.inject)) {
		turn.inject = record.inject as BtwInjectState;
	}
	return turn;
}

export function normalizeBtwRecord(value: unknown): BtwRecordView | null {
	const turn = normalizeBtwTurn(value);
	const record = asBtwObject(value);
	if (!turn || !record || typeof record.id !== "string" || !record.id) return null;
	const view: BtwRecordView = {
		...turn,
		id: record.id,
		leafId: typeof record.leafId === "string" ? record.leafId : null,
	};
	if (typeof record.title === "string" && record.title) view.title = record.title;
	if (Array.isArray(record.followUps)) {
		const turns: BtwTurnView[] = [];
		for (const item of record.followUps) {
			const followUp = normalizeBtwTurn(item);
			if (followUp) turns.push(followUp);
		}
		if (turns.length > 0) view.followUps = turns;
	}
	return view;
}

/** The newest turn of a record: its last follow-up, else the record itself. */
export function latestBtwTurn(record: BtwRecordView): BtwTurnView {
	return record.followUps?.at(-1) ?? record;
}

/** A record's turns in order: the record itself, then its follow-ups. */
export function btwTurnsOf(record: BtwRecordView): BtwTurnView[] {
	return [record, ...(record.followUps ?? [])];
}

// ---------------------------------------------------------------------------
// Transcript notes: the saved side questions the transcript shows where they
// were asked. The transcript item is a placement marker only (never patched);
// the note's record and fold state live here, written in place.
// ---------------------------------------------------------------------------

/** A side question's note in the transcript; `open` is whether it shows its thread (new notes open, restored ones fold). */
export interface BtwNote {
	record: BtwRecordView;
	open: boolean;
}

/** Where a note sits in the transcript: the stream draws `state.btwNotes[recordId]` here. */
export type BtwNoteItem = { kind: "btw"; id: number; recordId: string };

export interface BtwNotesState {
	notes: Record<string, BtwNote>;
	/** The attached session's notes were read once: a record frame for an unknown record is a new question. */
	loaded: boolean;
}

export function createBtwNotesState(): BtwNotesState {
	return { notes: {}, loaded: false };
}

/**
 * /btw side-panel session. streamId routes ephemeral_delta frames to this
 * panel; the panel never appears in the transcript.
 */
export interface BtwState {
	question: string;
	reply: string;
	streaming: boolean;
	streamId: number;
	error?: string;
}

export function createBtwState(): BtwState | null {
	return null;
}

/**
 * ephemeral_delta frame: route by streamId, ignore stale frames from a
 * superseded question. Coalesced into the rAF flush by streamId (frames
 * append); `flushBtwEphemeral` re-checks that this stream is still the panel's
 * live one.
 */
export function applyBtwEphemeralDelta(
	btw: BtwState | null,
	frame: { id: number; text: string },
	pending: Map<number, string>,
	scheduleFlush: () => void,
): void {
	if (btw?.streaming && frame.id === btw.streamId) {
		const prev = pending.get(frame.id);
		pending.set(frame.id, prev === undefined ? frame.text : prev + frame.text);
		scheduleFlush();
	}
}

/**
 * rAF flush of buffered ephemeral deltas: appends the live stream's text to
 * the panel reply through `appendReply`, then drops everything buffered for a
 * superseded or closed stream.
 */
export function flushBtwEphemeral(
	btw: BtwState | null,
	pending: Map<number, string>,
	appendReply: (text: string) => void,
): void {
	const streamId = btw?.streaming ? btw.streamId : undefined;
	const text = streamId === undefined ? undefined : pending.get(streamId);
	if (text !== undefined && streamId !== undefined) {
		pending.delete(streamId);
		appendReply(text);
	}
	// Frames buffered for a superseded/closed stream never apply.
	pending.clear();
}
