import {
	createMemo,
	createSignal,
	For,
	onCleanup,
	onMount,
	Show,
	type Component,
	type JSX,
} from "solid-js";
import { cancelUiRequest, sendUiResponse } from "../../state";
import { dropUiGiven, reportUiGiven } from "../../store/modals";
import {
	buildGiven,
	buildSubmit,
	clearOther,
	initialFormState,
	inputType,
	isImageDataUri,
	isOptionChosen,
	isOtherActive,
	noteImages,
	referencedImages,
	removeNoteImage,
	removeOtherImage,
	removeTextImage,
	setChecked,
	setNote,
	setOther,
	spansText,
	toggleOption,
	validateForm,
	type CardState,
	type ChoiceState,
	type DeckState,
	type FormState,
	type TextState,
} from "../../prompt/ask-form";
import type { ClipboardImage } from "../../prompt/ask-note-paste";
import { isImeKey } from "../../prompt/key-input";
import {
	formFields,
	UI_FORM_NOTE_MAX_LENGTH,
	type UiFormBlock,
	type UiFormChoiceField,
	type UiFormDecline,
	type UiFormField,
	type UiFormNoteImage,
	type UiFormParams,
	type UiFormSpan,
	type UiFormTextField,
} from "#lib/wire/ask-form";
import { PencilIcon, XIcon } from "../ui/icons";
import { MermaidDiagram } from "../ui/MermaidDiagram";

/** Longest textarea the form draws (rows); a taller `rows` scrolls. */
const MAX_TEXTAREA_ROWS = 12;
/** How far a pointer drag must go before it decides a deck card. */
const SWIPE_DISTANCE = 56;
/** How long a decided deck card flies out before the next one shows. */
const LEAVE_MS = 180;

/** What every field of one form shares: the request id, working state and per-field warnings. */
interface FormContext {
	id: string;
	/** Free-text answers take pasted images (the request's `acceptImages`). */
	acceptImages: boolean;
	state: () => FormState;
	errors: () => Record<number, string>;
	update: (field: UiFormField, next: ChoiceState | TextState) => void;
}

/** The image items of a paste, taken while the event runs (`getAsFile` works only then). */
function clipboardImageItems(e: ClipboardEvent): ClipboardImage[] {
	return [...(e.clipboardData?.items ?? [])]
		.filter((item) => item.type.startsWith("image/"))
		.map((item) => ({ type: item.type, file: item.getAsFile() }));
}

/** Inline text with the form's emphasis; hard line breaks show through `pre-line`. */
const Spans: Component<{ spans: UiFormSpan[] }> = (props) => (
	<For each={props.spans}>
		{(span) => {
			switch (span.style) {
				case "code":
					return <code>{span.text}</code>;
				case "strong":
					return <strong>{span.text}</strong>;
				case "em":
					return <em>{span.text}</em>;
				case "mark":
					return <mark>{span.text}</mark>;
				default:
					return span.text;
			}
		}}
	</For>
);

/** Label of a field's control: its own label, else nothing (the surrounding text is its question). */
const FieldLabel: Component<{ field: UiFormField }> = (props) => (
	<Show when={spansText(props.field.label).trim() !== ""}>
		<span class="ask-form-label">
			<Spans spans={props.field.label} />
			<Show when={props.field.required}>
				<span class="ask-form-required" aria-hidden="true">
					*
				</span>
			</Show>
		</span>
	</Show>
);

/** An option's label; an empty one shows its value. */
const optionLabel = (spans: UiFormSpan[], value: string): string =>
	spansText(spans).trim() || value;

/**
 * Thumbnails of the images pasted into one answer, each numbered as its `[Image #N]` marker
 * names it. An image whose marker was deleted dims and says it is not sent. The remove
 * button drops that image and its marker.
 */
const ImageTray: Component<{
	label: string;
	images: readonly UiFormNoteImage[];
	referenced: ReadonlySet<number>;
	onRemove: (index: number) => void;
}> = (props) => (
	<div class="image-tray ask-form-note-images" role="group" aria-label={props.label}>
		<For each={props.images}>
			{(image, i) => (
				<span
					class="image-thumb ask-form-note-image"
					classList={{ unused: !props.referenced.has(i() + 1) }}
					title={
						props.referenced.has(i() + 1)
							? undefined
							: "Not sent: its marker is no longer in the answer"
					}
				>
					<img
						src={`data:${image.mimeType};base64,${image.data}`}
						alt={`Image ${i() + 1}`}
						decoding="async"
					/>
					<span class="ask-form-note-image-label">#{i() + 1}</span>
					<button
						type="button"
						class="image-remove"
						aria-label={`Remove image ${i() + 1}`}
						onClick={() => props.onRemove(i())}
					>
						<XIcon />
					</button>
				</span>
			)}
		</For>
	</div>
);

