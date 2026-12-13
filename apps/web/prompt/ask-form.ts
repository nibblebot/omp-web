/**
 * The ask form's answer logic: the working state of every field, what each
 * contributes, the validation rules, and the answer sent for the whole form.
 *
 * The value and validation rules port the SDK's (`pi-coding-agent/src/tools/html-form/data.ts`:
 * `choiceValue`, `textValue`, `fieldError`), which the session applies again to
 * the submitted answer, so what the browser accepts is what the session accepts.
 * Redefined here because the web client must not import the server package;
 * `test/ask-form.test.ts` holds the two to the same answers. Notes on options
 * follow the SDK's TUI dialog: one per option, sent only for options in the answer. A note
 * can carry pasted images: each paste adds an `[Image #N, WxH]` marker to the note text and
 * the image to the option's list; images whose marker was deleted are dropped on submit and
 * the rest renumbered by appearance, as the TUI's note editor does.
 */

import {
	UI_FORM_IMAGES_MAX,
	UI_FORM_IMAGES_MAX_BYTES,
	UI_FORM_NOTE_IMAGES_MAX,
	UI_FORM_NOTES_MAX,
	type UiFormChoiceField,
	type UiFormCardAnswer,
	type UiFormField,
	type UiFormFieldAnswer,
	type UiFormGiven,
	type UiFormNoteImage,
	type UiFormOptionNote,
	type UiFormSpan,
	type UiFormSubmit,
	type UiFormTextField,
} from "#lib/wire/ask-form";
import { imageDecodedBytes } from "#lib/wire/image-limits";

/** A choice field's working answer: its checked option indices, the free-text Other and option notes. */
export interface ChoiceState {
	checked: number[];
	other: string;
	/**
	 * Note text by option index, untrimmed as typed. A note on an option that is not chosen
	 * is a draft: kept while the form is open, never sent.
	 */
	notes: Record<number, string>;
	/**
	 * Pasted images by option index, `[N-1]` for the note's `[Image #N]` marker; absent until
	 * the first paste. Kept with the note, so a draft note keeps its images and neither is sent.
	 */
	noteImages?: Record<number, UiFormNoteImage[]>;
	/**
	 * Pasted images of the Other answer, `[N-1]` for its `[Image #N]` marker; absent until
	 * the first paste. Kept with the text and sent only while the Other text counts.
	 */
	otherImages?: UiFormNoteImage[];
}

/** A text field's working text and pasted images (`[N-1]` for its `[Image #N]` marker). */
export interface TextState {
	text: string;
	images?: UiFormNoteImage[];
}

/** Working state by field `index`. */
export type FormState = Record<number, ChoiceState | TextState>;

/** A submitted value as the SDK models it: text, a number, or a group's checked values. */
export type FieldValue = string | number | string[];

/** Plain text of inline spans. */
export function spansText(spans: UiFormSpan[]): string {
	return spans.map((span) => span.text).join("");
}

/** A checkbox group or multi-select reports an array; a lone checkbox reports its one value. */
function isArrayChoice(field: UiFormChoiceField): boolean {
	return field.multi && field.options.length > 1;
}

/** The options a user can pick: a disabled option is shown but never part of an answer. */
function isPickable(field: UiFormChoiceField, option: number): boolean {
	const entry = field.options[option];
	return entry !== undefined && !entry.disabled;
}

/** Preselected options, and prefilled text; several checked radios leave the last, as in a browser. */
export function initialFieldState(field: UiFormField): ChoiceState | TextState {
	if (field.kind === "text") return { text: field.value };
	const checked = field.options.flatMap((option, i) => (option.checked ? [i] : []));
	return { checked: field.multi ? checked : checked.slice(-1), other: "", notes: {} };
}

export function initialFormState(fields: UiFormField[]): FormState {
	return Object.fromEntries(fields.map((field) => [field.index, initialFieldState(field)]));
}

/**
 * Whether a group's Other answer counts: it has text and, for a single-choice group, no
 * option is picked (typing in Other drops the picked option; picking one afterwards keeps
 * the text but sets Other aside).
 */
