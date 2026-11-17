/**
 * Image paste into an ask-form option note: the clipboard's images are read with the
 * composer's own helpers (`prompt/paste.ts`), checked against the form's caps, and each is
 * added to the note with its marker at the cursor (`addNoteImage`). A browser step around
 * the pure state functions of `prompt/ask-form.ts`.
 */

import type { UiFormChoiceField } from "#lib/wire/ask-form";
import {
	addNoteImage,
	imageMarker,
	noteImageRefusal,
	noteImages,
	type ChoiceState,
	type FormState,
} from "./ask-form";
import { imageDimensions, readClipboardImages } from "./paste";

/** The note a paste lands in: its field and option, the live form state, and how a new state is applied. */
export interface NotePasteTarget {
	field: UiFormChoiceField;
	option: number;
	state: () => FormState;
	apply: (next: ChoiceState) => void;
}

/**
 * Add the clipboard's images to the note at `selection`, in order; an image that does not
 * fit is refused and stops the paste. Resolves to the cursor position after the last
 * marker and the refusal to show, if any.
 */
export async function pasteNoteImages(
	items: ReadonlyArray<{ type: string; getAsFile(): File | null }>,
	target: NotePasteTarget,
	selection: { start: number; end: number },
): Promise<{ caret: number; error?: string }> {
	const { images, error } = await readClipboardImages(items);
	let at = selection;
	for (const image of images) {
		const choice = target.state()[target.field.index] as ChoiceState;
		const dims = await imageDimensions(image);
		const marker = imageMarker(noteImages(choice, target.option).length + 1, dims);
		const refusal = noteImageRefusal(target.state(), target.field, target.option, image, marker);
		if (refusal) return { caret: at.end, error: refusal };
		// The state may have moved on while the image decoded.
		const added = addNoteImage(
			target.state()[target.field.index] as ChoiceState,
			target.option,
			image,
			dims,
			at,
		);
		target.apply(added.state);
		at = { start: added.caret, end: added.caret };
	}
	return error === undefined ? { caret: at.end } : { caret: at.end, error };
}
