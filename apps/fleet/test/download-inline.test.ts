import { describe, expect, test } from "bun:test";
import { callbackError } from "#lib/wire/callback-protocol";
import {
	etagMatches,
	inlineDownloadHeaders,
	inlineEtag,
	InlineBusyError,
	inlineRefusal,
	InlineSlots,
	openCapture,
} from "../download-inline";

const FRAME = new Headers({ "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin" });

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

	test("the validator rides along when one is given", () => {
		expect(inlineDownloadHeaders("a.png", 1, 'W/"1-ab"')?.etag).toBe('W/"1-ab"');
	});
});

describe("inlineRefusal", () => {
	test("an image loads for any requester; another type is a 415", () => {
		expect(inlineRefusal("a.png", new Headers())).toBeNull();
		expect(inlineRefusal("a.png", new Headers({ "sec-fetch-dest": "image" }))).toBeNull();
		expect(inlineRefusal("a.txt", FRAME)?.status).toBe(415);
	});

	test("a page loads only in the app's own frame", () => {
		expect(inlineRefusal("p.html", FRAME)).toBeNull();
		for (const headers of [
			new Headers(),
			new Headers({ "sec-fetch-dest": "document", "sec-fetch-site": "same-origin" }),
			new Headers({ "sec-fetch-dest": "iframe", "sec-fetch-site": "cross-site" }),
			new Headers({ "sec-fetch-dest": "iframe" }),
			new Headers({ "sec-fetch-site": "same-origin" }),
		]) {
			expect(inlineRefusal("p.html", headers)?.status).toBe(403);
		}
	});
});

describe("validators", () => {
	test("the tag follows the bytes and answers If-None-Match, weak comparison, lists and *", () => {
		const bytes = new TextEncoder().encode("hello");
		const tag = inlineEtag([bytes], 5);
		expect(inlineEtag([bytes.subarray(0, 2), bytes.subarray(2)], 5)).toBe(tag);
		expect(inlineEtag([new TextEncoder().encode("hellp")], 5)).not.toBe(tag);
		expect(etagMatches(tag, tag)).toBe(true);
		expect(etagMatches(`"other", ${tag}`, tag)).toBe(true);
		expect(etagMatches(tag.replace("W/", ""), tag)).toBe(true);
		expect(etagMatches("*", tag)).toBe(true);
		expect(etagMatches('W/"1-x"', tag)).toBe(false);
		expect(etagMatches(null, tag)).toBe(false);
	});
});

describe("InlineSlots", () => {
	test("one runs at a time, the rest take turns in order", async () => {
		const slots = new InlineSlots(1, 8, 1000);
		const signal = new AbortController().signal;
		const order: number[] = [];
		const run = async (id: number): Promise<void> => {
			const release = await slots.acquire(signal);
			order.push(id);
			await Bun.sleep(5);
			release();
		};
		await Promise.all([run(1), run(2), run(3), run(4)]);
		expect(order).toEqual([1, 2, 3, 4]);
	});

	test("a waiter that aborts, or waits too long, leaves the queue; a full queue is refused", async () => {
		const slots = new InlineSlots(1, 1, 30);
		const held = await slots.acquire(new AbortController().signal);
		const abort = new AbortController();
		const aborted = slots.acquire(abort.signal);
		await expect(slots.acquire(new AbortController().signal)).rejects.toBeInstanceOf(
			InlineBusyError,
		);
		abort.abort();
		await expect(aborted).rejects.toBeInstanceOf(InlineBusyError);
		await expect(slots.acquire(new AbortController().signal)).rejects.toThrow("timed out");
		held();
		(await slots.acquire(new AbortController().signal))();
	});
});

describe("openCapture", () => {
	test("retries while the transport is full, then opens", async () => {
		let tries = 0;
		const value = await openCapture(
			() => {
				tries += 1;
				if (tries < 4) throw callbackError("retryable", "too many concurrent downloads (limit 2)");
				return "slot";
			},
			new AbortController().signal,
			1000,
			1,
		);
		expect(value).toBe("slot");
		expect(tries).toBe(4);
	});

	test("any other failure, an abort and the deadline end it", async () => {
		const signal = new AbortController().signal;
		await expect(
			openCapture(() => {
				throw callbackError("unavailable", "no pair");
			}, signal),
		).rejects.toThrow("no pair");
		const abort = new AbortController();
		abort.abort();
		const busy = (): never => {
			throw callbackError("retryable", "busy");
		};
		await expect(openCapture(busy, abort.signal, 1000, 1)).rejects.toBeInstanceOf(InlineBusyError);
		await expect(openCapture(busy, signal, 20, 1)).rejects.toThrow("timed out");
	});
});
