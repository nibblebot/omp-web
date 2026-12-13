/**
 * The `formDialog` ui_request: the SDK's `ask` tool shows one agent-written HTML
 * `<form>` and gets the submitted form data back. The session parses the HTML
 * (the SDK's `parseHtmlForm`), resolves its pictures to bounded `data:` URIs and
 * sends the structured form below; the browser draws it and answers with
 * {@link UiFormSubmit}, which the session turns into the SDK's form data.
 *
 * Mirrors the SDK's form model (`pi-coding-agent/src/tools/html-form/parse.ts`), redefined here
 * because the web client must not import the server package. Everything is
 * JSON-safe. Additive wire: a new ui_request method, no protocol constant moves.
 */

/** Inline emphasis a span keeps (`<code>`, `<strong>`/`<b>`, `<em>`/`<i>`, `<mark>`). */
export type UiFormSpanStyle = "code" | "strong" | "em" | "mark";

/** A run of inline text; `"\n"` inside `text` is a hard line break. */
export interface UiFormSpan {
	text: string;
	style?: UiFormSpanStyle;
}

/** One answer of a choice field. */
export interface UiFormOption {
	value: string;
	label: UiFormSpan[];
	checked: boolean;
	disabled: boolean;
}

/** Fields carry their position in the form (`index`) and the SDK's question text for them. */
interface UiFormFieldBase {
	/** Position among the form's fields in document order; answers refer to it. */
	index: number;
	/** The question this field answers (its label, the text before it, or its section title). */
	question: string;
	/** The control's `name`; empty for an unnamed control, whose answer is not submitted. */
	name: string;
	label: UiFormSpan[];
	required: boolean;
}

/** A radio group (`multi: false`), checkbox group (`multi: true`) or `<select>` (`select: true`). */
export interface UiFormChoiceField extends UiFormFieldBase {
	kind: "choice";
	multi: boolean;
	select: boolean;
	/** The UI adds a free-text "Other" answer. */
	other: boolean;
	options: UiFormOption[];
	/**
	 * A `<booldeck>` card, which this field stands in for: the field is the card's
	 * Yes/No/Skip radio group (sides from `yes`/`no`), and its section holds the card's
	 * content, whose first text block is its question. A browser that draws decks shows
	 * every card of the form as a swipe deck instead of these rows; one that predates
	 * this marker draws the rows as before. Additive.
	 */
	card?: UiFormCard;
}

/** A `<booldeck>` card as the browser draws it: its place in the deck and the labels of its sides. */
export interface UiFormCard {
	/** Position among the form's cards, in deck order. */
	index: number;
	/** What swiping right means; the deck's armless default is "Yes". */
	yes: string;
	/** What swiping left means; the deck's armless default is "No". */
	no: string;
}

/** A single-line `<input>` or a `<textarea>`. */
export interface UiFormTextField extends UiFormFieldBase {
	kind: "text";
	/** The `<input type>`; `textarea` for a textarea. */
	type: string;
	multiline: boolean;
	value: string;
	placeholder: string;
	min?: number;
	max?: number;
	pattern?: string;
	minLength?: number;
	maxLength?: number;
	rows: number;
}

export type UiFormField = UiFormChoiceField | UiFormTextField;

/** A renderable unit of a section, in document order. */
export type UiFormBlock =
	| { kind: "text"; spans: UiFormSpan[]; heading: boolean }
	| { kind: "list"; items: UiFormSpan[][]; ordered: boolean }
	| { kind: "pre"; text: string }
	| { kind: "table"; rows: UiFormSpan[][][]; headerRows: number }
	/**
	 * A picture the session already loaded: `src` is always a bounded `data:` URI
	 * (inline `<svg>` included). A picture that could not be loaded is not sent as
	 * an image; its alt text stands in as a `text` block.
	 */
	| { kind: "image"; src: string; alt: string }
	/**
	 * A Mermaid diagram (`<pre class="mermaid">`), drawn from its source by the browser.
	 * A browser that cannot draw it shows the source as preformatted text. Additive.
	 */
	| { kind: "mermaid"; source: string }
	| { kind: "field"; field: UiFormField };

