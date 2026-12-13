// The authored prompt as the transcript draws it.
//
// A user message written with rich text (a TUI or Tern prompt) keeps its
// image, paste, model-tag, skill, mention and secret atoms in `richText`;
// `content` is only the plain copy the model reads, where images leave no
// marker and a paste is spilled inline. Drawing `richText` restores the
// chips the author saw, at the positions they wrote them.

import type { RichTextAtom, RichTextPart } from "@oh-my-pi/pi-wire";
import { isRecord } from "#lib/wire/type-guards";

export type UserRichSegment =
	| { readonly type: "text"; readonly text: string }
	| { readonly type: "atom"; readonly atom: RichTextAtom };

/** Walk pasts and nested lists recursively; rich text is a list of lists by contract. */
function appendSegments(segments: UserRichSegment[], input: unknown): void {
	if (Array.isArray(input)) {
		for (const part of input) appendSegments(segments, part);
		return;
	}
	if (typeof input === "string") {
		if (input === "") return;
		const last = segments[segments.length - 1];
		if (last?.type === "text")
			segments[segments.length - 1] = { type: "text", text: last.text + input };
		else segments.push({ type: "text", text: input });
		return;
	}
	if (!isRecord(input)) return;
	const type = input.type;
	if (type === "md") {
		appendSegments(segments, typeof input.data === "string" ? input.data : "");
		return;
	}
	if (type === "paste" && input.wrapped !== true) {
		// An unwrapped paste was sent as plain text (the SDK expands it while
		// preparing the prompt), so it has no chip of its own.
		appendSegments(segments, input.content);
		return;
	}
	if (
		type === "image" ||
		type === "video" ||
		type === "audio" ||
		type === "paste" ||
		type === "model" ||
		type === "skill" ||
		type === "mention" ||
		type === "secret"
	) {
		segments.push({ type: "atom", atom: input as unknown as RichTextAtom });
	}
}

/** Text and atom runs in authored order; adjacent text is merged. */
export function userRichSegments(rich: readonly RichTextPart[] | undefined): UserRichSegment[] {
	const segments: UserRichSegment[] = [];
	if (rich !== undefined) appendSegments(segments, rich);
	return segments;
}
