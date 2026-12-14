import type { SessionListEntry } from "#lib/wire/protocol";
import { rosterSessions } from "./roster";

const MIN = 60_000;
const DIR = "/home/joshua/.omp/sessions/omp-web";
const CWD = "/home/joshua/Repos/omp-web-worktrees/design-fixtures";
const MAIN_CWD = "/home/joshua/Repos/omp-web";

/**
 * A worktree's session list as the fleet answers it: a finished session, a failed
 * turn, a session titled by its first prompt, an interrupted one, and an empty one
 * (the dialog tags it). Newest first; the first path is the
 * design-fixtures worktree's last session.
 */
export function worktreeSessions(now: number): SessionListEntry[] {
	const [latest, middle, unnamed] = rosterSessions(now);
	if (!latest || !middle || !unnamed) return [];
	return [
		{
			...latest,
			status: "complete",
			firstMessage: "Add fixture modules for every roster story and seed them from one place.",
		},
		{
			...middle,
			status: "error",
			firstMessage: "Why do annotations lose their anchor after a rebase onto main?",
		},
		{
			...unnamed,
			status: "complete",
			firstMessage: "Why does the sidebar flash when a worktree wakes up?",
		},
		{
			path: `${DIR}/2026-10-05T14-21-50.jsonl`,
			id: "sess_5e8a77c1",
			name: "DEMO: Trace wake pulse timing",
			cwd: CWD,
			modifiedAt: now - 4 * 24 * 60 * MIN,
			messageCount: 27,
			status: "interrupted",
			firstMessage: "The waking pulse stops before the attach lands; trace where it ends.",
		},
		{
			path: `${DIR}/2026-10-04T09-03-12.jsonl`,
			id: "sess_00000000",
			cwd: CWD,
			modifiedAt: now - 5 * 24 * 60 * MIN,
			messageCount: 0,
		},
	];
}

/** The generated titles of the capped list's sessions, in the same order as TOPICS (their first messages). */
const TITLES = [
	"DEMO: Migrate roster rows to content height",
	"DEMO: Settle session list waiters per limit",
	"DEMO: Add resume picker keyboard navigation",
	"DEMO: Migrate stale annotation anchors",
	"DEMO: Fix sidebar scroll jump on wake",
	"DEMO: Trim session file loader",
	"DEMO: Review clone lifecycle states",
	"DEMO: Port empty screen to compact rows",
];

const TOPICS = [
	"Migrate roster rows to content height",
	"Settle list_workspace_sessions waiters per limit",
	"Resume picker keyboard navigation",
	"Anchor migration for stale annotations",
	"Fix the sidebar scroll jump on wake",
	"Trim the session file loader",
	"Review the clone lifecycle states",
	"Port the empty screen to compact rows",
];

/** The most the fleet returns (200 entries), for the dialog's "Showing the latest 200" note. */
export function worktreeSessionsMax(now: number): SessionListEntry[] {
	return Array.from({ length: 200 }, (_, i) => ({
		path: `${DIR}/max-${String(i).padStart(3, "0")}.jsonl`,
		id: `sess_${i.toString(16).padStart(8, "0")}`,
		name: `${TITLES[i % TITLES.length]} (${200 - i})`,
		cwd: CWD,
		modifiedAt: now - i * 97 * MIN,
		messageCount: 3 + (i % 41),
		status: i % 9 === 4 ? "error" : "complete",
		firstMessage: `Start of session ${200 - i}: ${TOPICS[(i + 3) % TOPICS.length]}.`,
	}));
}

/**
 * The omp-web main checkout's sessions, newest first: the research session dmn_a010
 * runs, the one dmn_a001 runs, then older ones no process has open (one never
 * titled, one empty). Its session list shows the two running ones and three recent.
 */
export function mainCheckoutSessions(now: number): SessionListEntry[] {
	return [
		{
			path: `${DIR}/2026-10-09T09-05-31.jsonl`,
			id: "sess_3a91c0de",
			name: "DEMO: Compare tokenizer libraries",
			cwd: MAIN_CWD,
			modifiedAt: now - 6 * MIN,
			messageCount: 31,
		},
		{
			path: `${DIR}/2026-10-09T08-12-40.jsonl`,
			id: "sess_1f0e22b7",
			name: "DEMO: Bump SDK pins to 18.9",
			cwd: MAIN_CWD,
			modifiedAt: now - 12 * MIN,
			messageCount: 48,
		},
		{
			path: `${DIR}/2026-10-08T15-44-02.jsonl`,
			id: "sess_6c2d18e0",
			name: "DEMO: Audit release gate commands",
			cwd: MAIN_CWD,
			modifiedAt: now - 20 * 60 * MIN,
			messageCount: 57,
		},
		{
			path: `${DIR}/2026-10-07T10-30-11.jsonl`,
			id: "sess_0b7f5e21",
			cwd: MAIN_CWD,
			modifiedAt: now - 2 * 24 * 60 * MIN,
			messageCount: 6,
		},
		{
			path: `${DIR}/2026-10-06T17-02-45.jsonl`,
			id: "sess_9e4a3c70",
			name: "DEMO: Profile roster frames at 300 rows",
			cwd: MAIN_CWD,
			modifiedAt: now - 3 * 24 * 60 * MIN,
			messageCount: 88,
		},
		{
			path: `${DIR}/2026-10-05T09-12-08.jsonl`,
			id: "sess_00000001",
			cwd: MAIN_CWD,
			modifiedAt: now - 4 * 24 * 60 * MIN,
			messageCount: 0,
		},
	];
}

/** What list_workspace_sessions answers for a roster story's workspace: the main checkout and the
 *  design-fixtures worktree have sessions; every other workspace has none. */
export function rosterWorkspaceSessions(workspaceId: string, now: number): SessionListEntry[] {
	if (workspaceId === "dmn_a001") return mainCheckoutSessions(now);
	if (workspaceId === "dmn_a002") return worktreeSessions(now);
	return [];
}
