import { describe, expect, test } from "bun:test";
import type { SessionListEntry, SessionStatus } from "#lib/wire/protocol";
import { listEntryTitle } from "../../fleet-ui/row-title";
import {
	chooseNewSessionTarget,
	chooseOpenTarget,
	groupWorkspaces,
	liveSessionFile,
	mergeWorkspaceSessions,
	WORKSPACE_RECENT_SESSIONS,
	type TargetRow,
	type WorkspaceMember,
} from "../../fleet-ui/workspace-sessions";

const row = (
	workspaceId: string,
	cwd: string,
	extra: Partial<WorkspaceMember> = {},
): WorkspaceMember => ({ workspaceId, cwd, projectId: "p1", ...extra });

const entry = (name: string, modifiedAt: number): SessionListEntry => ({
	path: `/s/${name}.jsonl`,
	id: name,
	name,
	cwd: "/work/app",
	modifiedAt,
	messageCount: 3,
});

describe("groupWorkspaces", () => {
	test("rows of one project on one folder are one workspace; the first in roster order is primary", () => {
		const groups = groupWorkspaces([
			row("a", "/work/app"),
			row("wt", "/work/wt"),
			row("b", "/work/app"),
			row("c", "/work/app"),
		]);
		expect([...groups.rowsOf.keys()]).toEqual(["a", "wt"]);
		expect(groups.rowsOf.get("a")!.map((r) => r.workspaceId)).toEqual(["a", "b", "c"]);
		expect(groups.primaryOf.get("c")).toBe("a");
		expect(groups.primaryOf.get("wt")).toBe("wt");
	});

	test("a clone is always its own workspace, and another project's row on the folder is not shared", () => {
		const groups = groupWorkspaces([
			row("a", "/work/app"),
			row("clone1", "/work/app", { workspaceKind: "clone" }),
			row("clone2", "/work/app", { workspaceKind: "clone" }),
			row("other", "/work/app", { projectId: "p2" }),
		]);
		expect([...groups.rowsOf.keys()]).toEqual(["a", "clone1", "clone2", "other"]);
		expect(groups.rowsOf.get("a")!.map((r) => r.workspaceId)).toEqual(["a"]);
	});
});

describe("liveSessionFile", () => {
	test("the attached row reads the live file; any other row its last session file", () => {
		const attached = { workspaceId: "a", sessionFile: "/s/live.jsonl" };
		expect(liveSessionFile({ workspaceId: "a", lastSessionFile: "/s/old.jsonl" }, attached)).toBe(
			"/s/live.jsonl",
		);
		expect(liveSessionFile({ workspaceId: "b", lastSessionFile: "/s/b.jsonl" }, attached)).toBe(
			"/s/b.jsonl",
		);
		expect(
			liveSessionFile({ workspaceId: "a", lastSessionFile: "/s/old.jsonl" }, { workspaceId: "a" }),
		).toBe("/s/old.jsonl");
	});
});

describe("mergeWorkspaceSessions", () => {
	const listing = [
		entry("n1", 9),
		entry("n2", 8),
		entry("n3", 7),
		entry("n4", 6),
		entry("n5", 5),
		entry("n6", 4),
	];

	test("with nothing running, the newest listing entries up to the cap", () => {
		const items = mergeWorkspaceSessions([], listing);
		expect(items.map((i) => i.key)).toEqual(
			listing.slice(0, WORKSPACE_RECENT_SESSIONS).map((e) => `file:${e.path}`),
		);
		expect(items.every((i) => i.kind === "recent")).toBe(true);
	});

	test("a live session sits at its listing position, deduped by file, and counts toward the cap", () => {
		const items = mergeWorkspaceSessions([{ workspaceId: "b", file: "/s/n3.jsonl" }], listing);
		expect(items.map((i) => i.key)).toEqual([
			"file:/s/n1.jsonl",
			"file:/s/n2.jsonl",
			"live:b",
			"file:/s/n4.jsonl",
			"file:/s/n5.jsonl",
		]);
		expect(items[2]).toMatchObject({ kind: "live", workspaceId: "b", entry: listing[2] });
	});

	test("live sessions missing from the listing go first, a brand-new one without a file included", () => {
		const items = mergeWorkspaceSessions(
			[
				{ workspaceId: "a", file: "/s/n2.jsonl" },
				{ workspaceId: "b", file: undefined },
				{ workspaceId: "c", file: "/s/unwritten.jsonl" },
			],
			listing,
		);
		expect(items.map((i) => i.key)).toEqual([
			"live:b",
			"live:c",
			"file:/s/n1.jsonl",
			"live:a",
			"file:/s/n3.jsonl",
		]);
	});

	test("the cap never drops a live session", () => {
		const live = ["a", "b", "c", "d", "e", "f"].map((id, i) => ({
			workspaceId: id,
			file: listing[i]!.path,
		}));
		const items = mergeWorkspaceSessions(live, listing);
		expect(items).toHaveLength(6);
		expect(items.every((i) => i.kind === "live")).toBe(true);
	});

	test("a new session being started leads before its row exists, and counts toward the cap", () => {
		const items = mergeWorkspaceSessions([{ workspaceId: "a", file: "/s/n2.jsonl" }], listing, {
			workspaceId: null,
		});
		expect(items.map((i) => i.key)).toEqual([
			"starting",
			"file:/s/n1.jsonl",
			"live:a",
			"file:/s/n3.jsonl",
			"file:/s/n4.jsonl",
		]);
	});

	test("the row a new session starts in shows only as the starting item; its old session stays listed", () => {
		const items = mergeWorkspaceSessions(
			[
				{ workspaceId: "a", file: "/s/n2.jsonl" },
				{ workspaceId: "b", file: "/s/unwritten.jsonl" },
			],
			listing,
			{ workspaceId: "a" },
		);
		expect(items.map((i) => i.key)).toEqual([
			"starting",
			"live:b",
			"file:/s/n1.jsonl",
			"file:/s/n2.jsonl",
			"file:/s/n3.jsonl",
		]);
	});

	test("a duplicated listing entry shows once", () => {
		const items = mergeWorkspaceSessions([], [entry("n1", 9), entry("n1", 9), entry("n2", 8)]);
		expect(items.map((i) => i.key)).toEqual(["file:/s/n1.jsonl", "file:/s/n2.jsonl"]);
	});
});

