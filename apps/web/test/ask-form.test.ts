/**
 * The ask form's answer logic (prompt/ask-form.ts): working state, what each field
 * contributes, validation, and the answer sent for the whole form. The rules port the
 * SDK's (`choiceValue`, `textValue`, `fieldError`), and the session applies them again to
 * what is submitted, so these tests hold the browser to the SDK's own answers and run its
 * submit through the session's conversion. Forms come from the session's real
 * `buildFormParams` over parsed HTML, so the field shapes are the wire's.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import {
	choiceValue,
	fieldError as sdkFieldError,
	textValue as sdkTextValue,
} from "@oh-my-pi/pi-coding-agent/tools/html-form/data";
import { parseHtmlForm, type FormField } from "@oh-my-pi/pi-coding-agent/tools/html-form/parse";
import {
	formFields,
	UI_FORM_IMAGES_MAX,
	UI_FORM_NOTE_IMAGES_MAX,
	UI_FORM_NOTE_MAX_LENGTH,
	UI_FORM_NOTES_MAX,
	type UiFormNoteImage,
	type UiFormChoiceField,
	type UiFormField,
	type UiFormParams,
} from "#lib/wire/ask-form";
import { buildFormParams, formGivenFromReport, formResultFromSubmit } from "../../session/ui-form";
import { AskForm } from "../components/requests/AskForm";
import {
	buildGiven,
	buildSubmit,
	chosenNotes,
	compactNoteImages,
	noteImages,
	referencedImages,
	removeNoteImage,
	clearOther,
	fieldError,
	fieldValue,
	initialFormState,
	inputType,
	isImageDataUri,
	isOptionChosen,
	isOtherActive,
	removeOtherImage,
	removeTextImage,
	setChecked,
	setNote,
	setOther,
	toggleOption,
	validateForm,
	type ChoiceState,
	type DeckState,
	type FormState,
} from "../prompt/ask-form";
import { addNoteImage, imageMarker, noteImageRefusal } from "../prompt/ask-note-paste";
import { installJsxShim, restoreJsxShim } from "./web.testkit";

beforeEach(() => installJsxShim({ onElement: () => undefined }));
afterAll(restoreJsxShim);

const signal = new AbortController().signal;

async function load(
	html: string,
): Promise<{ params: UiFormParams; fields: UiFormField[]; sdk: FormField[] }> {
	const form = parseHtmlForm(html);
	const params = await buildFormParams(form, { cwd: process.cwd(), signal });
	return { params, fields: formFields(params), sdk: form.fields };
}

const STORE_FORM = `<form>
  <p>Which store?</p>
  <label><input type="radio" name="store" value="sqlite" checked> SQLite</label>
  <label><input type="radio" name="store" value="redis"> Redis</label>
  <label><input type="radio" name="store" value="pg" disabled> Postgres</label>
  <fieldset>
    <legend>Checks</legend>
    <label><input type="checkbox" name="checks" value="types" required> types</label>
    <label><input type="checkbox" name="checks" value="lint"> lint</label>
  </fieldset>
  <label>Days <input type="number" name="days" value="30" min="1" max="90" required></label>
  <label>Version <input name="version" pattern="[0-9]+\\.[0-9]+" placeholder="1.0"></label>
  <label>Notes <textarea name="notes" rows="3">hello</textarea></label>
</form>`;

/** Field indices of STORE_FORM. */
const STORE = 0;
const CHECKS = 1;
const DAYS = 2;
const VERSION = 3;
const NOTES = 4;

function choice(state: FormState, index: number): ChoiceState {
	return state[index] as ChoiceState;
}

describe("initial state", () => {
	test("preselected options and prefilled text; the last of several checked radios wins", async () => {
		const { fields } = await load(STORE_FORM);
		const state = initialFormState(fields);
		expect(choice(state, STORE)).toEqual({ checked: [0], other: "", notes: {} });
		expect(choice(state, CHECKS)).toEqual({ checked: [], other: "", notes: {} });
		expect(state[DAYS]).toEqual({ text: "30" });
		expect(state[NOTES]).toEqual({ text: "hello" });

		const several = await load(`<form>
  <label><input type="radio" name="r" value="a" checked> a</label>
  <label><input type="radio" name="r" value="b" checked> b</label>
</form>`);
		expect(choice(initialFormState(several.fields), 0).checked).toEqual([1]);
	});
});

