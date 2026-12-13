/**
 * Image paste into an ask form's free-text answers: option notes, text fields and a choice
 * field's Other answer. The clipboard's images are read with the composer's own helpers
 * (`prompt/paste.ts`), converted to a type a model takes as is, checked against the form's
 * caps, and each is added with its marker at the cursor. This is the browser step around
 * image state, which only a paste changes (the rest of it, shown and sent with the form, is
 * in `prompt/ask-form.ts`). Only a form that accepts images reaches it, and the dialog loads
 * it on the first image paste (`import()`), so none of it is in the entry chunk.
 */

import {
	UI_FORM_IMAGES_MAX,
	UI_FORM_IMAGES_MAX_BYTES,
	UI_FORM_NOTE_IMAGES_MAX,
	UI_FORM_NOTE_MAX_LENGTH,
	type UiFormChoiceField,
	type UiFormNoteImage,
	type UiFormTextField,
} from "#lib/wire/ask-form";
import { imageDecodedBytes, MODEL_IMAGE_MIME_RE } from "#lib/wire/image-limits";
import {
	noteImages,
	setNote,
	setOther,
	type ChoiceState,
	type FormState,
	type TextState,
} from "./ask-form";
import {
	clipboardImageCandidates,
	readImagePayload,
	unsupportedImageReason,
	validateImage,
} from "./paste";

/**
 * An image the browser can draw as PNG: SVG, BMP, AVIF and anything else an `<img>` decodes
 * are painted onto a canvas at their natural size. Rejects when the browser cannot decode it
 * or it has no size (an SVG without width and height).
 */
async function rasterizeToPng(file: Blob): Promise<Blob> {
	const url = URL.createObjectURL(file);
	try {
		const element = new Image();
		element.src = url;
		await element.decode();
		const { naturalWidth: width, naturalHeight: height } = element;
		if (width === 0 || height === 0) throw new Error("image has no size");
		const canvas = new OffscreenCanvas(width, height);
		const context = canvas.getContext("2d");
		if (!context) throw new Error("2d canvas unavailable");
		context.drawImage(element, 0, 0);
		return await canvas.convertToBlob({ type: "image/png" });
	} finally {
		URL.revokeObjectURL(url);
	}
}

/**
 * {@link readImagePayload} for an image that must reach a model as is (an ask-form answer): a
 * type the model takes natively (`MODEL_IMAGE_MIME_RE`) is read unchanged, any other is
 * converted to PNG first, as the TUI does with a pasted image. Rejects when it cannot be decoded.
 */
async function readModelImagePayload(file: Blob): Promise<ImagePayload> {
	return readImagePayload(MODEL_IMAGE_MIME_RE.test(file.type) ? file : await rasterizeToPng(file));
}

/** One image item of a paste, its file taken while the paste event ran (`getAsFile` works only then). */
export interface ClipboardImage {
	type: string;
	file: File | null;
}

/** One image read off the clipboard, as an ask-form answer keeps it. */
type ImagePayload = UiFormNoteImage;

/**
 * The images of a clipboard paste, read and validated as the composer's paste does (see
 * `clipboardImageCandidates`, `validateImage`), each converted to a type a model takes as is
 * (`readModelImagePayload`): one payload per supported item, or the first alternate encoding
 * that converts. `error` is the refusal of the last image that could not be taken, shown next
 * to the field that was pasted into.
 */
async function readClipboardImages(
	items: ReadonlyArray<ClipboardImage>,
	label = "Pasted image",
): Promise<{ images: ImagePayload[]; error?: string }> {
	const { attach, convert } = clipboardImageCandidates(items);
	const files = (list: typeof items): File[] => list.flatMap((item) => item.file ?? []);
	const images: ImagePayload[] = [];
	let error: string | undefined;
	const take = async (candidates: File[]): Promise<void> => {
		for (const file of candidates) {
			try {
				const image = await readModelImagePayload(file);
				const check = validateImage(image.mimeType, imageDecodedBytes(image.data), label);
				if (check.ok) images.push(image);
				else error = check.reason ?? `${label} was rejected.`;
				return;
			} catch {
				// Undecodable encoding: try the next one.
			}
		}
		error = unsupportedImageReason(
			label,
			candidates.map((file) => file.type),
		);
	};
	for (const file of files(attach)) await take([file]);
	const alternates = files(convert);
	if (alternates.length > 0) await take(alternates);
	return error === undefined ? { images } : { images, error };
}