const target = (
	workspaceId: string,
	status: SessionStatus,
	file: string | undefined,
	sessionEmpty?: boolean,
): TargetRow => ({
	workspaceId,
	status,
	file,
	...(sessionEmpty !== undefined ? { sessionEmpty } : {}),
});

describe("chooseOpenTarget", () => {
	const file = "/s/pick.jsonl";

	test("a running row that has the session open is switched to", () => {
		const rows = [target("p", "ready", "/s/other.jsonl"), target("s", "ready", file)];
		expect(chooseOpenTarget(rows, file, false)).toEqual({ kind: "switch", workspaceId: "s" });
	});

	test("else an asleep row wakes on it: the one that last had it, then the primary, then any", () => {
		expect(
			chooseOpenTarget(
				[target("p", "asleep", "/s/x.jsonl"), target("s", "asleep", file)],
				file,
				false,
			),
		).toEqual({ kind: "resume", workspaceId: "s" });
		expect(
			chooseOpenTarget(
				[target("p", "asleep", "/s/x.jsonl"), target("s", "asleep", "/s/y.jsonl")],
				file,
				false,
			),
		).toEqual({ kind: "resume", workspaceId: "p" });
		expect(
			chooseOpenTarget(
				[target("p", "ready", "/s/x.jsonl"), target("s", "asleep", "/s/y.jsonl")],
				file,
				false,
			),
		).toEqual({ kind: "resume", workspaceId: "s" });
	});

	test("else, with every row busy on another session, a new row resumes it", () => {
		const rows = [target("p", "ready", "/s/x.jsonl"), target("s", "spawning", "/s/y.jsonl")];
		expect(chooseOpenTarget(rows, file, false)).toEqual({ kind: "spawn" });
	});

	test("a clone resumes it in its one row, running or not", () => {
		expect(chooseOpenTarget([target("c", "ready", "/s/x.jsonl")], file, true)).toEqual({
			kind: "resume",
			workspaceId: "c",
		});
	});
});

describe("chooseNewSessionTarget", () => {
	test("a running row with an empty session is reused", () => {
		const rows = [target("p", "ready", "/s/x.jsonl"), target("s", "ready", "/s/y.jsonl", true)];
		expect(chooseNewSessionTarget(rows, false)).toEqual({ kind: "switch", workspaceId: "s" });
		expect(chooseNewSessionTarget([target("p", "ready", undefined)], false)).toEqual({
			kind: "switch",
			workspaceId: "p",
		});
	});

	test("else an asleep row starts it, the primary first", () => {
		expect(
			chooseNewSessionTarget(
				[target("p", "asleep", "/s/x.jsonl"), target("s", "asleep", "/s/y.jsonl")],
				false,
			),
		).toEqual({ kind: "new", workspaceId: "p" });
		expect(
			chooseNewSessionTarget(
				[target("p", "ready", "/s/x.jsonl"), target("s", "asleep", "/s/y.jsonl")],
				false,
			),
		).toEqual({ kind: "new", workspaceId: "s" });
	});

	test("else a new row starts it: a running session is never replaced", () => {
		expect(chooseNewSessionTarget([target("p", "ready", "/s/x.jsonl", false)], false)).toEqual({
			kind: "spawn",
		});
	});

	test("a clone starts it in its one row", () => {
		expect(chooseNewSessionTarget([target("c", "ready", "/s/x.jsonl")], true)).toEqual({
			kind: "new",
			workspaceId: "c",
		});
	});
});

describe("listEntryTitle", () => {
	test("a name wins; without one, no messages reads New session and messages Untitled session", () => {
		expect(listEntryTitle({ name: "Fix", path: "/s/a.jsonl", messageCount: 0 })).toEqual({
			text: "Fix",
			placeholder: false,
		});
		expect(listEntryTitle({ path: "/s/a.jsonl", messageCount: 0 }).text).toBe("New session");
		expect(listEntryTitle({ path: "/s/a.jsonl", messageCount: 4 }).text).toBe("Untitled session");
	});
});
