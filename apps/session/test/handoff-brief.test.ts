/**
 * The `/handoff --local` notice is the only place the SDK names the brief it
 * saved (builtin-lifecycle.ts saveLocalHandoff). The web remembers that path
 * from the session's own text; a parse that widened would let an unrelated
 * notice offer a download for a file the user never asked to save.
 */
import { describe, expect, test } from "bun:test";
import { localHandoffBriefPath } from "../handoff-brief";

const SAVED =
	"Local handoff: /home/joshua/.omp/sessions/-home-joshua-src/2026-08-14/brief.md\n" +
	"Review it, then use /new in the same workspace and attach that file. No model was called; the original session is unchanged.";

describe("saved /handoff --local notice", () => {
	test("the SDK's notice yields the saved brief path", () => {
		expect(localHandoffBriefPath(SAVED)).toBe(
			"/home/joshua/.omp/sessions/-home-joshua-src/2026-08-14/brief.md",
		);
	});

	test("the no-task answer names no brief", () => {
		expect(localHandoffBriefPath("No recorded task to hand off.")).toBeNull();
	});

	test("an empty path is not a brief", () => {
		expect(localHandoffBriefPath("Local handoff:   \nReview it.")).toBeNull();
	});

	test("only the first line names the file", () => {
		expect(localHandoffBriefPath(`Review first.\n${SAVED}`)).toBeNull();
	});

	test("a compaction reply that mentions a handoff is not a saved brief", () => {
		expect(localHandoffBriefPath("Handoff committed in place.")).toBeNull();
	});
});