/** Pixel size of an image payload, or undefined when the browser cannot decode it (an SVG without a size, a corrupt file). */
async function imageDimensions(
	image: ImagePayload,
): Promise<{ width: number; height: number } | undefined> {
	try {
		const element = new Image();
		element.src = `data:${image.mimeType};base64,${image.data}`;
		await element.decode();
		const { naturalWidth: width, naturalHeight: height } = element;
		return width > 0 && height > 0 ? { width, height } : undefined;
	} catch {
		return undefined;
	}
}

/** The marker a paste writes into an answer for its Nth image (the SDK's `formatVisionMarker`). */
export function imageMarker(n: number, dims?: { width: number; height: number }): string {
	return dims ? `[Image #${n}, ${dims.width}x${dims.height}]` : `[Image #${n}]`;
}

/** Image count and decoded bytes held over every answer of the form, drafts included. */
export function formImageUsage(state: FormState): { count: number; bytes: number } {
	let count = 0;
	let bytes = 0;
	const add = (images: readonly UiFormNoteImage[] | undefined): void => {
		for (const image of images ?? []) {
			count += 1;
			bytes += imageDecodedBytes(image.data);
		}
	};
	for (const entry of Object.values(state)) {
		if ("notes" in entry) {
			for (const images of Object.values(entry.noteImages ?? {})) add(images);
			add(entry.otherImages);
		} else {
			add(entry.images);
		}
	}
	return { count, bytes };
}

/**
 * Why `image` cannot join an answer holding `images` and `text`, or undefined when it can: the
 * answer, the form and the text have room for it (the session refuses an answer over the same
 * caps). `marker` is the text that would be inserted; `maxLength` bounds the text when its
 * box does (a note's textarea, a field's `maxlength`).
 */
function imageRefusal(
	state: FormState,
	text: string,
	images: readonly UiFormNoteImage[],
	image: UiFormNoteImage,
	marker: string,
	maxLength: number | undefined,
): string | undefined {
	if (images.length >= UI_FORM_NOTE_IMAGES_MAX) {
		return `An answer takes at most ${UI_FORM_NOTE_IMAGES_MAX} images.`;
	}
	const usage = formImageUsage(state);
	if (usage.count + 1 > UI_FORM_IMAGES_MAX) {
		return `A form takes at most ${UI_FORM_IMAGES_MAX} images.`;
	}
	if (usage.bytes + imageDecodedBytes(image.data) > UI_FORM_IMAGES_MAX_BYTES) {
		return `A form takes at most ${UI_FORM_IMAGES_MAX_BYTES / 1_000_000} MB of images.`;
	}
	if (maxLength !== undefined && text.length + marker.length > maxLength) {
		return "The answer is too long for another image.";
	}
	return undefined;
}

/** Add a pasted image at the selection (clamped to the text), replacing selected text; `caret` is after the marker. */
function addImageAtCaret(
	text: string,
	images: readonly UiFormNoteImage[],
	image: UiFormNoteImage,
	dims: { width: number; height: number } | undefined,
	selection: { start: number; end: number },
): { text: string; images: UiFormNoteImage[]; caret: number } {
	const next = [...images, image];
	const marker = imageMarker(next.length, dims);
	const start = Math.min(selection.start, text.length);
	const end = Math.min(Math.max(selection.end, start), text.length);
	return {
		text: `${text.slice(0, start)}${marker}${text.slice(end)}`,
		images: next,
		caret: start + marker.length,
	};
}

/**
 * Why `image` cannot join the option's note, or undefined when it can (see `imageRefusal`).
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
	return imageRefusal(
		state,
		choice.notes[option] ?? "",
		noteImages(choice, option),
		image,
		marker,
		UI_FORM_NOTE_MAX_LENGTH,
	);
}

/** A target a paste can add images to: its working text and images, and how a new pair applies. */
interface ImagePasteTarget {
	state: () => FormState;
	read: () => { text: string; images: readonly UiFormNoteImage[] };
	write: (text: string, images: UiFormNoteImage[]) => void;
	/** Longest the answer's text may grow, when its box enforces one. */
	maxLength?: number;
}

/**
 * Add the clipboard's images to `target` at `selection`, in order; an image that does not fit
 * is refused and stops the paste. Resolves to the cursor position after the last marker and
 * the refusal to show, if any.
 */
