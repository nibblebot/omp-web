import { describe, expect, test } from "bun:test";
import { inlineDownloadHeaders } from "../download-inline";

describe("inlineDownloadHeaders", () => {
	test("an image is served with its type and a sandboxing CSP", () => {
		const headers = inlineDownloadHeaders("out/Shot.PNG", 12);
		expect(headers).toMatchObject({
			"content-type": "image/png",
			"content-disposition": "inline",
			"content-length": "12",
			"x-content-type-options": "nosniff",
		});
		expect(headers?.["content-security-policy"]).toStartWith("sandbox;");
		expect(headers?.["content-security-policy"]).toContain("default-src 'none'");
		expect(inlineDownloadHeaders("a.svg", 1)?.["content-type"]).toBe("image/svg+xml");
	});

	test("an HTML page is served inline in an opaque origin that can reach nothing", () => {
		const csp = inlineDownloadHeaders("/tmp/report.html", 5)?.["content-security-policy"] ?? "";
		expect(csp).toStartWith("sandbox allow-scripts;");
		expect(csp).not.toContain("allow-same-origin");
		for (const directive of [
			"default-src 'none'",
			"connect-src 'none'",
			"form-action 'none'",
			"frame-src 'none'",
		]) {
			expect(csp).toContain(directive);
		}
		expect(inlineDownloadHeaders("a.htm", 5)?.["content-type"]).toBe("text/html; charset=utf-8");
	});

	test("every other type is refused, whatever it contains", () => {
		for (const path of [
			"notes.txt",
			"a.js",
			"data.json",
			"noext",
			"dir.png/file",
			".png",
			"a.png.exe",
			"a.xhtml",
			"a.pdf",
		]) {
			expect(inlineDownloadHeaders(path, 1)).toBeNull();
		}
	});
});