/** A `<fieldset>` (titled by its `<legend>`) or loose content between fieldsets (untitled). */
export interface UiFormSection {
	title: UiFormSpan[];
	blocks: UiFormBlock[];
}

/** Params of the `formDialog` ui_request method. */
export interface UiFormParams {
	sections: UiFormSection[];
	/** `<input type="hidden">` pairs: always part of the submitted data, never drawn. */
	hidden: [name: string, value: string][];
	/**
	 * Epoch ms at which the session submits the form's defaults (`timedOut`) and ends
	 * the dialog; absent without a timeout. A fixed deadline from presentation:
	 * the browser may count down to it, but typing does not postpone it.
	 */
	deadline?: number;
	/**
	 * The form takes pasted images in free-text answers: option notes, text fields and a
	 * choice field's Other answer (the SDK's `acceptImages` dialog option). Absent or false:
	 * the browser offers no image paste and the session refuses an answer that carries
	 * images. Additive: a browser that predates it never offers the paste.
	 */
	acceptImages?: boolean;
	/**
	 * Present when the session takes reports of what the user has answered so far (the
	 * `ui_given` command, {@link UiFormGiven}): a token the session mints for this one form,
	 * which every report names. Set when the dialog's caller wants the answers given before a
	 * message closes the form (the SDK's `onAbandon`, which the ask tool passes). Request ids
	 * count per session process, so another session or a restarted process can show a form
	 * under the same id; the token is what ties a report to its form on both sides. Additive: a
	 * session that predates it never sets it, so a browser never sends it a command it does not know.
	 */
	reportGiven?: string;
	/**
	 * The form also offers Decline (an MCP elicitation's refusal, SDK 19.4.1): the browser sends
	 * {@link UiFormDecline} instead of an answer, and the session returns `"decline"` to the
	 * caller. Closing the form without a choice stays a cancel. Additive: a browser that
	 * predates it draws no Decline, so the session reads its close as a cancel.
	 */
	declinable?: boolean;
}

/** Longest option note (UTF-16 code units, as a textarea's `maxlength` counts them). */
export const UI_FORM_NOTE_MAX_LENGTH = 2000;
/** Most option notes one form answer carries, over all its fields. */
export const UI_FORM_NOTES_MAX = 64;

/** Most images one option note carries. */
export const UI_FORM_NOTE_IMAGES_MAX = 4;
/** Most images one form answer carries, over all its notes. */
export const UI_FORM_IMAGES_MAX = 8;
/**
 * Decoded bytes of all images in one form answer. Two full-size images (`MAX_IMAGE_BYTES`) fit
 * the browser command's `MAX_COMMAND_BYTES` with base64 overhead, which this keeps well inside.
 */
export const UI_FORM_IMAGES_MAX_BYTES = 20_000_000;

/**
 * A pasted image of an option note: base64 `data` and its `mimeType`, the wire's image content
 * shape. The type is one a model takes as is (`MODEL_IMAGE_MIME_RE`: PNG, JPEG, GIF, WebP); the
 * browser converts anything else to PNG before it sends, as the TUI does when it attaches one.
 */
export interface UiFormNoteImage {
	data: string;
	mimeType: string;
}

/**
 * A note on one chosen option (SDK 18.18.8+), kept apart from the submitted values: the
 * agent reads it next to the answer. A note on an option that is not chosen at submit
 * is a draft and is not sent.
 */
export interface UiFormOptionNote {
	/** Index into the field's `options`. */
	option: number;
	/**
	 * At most {@link UI_FORM_NOTE_MAX_LENGTH} long. Pasted images appear in it as `[Image #N, WxH]`
	 * markers (the SDK's note format; the size part may be absent), N counting from 1 in
	 * {@link images}.
	 */
	text: string;
	/**
	 * Pasted images, `images[N-1]` for marker N; only on a form that set `acceptImages`, at most
	 * {@link UI_FORM_NOTE_IMAGES_MAX} per note. The session drops those whose marker is gone and
	 * renumbers the rest by appearance, as the TUI does. Additive.
	 */
	images?: UiFormNoteImage[];
}

