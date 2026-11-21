import {
	choiceValue,
	defaultFormData,
	fieldError,
	fieldQuestions,
	type HtmlFormData,
	isArrayChoice,
	type OptionNote,
	textValue,
} from "@oh-my-pi/pi-tui/html-form/data";
import type { ImageContent } from "@oh-my-pi/pi-ai";
import { SUPPORTED_INPUT_IMAGE_MIME_TYPES } from "@oh-my-pi/pi-tui/chat/image-loading";
import { loadMedia, type Media, svgMedia } from "@oh-my-pi/pi-tui/media";
import { compactImageAttachments } from "@oh-my-pi/pi-tui/prompt/composer-attachments";
import {
	type ChoiceField,
	type ChoiceOption,
	type FormBlock,
	type FormField,
	type HtmlForm,
	spansText,
} from "@oh-my-pi/pi-tui/html-form/parse";
import {
	UI_FORM_IMAGES_MAX,
	UI_FORM_IMAGES_MAX_BYTES,
	UI_FORM_NOTE_IMAGES_MAX,
	UI_FORM_NOTE_MAX_LENGTH,
	UI_FORM_NOTES_MAX,
	type UiFormBlock,
	type UiFormChoiceAnswer,
	type UiFormField,
	type UiFormFieldAnswer,
	type UiFormNoteImage,
	type UiFormParams,
} from "#lib/wire/ask-form";
import { MAX_IMAGE_BYTES } from "#lib/wire/image-limits";

// ---------------------------------------------------------------------------
// The `formDialog` ui_request, session side: the SDK's parsed HTML form as the
// JSON-safe structure the browser draws, and the browser's (or a collab
// guest's) answer back as the SDK's form data and option notes. The SDK helpers
// do every value and validation rule, so submitted data matches the TUI's byte
// for byte.
// ---------------------------------------------------------------------------

/** Largest picture the browser is sent (decoded bytes). Frames ride a 1 MiB envelope, so far below the SDK's 10 MiB load cap. */
export const FORM_IMAGE_MAX_BYTES = 256 * 1024;
/** Decoded bytes of all pictures in one form; later pictures beyond it are dropped. */
export const FORM_IMAGES_MAX_BYTES = 512 * 1024;

/** A browser or guest answer the form's own rules reject; thrown, so the ask tool reports it to the model. */
export class InvalidFormAnswerError extends Error {}

function dataUri(media: Media): string {
	return `data:${media.mime};base64,${media.bytes.toBase64()}`;
}

type PictureBlock = Extract<FormBlock, { kind: "image" | "svg" }>;

