import type { ImageContent } from "@oh-my-pi/pi-ai";
import { compactImageMarkers } from "@oh-my-pi/pi-coding-agent/modes/view-model/prompt/composer-attachments";
import {
	cardQuestion,
	choiceValue,
	defaultFormData,
	fieldQuestions,
	type FormImages,
	type HtmlFormData,
	isArrayChoice,
	type OptionNote,
	textValue,
} from "@oh-my-pi/pi-coding-agent/tools/html-form/data";
import {
	type ChoiceField,
	type ChoiceOption,
	type FormBlock,
	type FormField,
	type FormSpan,
	type HtmlForm,
	spansText,
	type SwipeCard,
} from "@oh-my-pi/pi-coding-agent/tools/html-form/parse";
import { SUPPORTED_INPUT_IMAGE_MIME_TYPES } from "@oh-my-pi/pi-coding-agent/utils/image-input";
import {
	UI_FORM_IMAGES_MAX,
	UI_FORM_IMAGES_MAX_BYTES,
	UI_FORM_NOTE_IMAGES_MAX,
	UI_FORM_NOTE_MAX_LENGTH,
	UI_FORM_NOTES_MAX,
	type UiFormBlock,
	type UiFormCardAnswer,
	type UiFormChoiceAnswer,
	type UiFormField,
	type UiFormFieldAnswer,
	type UiFormNoteImage,
	type UiFormParams,
	type UiFormSection,
	type UiFormSpan,
} from "#lib/wire/ask-form";
import { MAX_IMAGE_BYTES } from "#lib/wire/image-limits";
import { loadMedia, type Media, svgMedia } from "./form-media";

// ---------------------------------------------------------------------------
// The `formDialog` ui_request, session side: the SDK's parsed HTML form as the
// JSON-safe structure the browser draws, and the browser's (or a collab
// guest's) answer back as the SDK's form data and option notes. The SDK helpers
// do every value rule, so submitted data matches the TUI's byte for byte; rule
// breaks are warnings-only and never refused. A `<booldeck>` deck's cards ride as
// radio groups (see {@link cardChoice}) marked with their deck position, so a
// browser that draws decks shows the swipe UI and one that does not keeps the rows.
// ---------------------------------------------------------------------------

/** Largest picture the browser is sent (decoded bytes). Frames ride a 1 MiB envelope, so far below the SDK's 10 MiB load cap. */
export const FORM_IMAGE_MAX_BYTES = 256 * 1024;
/** Decoded bytes of all pictures in one form; later pictures beyond it are dropped. */
export const FORM_IMAGES_MAX_BYTES = 512 * 1024;

/** A malformed browser or guest answer; thrown, so the ask tool reports it to the model. */
export class InvalidFormAnswerError extends Error {}

function dataUri(media: Media): string {
	return `data:${media.mime};base64,${media.bytes.toBase64()}`;
}

/** The row of a card's radio group that leaves the card unanswered, named as the SDK's own hosts name it. */
const CARD_SKIP = "Skip";

/**
 * A named `<booldeck>` card as the browser asks it: a radio group of its two sides and Skip,
 * nothing checked and nothing required. The SDK's deck swipes a card right (`true`), left
 * (`false`) or skips it (left out of the data); its hosts without a deck ask a card the same
 * way, a select of its sides and Skip (the ask tool's `askCard`, a collab guest's
 * `#runGuestCard` in `modes/controllers/extension-ui-controller.ts`).
 */
function cardChoice(card: SwipeCard): ChoiceField {
	const option = (text: string, value: string): ChoiceOption => ({
		value,
		label: [{ text }],
		checked: false,
		disabled: false,
	});
	return {
		kind: "choice",
		name: card.name,
		multi: false,
		select: false,
		other: false,
		label: [],
		options: [option(card.yes, "true"), option(card.no, "false"), option(CARD_SKIP, "")],
		required: false,
	};
}