/**
 * One option's note, kept the way the SDK's TUI dialog keeps them: a Note button on a
 * chosen option of a named field opens a text box under the option row, and the note
 * goes with the answer while the option stays chosen. A note left on an option that is
 * no longer chosen stays visible as a draft and is not sent. Esc in the box returns to
 * the button without cancelling the form; an empty box closes. `standalone` rows (under
 * a select) exist only while there is a note to offer; option rows always draw their
 * `children`. When the form accepts images, pasting one into the box adds it as an
 * `[Image #N]` marker in the text plus a thumbnail below; deleting the marker, or the
 * thumbnail's remove button, drops the image (an image without its marker is not sent).
 */
const OptionNote: Component<{
	ctx: FormContext;
	field: UiFormChoiceField;
	option: number;
	label: string;
	standalone?: boolean;
	children: JSX.Element;
}> = (props) => {
	const choice = () => props.ctx.state()[props.field.index] as ChoiceState;
	const text = () => choice().notes[props.option] ?? "";
	const chosen = () => isOptionChosen(props.field, choice(), props.option);
	const offered = () => props.field.name !== "" && (chosen() || text() !== "");
	const images = () => noteImages(choice(), props.option);
	const referenced = () => referencedImages(text(), images().length);
	const [open, setOpen] = createSignal(false);
	const [pasteError, setPasteError] = createSignal<string>();
	const editing = () => offered() && (open() || text() !== "");
	const editorId = `ask-form-${props.ctx.id}-${props.field.index}-note-${props.option}`;
	let toggle: HTMLButtonElement | undefined;
	let editor: HTMLTextAreaElement | undefined;
	return (
		<Show when={!props.standalone || offered()}>
			<div class="ask-form-option-row">
				{props.children}
				<Show when={offered()}>
					<button
						ref={toggle}
						type="button"
						class="ask-form-note-toggle"
						classList={{ noted: text().trim() !== "" }}
						aria-label={`${text() === "" ? "Add" : "Edit"} note on ${props.label}`}
						aria-expanded={editing()}
						aria-controls={editorId}
						onClick={() => {
							if (editing() && text() === "") {
								setOpen(false);
								return;
							}
							setOpen(true);
							editor?.focus();
						}}
					>
						<PencilIcon />
						Note
					</button>
				</Show>
			</div>
			<Show when={editing()}>
				<div class="ask-form-note">
					<textarea
						ref={editor}
						id={editorId}
						class="ask-form-input ask-form-note-input"
						aria-label={`Note on ${props.label}`}
						aria-describedby={chosen() ? undefined : `${editorId}-draft`}
						placeholder={
							props.ctx.acceptImages
								? "A note for the agent on this choice. Paste an image to add it."
								: "A note for the agent on this choice"
						}
						maxLength={UI_FORM_NOTE_MAX_LENGTH}
						rows={2}
						value={text()}
						onInput={(e) =>
							props.ctx.update(props.field, setNote(choice(), props.option, e.currentTarget.value))
						}
						onPaste={(e) => {
							if (!props.ctx.acceptImages) return;
							const items = clipboardImageItems(e);
							if (items.length === 0) return;
							// An image paste adds images; the browser must not insert anything else.
							e.preventDefault();
							setPasteError(undefined);
							const box = e.currentTarget;
							const selection = { start: box.selectionStart, end: box.selectionEnd };
							// The image reading and conversion code loads on the first image paste.
							void import("../../prompt/ask-note-paste")
								.then(({ pasteNoteImages }) =>
									pasteNoteImages(
										items,
										{
											field: props.field,
											option: props.option,
											state: props.ctx.state,
											apply: (next) => props.ctx.update(props.field, next),
										},
										selection,
									),
								)
								.then(({ caret, error }) => {
									setPasteError(error);
									box.setSelectionRange(caret, caret);
								})
								.catch(() => setPasteError("The image could not be added."));
						}}
						onKeyDown={(e) => {
							if (e.key !== "Escape" || isImeKey(e)) return;
							// Esc leaves the note, never the whole form.
							e.preventDefault();
							e.stopPropagation();
							setOpen(false);
							toggle?.focus();
						}}
					/>
					<Show when={images().length > 0}>
						<ImageTray
							label="Note images"
							images={images()}
							referenced={referenced()}
							onRemove={(index) => {
								props.ctx.update(props.field, removeNoteImage(choice(), props.option, index));
								editor?.focus();
							}}
						/>
					</Show>
					<Show when={pasteError()}>
						<span class="ask-form-error" role="alert">
							{pasteError()}
						</span>
					</Show>
					<Show when={!chosen()}>
						<span id={`${editorId}-draft`} class="ask-form-note-draft">
							Draft: sent only if this option is chosen
						</span>
					</Show>
				</div>
			</Show>
		</Show>
	);
};