/** One picture's media, or undefined when it cannot be loaded or is over the per-image bound. */
async function loadPicture(
	block: PictureBlock,
	cwd: string,
	signal: AbortSignal,
): Promise<Media | undefined> {
	try {
		const media =
			block.kind === "svg" ? svgMedia(block.markup) : await loadMedia(block.src, { cwd, signal });
		return media.bytes.byteLength <= FORM_IMAGE_MAX_BYTES ? media : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The form as the browser draws it. Pictures resolve here so the browser never
 * fetches a URL or reads a path: each becomes a bounded `data:` URI (inline
 * `<svg>` too, shown by the browser only as an `<img>`). A picture that fails
 * to load, or does not fit the bounds, becomes its alt text (nothing without one).
 */
export async function buildFormParams(
	form: HtmlForm,
	options: { cwd: string; signal: AbortSignal },
): Promise<UiFormParams> {
	const pictures: PictureBlock[] = [];
	for (const section of form.sections) {
		for (const block of section.blocks) {
			if (block.kind === "image" || block.kind === "svg") pictures.push(block);
		}
	}
	const loaded = await Promise.all(
		pictures.map((block) => loadPicture(block, options.cwd, options.signal)),
	);
	const media = new Map<PictureBlock, Media | undefined>(
		pictures.map((block, i) => [block, loaded[i]]),
	);
	let budget = FORM_IMAGES_MAX_BYTES;

	const questions = fieldQuestions(form);
	const indices = new Map<FormField, number>(form.fields.map((field, i) => [field, i]));
	const uiField = (field: FormField): UiFormField => {
		const base = {
			index: indices.get(field)!,
			question: questions.get(field) ?? field.name,
		};
		// ChoiceField/TextField are the wire's field shapes plus index and question.
		return { ...field, ...base } as UiFormField;
	};
	const uiBlock = (block: FormBlock): UiFormBlock | undefined => {
		switch (block.kind) {
			case "field":
				return { kind: "field", field: uiField(block.field) };
			case "image":
			case "svg": {
				const picture = media.get(block);
				if (picture && picture.bytes.byteLength <= budget) {
					budget -= picture.bytes.byteLength;
					return { kind: "image", src: dataUri(picture), alt: block.alt };
				}
				const alt = block.alt.trim();
				return alt
					? { kind: "text", spans: [{ text: alt, style: "em" }], heading: false }
					: undefined;
			}
			default:
				return block;
		}
	};

	return {
		sections: form.sections.map((section) => ({
			title: section.title,
			blocks: section.blocks.flatMap((block) => uiBlock(block) ?? []),
		})),
		hidden: form.hidden,
	};
}

/** A choice field's initial checked indices as a browser would hold them: the last of several checked radios wins. */
function defaultChecked(field: ChoiceField): number[] {
	const checked = field.options.flatMap((option, i) => (option.checked ? [i] : []));
	return field.multi ? checked : checked.slice(-1);
}

function isIndex(value: unknown, limit: number): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < limit;
}

/** Running totals of the images one answer carries, against the form-wide caps. */
interface ImageTally {
	count: number;
	bytes: number;
}

/**
 * Decoded size of a base64 payload, or undefined when it is not canonical base64 (the
 * browser's `FileReader` output): a multiple of four characters, padding only at the end.
 */
function base64Bytes(data: string): number | undefined {
	if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return undefined;
	const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
	return (data.length / 4) * 3 - padding;
}

/**
 * One note's pasted images: only on a form that accepts them, each of a type a model takes as
 * is, non-empty and within the size, count and total caps. The TUI converts any other type to
 * PNG (`ensureSupportedImageInput`) before it attaches it, but that cannot decode SVG, so the
 * browser converts and a type the SDK would have to convert is refused here.
 */
function checkNoteImages(images: unknown, acceptImages: boolean, tally: ImageTally): void {
	if (images === undefined) return;
	if (!acceptImages) throw new InvalidFormAnswerError("this form does not take images");
	if (!Array.isArray(images)) throw new InvalidFormAnswerError("note images are malformed");
	if (images.length > UI_FORM_NOTE_IMAGES_MAX) {
		throw new InvalidFormAnswerError(
			`more than ${UI_FORM_NOTE_IMAGES_MAX} images in one option note`,
		);
	}
	for (const image of images as unknown[]) {
		// Untrusted wire data, like the answer that carries it.
		const entry = image as { data?: unknown; mimeType?: unknown } | null;
		if (
			typeof entry !== "object" ||
			entry === null ||
			typeof entry.data !== "string" ||
			typeof entry.mimeType !== "string"
		) {
			throw new InvalidFormAnswerError("note images are malformed");
		}
		if (!SUPPORTED_INPUT_IMAGE_MIME_TYPES.has(entry.mimeType)) {
			throw new InvalidFormAnswerError(`a note image has an unsupported type: ${entry.mimeType}`);
		}
		const bytes = base64Bytes(entry.data);
		if (bytes === undefined || bytes === 0) {
			throw new InvalidFormAnswerError("a note image is empty or not base64");
		}
		if (bytes > MAX_IMAGE_BYTES) {
			throw new InvalidFormAnswerError(
				`a note image is over the ${MAX_IMAGE_BYTES / 1_000_000} MB limit`,
			);
		}
		tally.count += 1;
		tally.bytes += bytes;
	}
	if (tally.count > UI_FORM_IMAGES_MAX || tally.bytes > UI_FORM_IMAGES_MAX_BYTES) {
		throw new InvalidFormAnswerError(
			`more than ${UI_FORM_IMAGES_MAX} images, or over ${UI_FORM_IMAGES_MAX_BYTES / 1_000_000} MB of images, in one form`,
		);
	}
}

/** Checked notes of a choice answer; a malformed list, an oversize note, a repeated option or a bad image is invalid. */
function checkNotes(
	notes: unknown,
	options: number,
	acceptImages: boolean,
	tally: ImageTally,
): void {
	if (notes === undefined) return;
	if (!Array.isArray(notes)) throw new InvalidFormAnswerError("option notes are malformed");
	const seen = new Set<number>();
	for (const note of notes as unknown[]) {
		// Untrusted wire data, like the answer that carries it.
		const entry = note as { option?: unknown; text?: unknown; images?: unknown } | null;
		if (
			typeof entry !== "object" ||
			entry === null ||
			!isIndex(entry.option, options) ||
			seen.has(entry.option) ||
			typeof entry.text !== "string"
		) {
			throw new InvalidFormAnswerError("option notes are malformed");
		}
		if (entry.text.length > UI_FORM_NOTE_MAX_LENGTH) {
			throw new InvalidFormAnswerError(
				`an option note is longer than ${UI_FORM_NOTE_MAX_LENGTH} characters`,
			);
		}
		checkNoteImages(entry.images, acceptImages, tally);
		seen.add(entry.option);
	}
}

/** The raw answers of a `kind` report (a submit or a given report) by field index; a malformed entry is invalid. */
function answersByIndex(
	form: HtmlForm,
	raw: unknown,
	kind: "submit" | "given",
	acceptImages: boolean,
): Map<number, UiFormFieldAnswer> {
	if (typeof raw !== "object" || raw === null)
		throw new InvalidFormAnswerError("not a form answer");
	const { kind: rawKind, answers } = raw as { kind?: unknown; answers?: unknown };
	if (rawKind !== kind || !Array.isArray(answers))
		throw new InvalidFormAnswerError("not a form answer");
	const byIndex = new Map<number, UiFormFieldAnswer>();
	let notes = 0;
	const tally: ImageTally = { count: 0, bytes: 0 };
	for (const answer of answers as unknown[]) {
		// Untrusted wire data: every property is checked before the entry is used as an answer.
		const entry = answer as {
			kind?: unknown;
			index?: unknown;
			text?: unknown;
			checked?: unknown;
			other?: unknown;
			notes?: unknown;
		} | null;
		if (typeof entry !== "object" || entry === null || !isIndex(entry.index, form.fields.length)) {
			throw new InvalidFormAnswerError("an answer names a field the form does not have");
		}
		const field = form.fields[entry.index]!;
		if (entry.kind !== field.kind) {
			throw new InvalidFormAnswerError(`the answer to field ${entry.index} has the wrong kind`);
		}
		if (entry.kind === "text") {
			if (typeof entry.text !== "string")
				throw new InvalidFormAnswerError("a text answer is not text");
		} else if (
			!Array.isArray(entry.checked) ||
			!entry.checked.every((i) => isIndex(i, (field as ChoiceField).options.length)) ||
			(entry.other !== undefined && typeof entry.other !== "string")
		) {
			throw new InvalidFormAnswerError("a choice answer is malformed");
		} else {
			checkNotes(entry.notes, (field as ChoiceField).options.length, acceptImages, tally);
			notes += Array.isArray(entry.notes) ? entry.notes.length : 0;
			if (notes > UI_FORM_NOTES_MAX) {
				throw new InvalidFormAnswerError(`more than ${UI_FORM_NOTES_MAX} option notes`);
			}
		}
		byIndex.set(entry.index, entry as UiFormFieldAnswer);
	}
	return byIndex;
}

/**
 * An option's shown label as the TUI names it in a note: its label text without control
 * characters, whitespace folded to single spaces, else its value. Derived here because
 * the SDK's `optionText` (`pi-tui/src/html-form/dialog.ts`) is private: tabs become
 * spaces, every other control character but `\n` goes, then whitespace runs fold.
 */
function optionLabel(option: ChoiceOption): string {
	return (
		spansText(option.label)
			// eslint-disable-next-line no-control-regex -- the control characters are what goes.
			.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
			.replace(/\s+/g, " ")
			.trim() || option.value
	);
}

/**
 * A note's text and pasted images as the SDK's dialog saves them: the trimmed text, then
 * images whose `[Image #N]` marker is gone dropped and the rest renumbered by appearance
 * (`compactImageAttachments`), so `images[N-1]` is marker N's image.
 */
function noteWithImages(
	text: string,
	images: readonly UiFormNoteImage[] | undefined,
): { text: string; images?: ImageContent[] } {
	if (!images?.length) return { text };
	const compacted = compactImageAttachments(
		text,
		images.map((image) => ({ type: "image", data: image.data, mimeType: image.mimeType })),
	);
	return compacted.images.length > 0 ? compacted : { text: compacted.text };
}

/**
 * The SDK's notes for one choice answer: a note counts only on an option that is part of
 * the submitted value (checked, enabled, and not set aside by a single-choice group's
 * Other text) of a named field, with its text trimmed; a blank note is no note, and its
 * images go with it. Fields and options keep form order, as the TUI's `optionNotes` lists
 * them.
 */
function chosenNotes(
	field: ChoiceField,
	answer: UiFormChoiceAnswer,
	checked: readonly number[],
	question: string,
): OptionNote[] {
	if (!field.name || !answer.notes) return [];
	const typed = field.other ? answer.other?.trim() : undefined;
	const given = new Map(answer.notes.map((note) => [note.option, note]));
	return field.options.flatMap((option, index) => {
		const note = given.get(index);
		const text = note?.text.trim();
		const chosen = checked.includes(index) && !option.disabled && (isArrayChoice(field) || !typed);
		if (!note || !text || !chosen) return [];
		return [
			{
				name: field.name,
				question,
				option: optionLabel(option),
				value: option.value,
				...noteWithImages(text, note.images),
			},
		];
	});
}

/**
 * The form's data and notes under `answers`: hidden pairs, then each named field's value from
 * `choiceValue`/`textValue` (a field the answers leave out keeps its default), and the notes on
 * chosen options (see {@link chosenNotes}). With `validate`, every named or answered field must
 * pass the SDK's `fieldError`.
 */
function answeredForm(
	form: HtmlForm,
	answers: Map<number, UiFormFieldAnswer>,
	validate: boolean,
): { data: HtmlFormData; notes: OptionNote[] } {
	const questions = fieldQuestions(form);
	const data: HtmlFormData = {};
	const notes: OptionNote[] = [];
	for (const [name, value] of form.hidden) data[name] = value;
	form.fields.forEach((field, index) => {
		const answer = answers.get(index);
		// An unnamed control submits nothing: unanswered, it has no value to check either.
		if (!field.name && !answer) return;
		const question = questions.get(field) ?? field.name;
		let value;
		if (field.kind === "text") {
			value = textValue(field, answer?.kind === "text" ? answer.text : field.value);
		} else {
			const given = answer?.kind === "choice" ? answer : undefined;
			const checked = given
				? field.multi
					? given.checked
					: given.checked.slice(-1)
				: defaultChecked(field);
			value = choiceValue(field, new Set(checked), given?.other);
			if (given) notes.push(...chosenNotes(field, given, checked, question));
		}
		const error = validate ? fieldError(field, value) : undefined;
		if (error) throw new InvalidFormAnswerError(`"${question}": ${error}`);
		if (field.name && value !== undefined) data[field.name] = value;
	});
	return { data, notes };
}

/**
 * The SDK's form dialog result for a submitted answer. `data`: hidden pairs, then each
 * named field's value from `choiceValue`/`textValue`; a field the answer leaves out keeps
 * its default. `notes`: the notes on chosen options (see {@link chosenNotes}), present
 * only when there is one, so an answer without notes gives exactly `{ data }`. Every named
 * or answered field must pass the SDK's `fieldError` (required, min/max, length, pattern,
 * email/url): the browser checks the same rules before it submits, so a rejection here
 * comes from a stale or foreign client. Note images are accepted only with `acceptImages`
 * (the request's flag) and are bounded in type, size and count (see {@link checkNoteImages}).
 *
 * @throws {InvalidFormAnswerError} the answer or its notes are malformed, or a field fails its rules.
 */
export function formResultFromSubmit(
	form: HtmlForm,
	raw: unknown,
	options: { acceptImages?: boolean } = {},
): { data: HtmlFormData; notes?: OptionNote[] } {
	const answers = answersByIndex(form, raw, "submit", options.acceptImages === true);
	const { data, notes } = answeredForm(form, answers, true);
	return notes.length > 0 ? { data, notes } : { data };
}

/**
 * What a `ui_given` report says the user has answered so far, as the SDK's TUI form gives it
 * to `onAbandon` when a message closes it before a submit (`HtmlFormDialog.givenAnswers`): the
 * named fields whose value differs from the form's defaults, and the notes on chosen options
 * (text only: a report carries no images). Undefined when there are neither. Partial answers
 * are no submit, so the form's rules (required, ranges, patterns) do not apply.
 *
 * @throws {InvalidFormAnswerError} the report or its notes are malformed.
 */
export function formGivenFromReport(
	form: HtmlForm,
	raw: unknown,
): { data: HtmlFormData; notes: OptionNote[] } | undefined {
	const current = answeredForm(form, answersByIndex(form, raw, "given", false), false);
	const defaults = defaultFormData(form);
	const data: HtmlFormData = {};
	let changed = false;
	for (const [name, value] of Object.entries(current.data)) {
		if (JSON.stringify(value) === JSON.stringify(defaults[name])) continue;
		data[name] = value;
		changed = true;
	}
	return changed || current.notes.length > 0 ? { data, notes: current.notes } : undefined;
}