describe("choosing", () => {
	test("a radio pick replaces; a checkbox toggles and keeps the set ordered; a disabled option is ignored", async () => {
		const { fields } = await load(STORE_FORM);
		const store = fields[STORE] as UiFormChoiceField;
		const checks = fields[CHECKS] as UiFormChoiceField;
		let radio = initialFormState(fields)[STORE] as ChoiceState;
		radio = toggleOption(store, radio, 1);
		expect(radio.checked).toEqual([1]);
		expect(toggleOption(store, radio, 2)).toBe(radio);

		let boxes = initialFormState(fields)[CHECKS] as ChoiceState;
		boxes = toggleOption(checks, boxes, 1);
		boxes = toggleOption(checks, boxes, 0);
		expect(boxes.checked).toEqual([0, 1]);
		expect(toggleOption(checks, boxes, 0).checked).toEqual([1]);
	});

	test("a multi select reports its whole set; a single select keeps one", async () => {
		const { fields } = await load(`<form>
  <select name="one"><option value="a">a</option><option value="b" selected>b</option></select>
  <select name="many" multiple><option value="x">x</option><option value="y">y</option><option value="z" disabled>z</option></select>
</form>`);
		const one = fields[0] as UiFormChoiceField;
		const many = fields[1] as UiFormChoiceField;
		expect(one.select && !one.multi).toBe(true);
		expect(choice(initialFormState(fields), 0).checked).toEqual([1]);
		const blank = { checked: [], other: "", notes: {} };
		expect(setChecked(one, blank, [0, 1]).checked).toEqual([1]);
		expect(setChecked(many, blank, [0, 1, 2]).checked).toEqual([0, 1]);
	});
});

describe("Other", () => {
	test("typed text drops a radio's picked option; picking one afterwards sets the text aside", async () => {
		const { fields } = await load(STORE_FORM);
		const store = fields[STORE] as UiFormChoiceField;
		expect(store.other).toBe(true);

		let state = initialFormState(fields)[STORE] as ChoiceState;
		state = setOther(store, state, "mysql");
		expect(state).toEqual({ checked: [], other: "mysql", notes: {} });
		expect(isOtherActive(store, state)).toBe(true);
		expect(fieldValue(store, state)).toBe("mysql");

		state = toggleOption(store, state, 1);
		expect(state.other).toBe("mysql");
		expect(isOtherActive(store, state)).toBe(false);
		expect(fieldValue(store, state)).toBe("redis");
	});

	test("a blank Other counts for nothing and never drops the pick", async () => {
		const { fields } = await load(STORE_FORM);
		const store = fields[STORE] as UiFormChoiceField;
		const state = setOther(store, initialFormState(fields)[STORE] as ChoiceState, "   ");
		expect(state.checked).toEqual([0]);
		expect(isOtherActive(store, state)).toBe(false);
		expect(fieldValue(store, state)).toBe("sqlite");
	});

	test("a checkbox group adds Other to the checked values, and clearing it removes the text", async () => {
		const { fields } = await load(STORE_FORM);
		const checks = fields[CHECKS] as UiFormChoiceField;
		let state = toggleOption(checks, initialFormState(fields)[CHECKS] as ChoiceState, 0);
		state = setOther(checks, state, " custom ");
		expect(state.checked).toEqual([0]);
		expect(fieldValue(checks, state)).toEqual(["types", "custom"]);
		state = clearOther(state);
		expect(fieldValue(checks, state)).toEqual(["types"]);
	});

	test("a group without the Other flag ignores typed text", async () => {
		const { fields } = await load(`<form>
  <label><input type="checkbox" name="solo" value="yes"> I agree</label>
</form>`);
		const solo = fields[0] as UiFormChoiceField;
		expect(solo.other).toBe(false);
		expect(isOtherActive(solo, { checked: [], other: "text", notes: {} })).toBe(false);
	});

	test("buildSubmit sends the Other text and no checked option for a radio group", async () => {
		const { fields } = await load(STORE_FORM);
		const store = fields[STORE] as UiFormChoiceField;
		const state = initialFormState(fields);
		state[STORE] = setOther(store, choice(state, STORE), " mysql ");
		const answer = buildSubmit(fields, state).answers[STORE];
		expect(answer).toEqual({ kind: "choice", index: STORE, checked: [], other: "mysql" });

		// Text set aside by a later pick is not sent.
		state[STORE] = toggleOption(store, choice(state, STORE), 1);
		expect(buildSubmit(fields, state).answers[STORE]).toEqual({
			kind: "choice",
			index: STORE,
			checked: [1],
		});
	});
});

