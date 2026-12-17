/**
 * The Work Tape's per-program breakdown of one bash call or job, read from its pi-wire `ShellTrace`:
 * the programs and utilities the run started (the SDK's `tools/shell-commands` rule: external, native,
 * tool, device, self-shell and not-found commands, never builtins, functions or bare assignments),
 * each with its command, how often it ran, how long, and how it went, in the order they first ran.
 * The SDK's own `traceCommands` keeps only the two slowest invocations for a highlight on the Tape's
 * timeline; the web lists every program, bounded to {@link SHELL_PROGRAMS_MAX_ROWS} rows.
 */

import type {
	ShellTrace,
	ShellTraceBytes,
	ShellTraceNode,
	ShellTraceResolved,
	ShellTraceUnit,
} from "@oh-my-pi/pi-wire";
import type { ShellVizProgramDto, ShellVizProgramsDto } from "#lib/wire/protocol";

/** Programs one answer lists; the rest are counted in `omitted`. */
export const SHELL_PROGRAMS_MAX_ROWS = 100;
/** Characters of a program's source the answer keeps. */
export const SHELL_PROGRAM_LABEL_CHARS = 240;

/** Which resolutions the Tape lists as programs. */
const PROGRAMS: Record<ShellTraceResolved, ShellVizProgramDto["kind"] | undefined> = {
	external: "external",
	native: "native",
	tool: "tool",
	device: "device",
	self_shell: "shell",
	not_found: "not_found",
	intrinsic: undefined,
	function: undefined,
	none: undefined,
};

/** A command word that is its own literal text: nothing to unquote, expand or glob. */
const LITERAL_WORD = /^[\w./+@%:,-]+$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesOf(value: ShellTraceBytes | undefined): Uint8Array | undefined {
	if (value === undefined) return undefined;
	return typeof value === "string" ? encoder.encode(value) : Uint8Array.from(value);
}

/** The unit's source as bytes: its slice of the script, or the text an eval or function body carries. */
function unitSource(script: () => Uint8Array, unit: ShellTraceUnit): Uint8Array | undefined {
	return unit.at === undefined ? bytesOf(unit.source) : script().subarray(unit.at);
}

/**
 * The program simple command `id` of `nodes` runs, from its literal first word (`/usr/bin/env` is
 * `env`); undefined when that word expands or is quoted. The engine lists a command's assignments,
 * then its words, so its first word child is the command word even after a leading `2>err`.
 */
function commandName(
	nodes: readonly ShellTraceNode[],
	id: number,
	source: Uint8Array,
): string | undefined {
	const command = nodes[id];
	if (command === undefined) return undefined;
	for (let i = id + 1; i < nodes.length; i++) {
		const node = nodes[i];
		if (node === undefined || node.lo < command.lo || node.hi > command.hi) return undefined;
		if (node.p !== id || node.k !== "word") continue;
		const word = decoder.decode(source.subarray(node.lo, node.hi));
		if (!LITERAL_WORD.test(word)) return undefined;
		return word.slice(word.lastIndexOf("/") + 1) || undefined;
	}
	return undefined;
}

/** A source line on one line: control characters and runs of blanks out, cut to `chars`. */
function oneLine(text: string, chars: number): string {
	const clean = text
		.replace(/\p{Cc}+/gu, " ")
		.replace(/\s+/g, " ")
		.trim();
	return clean.length > chars ? `${clean.slice(0, chars - 1)}…` : clean;
}

interface Candidate {
	order: number;
	program: ShellVizProgramDto;
}

/**
 * The first start of each (unit, node) the journal still holds, in ns since the run began. A node's
 * own `at` is its last start, so a loop body reads as its last iteration without this.
 */
function firstStarts(trace: ShellTrace): Map<string, number> {
	const starts = new Map<string, number>();
	for (const event of trace.history ?? []) {
		if (event.kind !== "CmdStart" || event.u === undefined || event.n === undefined) continue;
		const key = `${event.u}:${event.n}`;
		if (!starts.has(key)) starts.set(key, event.t_ns);
	}
	return starts;
}

/**
 * The programs `trace` started, oldest first; undefined when it started none (a script of builtins
 * and assignments). A program still running is `run` and counts its open visit up to the trace's clock.
 */
export function shellPrograms(trace: ShellTrace): ShellVizProgramsDto | undefined {
	let scriptBytes: Uint8Array | undefined;
	const script = (): Uint8Array => (scriptBytes ??= encoder.encode(trace.script));
	const starts = firstStarts(trace);
	const found: Candidate[] = [];
	for (const [u, unit] of trace.units.entries()) {
		// A callout's script (`timeout`, `xargs`, ...) is run for its operands: its calling command stands for it.
		if (unit.callout) continue;
		let source: Uint8Array | undefined;
		let unresolved = false;
		for (const [n, node] of unit.nodes.entries()) {
			if (node.k !== "simple" || node.at === undefined || !node.res) continue;
			const kind = PROGRAMS[node.res];
			if (kind === undefined) continue;
			if (source === undefined && !unresolved) {
				source = unitSource(script, unit);
				unresolved = source === undefined;
			}
			if (source === undefined) break;
			const live = (node.live ?? 0) > 0;
			const runs = node.runs ?? 1;
			const startNs = starts.get(`${u}:${n}`) ?? node.at;
			const openNs = live ? Math.max(0, trace.t_ns - node.at) : 0;
			const name = commandName(unit.nodes, n, source);
			const fails = node.fails ?? 0;
			const failed = fails > 0 || (node.st !== undefined && node.st !== 0);
			found.push({
				order: startNs,
				program: {
					...(name === undefined ? {} : { name }),
					label: oneLine(
						decoder.decode(source.subarray(node.lo, node.hi)),
						SHELL_PROGRAM_LABEL_CHARS,
					),
					kind,
					state: live ? "run" : failed ? "err" : "ok",
					startMs: Math.round(startNs / 1e6),
					ms: Math.round(((node.ns ?? 0) + openNs) / 1e6),
					...(runs > 1 ? { runs } : {}),
					...(fails > 0 ? { fails } : {}),
					...(!live && node.st !== undefined ? { status: node.st } : {}),
				},
			});
		}
	}
	if (found.length === 0) return undefined;
	found.sort((a, b) => a.order - b.order);
	const rows = found.slice(0, SHELL_PROGRAMS_MAX_ROWS).map((candidate) => candidate.program);
	const omitted = found.length - rows.length;
	return { rows, ...(omitted > 0 ? { omitted } : {}) };
}
