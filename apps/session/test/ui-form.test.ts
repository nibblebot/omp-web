/**
 * The `formDialog` ui_request's session half: the SDK's parsed HTML form as the JSON-safe
 * params the browser draws (pictures resolved here, bounded, never fetched by the browser) and
 * the browser's raw answers turned back into the SDK's form data and option notes through its
 * own helpers.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { defaultFormData } from "@oh-my-pi/pi-coding-agent/tools/html-form/data";
import { type HtmlForm, parseHtmlForm } from "@oh-my-pi/pi-coding-agent/tools/html-form/parse";
import { SUPPORTED_INPUT_IMAGE_MIME_TYPES } from "@oh-my-pi/pi-coding-agent/utils/image-input";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { MAX_IMAGE_BYTES, MODEL_IMAGE_MIME_RE } from "#lib/wire/image-limits";
import {
	formFields,
	UI_FORM_IMAGES_MAX,
	UI_FORM_IMAGES_MAX_BYTES,
	UI_FORM_NOTE_IMAGES_MAX,
	UI_FORM_NOTE_MAX_LENGTH,
	UI_FORM_NOTES_MAX,
	type UiFormBlock,
	type UiFormParams,
} from "#lib/wire/ask-form";
import {
	buildFormParams,
	FORM_IMAGE_MAX_BYTES,
	formGivenFromReport,
	formResultFromSubmit,
	InvalidFormAnswerError,
} from "../ui-form";

/** The submitted form data alone. */
const dataOf = (form: HtmlForm, raw: unknown) => formResultFromSubmit(form, raw).data;

afterAll(cleanupTempDirs);

const FORM = `<form>
  <input type="hidden" name="source" value="ui">
  <p>Which store?</p>
  <label><input type="radio" name="store" value="sqlite" checked> SQLite</label>
  <label><input type="radio" name="store" value="redis"> Redis</label>
  <fieldset>
    <legend>Checks</legend>
    <label><input type="checkbox" name="checks" value="types" checked> types</label>
    <label><input type="checkbox" name="checks" value="lint"> lint</label>
    <label><input type="checkbox" name="checks" value="test"> test</label>
  </fieldset>
  <label>Days <input type="number" name="days" value="30" min="1" max="90"></label>
  <label>Notes <textarea name="notes" rows="3">hello</textarea></label>
</form>`;

const PNG = Uint8Array.fromBase64(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
);

const signal = new AbortController().signal;

/** Field indices of FORM: store 0, checks 1, days 2, notes 3. */
const submit = (...answers: unknown[]) => ({ kind: "submit", answers });

type ImageBlock = Extract<UiFormBlock, { kind: "image" }>;

function imageBlocks(params: UiFormParams): ImageBlock[] {
	return params.sections.flatMap((s) => s.blocks.flatMap((b) => (b.kind === "image" ? [b] : [])));
}