/** The Other answer of a choice field: its text, pasted images and paste refusal. */
const OtherAnswer: Component<{
	ctx: FormContext;
	field: UiFormChoiceField;
	registerInput: (element: HTMLInputElement) => void;
}> = (props) => {
	const choice = () => props.ctx.state()[props.field.index] as ChoiceState;
	const [pasteError, setPasteError] = createSignal<string>();
	const images = () => choice().otherImages ?? [];
	return (
		<>
			<input
				ref={props.registerInput}
				class="ask-form-input"
				type="text"
				aria-label={`Other: ${props.field.question}`}
				placeholder="Other: type your own answer"
				autocomplete="off"
				enterkeyhint="done"
				value={choice().other}
				onInput={(e) =>
					props.ctx.update(props.field, setOther(props.field, choice(), e.currentTarget.value))
				}
				onPaste={(e) => {
					if (!props.ctx.acceptImages) return;
					const items = clipboardImageItems(e);
					if (items.length === 0) return;
					e.preventDefault();
					setPasteError(undefined);
					const box = e.currentTarget;
					const selection = {
						start: box.selectionStart ?? box.value.length,
						end: box.selectionEnd ?? box.value.length,
					};
					void import("../../prompt/ask-note-paste")
						.then(({ pasteOtherImages }) =>
							pasteOtherImages(
								items,
								{
									field: props.field,
									state: props.ctx.state,
									apply: (next) => props.ctx.update(props.field, next),
								},
								selection,
							),
						)
						.then(({ caret, error }) => {
							setPasteError(error);
							box.setSelectionRange(caret, caret);
						})
						.catch(() => setPasteError("The image could not be added."));
				}}
			/>
			<Show when={images().length > 0}>
				<ImageTray
					label="Other answer images"
					images={images()}
					referenced={referencedImages(choice().other, images().length)}
					onRemove={(index) => props.ctx.update(props.field, removeOtherImage(choice(), index))}
				/>
			</Show>
			<Show when={pasteError()}>
				<span class="ask-form-error" role="alert">
					{pasteError()}
				</span>
			</Show>
		</>
	);
};

const ChoiceControls: Component<{ ctx: FormContext; field: UiFormChoiceField }> = (props) => {
	const choice = () => props.ctx.state()[props.field.index] as ChoiceState;
	const name = () => `ask-form-${props.ctx.id}-${props.field.index}`;
	let otherInput!: HTMLInputElement;
	return (
		<Show
			when={!props.field.select}
			fallback={
				<>
					<select
						class="ask-form-input ask-form-select"
						multiple={props.field.multi}
						size={props.field.multi ? Math.min(props.field.options.length, 6) : undefined}
						aria-label={props.field.question}
						aria-required={props.field.required}
						onChange={(e) => {
							const picked = Array.from(e.currentTarget.selectedOptions, (o) =>
								Number(o.value),
							).filter((n) => Number.isInteger(n));
							props.ctx.update(props.field, setChecked(props.field, choice(), picked));
						}}
					>
						<Show when={!props.field.multi}>
							<option value="" selected={choice().checked.length === 0}>
								Select…
							</option>
						</Show>
						<For each={props.field.options}>
							{(option, i) => (
								<option
									value={i()}
									selected={choice().checked.includes(i())}
									disabled={option.disabled}
								>
									{optionLabel(option.label, option.value)}
								</option>
							)}
						</For>
					</select>
					<For each={props.field.options}>
						{(option, i) => (
							<OptionNote
								ctx={props.ctx}
								field={props.field}
								option={i()}
								label={optionLabel(option.label, option.value)}
								standalone
							>
								<span class="ask-form-note-option">{optionLabel(option.label, option.value)}</span>
							</OptionNote>
						)}
					</For>
				</>
			}
		>
			<div
				class="ask-form-group"
				role={props.field.multi ? "group" : "radiogroup"}
				aria-label={props.field.question}
				aria-required={props.field.required}
			>
				<For each={props.field.options}>
					{(option, i) => (
						<OptionNote
							ctx={props.ctx}
							field={props.field}
							option={i()}
							label={optionLabel(option.label, option.value)}
						>
							<label class="ask-form-option" classList={{ disabled: option.disabled }}>
								<input
									type={props.field.multi ? "checkbox" : "radio"}
									name={name()}
									checked={choice().checked.includes(i())}
									disabled={option.disabled}
									onChange={() =>
										props.ctx.update(props.field, toggleOption(props.field, choice(), i()))
									}
								/>
								<span class="ask-form-option-text">{optionLabel(option.label, option.value)}</span>
							</label>
						</OptionNote>
					)}
				</For>
				<Show when={props.field.other}>
					<div class="ask-form-option ask-form-other">
						<input
							type={props.field.multi ? "checkbox" : "radio"}
							name={name()}
							aria-label="Other"
							checked={isOtherActive(props.field, choice())}
							onChange={() => {
								// Other is on while it has text: a click on its marker either
								// clears a checkbox group's text or goes to the text field.
								if (props.field.multi && isOtherActive(props.field, choice())) {
									props.ctx.update(props.field, clearOther(choice()));
								} else {
									otherInput.focus();
								}
							}}
						/>
						<OtherAnswer
							ctx={props.ctx}
							field={props.field}
							registerInput={(element) => (otherInput = element)}
						/>
					</div>
				</Show>
			</div>
		</Show>
	);
};