describe("validation", () => {
	test("a required checkbox group needs a check or Other; the preselected radio is fine", async () => {
		const { fields } = await load(STORE_FORM);
		const state = initialFormState(fields);
		const errors = validateForm(fields, state);
		expect(errors[CHECKS]).toBe("Select at least one");
		expect(errors[STORE]).toBeUndefined();

		const checks = fields[CHECKS] as UiFormChoiceField;
		state[CHECKS] = setOther(checks, choice(state, CHECKS), "something else");
		expect(validateForm(fields, state)[CHECKS]).toBeUndefined();
	});

	test("number bounds, non-numbers, required and pattern", async () => {
		const { fields } = await load(STORE_FORM);
		const state = initialFormState(fields);
		const check = (index: number, text: string) =>
			validateForm(fields, { ...state, [index]: { text } })[index];
		expect(check(DAYS, "30")).toBeUndefined();
		expect(check(DAYS, "0")).toBe("Must be at least 1");
		expect(check(DAYS, "91")).toBe("Must be at most 90");
		expect(check(DAYS, "1e1")).toBeUndefined();
		expect(check(DAYS, "abc")).toBe("Enter a number");
		expect(check(DAYS, "  ")).toBe("Required");
		expect(check(VERSION, "")).toBeUndefined();
		expect(check(VERSION, "1.2")).toBeUndefined();
		expect(check(VERSION, "1.2.3")).toBe("Must match [0-9]+\\.[0-9]+");
	});

	test("every rule agrees with the SDK's fieldError over a matrix of texts", async () => {
		const html = `<form>
  <input name="plain" required>
  <input type="number" name="n" min="-2" max="10.5">
  <input type="email" name="mail">
  <input type="url" name="link">
  <input name="short" minlength="3" maxlength="5">
  <input name="code" pattern="[a-z]+-\\d{2}">
  <input name="bad" pattern="[unclosed">
</form>`;
		const { fields, sdk } = await load(html);
		const samples = [
			"",
			" ",
			"a",
			"abc",
			"abcdef",
			"10.5",
			"10.6",
			"-2",
			"-3",
			"1e2",
			"NaN",
			"x@y",
			"x@",
			"https://a.b",
			"a.b",
			"ab-12",
			"ab-1",
			"AB-12",
		];
		for (const [i, field] of fields.entries()) {
			for (const text of samples) {
				const sdkField = sdk[i]!;
				const expected = sdkFieldError(
					sdkField,
					sdkField.kind === "text" ? sdkTextValue(sdkField, text) : undefined,
				);
				expect(
					fieldError(field, fieldValue(field, { text })),
					`${field.name} = ${JSON.stringify(text)}`,
				).toBe(expected);
			}
		}
	});

	test("choice values and errors agree with the SDK over every checked set and Other text", async () => {
		const { fields, sdk } = await load(STORE_FORM);
		const sets = [[], [0], [1], [0, 1], [2], [0, 2]];
		for (const index of [STORE, CHECKS]) {
			const field = fields[index] as UiFormChoiceField;
			const sdkField = sdk[index]!;
			if (sdkField.kind !== "choice") throw new Error("not a choice field");
			for (const checked of sets) {
				for (const other of ["", "  ", " typed "]) {
					const web = fieldValue(field, { checked, other, notes: {} });
					// A choice field gives text or a list, never a `<booldeck>` card's boolean.
					const expected = choiceValue(
						sdkField,
						new Set(checked),
						field.multi || checked.length === 0 ? other : undefined,
					) as typeof web;
					// The SDK's helper takes the Other text as given; the browser only passes it once it counts.
					expect(web, `${field.name} ${checked} ${JSON.stringify(other)}`).toEqual(expected);
					expect(fieldError(field, web)).toBe(sdkFieldError(sdkField, expected));
				}
			}
		}
	});
});

describe("the submitted answer", () => {
	test("converts to the SDK's form data through the session: Other, checkboxes, numbers", async () => {
		const form = parseHtmlForm(STORE_FORM);
		const { fields } = await load(STORE_FORM);
		const state = initialFormState(fields);
		const store = fields[STORE] as UiFormChoiceField;
		const checks = fields[CHECKS] as UiFormChoiceField;
		state[STORE] = setOther(store, choice(state, STORE), "mysql");
		state[CHECKS] = setOther(checks, toggleOption(checks, choice(state, CHECKS), 1), "extra");
		state[DAYS] = { text: "45" };
		state[VERSION] = { text: "2.0" };
		expect(validateForm(fields, state)).toEqual({});

		expect(formResultFromSubmit(form, buildSubmit(fields, state))).toEqual({
			data: {
				store: "mysql",
				checks: ["lint", "extra"],
				days: 45,
				version: "2.0",
				notes: "hello",
			},
		});
	});

	test("the untouched form submits what the SDK's defaults would", async () => {
		const form = parseHtmlForm(`<form>
  <label><input type="radio" name="a" value="1" checked> 1</label>
  <label><input type="radio" name="a" value="2"> 2</label>
  <input type="hidden" name="h" value="v">
  <input name="t" value="prefilled">
</form>`);
		const { fields } = await load(`<form>
  <label><input type="radio" name="a" value="1" checked> 1</label>
  <label><input type="radio" name="a" value="2"> 2</label>
  <input type="hidden" name="h" value="v">
  <input name="t" value="prefilled">
</form>`);
		expect(formResultFromSubmit(form, buildSubmit(fields, initialFormState(fields)))).toEqual({
			data: { h: "v", a: "1", t: "prefilled" },
		});
	});
});

