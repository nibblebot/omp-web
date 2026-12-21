import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import * as solidWeb from "solid-js/web";
import { UrlPreviewPane } from "../components/app/UrlPreviewPane";
import { closeUrlPreviewPane, openUrlPreviewPane } from "../store/split-pane";
import { installJsxShim, restoreJsxShim } from "./web.testkit";

beforeAll(() => {
	installJsxShim();
});

afterAll(() => {
	closeUrlPreviewPane();
	restoreJsxShim();
});

describe("UrlPreviewPane", () => {
	test("renders the full http(s) URL in a sandboxed iframe with dismiss and new-tab controls", () => {
		expect(openUrlPreviewPane("https://example.com/app?dev=1#section")).toBe(true);
		const html = solidWeb.renderToString(() => createComponent(UrlPreviewPane, {}));
		expect(html).toContain("split-pane--url");
		expect(html).toContain('sandbox="allow-scripts allow-same-origin"');
		expect(html).not.toContain("allow-top-navigation");
		expect(html).not.toContain("allow-popups");
		expect(html).toContain('src="https://example.com/app?dev=1#section"');
		expect(html).toContain('title="https://example.com/app?dev=1#section"');
		expect(html).toContain(">https://example.com/app?dev=1#section</span>");
		expect(html).toContain('referrerpolicy="no-referrer"');
		expect(html).toContain('aria-label="Close URL preview"');
		expect(html).toContain('href="https://example.com/app?dev=1#section"');
		expect(html).toContain('rel="noopener noreferrer"');
	});

	test("renders nothing once the preview is dismissed", () => {
		closeUrlPreviewPane();
		const html = solidWeb.renderToString(() => createComponent(UrlPreviewPane, {}));
		expect(html).not.toContain("split-pane--url");
		expect(html).not.toContain("<iframe");
	});
});