const TextControl: Component<{ ctx: FormContext; field: UiFormTextField }> = (props) => {
	const entry = () => props.ctx.state()[props.field.index] as TextState;
	const text = () => entry().text;
	const images = () => entry().images ?? [];
	const [pasteError, setPasteError] = createSignal<string>();
	let box: HTMLInputElement | HTMLTextAreaElement | undefined;
	const onInput = (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) =>
		props.ctx.update(props.field, {
			text: e.currentTarget.value,
			...(images().length > 0 ? { images: images() } : {}),
		});
	const onPaste = (
		e: ClipboardEvent & { currentTarget: HTMLInputElement | HTMLTextAreaElement },
	) => {
		if (!props.ctx.acceptImages) return;
		const items = clipboardImageItems(e);
		if (items.length === 0) return;
		e.preventDefault();
		setPasteError(undefined);
		const current = e.currentTarget;
		const selection = { start: current.selectionStart ?? 0, end: current.selectionEnd ?? 0 };
		void import("../../prompt/ask-note-paste")
			.then(({ pasteTextImages }) =>
				pasteTextImages(
					items,
					{
						field: props.field,
						state: props.ctx.state,
						apply: (next) => props.ctx.update(props.field, next),
					},
					selection,
				),
			)
			.then(({ caret, error }) => {
				setPasteError(error);
				current.setSelectionRange(caret, caret);
			})
			.catch(() => setPasteError("The image could not be added."));
	};
	return (
		<div class="ask-form-text-field">
			<Show
				when={props.field.multiline}
				fallback={
					<input
						ref={(element) => (box = element)}
						class="ask-form-input"
						type={inputType(props.field)}
						aria-label={props.field.question}
						aria-required={props.field.required}
						placeholder={props.field.placeholder || undefined}
						min={props.field.min}
						max={props.field.max}
						maxLength={props.field.maxLength}
						autocomplete={props.field.type === "password" ? "new-password" : "off"}
						enterkeyhint="send"
						value={text()}
						onInput={onInput}
						onPaste={onPaste}
					/>
				}
			>
				<textarea
					ref={(element) => (box = element)}
					class="ask-form-input ask-form-textarea"
					aria-label={props.field.question}
					aria-required={props.field.required}
					placeholder={props.field.placeholder || undefined}
					maxLength={props.field.maxLength}
					rows={Math.min(MAX_TEXTAREA_ROWS, Math.max(2, props.field.rows))}
					value={text()}
					onInput={onInput}
					onPaste={onPaste}
				/>
			</Show>
			<Show when={images().length > 0}>
				<ImageTray
					label="Images in this answer"
					images={images()}
					referenced={referencedImages(text(), images().length)}
					onRemove={(index) => {
						props.ctx.update(props.field, removeTextImage(entry(), index));
						box?.focus();
					}}
				/>
			</Show>
			<Show when={pasteError()}>
				<span class="ask-form-error" role="alert">
					{pasteError()}
				</span>
			</Show>
		</div>
	);
};

const Field: Component<{ ctx: FormContext; field: UiFormField }> = (props) => {
	const error = () => props.ctx.errors()[props.field.index];
	return (
		<div
			class="ask-form-field"
			classList={{ invalid: error() !== undefined }}
			data-field={props.field.index}
		>
			<FieldLabel field={props.field} />
			{props.field.kind === "choice" ? (
				<ChoiceControls ctx={props.ctx} field={props.field} />
			) : (
				<TextControl ctx={props.ctx} field={props.field} />
			)}
			<Show when={error()}>
				<div class="ask-form-error" role="status">
					{error()}
				</div>
			</Show>
		</div>
	);
};