/** A card's verdict for the row of its {@link cardChoice} group: `true`/`false` for its sides, nothing for Skip. */
function cardVerdict(row: number | undefined): boolean | undefined {
	return row === 0 ? true : row === 1 ? false : undefined;
}

/** One control the browser answers by index: a form field, or a named card as its {@link cardChoice} group. */
interface Answerable {
	field: FormField;
	card?: SwipeCard;
	/** A named card's position in the form's deck (the order the SDK's deck swipes). */
	cardIndex?: number;
}

/** What the browser answers, by answer index: the form's fields in document order, then its named cards. */
function answerables(form: HtmlForm): Answerable[] {
	return [
		...form.fields.map((field) => ({ field })),
		...form.cards.flatMap((card, cardIndex) =>
			card.name ? [{ field: cardChoice(card), card, cardIndex }] : [],
		),
	];
}

/**
 * Spans as the wire carries them. `<mark>` highlighting (SDK 19.4.1) rides as its own
 * style now that the wire has one.
 */
function uiSpans(spans: readonly FormSpan[]): UiFormSpan[] {
	return spans.map(({ text, style }) => (style ? { text, style } : { text }));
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
 * A Mermaid diagram rides as its source for the browser to draw. Each named card of a
 * `<booldeck>` deck follows the form's sections as an untitled section of its own: its
 * content (its question first), then its {@link cardChoice} radio group, marked with the
 * card's deck position and side labels so a browser that draws decks can show the swipe UI.
 */
export async function buildFormParams(
	form: HtmlForm,
	options: { cwd: string; signal: AbortSignal },
): Promise<UiFormParams> {
	const entries = answerables(form);
	const pictures: PictureBlock[] = [];
	const blockLists = [
		...form.sections.map((section) => section.blocks),
		...entries.flatMap(({ card }) => (card ? [card.blocks] : [])),
	];
	for (const blocks of blockLists) {
		for (const block of blocks) {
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
	const indices = new Map<FormField, number>(entries.map(({ field }, i) => [field, i]));
	const uiField = (field: FormField, entry?: Answerable): UiFormField => {
		// ChoiceField/TextField are the wire's field shapes plus index and question.
		const card = entry?.card;
		const base = {
			index: indices.get(field)!,
			question: card ? cardQuestion(card) : (questions.get(field) ?? field.name),
		};
		return field.kind === "choice"
			? {
					...field,
					...base,
					label: uiSpans(field.label),
					options: field.options.map((option) => ({ ...option, label: uiSpans(option.label) })),
					...(card !== undefined
						? { card: { index: entry!.cardIndex!, yes: card.yes, no: card.no } }
						: {}),
				}
			: { ...field, ...base, label: uiSpans(field.label) };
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
			case "mermaid":
				return { kind: "mermaid", source: block.source };
			case "text":
				return { kind: "text", spans: uiSpans(block.spans), heading: block.heading };
			case "list":
				return { kind: "list", items: block.items.map(uiSpans), ordered: block.ordered };
			case "table":
				return {
					kind: "table",
					rows: block.rows.map((row) => row.map(uiSpans)),
					headerRows: block.headerRows,
				};
			case "pre":
				return block;
		}
	};

	const sections: UiFormSection[] = form.sections.map((section) => ({
		title: uiSpans(section.title),
		blocks: section.blocks.flatMap((block) => uiBlock(block) ?? []),
	}));
	for (const entry of entries) {
		if (entry.card === undefined) continue;
		sections.push({
			title: [],
			blocks: [
				...entry.card.blocks.flatMap((block) => uiBlock(block) ?? []),
				{ kind: "field", field: uiField(entry.field, entry) },
			],
		});
	}
	return { sections, hidden: form.hidden };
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
 * One answer's pasted images: only on a form that accepts them, each of a type a model takes
 * as is, non-empty and within the size, count and total caps. Used for an option note, a
 * text field and a choice field's Other answer alike; the TUI converts any other type to
 * PNG (`ensureSupportedImageInput`) before it attaches it, but that cannot decode SVG, so the
 * browser converts and a type the SDK would have to convert is refused here.
 */
function checkAnswerImages(images: unknown, acceptImages: boolean, tally: ImageTally): void {
	if (images === undefined) return;
	if (!acceptImages) throw new InvalidFormAnswerError("this form does not take images");
	if (!Array.isArray(images)) throw new InvalidFormAnswerError("answer images are malformed");
	if (images.length > UI_FORM_NOTE_IMAGES_MAX) {
		throw new InvalidFormAnswerError(`more than ${UI_FORM_NOTE_IMAGES_MAX} images in one answer`);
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
			throw new InvalidFormAnswerError("answer images are malformed");
		}
		if (!SUPPORTED_INPUT_IMAGE_MIME_TYPES.has(entry.mimeType)) {
			throw new InvalidFormAnswerError(
				`an answer image has an unsupported type: ${entry.mimeType}`,
			);
		}
		const bytes = base64Bytes(entry.data);
		if (bytes === undefined || bytes === 0) {
			throw new InvalidFormAnswerError("an answer image is empty or not base64");
		}
		if (bytes > MAX_IMAGE_BYTES) {
			throw new InvalidFormAnswerError(
				`an answer image is over the ${MAX_IMAGE_BYTES / 1_000_000} MB limit`,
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
		checkAnswerImages(entry.images, acceptImages, tally);
		seen.add(entry.option);
	}
}

/**
 * The raw answers of a `kind` report (a submit or a given report) by answer index (see
 * {@link answerables}); a malformed entry is invalid. A card's index takes either the
 * deck's own {@link UiFormCardAnswer} or the standalone radio group's
 * {@link UiFormChoiceAnswer}, so a browser that predates the deck keeps working.
 */
function answersByIndex(
	entries: readonly Answerable[],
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
			images?: unknown;
			verdict?: unknown;
			note?: unknown;
		} | null;
		if (typeof entry !== "object" || entry === null || !isIndex(entry.index, entries.length)) {
			throw new InvalidFormAnswerError("an answer names a field the form does not have");
		}
		const { field, card } = entries[entry.index]!;
		const cardAnswer = entry.kind === "card";
		if (cardAnswer ? card === undefined : entry.kind !== field.kind) {
			throw new InvalidFormAnswerError(`the answer to field ${entry.index} has the wrong kind`);
		}
		if (cardAnswer) {
			if (
				entry.verdict !== undefined &&
				entry.verdict !== "yes" &&
				entry.verdict !== "no" &&
				entry.verdict !== "skip"
			) {
				throw new InvalidFormAnswerError("a card verdict is malformed");
			}
			if (entry.note !== undefined) {
				if (typeof entry.note !== "string") {
					throw new InvalidFormAnswerError("a card note is malformed");
				}
				if (entry.note.length > UI_FORM_NOTE_MAX_LENGTH) {
					throw new InvalidFormAnswerError(
						`a card note is longer than ${UI_FORM_NOTE_MAX_LENGTH} characters`,
					);
				}
				notes += 1;
				if (notes > UI_FORM_NOTES_MAX) {
					throw new InvalidFormAnswerError(`more than ${UI_FORM_NOTES_MAX} option notes`);
				}
			}
		} else if (entry.kind === "text") {
			if (typeof entry.text !== "string")
				throw new InvalidFormAnswerError("a text answer is not text");
			checkAnswerImages(entry.images, acceptImages, tally);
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
			checkAnswerImages(entry.images, acceptImages, tally);
		}
		byIndex.set(entry.index, entry as UiFormFieldAnswer);
	}
	return byIndex;
}

/**
 * An option's shown label as a note names it: its label text without control characters,
 * whitespace folded to single spaces, else its value: tabs become spaces, every other
 * control character but `\n` goes, then whitespace runs fold (the SDK's form dialog
 * `optionText`, which was private, as of SDK 19.0).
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
 * An answer's text and pasted images as the SDK's dialog saves them: images whose
 * `[Image #N]` marker is gone dropped and the rest renumbered by appearance
 * (`compactImageMarkers` by appearance), so `images[N-1]` is marker N's image. Used for
 * option notes, text fields and a choice field's Other answer alike.
 */
function textWithImages(
	text: string,
	images: readonly UiFormNoteImage[] | undefined,
): { text: string; images?: ImageContent[] } {
	if (!images?.length) return { text };
	const attached = images.map((image): ImageContent => ({
		type: "image",
		data: image.data,
		mimeType: image.mimeType,
	}));
	const compacted = compactImageMarkers(text, attached.length, { byAppearance: true });
	if (!compacted) return { text, images: attached };
	const kept = compacted.keep.map((index) => attached[index]!);
	return kept.length > 0 ? { text: compacted.text, images: kept } : { text: compacted.text };
}

/**
 * The SDK's notes for one choice answer: a note counts only on an option that is part of
 * the submitted value (checked, enabled, and not set aside by a single-choice group's
 * Other text) of a named field, with its text trimmed; a blank note is no note, and its
 * images go with it. Fields and options keep form order, as the TUI's `optionNotes` lists
 * them. `valueOf` gives a note's `value`: the option's value, or for a card's group its
 * verdict (`true`/`false`, none for Skip, as the SDK's deck notes carry it).
 */
function chosenNotes(
	field: ChoiceField,
	answer: UiFormChoiceAnswer,
	checked: readonly number[],
	question: string,
	valueOf: (index: number) => OptionNote["value"] = (index) => field.options[index]!.value,
): OptionNote[] {
	if (!field.name || !answer.notes) return [];
	const typed = field.other ? answer.other?.trim() : undefined;
	const given = new Map(answer.notes.map((note) => [note.option, note]));
	return field.options.flatMap((option, index) => {
		const note = given.get(index);
		const text = note?.text.trim();
		const chosen = checked.includes(index) && !option.disabled && (isArrayChoice(field) || !typed);
		if (!note || !text || !chosen) return [];
		const value = valueOf(index);
		return [
			{
				name: field.name,
				question,
				option: optionLabel(option),
				...(value === undefined ? {} : { value }),
				...textWithImages(text, note.images),
			},
		];
	});
}

/**
 * The form's data, notes and free-text images under `answers`: hidden pairs, then each named
 * field's value from `choiceValue`/`textValue` (a field the answers leave out keeps its
 * default), each named card's verdict and note, the notes on chosen options (see
 * {@link chosenNotes}), and the images pasted into text fields and Other answers, by control
 * name. Rules are not applied: the SDK's form dialog flags rule breaks as warnings and always
 * submits what the user entered.
 */
function answeredForm(
	form: HtmlForm,
	entries: readonly Answerable[],
	answers: Map<number, UiFormFieldAnswer>,
): { data: HtmlFormData; notes: OptionNote[]; images: Map<string, ImageContent[]> } {
	const questions = fieldQuestions(form);
	// A null prototype keeps a control named `__proto__` an ordinary key, as the SDK's own form data does.
	const data: HtmlFormData = Object.create(null);
	const notes: OptionNote[] = [];
	const images = new Map<string, ImageContent[]>();
	for (const [name, value] of form.hidden) data[name] = value;
	entries.forEach(({ field, card }, index) => {
		const answer = answers.get(index);
		if (card && field.kind === "choice") {
			if (answer?.kind === "card") {
				if (answer.verdict === "yes" || answer.verdict === "no") {
					data[card.name] = answer.verdict === "yes";
				}
				const text = answer.note?.trim();
				if (text) {
					notes.push({
						name: card.name,
						question: cardQuestion(card),
						option:
							answer.verdict === "yes" ? card.yes : answer.verdict === "no" ? card.no : "Skip",
						...(answer.verdict === "yes" || answer.verdict === "no"
							? { value: answer.verdict === "yes" }
							: {}),
						text,
					});
				}
				return;
			}
			// A browser without the deck answers the card's stand-in radio group.
			const given = answer?.kind === "choice" ? answer : undefined;
			const checked = given ? given.checked.slice(-1) : [];
			const verdict = cardVerdict(checked[0]);
			if (verdict !== undefined) data[card.name] = verdict;
			if (given) notes.push(...chosenNotes(field, given, checked, cardQuestion(card), cardVerdict));
			return;
		}
		// An unnamed control submits nothing: unanswered, it has no value to check either.
		if (!field.name && !answer) return;
		const question = questions.get(field) ?? field.name;
		let value;
		if (field.kind === "text") {
			const given = answer?.kind === "text" ? answer : undefined;
			const written = textWithImages(given ? given.text : field.value, given?.images);
			value = textValue(field, written.text);
			if (written.images?.length) images.set(field.name, written.images);
		} else {
			const given = answer?.kind === "choice" ? answer : undefined;
			const checked = given
				? field.multi
					? given.checked
					: given.checked.slice(-1)
				: defaultChecked(field);
			const other = textWithImages(given?.other ?? "", given?.images);
			value = choiceValue(field, new Set(checked), given ? other.text : undefined);
			if (given) notes.push(...chosenNotes(field, given, checked, question));
			if (field.other && other.text.trim() !== "" && other.images?.length) {
				images.set(field.name, other.images);
			}
		}
		if (field.name && value !== undefined) data[field.name] = value;
	});
	return { data, notes, images };
}

/**
 * The SDK's form dialog result for a submitted answer. `data`: hidden pairs, then each
 * named field's value from `choiceValue`/`textValue`; a field the answer leaves out keeps
 * its default; then each named card answered with a side, `true` or `false`. `notes`: the
 * notes on chosen options and cards (see {@link chosenNotes}), and `images`: images pasted
 * into text fields and Other answers, by control name, each with the text markers renumbered
 * by appearance. Both are present only with an entry, so an answer without them gives
 * exactly `{ data }`. Rule breaks (required, min/max, length, pattern, email/url) are not
 * refused: the form flags them as warnings and always submits (SDK 19.2.0).
 *
 * @throws {InvalidFormAnswerError} the answer, its notes or its images are malformed.
 */
export function formResultFromSubmit(
	form: HtmlForm,
	raw: unknown,
	options: { acceptImages?: boolean } = {},
): { data: HtmlFormData; notes?: OptionNote[]; images?: FormImages } {
	const entries = answerables(form);
	const answers = answersByIndex(entries, raw, "submit", options.acceptImages === true);
	const { data, notes, images } = answeredForm(form, entries, answers);
	return {
		data,
		...(notes.length > 0 ? { notes } : {}),
		...(images.size > 0 ? { images } : {}),
	};
}

/**
 * What a `ui_given` report says the user has answered so far, as the SDK's TUI form gives it
 * to `onAbandon` when a message closes it before a submit (`givenFormAnswers` in
 * `modes/controllers/extension-ui-controller.ts`): the named fields and cards whose value
 * differs from the form's defaults, and the notes on chosen options (text only: a report
 * carries no images). Undefined when there are neither. Partial answers are no submit, so the
 * form's rules (required, ranges, patterns) do not apply.
 *
 * @throws {InvalidFormAnswerError} the report or its notes are malformed.
 */
export function formGivenFromReport(
	form: HtmlForm,
	raw: unknown,
): { data: HtmlFormData; notes: OptionNote[] } | undefined {
	const entries = answerables(form);
	const current = answeredForm(form, entries, answersByIndex(entries, raw, "given", false));
	const defaults = defaultFormData(form);
	const data: HtmlFormData = Object.create(null);
	let changed = false;
	for (const [name, value] of Object.entries(current.data)) {
		if (JSON.stringify(value) === JSON.stringify(defaults[name])) continue;
		data[name] = value;
		changed = true;
	}
	return changed || current.notes.length > 0 ? { data, notes: current.notes } : undefined;
}