async function pasteImages(
	items: ReadonlyArray<ClipboardImage>,
	target: ImagePasteTarget,
	selection: { start: number; end: number },
): Promise<{ caret: number; error?: string }> {
	const { images, error } = await readClipboardImages(items);
	let at = selection;
	for (const image of images) {
		const dims = await imageDimensions(image);
		// The state may have moved on while the image decoded.
		const current = target.read();
		const marker = imageMarker(current.images.length + 1, dims);
		const refusal = imageRefusal(
			target.state(),
			current.text,
			current.images,
			image,
			marker,
			target.maxLength,
		);
		if (refusal) return { caret: at.end, error: refusal };
		const added = addImageAtCaret(current.text, current.images, image, dims, at);
		target.write(added.text, added.images);
		at = { start: added.caret, end: added.caret };
	}
	return error === undefined ? { caret: at.end } : { caret: at.end, error };
}

/**
 * Add a pasted image to an option's note: the image joins its list and its marker goes into
 * the text at the selection, replacing the selected text. `caret` is the position after the
 * marker, for the next marker or the editor's cursor.
 */
export function addNoteImage(
	state: ChoiceState,
	option: number,
	image: UiFormNoteImage,
	dims: { width: number; height: number } | undefined,
	selection: { start: number; end: number },
): { state: ChoiceState; caret: number } {
	const added = addImageAtCaret(
		state.notes[option] ?? "",
		noteImages(state, option),
		image,
		dims,
		selection,
	);
	return {
		state: {
			...setNote(state, option, added.text),
			noteImages: { ...state.noteImages, [option]: added.images },
		},
		caret: added.caret,
	};
}

/** The note a paste lands in: its field and option, the live form state, and how a new state is applied. */
export interface NotePasteTarget {
	field: UiFormChoiceField;
	option: number;
	state: () => FormState;
	apply: (next: ChoiceState) => void;
}

/** Add the clipboard's images to the note at `selection`, in order; an image that does not fit is refused and stops the paste. */
export async function pasteNoteImages(
	items: ReadonlyArray<ClipboardImage>,
	target: NotePasteTarget,
	selection: { start: number; end: number },
): Promise<{ caret: number; error?: string }> {
	return pasteImages(
		items,
		{
			state: target.state,
			maxLength: UI_FORM_NOTE_MAX_LENGTH,
			read: () => {
				const choice = target.state()[target.field.index] as ChoiceState;
				return {
					text: choice.notes[target.option] ?? "",
					images: noteImages(choice, target.option),
				};
			},
			write: (text, images) => {
				const choice = target.state()[target.field.index] as ChoiceState;
				let next = setNote(choice, target.option, text);
				if (images.length > 0) {
					next = { ...next, noteImages: { ...next.noteImages, [target.option]: images } };
				} else if (next.noteImages !== undefined) {
					const { [target.option]: _gone, ...rest } = next.noteImages;
					next =
						rest && Object.keys(rest).length > 0
							? { ...next, noteImages: rest }
							: { ...next, noteImages: undefined };
				}
				target.apply(next);
			},
		},
		selection,
	);
}

/** The text field a paste lands in: the live form state and how a new state is applied. */
export interface TextPasteTarget {
	field: UiFormTextField;
	state: () => FormState;
	apply: (next: TextState) => void;
}

/** Add the clipboard's images to a text field at `selection`, as markers in its text. */
export async function pasteTextImages(
	items: ReadonlyArray<ClipboardImage>,
	target: TextPasteTarget,
	selection: { start: number; end: number },
): Promise<{ caret: number; error?: string }> {
	return pasteImages(
		items,
		{
			state: target.state,
			maxLength: target.field.maxLength,
			read: () => {
				const text = target.state()[target.field.index] as TextState;
				return { text: text.text, images: text.images ?? [] };
			},
			write: (text, images) => target.apply({ text, ...(images.length > 0 ? { images } : {}) }),
		},
		selection,
	);
}

/** The Other answer a paste lands in: the live form state and how a new state is applied. */
export interface OtherPasteTarget {
	field: UiFormChoiceField;
	state: () => FormState;
	apply: (next: ChoiceState) => void;
}

/** Add the clipboard's images to a choice field's Other answer at `selection`, as markers in its text. */
export async function pasteOtherImages(
	items: ReadonlyArray<ClipboardImage>,
	target: OtherPasteTarget,
	selection: { start: number; end: number },
): Promise<{ caret: number; error?: string }> {
	return pasteImages(
		items,
		{
			state: target.state,
			read: () => {
				const choice = target.state()[target.field.index] as ChoiceState;
				return { text: choice.other, images: choice.otherImages ?? [] };
			},
			write: (text, images) => {
				const choice = target.state()[target.field.index] as ChoiceState;
				const next = setOther(target.field, choice, text);
				if (images.length > 0) {
					target.apply({ ...next, otherImages: images });
					return;
				}
				const { otherImages: _old, ...rest } = next;
				target.apply(rest);
			},
		},
		selection,
	);
}
