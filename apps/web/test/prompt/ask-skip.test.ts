/**
 * The composer's warning while the ask tool's form waits (prompt/ask-skip.ts): Enter on a
 * plain message skips the form (SDK 19.0.0), so the notice shows exactly for the drafts that
 * dispatchInput sends as a message the turn takes in, and never for one that leaves the
 * form waiting.
 */
import { describe, expect, test } from "bun:test";
import { draftSkipsAsk } from "../../prompt/ask-skip";

const FORM = { method: "formDialog" };
const draft = (text: string, attachments = false) => ({ text, attachments });

describe("draftSkipsAsk", () => {
	test("a plain message skips the waiting form: text, attachments alone, or -> steering", () => {
		expect(draftSkipsAsk(FORM, draft("Use Redis instead"))).toBe(true);
		expect(draftSkipsAsk(FORM, draft("  \n ", true))).toBe(true);
		expect(draftSkipsAsk(FORM, draft("-> stop asking and pick one"))).toBe(true);
	});

	test("commands, shell and python runs, side questions, follow-ups and an empty draft leave it waiting", () => {
		for (const text of [
			"",
			"  \n ",
			"/compact",
			"/model",
			"!ls",
			"!!ls",
			"$print(1)",
			"$$x = 1",
			"?why",
			"?",
		]) {
			expect(draftSkipsAsk(FORM, draft(text))).toBe(false);
		}
		// A follow-up waits for the turn's end, so the form stays open for it.
		expect(draftSkipsAsk(FORM, draft("=> after this turn", true))).toBe(false);
		// Files go only with messages: a command with them is refused, never sent.
		expect(draftSkipsAsk(FORM, draft("/compact", true))).toBe(false);
	});

	test("only the ask form gives way to a message", () => {
		expect(draftSkipsAsk(null, draft("Use Redis instead"))).toBe(false);
		for (const method of ["askDialog", "select", "confirm", "input", "editor", "approve"]) {
			expect(draftSkipsAsk({ method }, draft("Use Redis instead"))).toBe(false);
		}
	});
});