/** A choice field's answer: the checked option indices plus the free-text Other answer. */
export interface UiFormChoiceAnswer {
	kind: "choice";
	index: number;
	/** Indices into the field's `options`. A single-choice field has at most one. */
	checked: number[];
	/** The Other text; blank counts as no answer. */
	other?: string;
	/**
	 * Notes on chosen options, one per option at most; absent without any. Additive: a
	 * session that predates it ignores the field, and a browser that predates it never
	 * sends one.
	 */
	notes?: UiFormOptionNote[];
	/**
	 * Pasted images of the Other answer, `images[N-1]` for marker N in {@link other}, only
	 * on a form that set `acceptImages` and only while the Other text counts as the answer.
	 * The session drops those whose marker is gone and renumbers the rest by appearance.
	 * Additive.
	 */
	images?: UiFormNoteImage[];
}

/** A text field's raw text (the session coerces numbers). */
export interface UiFormTextAnswer {
	kind: "text";
	index: number;
	text: string;
	/**
	 * Pasted images of the text, `images[N-1]` for marker N in {@link text}; only on a form
	 * that set `acceptImages`. The session drops those whose marker is gone and renumbers
	 * the rest by appearance. Additive.
	 */
	images?: UiFormNoteImage[];
}

/**
 * A `<booldeck>` card's answer, sent by a browser that draws the form as a swipe deck:
 * its verdict and the note saved on the card. A browser that draws the card's stand-in
 * radio rows sends a {@link UiFormChoiceAnswer} for the same index instead, which the
 * session accepts the same way. Additive.
 */
export interface UiFormCardAnswer {
	kind: "card";
	/** The card's field index (its stand-in radio group). */
	index: number;
	/** The side the card was swiped to, or `skip`; absent when a report leaves it undecided. */
	verdict?: "yes" | "no" | "skip";
	/**
	 * The note saved on the card, at most {@link UI_FORM_NOTE_MAX_LENGTH} characters; it
	 * rides under whatever verdict the card gets, `Skip` included.
	 */
	note?: string;
}

export type UiFormFieldAnswer = UiFormChoiceAnswer | UiFormTextAnswer | UiFormCardAnswer;

/**
 * The ui_response `result` of a `formDialog` request. A cancel is a ui_response with
 * no result (undefined), like every other dialog. Fields without an answer entry keep
 * their defaults.
 */
export interface UiFormSubmit {
	kind: "submit";
	answers: UiFormFieldAnswer[];
}

/**
 * The ui_response `result` of a form whose params set `declinable`: the user refused to answer
 * (an MCP elicitation's decline) rather than closing the form. Additive: a browser that predates
 * the field never sends one, and a session that predates it reads it as a cancel.
 */
export interface UiFormDecline {
	kind: "decline";
}

/** Whether a `formDialog` ui_response result is the user's refusal (see {@link UiFormDecline}). */
export function isFormDecline(result: unknown): result is UiFormDecline {
	return (result as { kind?: unknown } | null | undefined)?.kind === "decline";
}

/**
 * What the user has answered so far in a pending `formDialog` form, carried by the `ui_given`
 * command: never an answer, and never a submit. The browser reports it as the form changes and
 * just before it sends a message; the session keeps the latest report from any browser and,
 * when a message the user sends closes the form before its submit (SDK 19.0.0), hands the ask
 * tool the named fields that differ from the form's defaults plus the notes on chosen options,
 * and the model gets them with the interruption. Same field answers as {@link UiFormSubmit},
 * except that notes carry no images: the ask tool drops them from an interruption, so reports
 * never resend them.
 */
export interface UiFormGiven {
	kind: "given";
	/** The form's `reportGiven` token: a report naming any other is not this form's and is dropped. */
	form: string;
	answers: UiFormFieldAnswer[];
}

/** The form's fields in document order. */
export function formFields(form: UiFormParams): UiFormField[] {
	return form.sections
		.flatMap((section) =>
			section.blocks.flatMap((block) => (block.kind === "field" ? [block.field] : [])),
		)
		.sort((a, b) => a.index - b.index);
}
