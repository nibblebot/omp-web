/**
 * Extension transcript presenters (the SDK's `registerTranscriptPresenter`): how a block the
 * session presented is drawn. The session sets the answer on the item's events and on history
 * frames (`WireTranscriptPresentation`); absent means omp's own card in full. `hidden` draws
 * nothing, `compact` one row with the web's own summary, `{ compact: { label, rows } }` that row
 * with `label` as its text plus one row per `rows` entry. A compact row unfolds into the full card.
 * Pure, so the rules test without a DOM.
 */
import type { WireTranscriptPresentation } from "#lib/wire/protocol";
import type { ChatItem } from "../state";

/** What a compact row draws besides the web's own summary: the presenter's label and rows. */
export interface CompactSpec {
	label?: string;
	rows: readonly string[];
}

const NO_ROWS: readonly string[] = [];
const PLAIN: CompactSpec = { rows: NO_ROWS };

/** The compact row a presentation asks for, or undefined when the block draws in full or not at all. */
export function compactSpec(
	presentation: WireTranscriptPresentation | undefined,
): CompactSpec | undefined {
	if (presentation === undefined || presentation === "hidden") return undefined;
	if (presentation === "compact") return PLAIN;
	const { label, rows } = presentation.compact;
	return { ...(label !== undefined ? { label } : {}), rows: rows ?? NO_ROWS };
}

type PresentableItem = Extract<
	ChatItem,
	{ kind: "tool" | "bash" | "advisor" | "jobNotify" | "todoReminder" }
>;

const PRESENTABLE: Record<PresentableItem["kind"], true> = {
	tool: true,
	bash: true,
	advisor: true,
	jobNotify: true,
	todoReminder: true,
};

/** Whether the item is of a kind an extension presenter can draw other than in full (the only kinds the transcript may hide besides tool calls). */
export function presentable(item: ChatItem): item is PresentableItem {
	return Object.hasOwn(PRESENTABLE, item.kind);
}

/** The presentation an item carries; only presented kinds have one. */
export function presentationOf(item: ChatItem): WireTranscriptPresentation | undefined {
	return presentable(item) ? item.presentation : undefined;
}

/** Whether a presenter asked the item not to be drawn. */
export function presentedHidden(item: ChatItem): boolean {
	return presentationOf(item) === "hidden";
}

/** Whether two answers draw the same (an object answer arrives as a fresh object on every event). */
export function samePresentation(
	a: WireTranscriptPresentation | undefined,
	b: WireTranscriptPresentation | undefined,
): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object") return false;
	const x = a.compact;
	const y = b.compact;
	const xr = x.rows ?? NO_ROWS;
	const yr = y.rows ?? NO_ROWS;
	return x.label === y.label && xr.length === yr.length && xr.every((row, i) => row === yr[i]);
}

/** `{ presentation }` when the event carried one, else nothing: an item spread stays free of the key. */
export function withPresentation(presentation: WireTranscriptPresentation | undefined): {
	presentation?: WireTranscriptPresentation;
} {
	return presentation === undefined ? {} : { presentation };
}

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The web's own compact row of a presented message or event: a title and what it is about (the TUI's `presentedFacts`). */
export interface PresentedSummary {
	title: string;
	summary: string;
}

/** The compact row's title and summary of a presented non-tool item, or undefined for any other kind. */
export function presentedSummary(item: ChatItem): PresentedSummary | undefined {
	switch (item.kind) {
		case "bash": {
			const prompt = item.lang === "python" ? ">>>" : "$";
			const exit = item.exitCode !== null && item.exitCode !== 0 ? ` exit ${item.exitCode}` : "";
			return {
				title: item.lang === "python" ? "Python" : "Bash",
				// The command's first line, runs of whitespace collapsed (the TUI's compact row target).
				summary: `${prompt} ${(item.command.split("\n")[0] ?? "").replace(/\s+/g, " ").trim()}${exit}`,
			};
		}
		case "advisor": {
			const blockers = item.notes.filter((note) => note.severity === "blocker").length;
			return {
				title: "Advisor",
				summary: [
					plural(item.notes.length, "note"),
					...(blockers > 0 ? [plural(blockers, "blocker")] : []),
				].join(" · "),
			};
		}
		case "jobNotify":
			return {
				title: "Job output",
				summary: item.reports.map((report) => report.id).join(", "),
			};
		case "todoReminder": {
			const open = item.todos.filter((todo) => todo.status !== "completed").length;
			return {
				title: "Todos",
				summary: `${plural(open, "open todo")} · attempt ${item.attempt}/${item.maxAttempts}`,
			};
		}
		default:
			return undefined;
	}
}