describe("buildFormParams", () => {
	test("carries sections, indexed fields with their questions, and hidden pairs as plain JSON", async () => {
		const form = parseHtmlForm(FORM);
		const params = await buildFormParams(form, { cwd: process.cwd(), signal });

		expect(params.hidden).toEqual([["source", "ui"]]);
		const fields = params.sections.flatMap((s) =>
			s.blocks.flatMap((b) => (b.kind === "field" ? [b.field] : [])),
		);
		expect(fields.map((f) => [f.index, f.name, f.question])).toEqual([
			[0, "store", "Which store?"],
			[1, "checks", "Checks"],
			[2, "days", "Days"],
			[3, "notes", "Notes"],
		]);
		const store = fields[0]!;
		expect(store.kind === "choice" && store.other).toBe(true);
		expect(store.kind === "choice" && store.options.map((o) => [o.value, o.checked])).toEqual([
			["sqlite", true],
			["redis", false],
		]);
		expect(params.sections.map((s) => spansTitle(s.title))).toEqual(["", "Checks", ""]);
		// The wire is JSON: nothing in the params is lost or shared by reference.
		expect(JSON.parse(JSON.stringify(params))).toEqual(params);
		expect(params.deadline).toBeUndefined();
	});

	test("pictures become data: URIs; one that fails keeps its alt text; no alt, nothing", async () => {
		const dir = tempDir("omp-ask-form-");
		await Bun.write(`${dir}/pixel.png`, PNG);
		const dataUri = `data:image/png;base64,${PNG.toBase64()}`;
		const html = `<form>
  <img src="pixel.png" alt="from disk">
  <img src="${dataUri}" alt="inline">
  <img src="missing.png" alt="gone">
  <img src="also-missing.png">
  <svg viewBox="0 0 10 10" role="img"><circle cx="5" cy="5" r="4"/></svg>
  <input name="x">
</form>`;
		const params = await buildFormParams(parseHtmlForm(html), { cwd: dir, signal });
		const blocks = params.sections.flatMap((s) => s.blocks);

		const images = imageBlocks(params);
		expect(images.map((b) => b.alt)).toContain("from disk");
		expect(images.find((b) => b.alt === "from disk")!.src).toBe(dataUri);
		expect(images.find((b) => b.alt === "inline")!.src).toBe(dataUri);
		// The inline <svg> is a data: URI too: the browser only ever draws an <img>.
		const svg = images.find((b) => b.src.startsWith("data:image/svg+xml;base64,"))!;
		expect(Buffer.from(svg.src.split(",")[1]!, "base64").toString()).toContain("<circle");
		expect(images.every((b) => b.src.startsWith("data:"))).toBe(true);
		// The failed picture keeps its alt text; the one without alt is dropped.
		expect(blocks).toContainEqual({
			kind: "text",
			spans: [{ text: "gone", style: "em" }],
			heading: false,
		});
		expect(blocks.filter((b) => b.kind === "text" && b.spans[0]?.text === "")).toEqual([]);
		expect(images).toHaveLength(3);
	});

	test("a picture over the per-image bound, or past the form's total, is dropped to its alt", async () => {
		const dir = tempDir("omp-ask-form-");
		const big = new Uint8Array(FORM_IMAGE_MAX_BYTES + 1);
		big.set(PNG);
		await Bun.write(`${dir}/big.png`, big);
		const medium = new Uint8Array(200 * 1024);
		medium.set(PNG);
		await Bun.write(`${dir}/m.png`, medium);
		const html = `<form>
  <img src="big.png" alt="big">
  <img src="m.png" alt="one">
  <img src="m.png" alt="two">
  <img src="m.png" alt="three">
  <input name="x">
</form>`;
		const params = await buildFormParams(parseHtmlForm(html), { cwd: dir, signal });
		expect(imageBlocks(params).map((b) => b.alt)).toEqual(["one", "two"]);
		const texts = params.sections.flatMap((s) =>
			s.blocks.flatMap((b) => (b.kind === "text" ? [b.spans[0]?.text] : [])),
		);
		expect(texts).toEqual(expect.arrayContaining(["big", "three"]));
	});

	test("a Mermaid diagram rides as its source and <mark> as its own span style", async () => {
		const html = `<form>
  <p>The <mark>hot</mark> path</p>
  <pre class="mermaid">flowchart LR
  A --> B</pre>
  <label><input type="radio" name="go" value="y"> <mark>Ship</mark> it</label>
  <label><input type="radio" name="go" value="n"> Wait</label>
</form>`;
		const params = await buildFormParams(parseHtmlForm(html), { cwd: process.cwd(), signal });
		const blocks = params.sections.flatMap((s) => s.blocks);
		expect(blocks).toContainEqual({ kind: "mermaid", source: "flowchart LR\n  A --> B" });
		const text = blocks.find((b) => b.kind === "text");
		expect(text?.kind === "text" && text.spans).toEqual([
			{ text: "The " },
			{ text: "hot", style: "mark" },
			{ text: " path" },
		]);
		const go = blocks.find((b) => b.kind === "field");
		expect(
			go?.kind === "field" && go.field.kind === "choice" && go.field.options.map((o) => o.label),
		).toEqual([[{ text: "Ship", style: "mark" }, { text: " it" }], [{ text: "Wait" }]]);
	});
});

function spansTitle(spans: Array<{ text: string }>): string {
	return spans.map((s) => s.text).join("");
}

