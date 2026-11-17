/**
 * Inline serving for the session-file download route (`?inline=1`): what lets a reply's
 * embedded image or local HTML page load from the app origin. Only the types an embed can
 * show are served inline, chosen by the requested file name (never sniffed), and every
 * inline answer carries a Content-Security-Policy `sandbox`, so the file gets an opaque
 * origin even when opened on its own in a tab: no cookies, no storage, no access to the app.
 * An HTML page is served inline only to a frame the app itself embeds (`Sec-Fetch-Dest:
 * iframe` from the same origin); a page link opened as a document or from another site gets
 * the attachment answer or a refusal, never a page that runs. Everything else keeps the
 * attachment answer.
 *
 * Inline loads are small and come in bursts (a reply with several pictures), while the
 * transport holds only a couple of capture slots fleet-wide: {@link InlineSlots} lets one
 * inline transfer at a time run and queues the rest, and {@link openCapture} waits for a
 * free capture slot instead of failing the load.
 */
import { isCallbackError } from "#lib/wire/callback-protocol";

const IMAGE_TYPES: Readonly<Record<string, string>> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	avif: "image/avif",
	bmp: "image/bmp",
	ico: "image/x-icon",
	svg: "image/svg+xml",
};
const HTML_TYPES: Readonly<Record<string, string>> = {
	html: "text/html; charset=utf-8",
	htm: "text/html; charset=utf-8",
};

/** An image file is inert: no script, no network, and styles only for an SVG. */
const IMAGE_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
/** A page may run its own inline script and style, and nothing may leave it or come in. */
const PAGE_CSP =
	"sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; frame-ancestors 'self'";

