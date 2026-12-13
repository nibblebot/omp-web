import { describe, expect, test } from "bun:test";
import { sharedContextOf } from "../../chat/task-context";

describe("sharedContextOf", () => {
	test("returns the batch call's context as Markdown", () => {
		expect(
			sharedContextOf({
				context: "Dead CSS cleanup for apps/web/styles.\n\nKeep the token names.",
				tasks: [{ task: "Delete selectors" }],
			}),
		).toBe("Dead CSS cleanup for apps/web/styles.\n\nKeep the token names.");
	});

	test("decodes one JSON-encoded layer the model sometimes writes", () => {
		expect(sharedContextOf({ context: JSON.stringify("# Shared\n\n- keep the API") })).toBe(
			"# Shared\n\n- keep the API",
		);
		// A quote-wrapped non-JSON string stays as it was written.
		expect(sharedContextOf({ context: '"unterminated' })).toBe('"unterminated');
	});

	test("is empty for a flat task call, a blank context, or args that are not an object", () => {
		expect(sharedContextOf({ description: "flat call" })).toBe("");
		expect(sharedContextOf({ context: "   " })).toBe("");
		expect(sharedContextOf({ context: 7 })).toBe("");
		expect(sharedContextOf(null)).toBe("");
		expect(sharedContextOf("context")).toBe("");
	});
});
