import type { ClientCommand, RosterEntry, ServerFrame } from "#lib/wire/protocol";
import { OMP_PROTO } from "#lib/wire/protocol";
import { publish } from "../fake-socket";
import { rosterAppEntries } from "./roster";

/**
 * The App screen's fleet: the priming a fresh browser socket gets and the
 * commands the fake edge answers itself (fake-socket.ts carries both over
 * `/ws`). App calls the real connect(), so the socket must look like the fleet
 * edge: a `roster` frame before `hello_ok`. Roster changes are live deltas
 * broadcast to every connection. Attach answers like the edge: an id-keyed
 * `attach_result` to the asker, then the proxied `attached`; the session's
 * transcript is restored in the page (app-view.tsx). `call()` answers for
 * stories come from the page instead (session.ts).
 */

/** The App's roster; asleep entries turn ready when woken. Reset on every fresh priming (a page load). */
let roster: RosterEntry[] = structuredClone(rosterAppEntries);

/** Priming for a fresh dial: the roster, then hello_ok. Resets the roster to its fixture state. */
export function primingFrames(): ServerFrame[] {
	roster = structuredClone(rosterAppEntries);
	return [
		{ type: "roster", entries: roster },
		{
			type: "hello_ok",
			proto: OMP_PROTO,
			name: "design-fixtures",
			cwd: "/home/joshua/Repos/omp-web",
			pid: 4242,
			version: "design-system",
		},
	];
}

/** Wake an asleep session the way spawn_resume does, and broadcast the new roster. */
function wake(workspaceId: string): void {
	const entry = roster.find((d) => d.workspaceId === workspaceId);
	if (entry === undefined || entry.status !== "asleep") return;
	const now = Date.now();
	roster = roster.map((d) =>
		d === entry ? { ...d, status: "ready", desiredState: "running", readyAt: now, uptime: 0 } : d,
	);
	publish({ type: "roster", entries: roster });
}

/** Add or replace a roster row (a workspace the fleet created or brought up) and broadcast the delta. */
export function upsertRosterEntry(row: RosterEntry): void {
	const known = roster.some((d) => d.workspaceId === row.workspaceId);
	roster = known
		? roster.map((d) => (d.workspaceId === row.workspaceId ? row : d))
		: [...roster, row];
	publish({ type: "roster_delta", upserted: [row], removed: [] });
}

/** How long a spawned session process takes to come up. */
const SPAWN_MS = 900;
let spawned = 0;

/**
 * Add a session process on a workspace's folder the way `spawn` does: a new row (a copy of
 * the folder's first non-clone row, on the requested session file or a fresh one) that
 * connects, then turns ready. Answers `spawned` once the row exists, or the refusal.
 */
function spawn(
	cmd: Extract<ClientCommand, { type: "spawn" }>,
	answer: (frame: ServerFrame) => void,
): void {
	const base = roster.find((d) => d.cwd === cmd.cwd && d.workspaceKind !== "clone");
	if (base === undefined) {
		answer({ type: "spawned", id: cmd.id, error: `no registered workspace on ${cmd.cwd}` });
		return;
	}
	const {
		pid: _pid,
		readyAt: _readyAt,
		uptime: _uptime,
		sessionTitle: _title,
		sessionEmpty: _empty,
		lastSessionFile: _file,
		...rest
	} = base;
	const row: RosterEntry = {
		...rest,
		workspaceId: `dmn_spawned_${++spawned}`,
		status: "connecting",
		desiredState: "running",
		...(cmd.sessionFile !== undefined ? { lastSessionFile: cmd.sessionFile } : {}),
	};
	upsertRosterEntry(row);
	answer({ type: "spawned", id: cmd.id, workspaceId: row.workspaceId });
	setTimeout(() => {
		if (!roster.some((d) => d.workspaceId === row.workspaceId)) return;
		upsertRosterEntry({ ...row, status: "ready", readyAt: Date.now(), uptime: 0 });
	}, SPAWN_MS);
}

/** The entry after its session process stops: asleep, with no live process fields. */
function asleep(entry: RosterEntry): RosterEntry {
	const { readyAt: _readyAt, uptime: _uptime, pid: _pid, ...rest } = entry;
	return { ...rest, status: "asleep", desiredState: "stopped" };
}

/**
 * Answer the commands this bus owns. Returns false for any other command so
 * the caller can refuse it; `answer` sends an id-keyed frame to the asker.
 */
export function answerBusCommand(
	cmd: ClientCommand,
	answer: (frame: ServerFrame) => void,
): boolean {
	if (cmd.type === "spawn_resume") {
		wake(cmd.workspaceId);
		return true;
	}
	if (cmd.type === "spawn") {
		spawn(cmd, answer);
		return true;
	}
	if (cmd.type === "remove") {
		// Stop and drop the row; its transcript stays listed.
		roster = roster.filter((d) => d.workspaceId !== cmd.workspaceId);
		publish({ type: "roster_delta", upserted: [], removed: [cmd.workspaceId] });
		return true;
	}
	if (cmd.type === "stop") {
		const { workspaceId } = cmd;
		if (!roster.some((d) => d.workspaceId === workspaceId)) {
			publish({ type: "error", error: `unknown session: ${workspaceId}` });
			return true;
		}
		// Local only: the roster changes, no process is touched. The broadcast
		// drives the web's own reconcile (a stopped attached session clears the
		// chat column), as the edge's registry change does.
		roster = roster.map((d) => (d.workspaceId === workspaceId ? asleep(d) : d));
		const row = roster.find((d) => d.workspaceId === workspaceId);
		publish({ type: "roster_delta", upserted: row ? [row] : [], removed: [] });
		return true;
	}
	if (cmd.type === "attach") {
		const { workspaceId } = cmd;
		if (!roster.some((d) => d.workspaceId === workspaceId)) {
			answer({
				type: "attach_result",
				id: cmd.id,
				ok: false,
				error: `unknown session: ${workspaceId}`,
			});
			return true;
		}
		// The edge wakes a stopped session before answering its attach.
		wake(workspaceId);
		answer({ type: "attach_result", id: cmd.id, ok: true, workspaceId });
		publish({ type: "attached", scope: workspaceId });
		return true;
	}
	return false;
}
