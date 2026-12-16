// Pure slice for advisor notes. Holds the transcript item type
// and the message parser core event handlers call, so state.ts and chat.ts
// never import the advisor UI or actions.

import type { AdvisorNote } from "@oh-my-pi/pi-coding-agent/session/transcript/messages";
import type { WireSessionEvent, WireTranscriptPresentation } from "#lib/wire/protocol";

/** `customType` of the advisor's card message. */
export const ADVISOR_TYPE = "advisor";

/** Advisor notes injected into the primary session (`custom` message, customType "advisor"). */
export type AdvisorItem = {
	kind: "advisor";
	id: number;
	notes: AdvisorNote[];
	/** How an extension transcript presenter draws the card (`chat/presentation.ts`); absent = in full. */
	presentation?: WireTranscriptPresentation;
};

/**
 * Notes of an advisor card message (`role: "custom"`, `customType: "advisor"`,
 * `details.notes`), or null for any other message. Mirrors the TUI's
 * custom-message branch (`modes/interactive/messages.tsx`): only `display`
 * messages render, and a card with missing details still renders (zero notes).
 */
export function advisorNotesOf(message: unknown): AdvisorNote[] | null {
	const m = message as {
		role?: unknown;
		customType?: unknown;
		display?: unknown;
		details?: { notes?: unknown };
	};
	if (m?.role !== "custom" || m.customType !== ADVISOR_TYPE || !m.display) return null;
	const notes = m.details?.notes;
	if (!Array.isArray(notes)) return [];
	return notes.filter(
		(n): n is AdvisorNote =>
			n !== null && typeof n === "object" && typeof (n as AdvisorNote).note === "string",
	);
}

/**
 * The live catch-up wait: the named advisors the primary run is parked on at a
 * turn boundary (`advisor_catchup_start`, additive SDK 19.4.10). The
 * roster-less default advisor is never named, so an empty list still means a
 * wait; absence is the idle state. Cleared by `advisor_catchup_end`.
 */
export interface AdvisorCatchup {
	advisors: readonly string[];
}

/** The catch-up wait, or undefined when none is open (also every pre-19.4.10 session). */
export type AdvisorCatchupState = AdvisorCatchup | undefined;

/** The two frame events that bracket the wait. */
export type AdvisorCatchupEvent = Extract<
	WireSessionEvent,
	{ type: "advisor_catchup_start" | "advisor_catchup_end" }
>;

/**
 * Fold one catch-up frame into the live wait: `start` opens it with the named
 * advisors, `end` clears it. Names are copied and only strings are kept (a
 * malformed list still opens the default advisor's wait). A repeated start with
 * the same names keeps the current object so a re-delivered frame does not
 * rerender every advisor row.
 */
export function applyAdvisorCatchup(
	current: AdvisorCatchupState,
	event: AdvisorCatchupEvent,
): AdvisorCatchupState {
	if (event.type === "advisor_catchup_end") return undefined;
	const advisors = Array.isArray(event.advisors)
		? event.advisors.filter((name): name is string => typeof name === "string" && name !== "")
		: [];
	if (
		current !== undefined &&
		current.advisors.length === advisors.length &&
		current.advisors.every((name, i) => name === advisors[i])
	) {
		return current;
	}
	return { advisors };
}
