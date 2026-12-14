/**
 * A workspace with several session processes is one sidebar row with its
 * sessions listed under it: the row turns into a header (no title line, no
 * state signal; branch and controls stay), each running session is an item
 * with its own title, then the newest recent sessions and "All sessions". A
 * workspace with one running session looks exactly as before until the
 * chevron expands it.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import * as solidWeb from "solid-js/web";
import type { RosterEntry, SessionListEntry } from "#lib/wire/protocol";
import { WorkspaceRow } from "../components/fleet/sidebar/WorkspaceRow";
import { setState, state } from "../state";
import {
	installJsxShim,
	installLocalStorageShim,
	restoreBrowserGlobals,
	restoreJsxShim,
} from "./web.testkit";

const BRANCH = "feature/parser";

function row(workspaceId: string, extra: Partial<RosterEntry> = {}): RosterEntry {
	return {
		workspaceId,
		name: "app",
		cwd: "/work/app",
		project: "app",
		projectId: "p1",
		status: "ready",
		branch: BRANCH,
		...extra,
	} as RosterEntry;
}

const recent: SessionListEntry = {
	path: "/s/old.jsonl",
	id: "old",
	name: "Older research",
	cwd: "/work/app",
	modifiedAt: 1,
	messageCount: 4,
};

function render(rows: RosterEntry[]): string {
	return solidWeb.renderToString(() =>
		createComponent(WorkspaceRow, { session: rows[0]!, rows, inProjectGroup: true }),
	);
}

/** The header row: everything before the session list. */
function headerOf(html: string): string {
	const end = html.indexOf("workspace-session-list");
	return end === -1 ? html : html.slice(0, end);
}

const saved = {
	expanded: state.sidebarExpandedWorkspaces,
	recent: state.workspaceRecentSessions,
};

beforeEach(() => {
	installLocalStorageShim();
	installJsxShim();
	setState({ sidebarExpandedWorkspaces: {}, workspaceRecentSessions: {} });
});

afterEach(() => {
	setState({ sidebarExpandedWorkspaces: saved.expanded, workspaceRecentSessions: saved.recent });
});

afterAll(() => {
	restoreJsxShim();
	restoreBrowserGlobals();
});

describe("workspace session list", () => {
	test("two running sessions list under one header row that drops its title and signal", () => {
		setState("workspaceRecentSessions", "a", [recent]);
		const html = render([
			row("a", { sessionTitle: "Fix the parser", lastSessionFile: "/s/a.jsonl" }),
			row("b", { sessionTitle: "Research tokenizers", lastSessionFile: "/s/b.jsonl" }),
		]);
		const header = headerOf(html);
		expect(header).toContain(BRANCH);
		expect(header).not.toContain("Fix the parser");
		expect(header).not.toContain("session-status-dot");
		expect(header).toContain('aria-expanded="true"');
		const list = html.slice(header.length);
		expect(list).toContain("Fix the parser");
		expect(list).toContain("Research tokenizers");
		expect(list).toContain("Older research");
		expect(list).toContain("All sessions");
		// Running sessions get a stop control; the recent one does not.
		expect(list.match(/aria-label="Stop session"/g)?.length).toBe(2);
	});

	test("one running session keeps today's row until the chevron expands it", () => {
		const rows = [
			row("a", { sessionTitle: "Fix the parser", lastSessionFile: "/s/a.jsonl" }),
			row("b", { status: "asleep", lastSessionFile: "/s/b.jsonl" }),
		];
		const collapsed = render(rows);
		expect(collapsed).not.toContain("workspace-session-list");
		expect(collapsed).toContain("Fix the parser");
		expect(collapsed).toContain('aria-expanded="false"');

		setState("sidebarExpandedWorkspaces", "a", true);
		const expanded = render(rows);
		expect(expanded).toContain("workspace-session-list");
		expect(headerOf(expanded)).not.toContain("Fix the parser");
	});
});