describe("formResultFromSubmit: data", () => {
	const form = parseHtmlForm(FORM);

	test("no answers submit the SDK's defaults", () => {
		expect(dataOf(form, submit())).toEqual(defaultFormData(form));
		expect(defaultFormData(form)).toEqual({
			source: "ui",
			store: "sqlite",
			checks: ["types"],
			days: 30,
			notes: "hello",
		});
	});

	test("answers map to the values the TUI would submit", () => {
		const data = dataOf(
			form,
			submit(
				{ kind: "choice", index: 0, checked: [1] },
				{ kind: "choice", index: 1, checked: [0, 2] },
				{ kind: "text", index: 2, text: "45" },
				{ kind: "text", index: 3, text: "line one\nline two" },
			),
		);
		expect(data).toEqual({
			source: "ui",
			store: "redis",
			checks: ["types", "test"],
			days: 45,
			notes: "line one\nline two",
		});
	});

	test("Other text stands in for a radio value and joins a checkbox group; blank Other counts for nothing", () => {
		const other = dataOf(
			form,
			submit(
				{ kind: "choice", index: 0, checked: [], other: "  mysql " },
				{ kind: "choice", index: 1, checked: [1], other: "custom" },
			),
		);
		expect(other.store).toBe("mysql");
		expect(other.checks).toEqual(["lint", "custom"]);

		const blank = dataOf(form, submit({ kind: "choice", index: 0, checked: [1], other: "   " }));
		expect(blank.store).toBe("redis");
	});

	test("a radio group keeps the last of several checked; an emptied checkbox group reports an empty array", () => {
		const data = dataOf(
			form,
			submit(
				{ kind: "choice", index: 0, checked: [0, 1] },
				{ kind: "choice", index: 1, checked: [] },
			),
		);
		expect(data.store).toBe("redis");
		expect(data.checks).toEqual([]);
	});

	test("a disabled option is never part of an answer", () => {
		const disabled = parseHtmlForm(`<form>
  <label><input type="radio" name="p" value="a" checked> a</label>
  <label><input type="radio" name="p" value="b" disabled> b</label>
</form>`);
		const data = dataOf(disabled, submit({ kind: "choice", index: 0, checked: [1] }));
		expect(data).not.toHaveProperty("p");
	});

	test("rule breaks are flags only: the answers submit as entered", () => {
		// Out-of-range numbers, a bad pattern and an empty required group all ride the answer.
		expect(dataOf(form, submit({ kind: "text", index: 2, text: "500" }))).toMatchObject({
			days: 500,
		});
		expect(dataOf(form, submit({ kind: "text", index: 2, text: "abc" }))).toMatchObject({
			days: "abc",
		});
		const required = parseHtmlForm(`<form>
  <label><input type="checkbox" name="c" value="a" required> a</label>
  <label><input type="checkbox" name="c" value="b"> b</label>
  <input name="code" pattern="[A-Z]{3}" value="ABC">
</form>`);
		expect(dataOf(required, submit({ kind: "choice", index: 0, checked: [] }))).toEqual({
			c: [],
			code: "ABC",
		});
		expect(
			dataOf(
				required,
				submit(
					{ kind: "choice", index: 0, checked: [1] },
					{ kind: "text", index: 1, text: "abcd" },
				),
			),
		).toEqual({ c: ["b"], code: "abcd" });
	});

	test("an unnamed unanswered control submits nothing and is not checked", () => {
		const unnamed = parseHtmlForm(`<form><input required><input name="a" value="1"></form>`);
		expect(dataOf(unnamed, submit())).toEqual({ a: "1" });
	});

	test("a malformed answer is rejected with InvalidFormAnswerError", () => {
		const bad: unknown[] = [
			undefined,
			"submit",
			{ kind: "submit" },
			{ kind: "cancel", answers: [] },
			submit({ kind: "text", index: 9, text: "x" }),
			submit({ kind: "text", index: 0, text: "x" }),
			submit({ kind: "choice", index: 0, checked: [5] }),
			submit({ kind: "choice", index: 0, checked: "0" }),
			submit({ kind: "text", index: 3, text: 7 }),
			submit(null),
		];
		for (const answer of bad) {
			expect(() => dataOf(form, answer)).toThrow(InvalidFormAnswerError);
		}
	});
});