/** One block of a section. A picture draws only from a `data:` URI the session resolved. */
function renderBlock(block: UiFormBlock, ctx: FormContext): JSX.Element {
	switch (block.kind) {
		case "text":
			return block.heading ? (
				<h4 class="ask-form-heading">
					<Spans spans={block.spans} />
				</h4>
			) : (
				<p class="ask-form-text">
					<Spans spans={block.spans} />
				</p>
			);
		case "list": {
			const items = (
				<For each={block.items}>
					{(item) => (
						<li>
							<Spans spans={item} />
						</li>
					)}
				</For>
			);
			return block.ordered ? (
				<ol class="ask-form-list">{items}</ol>
			) : (
				<ul class="ask-form-list">{items}</ul>
			);
		}
		case "pre":
			return <pre class="ask-form-pre">{block.text}</pre>;
		case "mermaid":
			return <MermaidDiagram source={block.source} />;
		case "table":
			return (
				<div class="ask-form-table-wrap">
					<table class="ask-form-table">
						<tbody>
							<For each={block.rows}>
								{(row, r) => (
									<tr>
										<For each={row}>
											{(cell) =>
												r() < block.headerRows ? (
													<th scope="col">
														<Spans spans={cell} />
													</th>
												) : (
													<td>
														<Spans spans={cell} />
													</td>
												)
											}
										</For>
									</tr>
								)}
							</For>
						</tbody>
					</table>
				</div>
			);
		case "image":
			return (
				<Show
					when={isImageDataUri(block.src)}
					fallback={block.alt ? <p class="ask-form-text">{block.alt}</p> : null}
				>
					<img class="ask-form-image" src={block.src} alt={block.alt} decoding="async" />
				</Show>
			);
		case "field":
			return <Field ctx={ctx} field={block.field} />;
	}
}

/** One `<booldeck>` card as the browser draws it: its stand-in field, deck info and content. */
interface DeckCard {
	field: UiFormChoiceField;
	info: NonNullable<UiFormChoiceField["card"]>;
	blocks: UiFormBlock[];
}

/** Every card of the form's decks, in deck order; the field that stands in for it is dropped from the content. */
function deckCardsOf(params: UiFormParams): DeckCard[] {
	const cards: DeckCard[] = [];
	for (const section of params.sections) {
		for (const block of section.blocks) {
			if (block.kind !== "field" || block.field.kind !== "choice") continue;
			const info = block.field.card;
			if (info === undefined) continue;
			cards.push({
				field: block.field,
				info,
				blocks: section.blocks.filter((other) => other !== block),
			});
		}
	}
	return cards.sort((a, b) => a.info.index - b.info.index);
}

/** The label a verdict reads as across the deck, as the SDK deck tallies it. */
function deckVerdictLabel(cards: readonly DeckCard[], verdict: "yes" | "no" | "skip"): string {
	if (verdict === "skip") return "Skip";
	const labels = new Set(cards.map((card) => (verdict === "yes" ? card.info.yes : card.info.no)));
	const [only] = labels;
	return labels.size === 1 && only ? only : verdict === "yes" ? "Yes" : "No";
}

/**
 * A `<booldeck>` deck: the top card's content, one button per side and Skip, a note on the
 * card, a pip per card to revisit it, and a step back. A pointer drag past
 * {@link SWIPE_DISTANCE} swipes the card right (yes), left (no) or up (skip); the decided
 * card flies out and the next undecided card comes on top. Once every card has a verdict the
 * deck shows its tally; the form's Submit sends the fields and the cards' answers.
 */