export function isOtherActive(field: UiFormChoiceField, state: ChoiceState): boolean {
	if (!field.other || state.other.trim() === "") return false;
	return field.multi || state.checked.length === 0;
}

/** Pick (radio, single select) or toggle (checkbox, multi select) one option. */
export function toggleOption(
	field: UiFormChoiceField,
	state: ChoiceState,
	option: number,
): ChoiceState {
	if (!isPickable(field, option)) return state;
	if (!field.multi) return { ...state, checked: [option] };
	const checked = state.checked.includes(option)
		? state.checked.filter((i) => i !== option)
		: [...state.checked, option];
	return { ...state, checked: checked.sort((a, b) => a - b) };
}

/** Replace the checked set (a multi `<select>` reports it whole); disabled options are dropped. */
export function setChecked(
	field: UiFormChoiceField,
	state: ChoiceState,
	checked: number[],
): ChoiceState {
	const pickable = checked.filter((i) => isPickable(field, i));
	return { ...state, checked: field.multi ? pickable : pickable.slice(-1) };
}

/** Type into Other; for a single-choice group, typed text drops the picked option. */
export function setOther(field: UiFormChoiceField, state: ChoiceState, other: string): ChoiceState {
	const next: ChoiceState =
		!field.multi && other.trim() !== "" ? { ...state, checked: [], other } : { ...state, other };
	// An emptied box cannot reference its images any more: they go with the text.
	if (other === "" && next.otherImages !== undefined) {
		const { otherImages: _images, ...rest } = next;
		return rest;
	}
	return next;
}

/** Switch a multi group's Other off: its text and images go with it. */
export function clearOther(state: ChoiceState): ChoiceState {
	if (state.otherImages === undefined) return { ...state, other: "" };
	const { otherImages: _images, ...rest } = state;
	return { ...rest, other: "" };
}

/**
 * Whether an option is part of the field's answer: checked, enabled, and not set aside by
 * Other text (which replaces a single-choice value). Only such an option's note is sent.
 */
export function isOptionChosen(
	field: UiFormChoiceField,
	state: ChoiceState,
	option: number,
): boolean {
	if (!state.checked.includes(option) || !isPickable(field, option)) return false;
	return isArrayChoice(field) || !isOtherActive(field, state);
}

/** Write an option's note; empty text removes it, with its images (none can be referenced). */
export function setNote(state: ChoiceState, option: number, text: string): ChoiceState {
	const { [option]: _previous, ...rest } = state.notes;
	const next = { ...state, notes: text === "" ? rest : { ...rest, [option]: text } };
	if (text !== "" || !state.noteImages?.[option]) return next;
	const { [option]: _images, ...images } = state.noteImages;
	return { ...next, noteImages: images };
}

