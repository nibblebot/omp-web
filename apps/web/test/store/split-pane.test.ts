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

	test("URL preview accepts http(s) only, retargets in place, and closes", async () => {
		const sp = await fresh();
		for (const refused of [
			"",
			"   ",
			"not a url",
			"javascript:alert(1)",
			"data:text/html,<b>x</b>",
			"mailto:dev@example.com",
			"ftp://example.com/file",
			"file:///tmp/report.html",
			"/tmp/report.html",
			"../out/index.html",
			"//evil.example/page",
			"http://",
		]) {
			expect({ refused, opened: sp.openUrlPreviewPane(refused) }).toEqual({
				refused,
				opened: false,
			});
		}
		expect(sp.urlPreviewPane()).toBeNull();

		expect(sp.openUrlPreviewPane("  HTTP://Example.COM:3000/app?x=1  ")).toBe(true);
		const first = sp.urlPreviewPane();
		expect(first?.url).toBe("http://example.com:3000/app?x=1");
		expect(sp.splitPanes()).toEqual([]);

		expect(sp.openUrlPreviewPane("https://localhost:5173/")).toBe(true);
		expect(sp.urlPreviewPane()).toEqual({ id: first!.id, url: "https://localhost:5173/" });
		expect(sp.openUrlPreviewPane("https://localhost:5173/")).toBe(true);
		expect(sp.urlPreviewPane()).toEqual({ id: first!.id, url: "https://localhost:5173/" });

		sp.closeUrlPreviewPane();
		expect(sp.urlPreviewPane()).toBeNull();
	});

	test("URL preview sandbox keeps module scripts working cross-origin without top navigation", async () => {
		const sp = await fresh();
		expect(sp.URL_PREVIEW_SANDBOX).toContain("allow-scripts");
		expect(sp.URL_PREVIEW_SANDBOX).toContain("allow-same-origin");
		expect(sp.URL_PREVIEW_SANDBOX).not.toContain("allow-top-navigation");
		expect(sp.URL_PREVIEW_SANDBOX).not.toContain("allow-popups");
		expect(sp.URL_PREVIEW_SANDBOX_SAME_ORIGIN).toBe("allow-scripts");
	});

	test("same-origin previews stay opaque while cross-origin previews keep their own origin", async () => {
		const sp = await fresh();
		setBrowserGlobal("location", {
			origin: "http://localhost:4713",
			pathname: "/",
			search: "",
			hash: "",
		} as Location);
		expect(sp.urlPreviewSandbox("http://localhost:26473/app?dev=1#hash")).toBe(
			"allow-scripts allow-same-origin",
		);
		expect(sp.urlPreviewSandbox("http://localhost:4713/preview")).toBe("allow-scripts");
	});

	test("resetSplitPanes clears the URL preview too", async () => {
		const sp = await fresh();
		sp.openUrlPreviewPane("https://example.com/");
		sp.resetSplitPanes();
		expect(sp.urlPreviewPane()).toBeNull();
	});

	test("pruning session panes keeps the URL preview pane", async () => {
		const sp = await fresh();
		sp.addSplitPane("a");
		sp.openUrlPreviewPane("https://example.com/");
		sp.pruneSplitPanes(["x"]);
		expect(sp.splitPaneIds()).toEqual([]);
		expect(sp.urlPreviewPane()?.url).toBe("https://example.com/");
	});

	test("persists the URL preview and ignores invalid stored addresses", async () => {
		const storage = new Map<string, string>();
		setBrowserGlobal("sessionStorage", {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => void storage.set(key, value),
			removeItem: (key: string) => void storage.delete(key),
			clear: () => storage.clear(),
			key: (index: number) => [...storage.keys()][index] ?? null,
			get length() {
				return storage.size;
			},
		} as unknown as Storage);
		const sp = await fresh();
		expect(sp.openUrlPreviewPane("https://example.com/app?x=1")).toBe(true);
		expect(storage.get("omp.urlPreview")).toBe("https://example.com/app?x=1");
		const restored = await fresh();
		expect(restored.urlPreviewPane()?.url).toBe("https://example.com/app?x=1");
		restored.closeUrlPreviewPane();
		expect(storage.has("omp.urlPreview")).toBe(false);
		storage.set("omp.urlPreview", "javascript:alert(1)");
		const invalid = await fresh();
		expect(invalid.urlPreviewPane()).toBeNull();
	});

	test("a split pane document asks its host to open the URL preview", async () => {
		setBrowserGlobal("location", {
			origin: "http://localhost",
			pathname: "/",
			search: "?split-pane=1",
			hash: "",
		} as Location);
		const posted: Array<{ message: unknown; origin: string }> = [];
		setBrowserGlobal("window", {
			parent: {
				postMessage: (message: unknown, origin: string) => posted.push({ message, origin }),
			},
		} as unknown as Window & typeof globalThis);
		const sp = await fresh();
		sp.requestOpenUrlPreview("https://example.com/preview");
		expect(posted).toEqual([
			{
				message: {
					type: sp.SPLIT_PANE_MESSAGE,
					event: "open-url",
					url: "https://example.com/preview",
				},
				origin: "http://localhost",
			},
		]);
	});
});
