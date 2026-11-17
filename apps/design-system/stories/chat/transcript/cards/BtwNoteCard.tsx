import { BtwNoteCard } from "../../../../../web/components/chat/transcript/cards/BtwNoteCard";
import { setState } from "../../../../../web/state";
import type { BtwRecordView } from "../../../../../web/store/slices/btw";
import { injectBtw } from "../../../../../web/store/btw-history";
import { answerBtwHistory, btwHistoryRecords } from "../../../../fixtures/dialogs";
import { defineStory } from "../../../../registry";

const record = (id: string): BtwRecordView => btwHistoryRecords.find((r) => r.id === id)!;

/** Show one saved side question as a note of the attached session, with the session calls its buttons make answered. */
const note = (value: BtwRecordView, open: boolean, refusal?: string) => () => {
	answerBtwHistory(refusal);
	setState("btwNotes", { loaded: true, notes: { [value.id]: { record: value, open } } });
};

const item = (value: BtwRecordView) => ({ kind: "btw" as const, id: 1, recordId: value.id });

const streaming: BtwRecordView = {
	...record("btw_43"),
	answer: "The handoff anchor is the entry the summary was written at, so the next turn",
};

const view = (value: BtwRecordView) => (
	<div class="ds-frame">
		<BtwNoteCard item={item(value)} />
	</div>
);

/**
 * A side question (/btw) in the transcript, where it was asked: folded to one line, or open with
 * its thread and actions. The note reads the attached session's saved record, so each variant
 * seeds that record (what a `btw_record` frame or the attach's read leaves) and the session
 * answers the calls its buttons make.
 */
export default defineStory({
	id: "chat-transcript-cards-btw-note-card",
	title: "BtwNoteCard",
	component: {
		file: "apps/web/components/chat/transcript/cards/BtwNoteCard.tsx",
		export: "BtwNoteCard",
	},
	variants: [
		{
			name: "Folded",
			description:
				"A note restored with the transcript: the question and its status on one line; a click opens the thread.",
			seed: note(record("btw_41"), false),
			render: () => view(record("btw_41")),
		},
		{
			name: "Answered",
			description:
				"One answered question, open: follow up, copy, branch a session from it, or open it in the history sheet.",
			seed: note(record("btw_41"), true),
			render: () => view(record("btw_41")),
		},
		{
			name: "Streaming",
			description:
				"The answer is being written: Stop replaces Follow up, and a cursor trails the text.",
			seed: note(streaming, true),
			render: () => view(streaming),
		},
		{
			name: "Follow-ups",
			description:
				"A thread of several turns. Branch is gone (only a single answered question can branch).",
			seed: note(record("btw_42"), true),
			render: () => view(record("btw_42")),
		},
		{
			name: "Steering prompt pending",
			description:
				"The answer drafted a prompt for the main session: Send injects it into the main conversation.",
			seed: note(record("btw_45"), true),
			render: () => view(record("btw_45")),
		},
		{
			name: "Steering prompt sent",
			description:
				"The main session admitted the prompt: the block turns green and cannot be sent again.",
			seed: note(record("btw_46"), true),
			render: () => view(record("btw_46")),
		},
		{
			name: "Steering prompt refused",
			description:
				"The session dropped the send: the block is pending again with the reason and Retry.",
			seed: () => {
				note(record("btw_45"), true, "Prompt dropped before provider dispatch.")();
				void injectBtw("btw_45");
			},
			render: () => view(record("btw_45")),
		},
		{
			name: "Interrupted",
			description: "The session restarted while the question ran: the note keeps what was saved.",
			seed: note(record("btw_44"), true),
			render: () => view(record("btw_44")),
		},
	],
});