describe("formGivenFromReport", () => {
	const form = parseHtmlForm(FORM);
	const given = (...answers: unknown[]) => ({ kind: "given", answers });

	test("only the named fields that differ from the defaults, as the TUI's givenAnswers", () => {
		expect(
			formGivenFromReport(
				form,
				given(
					{ kind: "choice", index: 0, checked: [1] },
					{ kind: "choice", index: 1, checked: [] },
					// Typed text that coerces to the default number is no change.
					{ kind: "text", index: 2, text: "30" },
					{ kind: "text", index: 3, text: "hello" },
				),
			),
		).toEqual({ data: { store: "redis", checks: [] }, notes: [] });
	});

	test("a report at the defaults gives nothing; a note on a default option alone still counts", () => {
		expect(formGivenFromReport(form, given())).toBeUndefined();
		expect(
			formGivenFromReport(form, given({ kind: "choice", index: 0, checked: [0] })),
		).toBeUndefined();
		expect(
			formGivenFromReport(
				form,
				given({ kind: "choice", index: 0, checked: [0], notes: [{ option: 0, text: " fast " }] }),
			),
		).toEqual({
			data: {},
			notes: [
				{
					name: "store",
					question: "Which store?",
					option: "SQLite",
					value: "sqlite",
					text: "fast",
				},
			],
		});
	});

	test("partial answers skip the form's rules, and a report is never taken as a submit", () => {
		expect(formGivenFromReport(form, given({ kind: "text", index: 2, text: "500" }))).toEqual({
			data: { days: 500 },
			notes: [],
		});
		expect(() => formResultFromSubmit(form, given())).toThrow(InvalidFormAnswerError);
		expect(() => formGivenFromReport(form, submit())).toThrow(InvalidFormAnswerError);
	});

	test("a report carries no note images", () => {
		const withImage = given({
			kind: "choice",
			index: 0,
			checked: [1],
			notes: [
				{
					option: 1,
					text: "[Image #1]",
					images: [{ data: PNG.toBase64(), mimeType: "image/png" }],
				},
			],
		});
		expect(() => formGivenFromReport(form, withImage)).toThrow(InvalidFormAnswerError);
	});
});

describe("formResultFromSubmit: option notes", () => {
	const form = parseHtmlForm(FORM);
	const note = (option: number, text: string) => ({ option, text });

	test("notes on chosen options become the SDK's notes, trimmed, in form and option order", () => {
		const result = formResultFromSubmit(
			form,
			submit(
				{ kind: "choice", index: 0, checked: [1], notes: [note(1, "  needs a\nservice  ")] },
				{
					kind: "choice",
					index: 1,
					checked: [0, 2],
					notes: [note(2, "only the fast suite"), note(0, "strict")],
				},
			),
		);
		expect(result.data).toMatchObject({ store: "redis", checks: ["types", "test"] });
		expect(result.notes).toEqual([
			{
				name: "store",
				question: "Which store?",
				option: "Redis",
				value: "redis",
				text: "needs a\nservice",
			},
			{ name: "checks", question: "Checks", option: "types", value: "types", text: "strict" },
			{
				name: "checks",
				question: "Checks",
				option: "test",
				value: "test",
				text: "only the fast suite",
			},
		]);
	});

	test("an answer without notes, or with only blank ones, is exactly { data }", () => {
		const plain = submit({ kind: "choice", index: 0, checked: [1] });
		expect(formResultFromSubmit(form, plain)).toEqual({ data: dataOf(form, plain) });
		for (const notes of [[], [note(1, "   ")]]) {
			const result = formResultFromSubmit(
				form,
				submit({ kind: "choice", index: 0, checked: [1], notes }),
			);
			expect(result).not.toHaveProperty("notes");
		}
	});

	test("notes on options that are not chosen are drafts and are dropped", () => {
		const extra = parseHtmlForm(`<form>
  <label><input type="radio" name="p" value="a" checked> a</label>
  <label><input type="radio" name="p" value="b" disabled> b</label>
  <label><input type="radio" value="x" checked> unnamed</label>
</form>`);
		const cases: Array<[HtmlForm, unknown]> = [
			// An unchecked radio and an unchecked checkbox.
			[form, submit({ kind: "choice", index: 0, checked: [0], notes: [note(1, "draft")] })],
			[form, submit({ kind: "choice", index: 1, checked: [0], notes: [note(2, "draft")] })],
			// A radio's Other text stands in for its value, so the checked option is set aside.
			[
				form,
				submit({ kind: "choice", index: 0, checked: [1], other: "mysql", notes: [note(1, "x")] }),
			],
			// A disabled option is never chosen; an unnamed group submits nothing.
			[extra, submit({ kind: "choice", index: 0, checked: [1], notes: [note(1, "x")] })],
			[extra, submit({ kind: "choice", index: 1, checked: [0], notes: [note(0, "x")] })],
		];
		for (const [target, answer] of cases) {
			expect(formResultFromSubmit(target, answer)).not.toHaveProperty("notes");
		}
	});

	test("an option's label reads as the TUI shows it, else its value", () => {
		const labelled = parseHtmlForm(`<form>
  <label><input type="radio" name="speed" value="fast" checked> <b>Fast</b>	path</label>
  <select name="pick"><option value="v1"></option><option value="v2">Two</option></select>
</form>`);
		const result = formResultFromSubmit(
			labelled,
			submit(
				{ kind: "choice", index: 0, checked: [0], notes: [note(0, "a")] },
				{ kind: "choice", index: 1, checked: [0], notes: [note(0, "b")] },
			),
		);
		expect(result.notes?.map((n) => [n.option, n.value])).toEqual([
			["Fast path", "fast"],
			["v1", "v1"],
		]);
	});

	test("malformed, repeated, oversize or too many notes reject the answer", () => {
		const choice = (notes: unknown) => submit({ kind: "choice", index: 1, checked: [0], notes });
		const bad: unknown[] = [
			choice("note"),
			choice([null]),
			choice([note(3, "no such option")]),
			choice([{ option: 0 }]),
			choice([{ option: "0", text: "x" }]),
			choice([note(0, "a"), note(0, "b")]),
			choice([note(0, "x".repeat(UI_FORM_NOTE_MAX_LENGTH + 1))]),
		];
		for (const answer of bad) {
			expect(() => formResultFromSubmit(form, answer)).toThrow(InvalidFormAnswerError);
		}
		const longest = "x".repeat(UI_FORM_NOTE_MAX_LENGTH);
		expect(formResultFromSubmit(form, choice([note(0, longest)])).notes?.[0]?.text).toBe(longest);

		const count = UI_FORM_NOTES_MAX + 1;
		const many = parseHtmlForm(
			`<form>${Array.from(
				{ length: count },
				(_, i) => `<label><input type="checkbox" name="c" value="v${i}"> v${i}</label>`,
			).join("")}</form>`,
		);
		const all = Array.from({ length: count }, (_, i) => i);
		const answer = (notes: number) =>
			submit({
				kind: "choice",
				index: 0,
				checked: all,
				notes: all.slice(0, notes).map((i) => note(i, "n")),
			});
		expect(formResultFromSubmit(many, answer(UI_FORM_NOTES_MAX)).notes).toHaveLength(
			UI_FORM_NOTES_MAX,
		);
		expect(() => formResultFromSubmit(many, answer(count))).toThrow(InvalidFormAnswerError);
	});
});

