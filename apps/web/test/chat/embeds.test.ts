import { describe, expect, test } from "bun:test";
import { planEmbed, sessionFileUrl } from "../../chat/embeds";

const ws = "ws-1";

describe("planEmbed", () => {
	test("an http(s) image or page loads from its address and links to it", () => {
		expect(planEmbed({ tag: "img", src: "https://example.com/a.png", label: "a" }, ws)).toEqual({
			tag: "img",
			src: "https://example.com/a.png",
			href: "https://example.com/a.png",
			text: "a",
		});
		expect(
			planEmbed({ tag: "iframe", src: "http://localhost:3000/", label: "" }, undefined),
		).toEqual({
			tag: "iframe",
			src: "http://localhost:3000/",
			href: "http://localhost:3000/",
			text: "http://localhost:3000/",
		});
	});

	test("a data: image loads as it is with no link; a data: page is refused", () => {
		const data = "data:image/png;base64,iVBORw0KGgo=";
		expect(planEmbed({ tag: "img", src: data, label: "dot" }, ws)).toEqual({
			tag: "img",
			src: data,
			text: "dot",
		});
		expect(
			planEmbed({ tag: "img", src: "data:text/html,<script>1</script>", label: "x" }, ws).src,
		).toBeUndefined();
		expect(
			planEmbed({ tag: "iframe", src: "data:image/png;base64,AAAA", label: "x" }, ws).src,
		).toBeUndefined();
		expect(
			planEmbed({ tag: "iframe", src: "data:text/html,<b>x</b>", label: "x" }, ws).src,
		).toBeUndefined();
	});

	test("a relative or absolute path loads through the session's jailed file route", () => {
		const plan = planEmbed({ tag: "img", src: "out/shot one.png", label: "shot" }, ws);
		expect(plan.src).toBe("/ctl/sessions/ws-1/download?path=out%2Fshot%20one.png&inline=1");
		expect(plan.href).toBe(plan.src);
		expect(planEmbed({ tag: "iframe", src: "/tmp/report.html", label: "r" }, ws).src).toBe(
			sessionFileUrl(ws, "/tmp/report.html"),
		);
		// `..` is the jail's to refuse: the path is sent as written, never normalized into the cwd here.
		expect(planEmbed({ tag: "img", src: "../x.png", label: "" }, ws).src).toContain(
			"path=..%2Fx.png",
		);
	});

	test("a path with no attached session cannot load and keeps its text", () => {
		expect(planEmbed({ tag: "img", src: "a.png", label: "a" }, undefined)).toEqual({
			tag: "img",
			text: "a",
		});
	});

	test("other schemes and protocol-relative sources are refused", () => {
		for (const src of [
			"javascript:alert(1)",
			"JaVaScRiPt:alert(1)",
			"file:///etc/passwd",
			"blob:https://x/1",
			"ftp://x/a.png",
			"//evil.example/a.png",
			"vbscript:x",
		]) {
			const plan = planEmbed({ tag: "img", src, label: "l" }, ws);
			expect(plan.src).toBeUndefined();
			expect(plan.href).toBeUndefined();
			expect(plan.text).toBe("l");
		}
	});

	test("sizes are re-checked, so a forged placeholder cannot inject a style", () => {
		const plan = planEmbed(
			{
				tag: "img",
				src: "https://x/a.png",
				label: "",
				width: "50%;background:url(x)",
				height: "20vh",
			},
			ws,
		);
		expect(plan.width).toBeUndefined();
		expect(plan.height).toBe("20vh");
	});
});
