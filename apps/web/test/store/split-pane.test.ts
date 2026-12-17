/**
 * Split view pane list: adding, the 2-pane cap with last-pane retarget,
 * pruning departed sessions, closing, pointer classification and the pane URL.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type * as SplitPane from "../../store/split-pane";
import { restoreBrowserGlobals, setBrowserGlobal } from "../web.testkit";

let loads = 0;

async function fresh(): Promise<typeof SplitPane> {
	return (await import(`../../store/split-pane.ts?split=${++loads}`)) as typeof SplitPane;
}

afterEach(() => {
	restoreBrowserGlobals();
});

describe("split pane store", () => {
	test("adds distinct panes up to the cap and retargets the last one", async () => {
		const sp = await fresh();
		expect(sp.splitPaneIds()).toEqual([]);
		expect(sp.addSplitPane("a")).toBe(true);
		expect(sp.addSplitPane("a")).toBe(false);
		expect(sp.addSplitPane("b")).toBe(true);
		expect(sp.addSplitPane("c")).toBe(false);
		expect(sp.splitPaneIds()).toEqual(["a", "b"]);
		expect(sp.isInSplitPane("b")).toBe(true);
		expect(sp.isInSplitPane("d")).toBe(false);
		expect(sp.retargetLastSplitPane("c")).toBe(true);
		expect(sp.splitPaneIds()).toEqual(["a", "c"]);
		expect(sp.retargetLastSplitPane("a")).toBe(false);
	});

	test("closes and prunes panes", async () => {
		const sp = await fresh();
		sp.addSplitPane("a");
		sp.addSplitPane("b");
		sp.closeSplitPane("a");
		expect(sp.splitPaneIds()).toEqual(["b"]);
		sp.pruneSplitPanes(["x", "y"]);
		expect(sp.splitPaneIds()).toEqual([]);
	});

	test("keeps a pane's id across in-pane navigation and closes by id", async () => {
		const sp = await fresh();
		sp.addSplitPane("a");
		const id = sp.splitPanes()[0]!.id;
		sp.setPaneWorkspace(id, "c");
		expect(sp.splitPanes()).toEqual([{ id, workspaceId: "c" }]);
		expect(sp.splitPaneIds()).toEqual(["c"]);
		sp.closeSplitPaneById(id);
		expect(sp.splitPanes()).toEqual([]);
	});

	test("classifies Ctrl/Cmd clicks only", async () => {
		const sp = await fresh();
		const click = (init: Partial<MouseEvent>) => ({ button: 0, ...init }) as MouseEvent;
		expect(sp.isSplitClick(click({ ctrlKey: true }))).toBe(true);
		expect(sp.isSplitClick(click({ metaKey: true }))).toBe(true);
		expect(sp.isSplitClick(click({}))).toBe(false);
		expect(sp.isSplitClick(click({ ctrlKey: true, shiftKey: true }))).toBe(false);
		expect(sp.isSplitClick(click({ ctrlKey: true, button: 1 }))).toBe(false);
		expect(sp.isSplitClick(undefined)).toBe(false);
	});

	test("builds a pane URL preserving query parameters", async () => {
		const sp = await fresh();
		setBrowserGlobal("location", {
			origin: "http://localhost",
			pathname: "/omp-web/demo/",
			search: "?token=abc",
			hash: "#/w/main",
		} as Location);
		expect(sp.splitPaneUrl("w 1")).toBe("/omp-web/demo/?token=abc&split-pane=1#/w/w%201");
	});
});