describe("formResultFromSubmit: note images", () => {
	const form = parseHtmlForm(FORM);
	const accept = { acceptImages: true };
	const image = (seed: number) => ({
		data: new Uint8Array([seed, 1, 2, 3, 4, 5]).toBase64(),
		mimeType: "image/png",
	});
	const answer = (notes: unknown[], index = 1, checked = [0, 1]) =>
		submit({ kind: "choice", index, checked, notes });
	const imageNote = (option: number, text: string, images: unknown) => ({ option, text, images });
	/** The data of an `images` entry, as the SDK's ImageContent. */
	const content = (seed: number) => ({ type: "image" as const, ...image(seed) });

	test("images come back as OptionNote.images with the markers of the text", () => {
		const result = formResultFromSubmit(
			form,
			answer([imageNote(0, "see [Image #1, 4x3] and [Image #2]  ", [image(1), image(2)])]),
			accept,
		);
		expect(result.notes).toEqual([
			{
				name: "checks",
				question: "Checks",
				option: "types",
				value: "types",
				text: "see [Image #1, 4x3] and [Image #2]",
				images: [content(1), content(2)],
			},
		]);
	});

	test("an image whose marker is gone is dropped and the rest renumbered by appearance", () => {
		const result = formResultFromSubmit(
			form,
			answer([
				imageNote(0, "later [Image #3, 2x2] first [Image #1]", [image(1), image(2), image(3)]),
			]),
			accept,
		);
		expect(result.notes?.[0]).toMatchObject({
			text: "later [Image #1, 2x2] first [Image #2]",
			images: [content(3), content(1)],
		});
	});

	test("a note with no marker keeps its text and carries no images property", () => {
		const result = formResultFromSubmit(form, answer([imageNote(0, "plain", [image(1)])]), accept);
		expect(result.notes?.[0]?.text).toBe("plain");
		expect(result.notes?.[0]).not.toHaveProperty("images");
	});

	test("a blank note drops its images with it, and a draft on an unchosen option is not sent", () => {
		const blank = formResultFromSubmit(form, answer([imageNote(0, "   ", [image(1)])]), accept);
		expect(blank).not.toHaveProperty("notes");
		const draft = formResultFromSubmit(
			form,
			answer([imageNote(2, "[Image #1]", [image(1)])], 1, [0]),
			accept,
		);
		expect(draft).not.toHaveProperty("notes");
	});

	test("images are refused on a form that did not ask for them", () => {
		const raw = answer([imageNote(0, "[Image #1]", [image(1)])]);
		expect(() => formResultFromSubmit(form, raw)).toThrow(InvalidFormAnswerError);
		expect(() => formResultFromSubmit(form, raw, { acceptImages: false })).toThrow(
			InvalidFormAnswerError,
		);
		// On a form that takes images an empty list is no images at all.
		expect(formResultFromSubmit(form, answer([imageNote(0, "x", [])]), accept).notes).toHaveLength(
			1,
		);
	});

	test("bad types, payloads and sizes reject the answer", () => {
		const note = (images: unknown) => answer([imageNote(0, "[Image #1]", images)]);
		const png = image(1);
		const bad: unknown[] = [
			note("image"),
			note([null]),
			note([{ data: png.data }]),
			note([{ mimeType: "image/png", data: 5 }]),
			note([{ ...png, mimeType: "text/html" }]),
			note([{ ...png, mimeType: "image/png; charset=x" }]),
			note([{ ...png, mimeType: "application/pdf" }]),
			note([{ ...png, data: "" }]),
			note([{ ...png, data: "not base64!" }]),
			note([{ ...png, data: "AAA" }]),
			note([{ ...png, data: `data:image/png;base64,${png.data}` }]),
			note([{ ...png, data: new Uint8Array(MAX_IMAGE_BYTES + 3).toBase64() }]),
		];
		for (const raw of bad) {
			expect(() => formResultFromSubmit(form, raw, accept)).toThrow(InvalidFormAnswerError);
		}
		for (const mimeType of ["image/png", "image/jpeg", "image/gif", "image/webp"]) {
			expect(formResultFromSubmit(form, note([{ ...png, mimeType }]), accept).notes).toHaveLength(
				1,
			);
		}
	});

	test("a type a model cannot take as is is refused, never passed on unconverted", () => {
		// The SDK's own conversion (ensureSupportedImageInput) cannot decode SVG, and the browser has
		// already converted what it can: these reach the model as `[unsupported image]` text, so they stop here.
		for (const mimeType of ["image/svg+xml", "image/bmp", "image/avif", "image/tiff"]) {
			const raw = answer([imageNote(0, "[Image #1]", [{ ...image(1), mimeType }])]);
			expect(() => formResultFromSubmit(form, raw, accept)).toThrow(InvalidFormAnswerError);
		}
	});

	test("the wire's native image types are the SDK's", () => {
		for (const mimeType of [...SUPPORTED_INPUT_IMAGE_MIME_TYPES, "image/svg+xml", "image/bmp"]) {
			expect(MODEL_IMAGE_MIME_RE.test(mimeType)).toBe(
				SUPPORTED_INPUT_IMAGE_MIME_TYPES.has(mimeType),
			);
		}
	});

	test("an image at the per-image size is taken, one byte over is not", () => {
		const note = (bytes: number) =>
			answer([
				imageNote(0, "[Image #1]", [
					{ mimeType: "image/png", data: new Uint8Array(bytes).toBase64() },
				]),
			]);
		// Padding is part of the size: 10 MB is not a multiple of 3, so it ends in "==" or "=".
		expect(formResultFromSubmit(form, note(MAX_IMAGE_BYTES), accept).notes).toHaveLength(1);
		expect(() => formResultFromSubmit(form, note(MAX_IMAGE_BYTES + 1), accept)).toThrow(
			InvalidFormAnswerError,
		);
	});

	test("the count caps bind per note and over the form, and the total size caps the form", () => {
		const many = (count: number) => Array.from({ length: count }, (_, i) => image(i));
		const markers = (count: number) =>
			Array.from({ length: count }, (_, i) => `[Image #${i + 1}]`).join(" ");
		const note = (option: number, count: number) => imageNote(option, markers(count), many(count));
		expect(
			formResultFromSubmit(form, answer([note(0, UI_FORM_NOTE_IMAGES_MAX)]), accept).notes?.[0]
				?.images,
		).toHaveLength(UI_FORM_NOTE_IMAGES_MAX);
		expect(() =>
			formResultFromSubmit(form, answer([note(0, UI_FORM_NOTE_IMAGES_MAX + 1)]), accept),
		).toThrow(InvalidFormAnswerError);

		// Three notes of one field, each within the note cap: only the form's tally fails the third.
		expect(UI_FORM_NOTE_IMAGES_MAX * 2).toBe(UI_FORM_IMAGES_MAX);
		const spread = (third: number) =>
			submit({
				kind: "choice",
				index: 1,
				checked: [0, 1, 2],
				notes: [
					note(0, UI_FORM_NOTE_IMAGES_MAX),
					note(1, UI_FORM_NOTE_IMAGES_MAX),
					...(third > 0 ? [note(2, third)] : []),
				],
			});
		expect(formResultFromSubmit(form, spread(0), accept).notes).toHaveLength(2);
		expect(() => formResultFromSubmit(form, spread(1), accept)).toThrow(/images/);
		expect(() => formResultFromSubmit(form, spread(1), accept)).toThrow(InvalidFormAnswerError);

		const big = { mimeType: "image/png", data: new Uint8Array(MAX_IMAGE_BYTES).toBase64() };
		const sizes = (count: number) =>
			answer([
				imageNote(
					0,
					markers(count),
					Array.from({ length: count }, () => big),
				),
			]);
		const fits = Math.floor(UI_FORM_IMAGES_MAX_BYTES / MAX_IMAGE_BYTES);
		expect(formResultFromSubmit(form, sizes(fits), accept).notes?.[0]?.images).toHaveLength(fits);
		expect(() => formResultFromSubmit(form, sizes(fits + 1), accept)).toThrow(
			InvalidFormAnswerError,
		);
	});
});

