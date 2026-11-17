import { describe, expect, test } from "bun:test";
import { elementSpec, planEmbed, sessionFileUrl } from "../../chat/embeds";

const ws = "ws-1";

describe("planEmbed", () => {
	test("an http(s) image or page loads from its address and links to it", () => {
		expect(planEmbed({ tag: "img", src: "https://example.com/a.png", label: "a" }, ws)).toEqual({
			tag: "img",
			src: "https://example.com/a.png",
			href: "https://example.com/a.png",
			text: "a",
			remote: true,
		});
		const page = planEmbed({ tag: "iframe", src: "http://localhost:3000/", label: "" }, undefined);
		expect(page).toMatchObject({
			src: "http://localhost:3000/",
			remote: true,
			text: "http://localhost:3000/",
		});
	});

	test("a data: image loads as it is with no link; a data: page is refused", () => {
		const data = "data:image/png;base64,iVBORw0KGgo=";
		expect(planEmbed({ tag: "img", src: data, label: "dot" }, ws)).toEqual({
			tag: "img",
			src: data,
			text: "dot",
			remote: false,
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

	test("a path loads through the session's jailed file route; its link is the attachment, never the inline answer", () => {
		const image = planEmbed({ tag: "img", src: "out/shot one.png", label: "shot" }, ws);
		expect(image.src).toBe("/ctl/sessions/ws-1/download?path=out%2Fshot%20one.png&inline=1");
		expect(image.href).toBe("/ctl/sessions/ws-1/download?path=out%2Fshot%20one.png");
		expect(image.remote).toBe(false);
		const page = planEmbed({ tag: "iframe", src: "/tmp/report.html", label: "r" }, ws);
		expect(page.src).toBe(sessionFileUrl(ws, "/tmp/report.html", true));
		expect(page.href).toBe("/ctl/sessions/ws-1/download?path=%2Ftmp%2Freport.html");
		expect(page.href).not.toContain("inline");
		// `..` is the jail's to refuse: the path is sent as written, never normalized into the cwd here.
		expect(planEmbed({ tag: "img", src: "../x.png", label: "" }, ws).src).toContain(
			"path=..%2Fx.png",
		);
	});

	test("a path with no attached session cannot load and keeps its text", () => {
		expect(planEmbed({ tag: "img", src: "a.png", label: "a" }, undefined)).toEqual({
			tag: "img",
			text: "a",
			remote: false,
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

describe("elementSpec", () => {
	const plan = (tag: "img" | "iframe", extra = {}) =>
		({ tag, src: "https://example.com/x", text: "t", remote: true, ...extra }) as never;

	test("a page is sandboxed without allow-same-origin, sends no referrer, loads lazily, and never carries srcdoc", () => {
		const spec = elementSpec(plan("iframe"));
		expect(spec.attrs.sandbox).toBe("allow-scripts");
		expect(spec.attrs.sandbox).not.toContain("same-origin");
		expect(spec.attrs.sandbox).not.toContain("top-navigation");
		expect(spec.attrs.referrerpolicy).toBe("no-referrer");
		expect(spec.attrs.loading).toBe("lazy");
		expect(Object.keys(spec.attrs).sort()).toEqual([
			"loading",
			"referrerpolicy",
			"sandbox",
			"src",
			"title",
		]);
	});

	test("an image sends no referrer, loads lazily, and carries only inert attributes", () => {
		const spec = elementSpec(plan("img"));
		expect(spec.attrs.referrerpolicy).toBe("no-referrer");
		expect(Object.keys(spec.attrs).sort()).toEqual([
			"alt",
			"decoding",
			"loading",
			"referrerpolicy",
			"src",
		]);
		expect(spec.attrs).not.toHaveProperty("srcdoc");
	});

	test("both size variables are always set, so none is inherited from markup around the embed", () => {
		expect(elementSpec(plan("img")).vars).toEqual({
			"--embed-w": "initial",
			"--embed-h": "initial",
		});
		const sized = elementSpec(plan("img", { width: "50%" }));
		expect(sized.vars).toEqual({ "--embed-w": "50%", "--embed-h": "initial" });
		expect(sized.sized).toBe("w");
	});
});