describe("the answers given so far", () => {
	test("an unfinished form's report reaches the session as what differs from the defaults", async () => {
		const form = parseHtmlForm(STORE_FORM);
		const { fields } = await load(STORE_FORM);
		const store = fields[STORE] as UiFormChoiceField;
		const state = initialFormState(fields);
		state[STORE] = setNote(toggleOption(store, choice(state, STORE), 1), 1, " needs ops ");
		state[DAYS] = { text: "500" };
		// The required checks are unticked and days is out of range: the form cannot submit yet.
		expect(Object.keys(validateForm(fields, state))).toEqual([String(CHECKS), String(DAYS)]);

		expect(formGivenFromReport(form, buildGiven(fields, state, "form-1"))).toEqual({
			data: { store: "redis", days: 500 },
			notes: [
				{
					name: "store",
					question: "Which store?",
					option: "Redis",
					value: "redis",
					text: "needs ops",
				},
			],
		});
	});

	test("a report is never a submit, and its notes leave their images behind", async () => {
		const { fields } = await load(STORE_FORM);
		const state = initialFormState(fields);
		const image: UiFormNoteImage = {
			data: new Uint8Array([1, 2, 3, 4]).toBase64(),
			mimeType: "image/png",
		};
		state[STORE] = addNoteImage(setNote(choice(state, STORE), 0, "see "), 0, image, undefined, {
			start: 4,
			end: 4,
		}).state;

		const report = buildGiven(fields, state, "form-1");
		expect(report).toMatchObject({ kind: "given", form: "form-1" });
		expect(report.answers[STORE]).toEqual({
			kind: "choice",
			index: STORE,
			checked: [0],
			notes: [{ option: 0, text: "see [Image #1]" }],
		});
		// The submit still carries the image.
		expect(buildSubmit(fields, state).answers[STORE]).toMatchObject({
			notes: [{ option: 0, images: [image] }],
		});
	});
});

describe("option notes", () => {
	test("a note goes only with a chosen option; drafts and options set aside by Other stay behind", async () => {
		const { fields } = await load(STORE_FORM);
		const store = fields[STORE] as UiFormChoiceField;
		const checks = fields[CHECKS] as UiFormChoiceField;
		const state = initialFormState(fields);
		const sent = () => {
			const answers = buildSubmit(fields, state).answers;
			return [answers[STORE], answers[CHECKS]].map((a) => (a?.kind === "choice" ? a.notes : []));
		};

		// A note on Redis while SQLite is picked is a draft.
		state[STORE] = setNote(choice(state, STORE), 1, " needs ops ");
		expect(sent()[0]).toBeUndefined();
		state[STORE] = toggleOption(store, choice(state, STORE), 1);
		expect(sent()[0]).toEqual([{ option: 1, text: "needs ops" }]);
		// Other text replaces the radio's value: the note is kept but not sent.
		state[STORE] = setOther(store, choice(state, STORE), "mysql");
		expect(sent()[0]).toBeUndefined();
		expect(choice(state, STORE).notes).toEqual({ 1: " needs ops " });

		state[CHECKS] = toggleOption(checks, choice(state, CHECKS), 0);
		state[CHECKS] = setNote(choice(state, CHECKS), 0, "strict");
		state[CHECKS] = setNote(choice(state, CHECKS), 1, "draft");
		expect(sent()[1]).toEqual([{ option: 0, text: "strict" }]);
		// A blank note is no note, and emptying one removes it.
		state[CHECKS] = setNote(choice(state, CHECKS), 0, "   ");
		expect(sent()[1]).toBeUndefined();
		state[CHECKS] = setNote(choice(state, CHECKS), 1, "");
		expect(choice(state, CHECKS).notes).toEqual({ 0: "   " });

		// A disabled option is never chosen.
		expect(isOptionChosen(store, { checked: [2], other: "", notes: {} }, 2)).toBe(false);
	});

	test("an unnamed group sends no notes", async () => {
		const { fields } = await load(`<form>
  <label><input type="radio" value="a" checked> a</label>
</form>`);
		const unnamed = fields[0] as UiFormChoiceField;
		const state = setNote(choice(initialFormState(fields), 0), 0, "x");
		expect(isOptionChosen(unnamed, state, 0)).toBe(true);
		expect(chosenNotes(unnamed, state)).toEqual([]);
	});

	test("the submitted notes become the SDK's notes through the session", async () => {
		const form = parseHtmlForm(STORE_FORM);
		const { fields } = await load(STORE_FORM);
		const state = initialFormState(fields);
		const checks = fields[CHECKS] as UiFormChoiceField;
		state[STORE] = setNote(choice(state, STORE), 0, "local only");
		state[CHECKS] = setNote(toggleOption(checks, choice(state, CHECKS), 1), 1, "fast rules");
		expect(validateForm(fields, state)).toEqual({});

		expect(formResultFromSubmit(form, buildSubmit(fields, state)).notes).toEqual([
			{
				name: "store",
				question: "Which store?",
				option: "SQLite",
				value: "sqlite",
				text: "local only",
			},
			{ name: "checks", question: "Checks", option: "lint", value: "lint", text: "fast rules" },
		]);
	});

	test("past the most notes one form sends, the field that crosses it fails", async () => {
		const count = UI_FORM_NOTES_MAX + 1;
		const { fields } = await load(
			`<form>${Array.from(
				{ length: count },
				(_, i) => `<label><input type="checkbox" name="c" value="v${i}" checked> v${i}</label>`,
			).join("")}</form>`,
		);
		const group = fields[0] as UiFormChoiceField;
		const state = initialFormState(fields);
		for (let i = 0; i < UI_FORM_NOTES_MAX; i++) state[0] = setNote(choice(state, 0), i, "n");
		expect(validateForm(fields, state)).toEqual({});
		state[0] = setNote(choice(state, 0), UI_FORM_NOTES_MAX, "n");
		expect(chosenNotes(group, choice(state, 0))).toHaveLength(count);
		expect(validateForm(fields, state)[0]).toBe(`At most ${UI_FORM_NOTES_MAX} notes in one form`);
	});
});

