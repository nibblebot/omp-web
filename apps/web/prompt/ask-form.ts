/**
 * The ask form's answer logic: the working state of every field, what each
 * contributes, the validation rules, and the answer sent for the whole form.
 *
 * The value and validation rules port the SDK's (`pi-tui/src/html-form/data.ts`:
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
	UI_FORM_NOTE_MAX_LENGTH,
	UI_FORM_NOTES_MAX,
	type UiFormChoiceField,
	type UiFormField,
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
}

/** A text field's working text. */
export interface TextState {
	text: string;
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
	if (!field.multi && other.trim() !== "") return { ...state, checked: [], other };
	return { ...state, other };
}

/** Switch a multi group's Other off: its text goes with it. */
export function clearOther(state: ChoiceState): ChoiceState {
	return { ...state, other: "" };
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

/** The marker a paste writes into a note for its Nth image (the SDK's `formatVisionMarker`). */
export function imageMarker(n: number, dims?: { width: number; height: number }): string {
	return dims ? `[Image #${n}, ${dims.width}x${dims.height}]` : `[Image #${n}]`;
}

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

/** Image count and decoded bytes held over every note of the form, drafts included. */
export function formImageUsage(state: FormState): { count: number; bytes: number } {
	let count = 0;
	let bytes = 0;
	for (const entry of Object.values(state)) {
		if (!("notes" in entry)) continue;
		for (const images of Object.values(entry.noteImages ?? {})) {
			for (const image of images) {
				count += 1;
				bytes += imageDecodedBytes(image.data);
			}
		}
	}
	return { count, bytes };
}

/**
 * Why `image` cannot join the option's note, or undefined when it can: the note, the form
 * and the note text have room for it (the session refuses an answer over the same caps).
 * `marker` is the text that would be inserted.
 */
export function noteImageRefusal(
	state: FormState,
	field: UiFormChoiceField,
	option: number,
	image: UiFormNoteImage,
	marker: string,
): string | undefined {
	const choice = state[field.index] as ChoiceState;
	if (noteImages(choice, option).length >= UI_FORM_NOTE_IMAGES_MAX) {
		return `A note takes at most ${UI_FORM_NOTE_IMAGES_MAX} images.`;
	}
	const usage = formImageUsage(state);
	if (usage.count + 1 > UI_FORM_IMAGES_MAX) {
		return `A form takes at most ${UI_FORM_IMAGES_MAX} images.`;
	}
	if (usage.bytes + imageDecodedBytes(image.data) > UI_FORM_IMAGES_MAX_BYTES) {
		return `A form takes at most ${UI_FORM_IMAGES_MAX_BYTES / 1_000_000} MB of images.`;
	}
	if ((choice.notes[option]?.length ?? 0) + marker.length > UI_FORM_NOTE_MAX_LENGTH) {
		return "The note is too long for another image.";
	}
	return undefined;
}

/**
 * Add a pasted image to an option's note: the image joins its list and its marker goes into
 * the text at the selection (clamped to the text), replacing the selected text. `caret` is
 * the position after the marker, for the next marker or the editor's cursor.
 */
export function addNoteImage(
	state: ChoiceState,
	option: number,
	image: UiFormNoteImage,
	dims: { width: number; height: number } | undefined,
	selection: { start: number; end: number },
): { state: ChoiceState; caret: number } {
	const text = state.notes[option] ?? "";
	const images = [...noteImages(state, option), image];
	const marker = imageMarker(images.length, dims);
	const start = Math.min(selection.start, text.length);
	const end = Math.min(Math.max(selection.end, start), text.length);
	const next = `${text.slice(0, start)}${marker}${text.slice(end)}`;
	return {
		state: {
			...setNote(state, option, next),
			noteImages: { ...state.noteImages, [option]: images },
		},
		caret: start + marker.length,
	};
}

/** Remove an option's Nth image (0-based) and its markers; markers above it move down one. */
export function removeNoteImage(state: ChoiceState, option: number, index: number): ChoiceState {
	const images = noteImages(state, option).filter((_, i) => i !== index);
	const gone = index + 1;
	const text = (state.notes[option] ?? "").replace(
		IMAGE_MARKER,
		(match, idx: string, tail: string) => {
			const n = Number(idx);
			if (n === gone) return "";
			return n > gone && n <= images.length + 1 ? `[Image #${n - 1}${tail}]` : match;
		},
	);
	// An emptied note is gone, and setNote takes its images with it: none can be referenced.
	const written = setNote(state, option, text);
	if (text === "") return written;
	const { [option]: _previous, ...rest } = written.noteImages ?? {};
	return { ...written, noteImages: images.length > 0 ? { ...rest, [option]: images } : rest };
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
 * Every failing field's error by `index`; empty when the form can be submitted. Past
 * {@link UI_FORM_NOTES_MAX} sent notes or the form's image caps, the field whose notes
 * cross it fails too.
 */
export function validateForm(fields: UiFormField[], state: FormState): Record<number, string> {
	const errors: Record<number, string> = {};
	let notes = 0;
	let images = 0;
	let imageBytes = 0;
	for (const field of fields) {
		const entry = state[field.index]!;
		const error = fieldError(field, fieldValue(field, entry));
		if (error) errors[field.index] = error;
		if (field.kind !== "choice") continue;
		const sent = chosenNotes(field, entry as ChoiceState);
		notes += sent.length;
		for (const note of sent) {
			for (const image of note.images ?? []) {
				images += 1;
				imageBytes += imageDecodedBytes(image.data);
			}
		}
		if (error) continue;
		if (notes > UI_FORM_NOTES_MAX) {
			errors[field.index] = `At most ${UI_FORM_NOTES_MAX} notes in one form`;
		} else if (images > UI_FORM_IMAGES_MAX || imageBytes > UI_FORM_IMAGES_MAX_BYTES) {
			errors[field.index] = `At most ${UI_FORM_IMAGES_MAX} images in one form`;
		}
	}
	return errors;
}

/**
 * The ui_response for the form: one answer per field. A single-choice group whose Other
 * text counts sends no checked option (the text stands in for its value); Other text that
 * does not count is not sent.
 */
export function buildSubmit(fields: UiFormField[], state: FormState): UiFormSubmit {
	return {
		kind: "submit",
		answers: fields.map((field) => {
			const entry = state[field.index]!;
			if (field.kind === "text") {
				return { kind: "text" as const, index: field.index, text: (entry as TextState).text };
			}
			const choice = entry as ChoiceState;
			const other = isOtherActive(field, choice);
			const notes = chosenNotes(field, choice);
			return {
				kind: "choice" as const,
				index: field.index,
				checked: other && !field.multi ? [] : choice.checked,
				...(other ? { other: choice.other.trim() } : {}),
				...(notes.length > 0 ? { notes } : {}),
			};
		}),
	};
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