describe("<booldeck> cards", () => {
	/** Answer indices: n_plus_one 0, stale 1; the unnamed card has none. */
	const deck = parseHtmlForm(`<form>
  <p>Triage these.</p>
  <booldeck yes="Fix" no="Ignore">
    <card name="n_plus_one"><p>N+1 queries in /orders</p><img src="missing.png" alt="Query plan"></card>
    <card name="stale" no="Keep"><p>Badge lags</p></card>
    <card><p>Unnamed</p></card>
  </booldeck>
</form>`);
	const given = (...answers: unknown[]) => ({ kind: "given", answers });

	test("each named card follows the form's sections as a radio group of its sides and Skip", async () => {
		const params = await buildFormParams(deck, { cwd: process.cwd(), signal });
		// The text around the deck, then one section per named card: its content (a failed
		// picture keeps its alt), then its group.
		expect(params.sections.map((s) => [spansTitle(s.title), s.blocks.map((b) => b.kind)])).toEqual([
			["", ["text"]],
			["", ["text", "text", "field"]],
			["", ["text", "field"]],
		]);
		const fields = formFields(params);
		expect(
			fields.map((f) => [
				f.index,
				f.name,
				f.question,
				f.kind === "choice" && f.options.map((o) => [spansTitle(o.label), o.checked]),
			]),
		).toEqual([
			[
				0,
				"n_plus_one",
				"N+1 queries in /orders",
				[
					["Fix", false],
					["Ignore", false],
					["Skip", false],
				],
			],
			[
				1,
				"stale",
				"Badge lags",
				[
					["Fix", false],
					["Keep", false],
					["Skip", false],
				],
			],
		]);
		expect(
			fields.every((f) => f.kind === "choice" && !f.multi && !f.select && !f.other && !f.required),
		).toBe(true);
		expect(fields.map((f) => (f.kind === "choice" ? f.card : undefined))).toEqual([
			{ index: 0, yes: "Fix", no: "Ignore" },
			{ index: 1, yes: "Fix", no: "Keep" },
		]);
	});

	test("a side submits true or false; Skip and no answer leave the card out", () => {
		expect(
			formResultFromSubmit(
				deck,
				submit(
					{ kind: "choice", index: 0, checked: [0] },
					{ kind: "choice", index: 1, checked: [2] },
				),
			),
		).toEqual({ data: { n_plus_one: true } });
		expect(dataOf(deck, submit({ kind: "choice", index: 1, checked: [1] }))).toEqual({
			stale: false,
		});
		expect(dataOf(deck, submit())).toEqual({});
		for (const bad of [
			submit({ kind: "choice", index: 2, checked: [0] }),
			submit({ kind: "choice", index: 0, checked: [3] }),
			submit({ kind: "text", index: 0, text: "yes" }),
		]) {
			expect(() => formResultFromSubmit(deck, bad)).toThrow(InvalidFormAnswerError);
		}
	});

	test("a note rides under the card's verdict, none for Skip, as the SDK's deck gives it", () => {
		expect(
			formResultFromSubmit(
				deck,
				submit(
					{ kind: "choice", index: 0, checked: [1], notes: [{ option: 1, text: " later " }] },
					{ kind: "choice", index: 1, checked: [2], notes: [{ option: 2, text: "unsure" }] },
				),
			),
		).toEqual({
			data: { n_plus_one: false },
			notes: [
				{
					name: "n_plus_one",
					question: "N+1 queries in /orders",
					option: "Ignore",
					value: false,
					text: "later",
				},
				{ name: "stale", question: "Badge lags", option: "Skip", text: "unsure" },
			],
		});
	});

	test("a deck answer carries the verdict and a note, Skip included, as the SDK's deck result", () => {
		expect(
			formResultFromSubmit(
				deck,
				submit(
					{ kind: "card", index: 0, verdict: "yes", note: " this sprint " },
					{ kind: "card", index: 1, verdict: "skip", note: "unsure" },
				),
			),
		).toEqual({
			data: { n_plus_one: true },
			notes: [
				{
					name: "n_plus_one",
					question: "N+1 queries in /orders",
					option: "Fix",
					value: true,
					text: "this sprint",
				},
				{ name: "stale", question: "Badge lags", option: "Skip", text: "unsure" },
			],
		});
		// A note on an undecided card rides under Skip, and a bad verdict or a card answer on
		// a plain field is malformed.
		expect(
			formResultFromSubmit(deck, submit({ kind: "card", index: 1, note: "decide later" })),
		).toEqual({
			data: {},
			notes: [{ name: "stale", question: "Badge lags", option: "Skip", text: "decide later" }],
		});
		for (const bad of [
			submit({ kind: "card", index: 0, verdict: "maybe" }),
			submit({ kind: "card", index: 0, note: 7 }),
			submit({ kind: "card", index: 2 }),
		]) {
			expect(() => formResultFromSubmit(deck, bad)).toThrow(InvalidFormAnswerError);
		}
		const plain = parseHtmlForm(`<form><input type="radio" name="a" value="x"></form>`);
		expect(() =>
			formResultFromSubmit(plain, submit({ kind: "card", index: 0, verdict: "yes" })),
		).toThrow(InvalidFormAnswerError);
	});

	test("a report gives the cards answered so far", () => {
		expect(formGivenFromReport(deck, given({ kind: "choice", index: 1, checked: [0] }))).toEqual({
			data: { stale: true },
			notes: [],
		});
		expect(
			formGivenFromReport(deck, given({ kind: "choice", index: 0, checked: [2] })),
		).toBeUndefined();
	});
});

