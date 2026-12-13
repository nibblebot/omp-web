import { createEffect, createSignal } from "solid-js";
import type { SettingsRange } from "#lib/wire/protocol";
import { inRange, parseNumberInput } from "./setting-controls";

/**
 * The typed text of a number field and whether it was refused. The text follows the
 * current value (the stored one, or a step's pending result); a committed number outside
 * `range` is refused and marks the field invalid, and that mark ends as soon as the
 * current value changes or the text is edited again, so it never outlives a valid value.
 */
export function createNumberDraft(options: {
	current: () => number | undefined;
	range: () => SettingsRange | undefined;
	/** Extra acceptance rule beyond the range (session sampling bounds); a refusal marks the field invalid. */
	accepts?: (value: number) => boolean;
	write: (value: number) => void;
}) {
	const text = () => {
		const n = options.current();
		return n === undefined ? "" : String(n);
	};
	const [draft, setDraftText] = createSignal(text());
	const [invalid, setInvalid] = createSignal(false);
	createEffect(() => {
		setDraftText(text());
		setInvalid(false);
	});
	return {
		draft,
		invalid,
		/** Typing: the text changes and an earlier refusal no longer applies. */
		setDraft: (value: string) => {
			setDraftText(value);
			setInvalid(false);
		},
		/** Commit the text: write a valid new number, mark an out-of-range one, restore anything else. */
		commit: () => {
			const n = parseNumberInput(draft());
			if (n === undefined || n === options.current()) {
				setInvalid(false);
				setDraftText(text());
				return;
			}
			const range = options.range();
			if ((range && !inRange(n, range)) || (options.accepts && !options.accepts(n))) {
				setInvalid(true);
				return;
			}
			setInvalid(false);
			options.write(n);
		},
	};
}
