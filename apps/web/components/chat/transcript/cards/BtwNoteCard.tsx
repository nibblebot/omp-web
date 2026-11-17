import { For, Show, createSignal, type Component } from "solid-js";
import { state } from "../../../../state";
import {
	branchNote,
	btwBusy,
	copyNote,
	followUpNote,
	openNoteInHistory,
	stopNote,
} from "../../../../store/btw-note-actions";
import { setBtwNoteOpen } from "../../../../store/btw-notes";
import {
	btwInjectFailure,
	btwInjectKey,
	btwInjecting,
	injectBtw,
} from "../../../../store/btw-history";
import { btwTurnsOf, latestBtwTurn, type BtwNoteItem } from "../../../../store/slices/btw";
import { btwInjectDisplay } from "../../../../text/btw-inject";
import { BtwTurn, btwStatusLabel } from "../../../requests/BtwTurn";

/**
 * A side question (/btw) in the transcript, where it was asked. Folded it shows the question
 * and how it stands; open it shows the thread, streaming while the answer is written, with
 * the actions the session offers on it: follow up (another side question in the same
 * thread), copy the answer, branch a session from it (a single answered turn), send its
 * steering prompt to the main session, stop a running answer, or open it in the history
 * sheet. The record is the session's saved one (`state.btwNotes`); the card never keeps a
 * copy, so every tab and a reload show the same note.
 */
export const BtwNoteCard: Component<{ item: BtwNoteItem }> = (props) => {
	const note = () => state.btwNotes.notes[props.item.recordId];
	const [asking, setAsking] = createSignal(false);
	const [draft, setDraft] = createSignal("");

	const submit = (): void => {
		const text = draft().trim();
		if (!text || btwBusy()) return;
		followUpNote(props.item.recordId, text);
		setDraft("");
		setAsking(false);
	};

	return (
		<Show when={note()}>
			{(current) => {
				const record = () => current().record;
				const latest = () => latestBtwTurn(record());
				const running = () => latest().status === "running";
				const turns = () => btwTurnsOf(record());
				const complete = () => latest().status === "complete";
				const injectOf = (index: number) => {
					const key = btwInjectKey(record().id, index);
					return btwInjectDisplay(turns()[index]?.inject, {
						sending: btwInjecting().has(key),
						failed: btwInjectFailure()?.key === key,
					});
				};
				return (
					<section
						class="btw-note"
						classList={{ "btw-note-running": running() }}
						aria-label="Side question"
					>
						<button
							type="button"
							class="btw-note-head"
							aria-expanded={current().open}
							onClick={() => setBtwNoteOpen(record().id, !current().open)}
						>
							<span class="btw-note-label">Side question</span>
							<span class="btw-note-title">{record().title ?? record().question}</span>
							<span class="btw-note-status">{btwStatusLabel(latest().status)}</span>
						</button>
						<Show when={current().open}>
							<div class="btw-note-body">
								<For each={turns()}>
									{(turn, index) => (
										<BtwTurn
											question={turn.question}
											answer={turn.answer}
											status={turn.status}
											error={turn.error}
											streaming={index() === turns().length - 1 && running()}
											inject={injectOf(index())}
											failure={
												btwInjectFailure()?.key === btwInjectKey(record().id, index())
													? btwInjectFailure()?.message
													: undefined
											}
											onSend={() => void injectBtw(record().id)}
										/>
									)}
								</For>
								<Show when={asking() && !running()}>
									<form
										class="btw-compose btw-note-compose"
										onSubmit={(event) => {
											event.preventDefault();
											submit();
										}}
									>
										<textarea
											class="btw-input"
											rows={2}
											aria-label="Follow-up side question"
											placeholder="Follow up on this side question…"
											value={draft()}
											onInput={(event) => setDraft(event.currentTarget.value)}
											onKeyDown={(event) => {
												if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) submit();
												if (event.key === "Escape") setAsking(false);
											}}
											autocomplete="off"
											ref={(el) => queueMicrotask(() => el.focus())}
										/>
										<button
											type="submit"
											class="btw-action btw-send"
											disabled={btwBusy() || !draft().trim()}
										>
											Ask
										</button>
									</form>
								</Show>
								<div class="btw-actions btw-note-actions">
									<Show
										when={running()}
										fallback={
											<button
												type="button"
												class="btw-action"
												aria-pressed={asking()}
												disabled={btwBusy()}
												title={btwBusy() ? "Another side question is still answering." : undefined}
												onClick={() => setAsking(!asking())}
											>
												Follow up
											</button>
										}
									>
										<button type="button" class="btw-action" onClick={() => stopNote(record().id)}>
											Stop
										</button>
									</Show>
									<button
										type="button"
										class="btw-action"
										onClick={() => void copyNote(record().id)}
									>
										Copy
									</button>
									<Show when={complete() && !record().followUps?.length}>
										<button
											type="button"
											class="btw-action"
											title="Start a new session from this question and answer."
											onClick={() => void branchNote(record().id)}
										>
											Branch
										</button>
									</Show>
									<button
										type="button"
										class="btw-action"
										onClick={() => openNoteInHistory(record().id)}
									>
										History
									</button>
								</div>
							</div>
						</Show>
					</section>
				);
			}}
		</Show>
	);
};