describe("drawing helpers", () => {
	test("only a handful of input types are drawn; the model's free-form type falls back to text", async () => {
		const { fields } = await load(`<form>
  <input type="range" name="r" min="0" max="5">
  <input type="color" name="c">
  <input type="datetime-local" name="d">
  <input type="password" name="p">
</form>`);
		expect(fields.map((f) => (f.kind === "text" ? inputType(f) : ""))).toEqual([
			"number",
			"text",
			"datetime-local",
			"password",
		]);
	});

	test("a picture draws only from a data: image URI", () => {
		expect(isImageDataUri("data:image/png;base64,AAAA")).toBe(true);
		expect(isImageDataUri("data:image/svg+xml;base64,AAAA")).toBe(true);
		expect(isImageDataUri("data:image/svg+xml,%3Csvg%3E")).toBe(true);
		expect(isImageDataUri("https://example.com/a.png")).toBe(false);
		expect(isImageDataUri("file:///etc/passwd")).toBe(false);
		expect(isImageDataUri("/home/me/a.png")).toBe(false);
		expect(isImageDataUri("data:text/html;base64,AAAA")).toBe(false);
		expect(isImageDataUri("javascript:alert(1)")).toBe(false);
	});
});

describe("AskForm markup", () => {
	test("draws sections, preselected radio, Other, number bounds, the picture and Submit", async () => {
		const pixel =
			"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
		const { params } = await load(`<form>
  <p>Pick <code>one</code>.</p>
  <img src="${pixel}" alt="a pixel">
  <fieldset><legend>Store</legend>
    <label><input type="radio" name="store" value="sqlite" checked> SQLite</label>
    <label><input type="radio" name="store" value="redis"> Redis</label>
  </fieldset>
  <label>Days <input type="number" name="days" value="30" min="1" max="90" required></label>
  <textarea name="notes" rows="4" placeholder="Anything else"></textarea>
</form>`);
		const html = renderToString(() => createComponent(AskForm, { id: "ui7", params }));

		expect(html).toContain("Agent asks");
		expect(html).toContain("<legend");
		expect(html).toContain("Store");
		expect(html).toContain("<code");
		expect(html).toContain("one</code>");
		expect(html).toContain(`src="${pixel}"`);
		expect(html).toContain('type="radio"');
		// The recommended option arrives checked; Redis does not.
		expect(html).toMatch(/type="radio"[^>]*checked[^>]*>\s*<span[^>]*>SQLite/);
		expect(html).not.toMatch(/checked[^>]*>\s*<span[^>]*>Redis/);
		expect(html).toContain("Other: type your own answer");
		expect(html).toContain('type="number"');
		expect(html).toContain('min="1"');
		expect(html).toContain('max="90"');
		expect(html).toContain("<textarea");
		expect(html).toContain('rows="4"');
		expect(html).toContain("Submit");
		expect(html).toContain("novalidate");
		// Only the chosen option offers a note.
		expect(html).toContain('aria-label="Add note on SQLite"');
		expect(html).not.toContain("note on Redis");
	});

	test("only a declinable form draws Decline, beside the cancel path", async () => {
		const { params } = await load(`<form><input name="x"></form>`);
		const plain = renderToString(() => createComponent(AskForm, { id: "ui9", params }));
		expect(plain).not.toContain("Decline");

		const html = renderToString(() =>
			createComponent(AskForm, { id: "ui9", params: { ...params, declinable: true } }),
		);
		expect(html).toContain('class="ask-bar-decline');
		expect(html).toMatch(
			/<button[^>]*type="button"[^>]*class="ask-bar-decline[^"]*"[^>]*>Decline<\/button>/,
		);
		// Closing it stays a cancel: the header keeps its Cancel action.
		expect(html).toContain("Cancel");
	});

	test("a picture that is not a data: URI is never given to an <img>", async () => {
		const { params } = await load(`<form><input name="x"></form>`);
		const hostile: UiFormParams = {
			...params,
			sections: [
				{
					title: [],
					blocks: [
						{ kind: "image", src: "https://tracker.example/pixel.png", alt: "tracker" },
						...params.sections[0]!.blocks,
					],
				},
			],
		};
		const html = renderToString(() => createComponent(AskForm, { id: "ui8", params: hostile }));
		expect(html).not.toContain("<img");
		expect(html).not.toContain("tracker.example");
		expect(html).toContain("tracker");
	});

	test("draws <mark>, a Mermaid source until it draws, and a <booldeck> as a swipe deck", async () => {
		const { params } = await load(`<form>
  <p>Keep <mark>this</mark>.</p>
  <pre class="mermaid">flowchart LR
  A --> B</pre>
  <booldeck yes="Fix" no="Ignore">
    <card name="n_plus_one"><p>N+1 queries in /orders</p></card>
    <card name="stale"><p>Badge lags</p></card>
  </booldeck>
</form>`);
		const html = renderToString(() => createComponent(AskForm, { id: "ui9", params }));
		expect(html).toMatch(/<mark[^>]*>this<\/mark>/);
		// Nothing has drawn yet in this render: the source stands in.
		expect(html).toContain("flowchart LR");
		expect(html).toContain("ask-form-mermaid-source");
		expect(html).toContain("ask-deck");
		expect(html).toContain("N+1 queries in /orders");
		expect(html).toContain("Fix");
		expect(html).toContain("Ignore");
		expect(html).toContain("Skip");
		// The stand-in radio rows stay out of a browser that draws the deck.
		expect(html).not.toContain('type="radio"');
		expect(html).toContain("0 of 2 cards decided");
		expect(html).toMatch(/<button[^>]*disabled[^>]*>Submit/);
	});
});

