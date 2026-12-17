import type { ToolItem } from "../state";
import type {
	ShellVizDto,
	ShellVizProgramDto,
	ShellVizRowDto,
	ShellVizSegmentDto,
} from "#lib/wire/protocol";

/** The answer of an available visualization. */
export type ShellVizView = Extract<ShellVizDto, { available: true }>;

/** Which rendering the view shows. */
export type ShellVizMode = "pseudo" | "raw";

/** The rows of the chosen rendering. */
export const shellVizRows = (view: ShellVizView, mode: ShellVizMode): ShellVizRowDto[] =>
	view[mode];

/** Rows the answer left out of the chosen rendering to fit; 0 when nothing was cut. */
export const shellVizOmitted = (view: ShellVizView, mode: ShellVizMode): number =>
	view.omittedRows?.[mode] ?? 0;

/** A row's runs as plain text, for the accessible name of a row and for copying. */
export const shellVizRowText = (row: ShellVizRowDto): string =>
	row.segments.map((segment: ShellVizSegmentDto) => segment.text).join("");

/**
 * Whether a bash card can have a visualization to draw: the session's own call is running (its
 * updates carry no details, and the session answers from the latest partial trace), or its settled
 * result carries the `details.shellTrace` marker the session leaves where it dropped the trace (SDK
 * 18.17.0 and later; a result from an older session, or one with no trace, has none). A subagent's
 * call (`subagentId`) is looked up in its transcript file, which holds no trace before the result
 * is written, so it counts only once settled: asking sooner would scan the file for nothing.
 */
export function shellVizOffered(item: ToolItem, subagentId?: string): boolean {
	if (item.status === "running") return subagentId === undefined;
	const details = item.details;
	return (
		typeof details === "object" &&
		details !== null &&
		"shellTrace" in details &&
		details.shellTrace === true
	);
}

/** The programs the call's run started, in the order they first ran; empty when it started none. */
export const shellVizPrograms = (view: ShellVizView): readonly ShellVizProgramDto[] =>
	view.programs?.rows ?? [];

/** Programs the answer left out to fit; 0 when nothing was cut. */
export const shellVizProgramsOmitted = (view: ShellVizView): number => view.programs?.omitted ?? 0;

/** Names listed in a summary before the rest fold into `+N`. */
const SUMMARY_NAMES = 6;

/**
 * The distinct programs a call ran, in the order they first ran, as the TUI's Work Tape names a call
 * that ran several (`rg · sed · python3`); a command word that expands at run time has no name and
 * is left out. Past {@link SUMMARY_NAMES} names the rest fold into `+N`. Empty when no program is named.
 */
export function programNames(programs: readonly ShellVizProgramDto[]): string {
	const names = [...new Set(programs.flatMap((program) => (program.name ? [program.name] : [])))];
	return names.length > SUMMARY_NAMES
		? `${names.slice(0, SUMMARY_NAMES).join(" · ")} · +${names.length - SUMMARY_NAMES}`
		: names.join(" · ");
}

/** How a program went as short text: `running`, `not found`, `1 of 3 failed` (a loop body) or `exit 2`. */
export function programExit(program: ShellVizProgramDto): string {
	if (program.state === "run") return "running";
	if (program.kind === "not_found") return "not found";
	if (program.runs !== undefined && program.fails !== undefined)
		return `${program.fails} of ${program.runs} failed`;
	return `exit ${program.status ?? 0}`;
}