/** `[Image #N]` and `[Image #N, WxH]` in a note, as the SDK's marker syntax reads them. */
const IMAGE_MARKER = /\[Image #([1-9]\d*)((?:,[^\]\n]*)?)\]/g;

/** An option's pasted images, in marker order. */
export function noteImages(state: ChoiceState, option: number): UiFormNoteImage[] {
	return state.noteImages?.[option] ?? [];
}

/** The image numbers (1-based) a note's text has a marker for. */
export function referencedImages(text: string, count: number): Set<number> {
	const found = new Set<number>();
	for (const match of text.matchAll(IMAGE_MARKER)) {
		const n = Number(match[1]);
		if (n <= count) found.add(n);
	}
	return found;
}

/**
 * A note's text and images as the SDK's note editor saves them (`compactImageAttachments`):
 * an image whose marker was deleted is dropped, the rest renumbered by order of appearance,
 * markers above the image count left alone.
 */
export function compactNoteImages(
	text: string,
	images: readonly UiFormNoteImage[],
): { text: string; images: UiFormNoteImage[] } {
	// A Set keeps first-appearance order.
	const appearance = [...referencedImages(text, images.length)];
	if (appearance.length === images.length && appearance.every((n, i) => n === i + 1)) {
		return { text, images: [...images] };
	}
	const remap = new Map(appearance.map((n, i) => [n, i + 1]));
	return {
		text: text.replace(IMAGE_MARKER, (match, idx: string, tail: string) => {
			const mapped = remap.get(Number(idx));
			return mapped === undefined ? match : `[Image #${mapped}${tail}]`;
		}),
		images: appearance.map((n) => images[n - 1]!),
	};
}

/** Remove an image (0-based) from a text and its list, taking its marker out; markers above it move down one. */
export function removeImageAt(
	text: string,
	images: readonly UiFormNoteImage[],
	index: number,
): { text: string; images: UiFormNoteImage[] } {
	const kept = images.filter((_, i) => i !== index);
	const gone = index + 1;
	return {
		text: text.replace(IMAGE_MARKER, (match, idx: string, tail: string) => {
			const n = Number(idx);
			if (n === gone) return "";
			return n > gone && n <= images.length ? `[Image #${n - 1}${tail}]` : match;
		}),
		images: kept,
	};
}

/** Remove an option's Nth image (0-based) and its markers; markers above it move down one. */
export function removeNoteImage(state: ChoiceState, option: number, index: number): ChoiceState {
	const { text, images } = removeImageAt(
		state.notes[option] ?? "",
		noteImages(state, option),
		index,
	);
	// An emptied note is gone, and setNote takes its images with it: none can be referenced.
	const written = setNote(state, option, text);
	if (text === "") return written;
	const { [option]: _previous, ...rest } = written.noteImages ?? {};
	return { ...written, noteImages: images.length > 0 ? { ...rest, [option]: images } : rest };
}

/** Remove a text field's Nth image (0-based); the markers above it move down one. */
export function removeTextImage(state: TextState, index: number): TextState {
	const { text, images } = removeImageAt(state.text, state.images ?? [], index);
	return { text, ...(images.length > 0 ? { images } : {}) };
}

/** Remove the Other answer's Nth image (0-based); the markers above it move down one. */
export function removeOtherImage(state: ChoiceState, index: number): ChoiceState {
	const { text, images } = removeImageAt(state.other, state.otherImages ?? [], index);
	if (images.length > 0) return { ...state, other: text, otherImages: images };
	const { otherImages: _images, ...rest } = state;
	return { ...rest, other: text };
}

/**
 * The notes a submit sends for a named field: chosen options with non-blank text, trimmed,
 * by option, each with the images its markers still reference (see {@link compactNoteImages}).
 */
export function chosenNotes(field: UiFormChoiceField, state: ChoiceState): UiFormOptionNote[] {
	if (!field.name) return [];
	return field.options.flatMap((_option, i) => {
		const trimmed = state.notes[i]?.trim();
		if (!trimmed || !isOptionChosen(field, state, i)) return [];
		const { text, images } = compactNoteImages(trimmed, noteImages(state, i));
		return [{ option: i, text, ...(images.length > 0 ? { images } : {}) }];
	});
}

/** The value a field contributes (the SDK's `choiceValue`/`textValue`); undefined for none. */
export function fieldValue(
	field: UiFormField,
	state: ChoiceState | TextState,
): FieldValue | undefined {
	if (field.kind === "text") {
		const text = (state as TextState).text;
		if ((field.type === "number" || field.type === "range") && text.trim() !== "") {
			const number = Number(text);
			if (Number.isFinite(number)) return number;
		}
		return text;
	}
	const choice = state as ChoiceState;
	const typed = isOtherActive(field, choice) ? choice.other.trim() : undefined;
	const values = field.options.flatMap((option, i) =>
		choice.checked.includes(i) && !option.disabled ? [option.value] : [],
	);
	if (isArrayChoice(field)) return typed ? [...values, typed] : values;
	return typed || values[0];
}

/** `^(?:pattern)$` as HTML matches `pattern`, or undefined when the model wrote an invalid one. */
function compilePattern(pattern: string): RegExp | undefined {
	try {
		return new RegExp(`^(?:${pattern})$`, "v");
	} catch {
		return undefined;
	}
}

/**
 * Why `value` is not an acceptable answer for `field`, or undefined when it is: `required`,
 * numeric `min`/`max`, `minlength`/`maxlength`, `email` and `url` shapes, and `pattern`
 * (anchored, as HTML does; an invalid pattern is ignored).
 */
export function fieldError(field: UiFormField, value: FieldValue | undefined): string | undefined {
	if (field.kind === "choice") {
		const empty = value === undefined || (Array.isArray(value) && value.length === 0);
		if (!field.required || !empty) return undefined;
		return isArrayChoice(field) ? "Select at least one" : "Required";
	}
	const text = value === undefined ? "" : String(value);
	if (text.trim() === "") return field.required ? "Required" : undefined;
	if (field.type === "number" || field.type === "range") {
		const number = Number(text);
		if (!Number.isFinite(number)) return "Enter a number";
		if (field.min !== undefined && number < field.min) return `Must be at least ${field.min}`;
		if (field.max !== undefined && number > field.max) return `Must be at most ${field.max}`;
	}
	if (field.minLength !== undefined && text.length < field.minLength) {
		return `Needs at least ${field.minLength} characters`;
	}
	if (field.maxLength !== undefined && text.length > field.maxLength) {
		return `At most ${field.maxLength} characters`;
	}
	if (field.type === "email" && !/^[^\s@]+@[^\s@]+$/.test(text)) return "Enter an email address";
	if (field.type === "url" && !URL.canParse(text)) return "Enter a full URL";
	if (field.pattern && compilePattern(field.pattern)?.test(text) === false) {
		return `Must match ${field.pattern.length > 40 ? `${field.pattern.slice(0, 39)}…` : field.pattern}`;
	}
	return undefined;
}

/**
 * Every failing field's error by `index`; empty when the form breaks no rules. Rule breaks
 * are warnings only: Submit always sends (SDK 19.2.0). Past {@link UI_FORM_NOTES_MAX} sent
 * notes, {@link UI_FORM_NOTE_IMAGES_MAX} images on one answer, or the form's image caps, the
 * field that crosses the limit is flagged too.
 */
export function validateForm(fields: UiFormField[], state: FormState): Record<number, string> {
	const errors: Record<number, string> = {};
	let notes = 0;
	let images = 0;
	let imageBytes = 0;
	const count = (image: UiFormNoteImage): void => {
		images += 1;
		imageBytes += imageDecodedBytes(image.data);
	};
	for (const field of fields) {
		const entry = state[field.index]!;
		const error = fieldError(field, fieldValue(field, entry));
		if (error) errors[field.index] = error;
		const answers: UiFormNoteImage[][] = [];
		if (field.kind === "text") {
			answers.push(
				compactNoteImages((entry as TextState).text, (entry as TextState).images ?? []).images,
			);
		} else {
			const choice = entry as ChoiceState;
			const noteList = chosenNotes(field, choice);
			notes += noteList.length;
			for (const note of noteList) answers.push(note.images ?? []);
			if (isOtherActive(field, choice)) {
				answers.push(compactNoteImages(choice.other.trim(), choice.otherImages ?? []).images);
			}
		}
		const over = answers.some((list) => list.length > UI_FORM_NOTE_IMAGES_MAX);
		for (const list of answers) for (const image of list) count(image);
		if (!error && over) {
			errors[field.index] = `At most ${UI_FORM_NOTE_IMAGES_MAX} images on one answer`;
		}
		if (error || over) continue;
		if (notes > UI_FORM_NOTES_MAX) {
			errors[field.index] = `At most ${UI_FORM_NOTES_MAX} notes in one form`;
		} else if (images > UI_FORM_IMAGES_MAX || imageBytes > UI_FORM_IMAGES_MAX_BYTES) {
			errors[field.index] = `At most ${UI_FORM_IMAGES_MAX} images in one form`;
		}
	}
	return errors;
}

/** One answer per field as the form holds it; images ride only `withImages`. */
function fieldAnswers(
	fields: UiFormField[],
	state: FormState,
	withImages: boolean,
): UiFormFieldAnswer[] {
	return fields.map((field) => {
		const entry = state[field.index]!;
		if (field.kind === "text") {
			const { text, images } = compactNoteImages(
				(entry as TextState).text,
				(entry as TextState).images ?? [],
			);
			return {
				kind: "text" as const,
				index: field.index,
				text,
				...(withImages && images.length > 0 ? { images } : {}),
			};
		}
		const choice = entry as ChoiceState;
		const other = isOtherActive(field, choice);
		const written = other
			? compactNoteImages(choice.other.trim(), choice.otherImages ?? [])
			: { text: "", images: [] as UiFormNoteImage[] };
		const notes = chosenNotes(field, choice).map((note) =>
			withImages ? note : { option: note.option, text: note.text },
		);
		return {
			kind: "choice" as const,
			index: field.index,
			checked: other && !field.multi ? [] : choice.checked,
			...(other ? { other: written.text } : {}),
			...(notes.length > 0 ? { notes } : {}),
			...(withImages && other && written.images.length > 0 ? { images: written.images } : {}),
		};
	});
}

/** A deck card's working answer: the verdict the swipe gave it and its saved note. */
export interface CardState {
	/** Absent while the card is undecided. */
	verdict?: "yes" | "no" | "skip";
	note: string;
}

/** A form's cards by their deck position (`UiFormCard.index`). */
export type DeckState = Record<number, CardState>;

/** The deck's answers for the fields that stand in for cards, in deck order. */
export function cardAnswers(fields: UiFormField[], deck: DeckState): UiFormCardAnswer[] {
	return fields.flatMap((field) => {
		if (field.kind !== "choice" || field.card === undefined) return [];
		const card = deck[field.card.index];
		if (card === undefined) return [];
		const note = card.note.trim();
		if (card.verdict === undefined && note === "") return [];
		return [
			{
				kind: "card" as const,
				index: field.index,
				...(card.verdict !== undefined ? { verdict: card.verdict } : {}),
				...(note !== "" ? { note } : {}),
			},
		];
	});
}

/**
 * The ui_response for the form: one answer per field. A single-choice group whose Other
 * text counts sends no checked option (the text stands in for its value); Other text that
 * does not count is not sent. A deck's card answers follow the fields. `images` includes
 * pasted images (only a form that accepts them passes true), and `cards` carries a deck's
 * verdicts and notes.
 */
export function buildSubmit(
	fields: UiFormField[],
	state: FormState,
	options: { images?: boolean; cards?: DeckState } = {},
): UiFormSubmit {
	const plain =
		options.cards === undefined
			? fields
			: fields.filter((field) => field.kind !== "choice" || field.card === undefined);
	const answers = fieldAnswers(plain, state, options.images !== false);
	if (options.cards !== undefined) answers.push(...cardAnswers(fields, options.cards));
	return { kind: "submit", answers };
}

/**
 * The `ui_given` report of what the form holds now, for the form whose `reportGiven` token is
 * `form`: the same answers as {@link buildSubmit} but never a submit, with notes as text
 * only (the ask tool drops a note's images from an interruption, so a report never resends
 * them) and a deck's card answers included. The session works out what differs from the
 * form's defaults; the form's rules do not apply to partial answers.
 */
export function buildGiven(
	fields: UiFormField[],
	state: FormState,
	form: string,
	cards?: DeckState,
): UiFormGiven {
	const plain =
		cards === undefined
			? fields
			: fields.filter((field) => field.kind !== "choice" || field.card === undefined);
	const answers = fieldAnswers(plain, state, false);
	if (cards !== undefined) answers.push(...cardAnswers(fields, cards));
	return { kind: "given", form, answers };
}

/** The `<input type>` a text field draws; the model's free-form type falls back to text. */
export function inputType(field: UiFormTextField): string {
	switch (field.type) {
		case "number":
		case "range":
			return "number";
		case "url":
		case "email":
		case "password":
		case "tel":
		case "search":
		case "date":
		case "time":
		case "datetime-local":
		case "month":
		case "week":
			return field.type;
		default:
			return "text";
	}
}

/** Whether `src` is a picture the session resolved: only `data:` images are ever drawn. */
export function isImageDataUri(src: string): boolean {
	return /^data:image\/(?:png|jpe?g|gif|webp|svg\+xml)[;,]/i.test(src);
}