describe("images in text fields and Other answers", () => {
	const png = (seed: number): UiFormNoteImage => ({
		data: new Uint8Array([seed, 1, 2, 3]).toBase64(),
		mimeType: "image/png",
	});

	test("text images compact by appearance, ride with the submit and leave a report behind", async () => {
		const form = parseHtmlForm(STORE_FORM);
		const { fields } = await load(STORE_FORM);
		const state = initialFormState(fields);
		state[NOTES] = { text: "see [Image #2] and [Image #1]", images: [png(1), png(2)] };
		const submit = buildSubmit(fields, state);
		expect(submit.answers[NOTES]).toEqual({
			kind: "text",
			index: NOTES,
			text: "see [Image #1] and [Image #2]",
			images: [png(2), png(1)],
		});
		// The session renumbers the same way and carries the images beside the data.
		const result = formResultFromSubmit(form, submit, { acceptImages: true });
		expect(result.data.notes).toBe("see [Image #1] and [Image #2]");
		expect([...result.images!][0]?.[0]).toBe("notes");
		// A report is never an image resend.
		expect(buildGiven(fields, state, "form-1").answers[NOTES]).toEqual({
			kind: "text",
			index: NOTES,
			text: "see [Image #1] and [Image #2]",
		});
	});

	test("Other images ride only while Other is the answer; removal takes marker and image", async () => {
		const { fields } = await load(STORE_FORM);
		const store = fields[STORE] as UiFormChoiceField;
		const state = initialFormState(fields);
		let choiceState = setOther(store, choice(state, STORE), "look [Image #1]");
		choiceState = { ...choiceState, otherImages: [png(1)] };
		state[STORE] = choiceState;
		expect(buildSubmit(fields, state).answers[STORE]).toEqual({
			kind: "choice",
			index: STORE,
			checked: [],
			other: "look [Image #1]",
			images: [png(1)],
		});
		const removed = removeOtherImage(choice(state, STORE), 0);
		expect(removed.other).toBe("look ");
		expect(removed.otherImages).toBeUndefined();
		// Picking an option sets Other aside, and its images do not ride.
		state[STORE] = toggleOption(store, choice(state, STORE), 1);
		expect(buildSubmit(fields, state).answers[STORE]).toEqual({
			kind: "choice",
			index: STORE,
			checked: [1],
		});
	});

	test("removing a text image renumbers the markers above it", () => {
		const state = initialFormState([]) as FormState;
		state[0] = { text: "a [Image #1] b [Image #2] c [Image #3]", images: [png(1), png(2), png(3)] };
		const next = removeTextImage(state[0] as { text: string; images?: UiFormNoteImage[] }, 1);
		expect(next.text).toBe("a [Image #1] b  c [Image #2]");
		expect(next.images).toEqual([png(1), png(3)]);
	});

	test("validateForm flags an answer over the per-answer image cap and the form total", async () => {
		const { fields } = await load(STORE_FORM);
		const state = initialFormState(fields);
		state[NOTES] = {
			text: "x [Image #1] [Image #2] [Image #3] [Image #4] [Image #5]",
			images: [png(1), png(2), png(3), png(4), png(5)],
		};
		expect(validateForm(fields, state)[NOTES]).toBe(
			`At most ${UI_FORM_NOTE_IMAGES_MAX} images on one answer`,
		);
	});
});