function extensionOf(path: string): string {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const dot = name.lastIndexOf(".");
	return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** What an inline request for `path` would serve: an image, an HTML page, or nothing. */
export function inlineKind(path: string): "image" | "page" | null {
	const ext = extensionOf(path);
	if (IMAGE_TYPES[ext] !== undefined) return "image";
	return HTML_TYPES[ext] !== undefined ? "page" : null;
}

/**
 * The refusal for an inline request, before any transfer starts: 415 for a file that is no image
 * or page, 403 for a page not requested by a frame of the app itself (`Sec-Fetch-Dest: iframe`,
 * `Sec-Fetch-Site: same-origin`; a browser sets both and a page cannot forge them).
 */
export function inlineRefusal(
	path: string,
	headers: Headers,
): { status: 403 | 415; error: string } | null {
	const kind = inlineKind(path);
	if (kind === null) {
		return { status: 415, error: "inline download supports image and HTML files only" };
	}
	if (
		kind === "page" &&
		(headers.get("sec-fetch-dest") !== "iframe" || headers.get("sec-fetch-site") !== "same-origin")
	) {
		return { status: 403, error: "inline pages load only inside the app's own frame" };
	}
	return null;
}

/**
 * An image requested as a document (its link opened in a tab) is answered as an attachment, never
 * inline: the inline answer is for the app's own `<img>`, and a download keeps the file from rendering
 * under the app's origin.
 */
export function inlineAsAttachment(path: string, headers: Headers): boolean {
	return inlineKind(path) === "image" && headers.get("sec-fetch-dest") === "document";
}

/** A weak validator for transferred content: its size and a digest of the bytes (the fleet has no mtime). */
export function inlineEtag(chunks: readonly Uint8Array[], bytes: number): string {
	const hasher = new Bun.CryptoHasher("sha1");
	for (const chunk of chunks) hasher.update(chunk);
	return `W/"${bytes.toString(16)}-${hasher.digest("hex").slice(0, 16)}"`;
}

/** True when `If-None-Match` names `etag` (weak comparison) or is `*`. */
export function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
	if (ifNoneMatch === null) return false;
	const bare = (tag: string): string => tag.trim().replace(/^W\//, "");
	return ifNoneMatch
		.split(",")
		.some((candidate) => candidate.trim() === "*" || bare(candidate) === bare(etag));
}

/**
 * Headers for an inline answer of `bytes` bytes, or null when the file's type may not be served
 * inline. `etag` adds the validator (a 304 carries the same ones, without a length).
 */
export function inlineDownloadHeaders(
	path: string,
	bytes: number,
	etag?: string,
): Record<string, string> | null {
	const kind = inlineKind(path);
	if (kind === null) return null;
	const ext = extensionOf(path);
	return {
		"content-type": (kind === "image" ? IMAGE_TYPES[ext] : HTML_TYPES[ext]) ?? "",
		"content-disposition": "inline",
		"content-length": String(bytes),
		"content-security-policy": kind === "image" ? IMAGE_CSP : PAGE_CSP,
		"x-content-type-options": "nosniff",
		"cross-origin-resource-policy": "same-origin",
		"referrer-policy": "no-referrer",
		"cache-control": "private, no-cache",
		...(etag === undefined ? {} : { etag }),
	};
}

/** Inline transfers running at once; the transport's second capture slot stays free for an explicit download. */
const INLINE_MAX_ACTIVE = 1;
/** Inline requests waiting for a turn, all sessions together; past it a request is refused so a flood cannot hold sockets. */
const INLINE_MAX_QUEUED = 64;
/** The share of that queue one session may hold, so a single reply's burst cannot crowd out the others. */
const INLINE_MAX_QUEUED_PER_KEY = 32;
/** How long one inline request waits for a turn and a capture slot. */
export const INLINE_WAIT_MS = 30_000;
/** An image or page past this is refused: far below the transfer limit, because inline loads share one slot fleet-wide. */
export const INLINE_MAX_BYTES = 16 * 1024 * 1024;
/** Total time one inline transfer may hold its slot once it has started. */
export const INLINE_TRANSFER_MS = 30_000;

/** Thrown when an inline request cannot be served in time. */
export class InlineBusyError extends Error {}

/**
 * Inline transfers take turns: at most `max` run, the rest wait in per-key queues (one key per
 * session) that are served round-robin, bounded in number and time and cancelled with their
 * request. A finishing transfer hands its slot straight to the next waiter, so a request that
 * arrives meanwhile never jumps the queue.
 */
export class InlineSlots {
	#active = 0;
	#queued = 0;
	/** Waiters by key, in the order the keys take their next turn. */
	readonly #queues = new Map<string, Array<() => void>>();

	constructor(
		private readonly max = INLINE_MAX_ACTIVE,
		private readonly maxQueued = INLINE_MAX_QUEUED,
		private readonly waitMs = INLINE_WAIT_MS,
		private readonly maxQueuedPerKey = INLINE_MAX_QUEUED_PER_KEY,
	) {}

	/** Resolves with a release function once a turn is free. */
	async acquire(signal: AbortSignal, key = ""): Promise<() => void> {
		if (signal.aborted) throw new InlineBusyError("request aborted");
		if (this.#active < this.max && this.#queued === 0) {
			this.#active += 1;
			return this.#releaser();
		}
		const queue = this.#queues.get(key) ?? [];
		if (this.#queued >= this.maxQueued || queue.length >= this.maxQueuedPerKey) {
			throw new InlineBusyError("too many inline loads queued");
		}
		const { promise, resolve, reject } = Promise.withResolvers<void>();
		const wake = (): void => {
			cleanup();
			resolve();
		};
		const fail = (reason: string) => (): void => {
			const waiting = this.#queues.get(key);
			const at = waiting?.indexOf(wake) ?? -1;
			if (waiting !== undefined && at >= 0) {
				waiting.splice(at, 1);
				this.#queued -= 1;
				if (waiting.length === 0) this.#queues.delete(key);
			}
			cleanup();
			reject(new InlineBusyError(reason));
		};
		const onAbort = fail("request aborted");
		const timer = setTimeout(fail("timed out waiting for a turn"), this.waitMs);
		const cleanup = (): void => {
			clearTimeout(timer);
			signal.removeEventListener("abort", onAbort);
		};
		queue.push(wake);
		this.#queues.set(key, queue);
		this.#queued += 1;
		signal.addEventListener("abort", onAbort, { once: true });
		// An abort between the check above and the listener would otherwise wait out the timer.
		if (signal.aborted) onAbort();
		await promise;
		// The releaser that woke this waiter handed its slot over: `#active` already counts it.
		return this.#releaser();
	}

	#releaser(): () => void {
		let released = false;
		return () => {
			if (released) return;
			released = true;
			const next = this.#next();
			if (next === undefined) this.#active -= 1;
			else next();
		};
	}

	/** The next waiter: the first key's, and that key goes to the back of the rotation. */
	#next(): (() => void) | undefined {
		for (const [key, queue] of this.#queues) {
			const wake = queue.shift();
			this.#queues.delete(key);
			if (wake === undefined) continue;
			this.#queued -= 1;
			if (queue.length > 0) this.#queues.set(key, queue);
			return wake;
		}
		return undefined;
	}
}

/**
 * Runs `open` until it stops failing `retryable` (the transport's capture slots are all busy),
 * waiting between tries; gives up with {@link InlineBusyError} at the deadline or when `signal` aborts
 * (checked before every try). Any other error goes to the caller at once.
 */
export async function openCapture<T>(
	open: () => T,
	signal: AbortSignal,
	waitMs = INLINE_WAIT_MS,
	pollMs = 20,
): Promise<T> {
	const deadline = Date.now() + waitMs;
	for (;;) {
		if (signal.aborted) throw new InlineBusyError("request aborted");
		try {
			return open();
		} catch (error) {
			if (!isCallbackError(error) || error.code !== "retryable") throw error;
			if (Date.now() >= deadline)
				throw new InlineBusyError("timed out waiting for a download slot");
			await Bun.sleep(pollMs);
		}
	}
}
