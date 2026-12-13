/**
 * The Plugins tab's restart note: an enable or disable writes the shared lock file, but a
 * running session keeps the plugin set it loaded until restart, so the tab says so (the SDK's
 * Settings -> Plugins note) while any session runs. Rendered through solid's SSR runtime.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { RosterEntry } from "#lib/wire/protocol";
import { PluginsTab } from "../components/settings/integrations/PluginsTab";
import { setState, state } from "../state";
import { PLUGIN_RESTART_NOTE, sessionsRunning } from "../store/plugins";
import { installJsxShim, restoreJsxShim } from "./web.testkit";

function session(id: string, status: RosterEntry["status"] = "ready"): RosterEntry {
	return {
		workspaceId: id,
		name: id,
		cwd: `/repos/${id}`,
		project: "omp-web",
		status,
	};
}

const previousWorkspaceId = state.currentWorkspaceId;
const previousRoster = state.sessionRoster;

const render = () => renderToString(() => createComponent(PluginsTab, {}));

beforeEach(() => installJsxShim());

afterEach(() => {
	setState("currentWorkspaceId", previousWorkspaceId);
	setState("sessionRoster", previousRoster);
});

afterAll(() => restoreJsxShim());

describe("Plugins tab restart note", () => {
	test("a running fleet session shows the SDK note", () => {
		setState("currentWorkspaceId", "");
		setState("sessionRoster", [session("sess_a")]);
		expect(sessionsRunning()).toBe(true);
		expect(render()).toContain(PLUGIN_RESTART_NOTE);
	});

	test("an attached session shows the note", () => {
		setState("currentWorkspaceId", "sess_a");
		setState("sessionRoster", [session("sess_a")]);
		expect(sessionsRunning()).toBe(true);
		expect(render()).toContain(PLUGIN_RESTART_NOTE);
	});

	test("no session running hides the note", () => {
		setState("currentWorkspaceId", "");
		setState("sessionRoster", [session("sess_a", "asleep"), session("sess_b", "error")]);
		expect(sessionsRunning()).toBe(false);
		expect(render()).not.toContain("running sessions keep it until restart");
	});

	test("the note keeps the SDK's wording", () => {
		expect(PLUGIN_RESTART_NOTE).toBe(
			"Enable or disable a plugin; running sessions keep it until restart.",
		);
	});
});