const SwipeDeck: Component<{
	ctx: FormContext;
	cards: readonly DeckCard[];
	deck: () => DeckState;
	setDeck: (next: DeckState) => void;
}> = (props) => {
	const [at, setAt] = createSignal(0);
	const [noteOpen, setNoteOpen] = createSignal(false);
	const [leaving, setLeaving] = createSignal<CardState["verdict"]>();
	const [drag, setDrag] = createSignal<{ dx: number; dy: number }>();
	const total = () => props.cards.length;
	const top = () => (at() < total() ? props.cards[at()] : undefined);
	const stateOf = (position: number): CardState => {
		const info = props.cards[position]?.info;
		return info === undefined ? { note: "" } : (props.deck()[info.index] ?? { note: "" });
	};
	const verdictOf = (position: number) => stateOf(position).verdict;
	let leaveTimer: number | undefined;
	let noteBox: HTMLInputElement | undefined;
	onCleanup(() => window.clearTimeout(leaveTimer));

	const setCard = (position: number, patch: Partial<CardState>): DeckState => {
		const info = props.cards[position]!.info;
		const next: DeckState = {
			...props.deck(),
			[info.index]: { ...stateOf(position), ...patch },
		};
		props.setDeck(next);
		return next;
	};
	const undecidedAfter = (position: number, deck: DeckState): number | undefined => {
		for (let step = 1; step < total(); step++) {
			const candidate = (position + step) % total();
			const info = props.cards[candidate]!.info;
			if (deck[info.index]?.verdict === undefined) return candidate;
		}
		return undefined;
	};
	const decide = (verdict: NonNullable<CardState["verdict"]>): void => {
		const position = at();
		if (position >= total()) return;
		const deck = setCard(position, { verdict });
		setNoteOpen(false);
		setLeaving(verdict);
		window.clearTimeout(leaveTimer);
		leaveTimer = window.setTimeout(() => setLeaving(undefined), LEAVE_MS);
		setAt(undecidedAfter(position, deck) ?? total());
	};
	const go = (position: number): void => {
		setAt(Math.max(0, Math.min(position, total())));
		setNoteOpen(false);
		setLeaving(undefined);
	};
	const back = (): void => go((at() >= total() ? total() : at()) - 1);
	const openNote = (): void => {
		if (top() === undefined) return;
		setNoteOpen(true);
		queueMicrotask(() => noteBox?.focus());
	};
	const tally = () => {
		const counts = { yes: 0, no: 0, skip: 0 };
		for (let position = 0; position < total(); position++) {
			const verdict = verdictOf(position);
			if (verdict !== undefined) counts[verdict] += 1;
		}
		return counts;
	};
	const tallyText = (): string => {
		const counts = tally();
		return (["yes", "no", "skip"] as const)
			.filter((verdict) => counts[verdict] > 0)
			.map((verdict) => {
				const label = verdict === "skip" ? "skipped" : deckVerdictLabel(props.cards, verdict);
				return `${counts[verdict]} ${label}`;
			})
			.join(" · ");
	};
	const cardStyle = (): string | undefined => {
		const moved = drag();
		if (moved === undefined || leaving() !== undefined) return undefined;
		const rotate = Math.max(-8, Math.min(8, moved.dx / 12));
		return `transform: translate(${moved.dx}px, ${moved.dy / 4}px) rotate(${rotate}deg)`;
	};
	let origin: { x: number; y: number } | undefined;
	const onPointerDown = (e: PointerEvent): void => {
		if (top() === undefined || e.button !== 0) return;
		origin = { x: e.clientX, y: e.clientY };
		e.currentTarget instanceof HTMLElement && e.currentTarget.setPointerCapture(e.pointerId);
	};
	const onPointerMove = (e: PointerEvent): void => {
		if (origin === undefined) return;
		setDrag({ dx: e.clientX - origin.x, dy: e.clientY - origin.y });
	};
	const onPointerUp = (e: PointerEvent): void => {
		if (origin === undefined) return;
		const moved = drag() ?? { dx: 0, dy: 0 };
		origin = undefined;
		setDrag(undefined);
		if (moved.dx >= SWIPE_DISTANCE) decide("yes");
		else if (moved.dx <= -SWIPE_DISTANCE) decide("no");
		else if (moved.dy <= -SWIPE_DISTANCE) decide("skip");
	};
	return (
		<section
			class="ask-deck"
			aria-label="Swipe deck"
			tabIndex={-1}
			onKeyDown={(e) => {
				if (
					e.target instanceof HTMLInputElement ||
					e.target instanceof HTMLTextAreaElement ||
					isImeKey(e)
				) {
					return;
				}
				if (e.key === "ArrowRight") {
					e.preventDefault();
					decide("yes");
				} else if (e.key === "ArrowLeft") {
					e.preventDefault();
					decide("no");
				} else if (e.key === "ArrowDown") {
					e.preventDefault();
					decide("skip");
				} else if (e.key === "Backspace") {
					e.preventDefault();
					back();
				} else if (e.key === "n" || e.key === "N") {
					e.preventDefault();
					openNote();
				}
			}}
		>
			<Show
				when={top()}
				fallback={
					<div class="ask-deck-done" role="status">
						<p class="ask-form-heading">That's every card</p>
						<p class="ask-form-text ask-deck-tally">{tallyText()}</p>
						<button type="button" class="ask-deck-back" onClick={() => go(total() - 1)}>
							Go back to a card
						</button>
					</div>
				}
			>
				{(card) => (
					<>
						<div class="ask-deck-stack">
							<div class="ask-deck-underlay" aria-hidden="true" />
							<div
								class="ask-deck-card"
								classList={{
									"ask-deck-card--yes": leaving() === "yes",
									"ask-deck-card--no": leaving() === "no",
									"ask-deck-card--skip": leaving() === "skip",
									"ask-deck-card--dragging": drag() !== undefined,
								}}
								style={cardStyle()}
								onPointerDown={onPointerDown}
								onPointerMove={onPointerMove}
								onPointerUp={onPointerUp}
								onPointerCancel={onPointerUp}
							>
								<div class="ask-deck-card-body">
									<For each={card().blocks}>{(block) => renderBlock(block, props.ctx)}</For>
								</div>
								<Show when={stateOf(at()).note.trim() !== "" && !noteOpen()}>
									<div class="ask-form-note-draft">✎ {stateOf(at()).note.trim()}</div>
								</Show>
							</div>
						</div>
						<div class="ask-deck-meta">
							<span class="ask-form-countdown">
								{Math.min(at() + 1, total())} of {total()}
							</span>
							<button
								type="button"
								class="ask-deck-note"
								aria-expanded={noteOpen()}
								onClick={openNote}
							>
								<PencilIcon />
								{stateOf(at()).note.trim() === "" ? "Note" : "Edit note"}
							</button>
						</div>
						<Show when={noteOpen()}>
							<div class="ask-deck-note-editor">
								<input
									ref={noteBox}
									type="text"
									class="ask-form-input"
									aria-label="Note on this card"
									placeholder="A note for the agent on this card"
									maxLength={UI_FORM_NOTE_MAX_LENGTH}
									value={stateOf(at()).note}
									onInput={(e) => setCard(at(), { note: e.currentTarget.value })}
									onKeyDown={(e) => {
										if (e.key !== "Escape" || isImeKey(e)) return;
										e.preventDefault();
										e.stopPropagation();
										setNoteOpen(false);
									}}
								/>
								<button type="button" class="ask-deck-note-done" onClick={() => setNoteOpen(false)}>
									Done
								</button>
							</div>
						</Show>
						<div class="ask-deck-actions">
							<button
								type="button"
								class="ask-deck-button"
								aria-label={`Back to the previous card`}
								disabled={at() === 0}
								onClick={back}
							>
								Back
							</button>
							<button
								type="button"
								class="ask-deck-button ask-deck-button--no"
								onClick={() => decide("no")}
							>
								{card().info.no}
							</button>
							<button
								type="button"
								class="ask-deck-button ask-deck-button--skip"
								onClick={() => decide("skip")}
							>
								Skip
							</button>
							<button
								type="button"
								class="ask-deck-button ask-deck-button--yes"
								onClick={() => decide("yes")}
							>
								{card().info.yes}
							</button>
						</div>
					</>
				)}
			</Show>
			<Show when={total() > 1}>
				<div class="ask-deck-pips" role="group" aria-label="Cards">
					<For each={props.cards}>
						{(card, position) => (
							<button
								type="button"
								class="ask-deck-pip"
								classList={{
									"ask-deck-pip--current": position() === at(),
									"ask-deck-pip--yes": verdictOf(position()) === "yes",
									"ask-deck-pip--no": verdictOf(position()) === "no",
									"ask-deck-pip--skip": verdictOf(position()) === "skip",
								}}
								aria-label={`Card ${position() + 1}: ${card.field.question}`}
								aria-current={position() === at() ? "true" : undefined}
								title={card.field.question}
								onClick={() => go(position())}
							>
								<span aria-hidden="true">●</span>
							</button>
						)}
					</For>
				</div>
			</Show>
		</section>
	);
};