describe("booldeck answers", () => {
	const DECK_FORM = `<form>
  <p>Triage these.</p>
  <booldeck yes="Fix" no="Ignore">
    <card name="n_plus_one"><p>N+1 queries in /orders</p></card>
    <card name="stale"><p>Badge lags</p></card>
  </booldeck>
</form>`;

	test("buildSubmit sends card answers and drops the stand-in radio rows", async () => {
		const { fields } = await load(DECK_FORM);
		const deck: DeckState = {
			0: { verdict: "yes", note: " now " },
			1: { verdict: "skip", note: "" },
		};
		expect(buildSubmit(fields, initialFormState(fields), { cards: deck }).answers).toEqual([
			{ kind: "card", index: 0, verdict: "yes", note: "now" },
			{ kind: "card", index: 1, verdict: "skip" },
		]);
	});

	test("an undecided card is left out; a note on it still rides", async () => {
		const { fields } = await load(DECK_FORM);
		const deck: DeckState = {
			0: { note: "decide later" },
			1: { verdict: "no", note: "" },
		};
		expect(buildSubmit(fields, initialFormState(fields), { cards: deck }).answers).toEqual([
			{ kind: "card", index: 0, note: "decide later" },
			{ kind: "card", index: 1, verdict: "no" },
		]);
	});

	test("a report carries the cards decided so far", async () => {
		const { fields } = await load(DECK_FORM);
		const deck: DeckState = { 1: { verdict: "yes", note: "" } };
		expect(buildGiven(fields, initialFormState(fields), "form-1", deck).answers).toEqual([
			{ kind: "card", index: 1, verdict: "yes" },
		]);
	});
});

