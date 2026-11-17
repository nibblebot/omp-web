/**
 * The typed text of a bounded number field: an out-of-range commit is refused and marks the
 * field invalid, and the mark ends as soon as the value changes or the text is edited, so a
 * red field never sits beside a valid value.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import * as solid from "solid-js";
import type { SettingsRange } from "#lib/wire/protocol";
import type * as NumberDraftModule from "../../prefs/number-draft";

// bun resolves "solid-js" to its SSR build (signals never notify); mock the client build for this suite.
const CLIENT_SOLID: string = "solid-js/dist/solid.js";
const originalSolid = { ...solid };

let createNumberDraft: typeof NumberDraftModule.createNumberDraft;
let createRoot: typeof solid.createRoot;
let createSignal: typeof solid.createSignal;

beforeAll(async () => {
	const clientSolid = { ...(await import(CLIENT_SOLID)) };
	mock.module("solid-js", () => clientSolid);
	createRoot = clientSolid.createRoot;
	createSignal = clientSolid.createSignal;
	const path: string = "../../prefs/number-draft.ts?fresh=number-draft-test";
	({ createNumberDraft } = await import(path));
});

afterAll(() => {
	mock.module("solid-js", () => originalSolid);
});

const range: SettingsRange = { min: 0, max: 1, minExclusive: true, step: 0.05, placeholder: "0.2" };

/** Builds the draft in its own root: its effect first runs when the root's callback returns. */
function harness(initial: number | undefined) {
	return createRoot((dispose) => {
		const [current, setCurrent] = createSignal<number | undefined>(initial);
		const writes: number[] = [];
		const draft = createNumberDraft({
			current,
			range: () => range,
			write: (value: number) => {
				writes.push(value);
			},
		});
		return { current, setCurrent, writes, draft, dispose };
	});
}

describe("createNumberDraft", () => {
	test("the text follows the current value and an unset value is empty", () => {
		const h = harness(undefined);
		expect(h.draft.draft()).toBe("");
		h.setCurrent(0.4);
		expect(h.draft.draft()).toBe("0.4");
		h.dispose();
	});

	test("an out-of-range commit is refused without a write and marks the field invalid", () => {
		const h = harness(0.4);
		h.draft.setDraft("2");
		h.draft.commit();
		expect(h.draft.invalid()).toBe(true);
		expect(h.writes).toEqual([]);
		h.dispose();
	});

	test("the invalid mark ends when a step or a write changes the value", () => {
		const h = harness(0.4);
		h.draft.setDraft("2");
		h.draft.commit();
		expect(h.draft.invalid()).toBe(true);
		h.setCurrent(0.45);
		expect(h.draft.invalid()).toBe(false);
		expect(h.draft.draft()).toBe("0.45");
		h.dispose();
	});

	test("editing the text again ends the invalid mark", () => {
		const h = harness(0.4);
		h.draft.setDraft("0");
		h.draft.commit();
		expect(h.draft.invalid()).toBe(true);
		h.draft.setDraft("0.3");
		expect(h.draft.invalid()).toBe(false);
		h.draft.commit();
		expect(h.writes).toEqual([0.3]);
		h.dispose();
	});

	test("an unchanged or unparseable commit restores the text and clears the mark", () => {
		const h = harness(0.4);
		h.draft.setDraft("");
		h.draft.commit();
		expect({ text: h.draft.draft(), invalid: h.draft.invalid(), writes: h.writes }).toEqual({
			text: "0.4",
			invalid: false,
			writes: [],
		});
		h.dispose();
	});
});