describe("formResultFromSubmit: free-text images", () => {
	const form = parseHtmlForm(FORM);
	const accept = { acceptImages: true };
	const image = (seed: number) => ({
		data: new Uint8Array([seed, 1, 2, 3, 4, 5]).toBase64(),
		mimeType: "image/png",
	});
	const content = (seed: number) => ({ type: "image" as const, ...image(seed) });

	test("text field images ride as FormImages with markers renumbered by appearance", () => {
		const result = formResultFromSubmit(
			form,
			submit({
				kind: "text",
				index: 3,
				text: "see [Image #2] and [Image #1]",
				images: [image(1), image(2)],
			}),
			accept,
		);
		expect(result.data.notes).toBe("see [Image #1] and [Image #2]");
		expect(result.images).toBeInstanceOf(Map);
		expect([...result.images!]).toEqual([["notes", [content(2), content(1)]]]);
	});

	test("Other images ride only while the Other text is the answer", () => {
		const other = formResultFromSubmit(
			form,
			submit({
				kind: "choice",
				index: 0,
				checked: [],
				other: "look [Image #1]",
				images: [image(1)],
			}),
			accept,
		);
		expect(other.data.store).toBe("look [Image #1]");
		expect([...other.images!]).toEqual([["store", [content(1)]]]);
		// A picked option with no Other text: the images do not ride.
		expect(
			formResultFromSubmit(
				form,
				submit({ kind: "choice", index: 0, checked: [1], images: [image(1)] }),
				accept,
			),
		).toMatchObject({
			data: { store: "redis" },
		});
	});

	test("images are refused unless the form accepts them; bad payloads reject", () => {
		expect(() =>
			formResultFromSubmit(
				form,
				submit({ kind: "text", index: 3, text: "[Image #1]", images: [image(1)] }),
			),
		).toThrow(/does not take images/);
		expect(() =>
			formResultFromSubmit(
				form,
				submit({
					kind: "text",
					index: 3,
					text: "x",
					images: [{ data: "@@", mimeType: "image/png" }],
				}),
				accept,
			),
		).toThrow(InvalidFormAnswerError);
	});
});