/**
 * The ask tool's HTML form (`formDialog` ui_request), whole: titled sections, context
 * blocks and fields. A `<booldeck>` deck draws as a swipe deck (see SwipeDeck); its cards'
 * radio groups, which the session also sends for browsers without decks, stay out of the
 * body. A chosen option can carry a note, and a request that accepts images takes pasted
 * ones in notes, text fields and Other answers.
 * Enter in a field (Ctrl+Enter in a textarea) or Submit sends one answer per field with its
 * notes and images; rule breaks are flagged as warnings and never block the send (SDK
 * 19.2.0). Esc or Cancel resolves undefined. A deadline from the session counts down in the
 * header; the session submits the form's defaults, without notes, when it passes. When the
 * request sets `reportGiven`, each change is reported (`ui_given`, after a pause): a message
 * sent instead of answering closes the form, and the model gets the answers given so far
 * (see reportUiGiven).
 */
export const AskForm: Component<{ id: string; params: UiFormParams }> = (props) => {
	let root!: HTMLDivElement;
	const fields = formFields(props.params);
	const cards = deckCardsOf(props.params);
	const bodySections = props.params.sections.filter(
		(section) =>
			!section.blocks.some(
				(block) =>
					block.kind === "field" && block.field.kind === "choice" && block.field.card !== undefined,
			),
	);
	const [state, setState] = createSignal<FormState>(initialFormState(fields));
	const [deck, setDeck] = createSignal<DeckState>({});
	const [touched, setTouched] = createSignal<ReadonlySet<number>>(new Set());
	// This form's report token: set when the session takes the answers given so far.
	const reportGiven = props.params.reportGiven;
	// A report still waiting when the form goes (answered, cancelled, ended, a switch or a
	// reconnect's remount) belongs to this form alone: it never reaches the next one.
	if (reportGiven) onCleanup(() => dropUiGiven(reportGiven));
	const warnings = createMemo(() => validateForm(fields, state()));
	const shownWarnings = (): Record<number, string> => {
		const all = warnings();
		const seen = touched();
		return Object.fromEntries(Object.entries(all).filter(([index]) => seen.has(Number(index))));
	};
	const report = () => {
		if (!reportGiven) return;
		reportUiGiven(
			props.id,
			buildGiven(fields, state(), reportGiven, cards.length > 0 ? deck() : undefined),
		);
	};
	const ctx: FormContext = {
		id: props.id,
		acceptImages: props.params.acceptImages === true,
		state,
		errors: shownWarnings,
		update: (field, next) => {
			setState((all) => ({ ...all, [field.index]: next }));
			setTouched((seen) => {
				if (seen.has(field.index)) return seen;
				const touchedNow = new Set(seen);
				touchedNow.add(field.index);
				return touchedNow;
			});
			// The session keeps what was answered so far, for a message that closes the form unsubmitted.
			report();
		},
	};

	const deckDone = (): boolean =>
		cards.every((card) => deck()[card.info.index]?.verdict !== undefined);
	const deckDecided = (): number =>
		cards.filter((card) => deck()[card.info.index]?.verdict !== undefined).length;

	const deadline = props.params.deadline;
	const [now, setNow] = createSignal(Date.now());
	if (deadline !== undefined) {
		const tick = setInterval(() => setNow(Date.now()), 1000);
		onCleanup(() => clearInterval(tick));
	}
	const remaining = () =>
		deadline === undefined ? undefined : Math.max(0, Math.ceil((deadline - now()) / 1000));

	// Rule breaks are warnings only: Submit sends the answers as entered (SDK 19.2.0).
	const submit = () => {
		if (cards.length > 0 && !deckDone()) return;
		setTouched(new Set(fields.map((field) => field.index)));
		sendUiResponse(
			props.id,
			buildSubmit(fields, state(), {
				images: props.params.acceptImages === true,
				...(cards.length > 0 ? { cards: deck() } : {}),
			}),
		);
	};

	onMount(() => {
		// A deck takes the keys first; otherwise the first control, so Enter accepts the
		// preselected answers at once.
		const first =
			root.querySelector<HTMLElement>(".ask-deck") ??
			root.querySelector<HTMLElement>(":is(input, select, textarea):not(:disabled)") ??
			root;
		first.focus();
	});

	return (
		<div
			class="ask-bar ask-form"
			role="dialog"
			aria-label="Agent asks"
			ref={root}
			tabIndex={-1}
			onKeyDown={(e) => {
				if (isImeKey(e)) return;
				if (e.key === "Escape") {
					e.preventDefault();
					cancelUiRequest(props.id);
					return;
				}
				// A textarea keeps Enter for newlines; Ctrl/Cmd+Enter submits from it.
				if (
					e.key === "Enter" &&
					(e.ctrlKey || e.metaKey) &&
					e.target instanceof HTMLTextAreaElement
				) {
					e.preventDefault();
					submit();
				}
			}}
		>
			<header class="ask-bar-head">
				<span class="ask-bar-title">Agent asks</span>
				<Show when={props.params.declinable}>
					<button
						type="button"
						class="ask-bar-decline"
						title="Refuse to answer: the server is told you declined"
						onClick={() => sendUiResponse(props.id, { kind: "decline" } satisfies UiFormDecline)}
					>
						Decline
					</button>
				</Show>
				<Show when={remaining()}>
					<span class="ask-form-countdown">Submits defaults in {remaining()}s</span>
				</Show>
				<button type="button" class="ask-bar-cancel" onClick={() => cancelUiRequest(props.id)}>
					<kbd>esc</kbd> Cancel
				</button>
			</header>
			<form
				class="ask-form-main"
				novalidate
				onSubmit={(e) => {
					e.preventDefault();
					submit();
				}}
			>
				<div class="ask-form-body">
					<For each={bodySections}>
						{(section) => (
							<Show
								when={spansText(section.title).trim() !== ""}
								fallback={
									<div class="ask-form-section">
										<For each={section.blocks}>{(block) => renderBlock(block, ctx)}</For>
									</div>
								}
							>
								<fieldset class="ask-form-section">
									<legend class="ask-form-legend">
										<Spans spans={section.title} />
									</legend>
									<For each={section.blocks}>{(block) => renderBlock(block, ctx)}</For>
								</fieldset>
							</Show>
						)}
					</For>
					<Show when={cards.length > 0}>
						<SwipeDeck
							ctx={ctx}
							cards={cards}
							deck={deck}
							setDeck={(next) => {
								setDeck(next);
								report();
							}}
						/>
					</Show>
				</div>
				<div class="ask-actions">
					<Show when={Object.keys(warnings()).length > 0}>
						<span class="ask-form-warnings" role="status">
							{Object.keys(warnings()).length === 1
								? "1 answer breaks the form's rules."
								: `${Object.keys(warnings()).length} answers break the form's rules.`}{" "}
							Submit sends them anyway.
						</span>
					</Show>
					<Show when={cards.length > 0 && !deckDone()}>
						<span class="ask-form-deck-hint" role="status">
							{deckDecided()} of {cards.length} cards decided. Swipe or choose every card to submit.
						</span>
					</Show>
					<button type="submit" class="ask-bar-next" disabled={cards.length > 0 && !deckDone()}>
						Submit
					</button>
				</div>
			</form>
		</div>
	);
};