describe("note images", () => {
	const png = (seed: number): UiFormNoteImage => ({
		data: new Uint8Array([seed, 1, 2, 3]).toBase64(),
		mimeType: "image/png",
	});
	const at = (start: number, end = start) => ({ start, end });

	async function noteForm() {
		const loaded = await load(STORE_FORM);
		const state = initialFormState(loaded.fields);
		return { ...loaded, state, store: loaded.fields[STORE] as UiFormChoiceField };
	}

	test("a paste writes its marker at the selection and the image joins the note's list", async () => {
		const { state } = await noteForm();
		const first = addNoteImage(
			setNote(choice(state, STORE), 0, "see  now"),
			0,
			png(1),
			{ width: 4, height: 3 },
			at(4),
		);
		expect(first.state.notes[0]).toBe("see [Image #1, 4x3] now");
		expect(first.caret).toBe("see [Image #1, 4x3]".length);
		expect(noteImages(first.state, 0)).toEqual([png(1)]);

		// Unknown size: a bare marker. A selection is replaced; a stale selection past the end is clamped.
		const second = addNoteImage(
			first.state,
			0,
			png(2),
			undefined,
			at(first.caret + 1, first.caret + 4),
		);
		expect(second.state.notes[0]).toBe("see [Image #1, 4x3] [Image #2]");
		const third = addNoteImage(second.state, 0, png(3), undefined, at(999));
		expect(third.state.notes[0]).toBe("see [Image #1, 4x3] [Image #2][Image #3]");
		expect(noteImages(third.state, 0)).toEqual([png(1), png(2), png(3)]);
		expect(imageMarker(5, { width: 10, height: 20 })).toBe("[Image #5, 10x20]");
	});

	test("an image paste into an empty note creates the note", async () => {
		const { state } = await noteForm();
		const { state: next } = addNoteImage(choice(state, STORE), 1, png(1), undefined, at(0));
		expect(next.notes).toEqual({ 1: "[Image #1]" });
	});

	test("removing an image takes its marker and renumbers the later ones", async () => {
		const { state } = await noteForm();
		let note = setNote(choice(state, STORE), 0, "a ");
		for (const seed of [1, 2, 3]) {
			note = addNoteImage(note, 0, png(seed), undefined, at(999)).state;
		}
		const removed = removeNoteImage(note, 0, 1);
		expect(removed.notes[0]).toBe("a [Image #1][Image #2]");
		expect(noteImages(removed, 0)).toEqual([png(1), png(3)]);
		const all = removeNoteImage(removeNoteImage(removeNoteImage(removed, 0, 0), 0, 0), 0, 0);
		expect(all.notes).toEqual({ 0: "a " });
		expect(all.noteImages).toEqual({});
	});

	test("removing the image that empties the note leaves no orphans behind", async () => {
		const { state } = await noteForm();
		let note = addNoteImage(choice(state, STORE), 0, png(1), undefined, at(0)).state;
		note = addNoteImage(note, 0, png(2), undefined, at(999)).state;
		// The second marker is deleted by hand: image 2 stays in the list, referenced by nothing.
		note = setNote(note, 0, "[Image #1]");
		expect(noteImages(note, 0)).toEqual([png(1), png(2)]);
		const removed = removeNoteImage(note, 0, 0);
		expect(removed.notes).toEqual({});
		expect(removed.noteImages).toEqual({});
		// With text left, the remaining images stay.
		const kept = removeNoteImage(setNote(note, 0, "x [Image #1]"), 0, 0);
		expect(kept.notes[0]).toBe("x ");
		expect(noteImages(kept, 0)).toEqual([png(2)]);
	});

	test("clearing a note clears its images", async () => {
		const { state } = await noteForm();
		const note = addNoteImage(choice(state, STORE), 0, png(1), undefined, at(0)).state;
		expect(setNote(note, 0, "").noteImages).toEqual({});
	});

	test("compaction drops images with no marker and renumbers by appearance, like the SDK", () => {
		expect(compactNoteImages("x", [png(1)])).toEqual({ text: "x", images: [] });
		expect(compactNoteImages("[Image #1]", [png(1)])).toEqual({
			text: "[Image #1]",
			images: [png(1)],
		});
		expect(
			compactNoteImages("b [Image #3, 2x2] a [Image #1] again [Image #3]", [
				png(1),
				png(2),
				png(3),
			]),
		).toEqual({
			text: "b [Image #1, 2x2] a [Image #2] again [Image #1]",
			images: [png(3), png(1)],
		});
		// A marker above the count is not this note's image.
		expect(compactNoteImages("[Image #2] [Image #1]", [png(1)])).toEqual({
			text: "[Image #2] [Image #1]",
			images: [png(1)],
		});
		expect([...referencedImages("[Image #2] [Image #1] [Image #9]", 2)]).toEqual([2, 1]);
	});

	test("a submit sends the chosen note's referenced images, matching the session's notes", async () => {
		const form = parseHtmlForm(STORE_FORM);
		const { fields, state, store } = await noteForm();
		const checks = fields[CHECKS] as UiFormChoiceField;
		let note = setNote(choice(state, STORE), 0, "  keep local ");
		note = addNoteImage(note, 0, png(1), { width: 4, height: 3 }, at(999)).state;
		note = addNoteImage(note, 0, png(2), undefined, at(999)).state;
		// Delete the first marker: its image is dropped and the second becomes #1.
		note = setNote(note, 0, note.notes[0]!.replace("[Image #1, 4x3]", ""));
		state[STORE] = note;
		// A draft: an image on an option that is not chosen is not sent.
		state[CHECKS] = addNoteImage(
			setNote(toggleOption(checks, choice(state, CHECKS), 0), 1, "draft"),
			1,
			png(9),
			undefined,
			at(0),
		).state;
		expect(isOptionChosen(checks, choice(state, CHECKS), 1)).toBe(false);

		expect(chosenNotes(store, choice(state, STORE))).toEqual([
			{ option: 0, text: "keep local [Image #1]", images: [png(2)] },
		]);
		const submit = buildSubmit(fields, state);
		const result = formResultFromSubmit(form, submit, { acceptImages: true });
		expect(result.notes).toEqual([
			{
				name: "store",
				question: "Which store?",
				option: "SQLite",
				value: "sqlite",
				text: "keep local [Image #1]",
				images: [{ type: "image" as const, ...png(2) }],
			},
		]);
		// The same answer is refused by a form that did not offer image paste.
		expect(() => formResultFromSubmit(form, submit)).toThrow();
	});

	test("the note, the form and the note text have room for another image or the paste is refused", async () => {
		const { state, store } = await noteForm();
		const fill = (note: ChoiceState, option: number): ChoiceState => {
			for (let i = 0; i < UI_FORM_NOTE_IMAGES_MAX; i++) {
				note = addNoteImage(note, option, png(i), undefined, at(999)).state;
			}
			return note;
		};
		expect(noteImageRefusal(state, store, 0, png(1), "[Image #1]")).toBeUndefined();

		state[STORE] = fill(choice(state, STORE), 0);
		expect(noteImageRefusal(state, store, 0, png(1), "[Image #5]")).toMatch(/at most 4 images/);
		expect(noteImageRefusal(state, store, 1, png(1), "[Image #1]")).toBeUndefined();

		// Another full note brings the form to its total.
		state[STORE] = fill(choice(state, STORE), 1);
		expect(UI_FORM_NOTE_IMAGES_MAX * 2).toBe(UI_FORM_IMAGES_MAX);
		expect(noteImageRefusal(state, store, 2, png(1), "[Image #1]")).toMatch(/at most 8 images/);

		const roomy = initialFormState([store]);
		roomy[STORE] = setNote(choice(roomy, STORE), 0, "x".repeat(UI_FORM_NOTE_MAX_LENGTH - 5));
		expect(noteImageRefusal(roomy, store, 0, png(1), "[Image #1]")).toMatch(/too long/);
	});
});
