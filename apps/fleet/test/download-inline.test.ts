import { describe, expect, test } from "bun:test";
import { callbackError } from "#lib/wire/callback-protocol";
import {
	etagMatches,
	inlineDownloadHeaders,
	inlineAsAttachment,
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

describe("inlineAsAttachment", () => {
	test("only an image opened as a document is answered as an attachment", () => {
		const doc = new Headers({ "sec-fetch-dest": "document" });
		expect(inlineAsAttachment("a.png", doc)).toBe(true);
		expect(inlineAsAttachment("a.png", new Headers({ "sec-fetch-dest": "image" }))).toBe(false);
		expect(inlineAsAttachment("a.png", new Headers())).toBe(false);
		expect(inlineAsAttachment("p.html", doc)).toBe(false);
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
	const never = new AbortController().signal;

	test("one runs at a time, the rest take turns in order", async () => {
		const slots = new InlineSlots(1, 8, 1000);
		const order: number[] = [];
		const run = async (id: number): Promise<void> => {
			const release = await slots.acquire(never);
			order.push(id);
			await Bun.sleep(5);
			release();
		};
		await Promise.all([run(1), run(2), run(3), run(4)]);
		expect(order).toEqual([1, 2, 3, 4]);
	});

	test("a request arriving as a slot frees never jumps a queued waiter", async () => {
		const slots = new InlineSlots(1, 8, 1000);
		const order: string[] = [];
		const first = await slots.acquire(never);
		const waiter = slots.acquire(never).then((release) => {
			order.push("waiter");
			return release;
		});
		first();
		// The slot went straight to the waiter: a fresh request queues behind it.
		const late = slots.acquire(never).then((release) => {
			order.push("late");
			return release;
		});
		(await waiter)();
		(await late)();
		expect(order).toEqual(["waiter", "late"]);
	});

	test("sessions take turns round-robin, so one session's burst does not starve another", async () => {
		const slots = new InlineSlots(1, 16, 1000, 8);
		const order: string[] = [];
		const held = await slots.acquire(never, "a");
		const take = (key: string, id: string) =>
			slots.acquire(never, key).then(async (release) => {
				order.push(id);
				await Bun.sleep(1);
				release();
			});
		const all = [
			take("a", "a1"),
			take("a", "a2"),
			take("a", "a3"),
			take("b", "b1"),
			take("b", "b2"),
		];
		held();
		await Promise.all(all);
		expect(order).toEqual(["a1", "b1", "a2", "b2", "a3"]);
	});

	test("a waiter that aborts, or waits too long, leaves the queue; a full queue is refused", async () => {
		const slots = new InlineSlots(1, 1, 30);
		const held = await slots.acquire(never);
		const abort = new AbortController();
		const aborted = slots.acquire(abort.signal);
		await expect(slots.acquire(never)).rejects.toBeInstanceOf(InlineBusyError);
		abort.abort();
		await expect(aborted).rejects.toBeInstanceOf(InlineBusyError);
		await expect(slots.acquire(never)).rejects.toThrow("timed out");
		held();
		(await slots.acquire(never))();
	});

	test("one session cannot hold the whole queue, and an already-aborted request never queues", async () => {
		const slots = new InlineSlots(1, 8, 1000, 2);
		const held = await slots.acquire(never, "a");
		const queued = [slots.acquire(never, "a"), slots.acquire(never, "a")];
		await expect(slots.acquire(never, "a")).rejects.toThrow("too many");
		const other = slots.acquire(never, "b");
		const gone = AbortSignal.abort();
		await expect(slots.acquire(gone, "b")).rejects.toThrow("aborted");
		held();
		for (const waiting of [queued[0], other, queued[1]]) (await waiting)();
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
		// An abort stops it before another try, even when open() would have succeeded.
		let opened = 0;
		await expect(openCapture(() => (opened += 1), abort.signal, 1000, 1)).rejects.toBeInstanceOf(
			InlineBusyError,
		);
		expect(opened).toBe(0);
		await expect(openCapture(busy, signal, 20, 1)).rejects.toThrow("timed out");
	});
});
