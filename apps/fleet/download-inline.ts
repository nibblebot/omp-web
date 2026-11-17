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
/** Inline requests waiting for a turn; past it a request is refused so a flood cannot hold sockets. */
const INLINE_MAX_QUEUED = 64;
/** How long one inline request waits for a turn and a capture slot. */
export const INLINE_WAIT_MS = 30_000;

/** Thrown when an inline request cannot be served in time. */
export class InlineBusyError extends Error {}

/** A FIFO of inline transfers: at most `max` run, the rest wait, bounded in number and time and cancelled with their request. */
export class InlineSlots {
	#active = 0;
	readonly #waiters: Array<() => void> = [];

	constructor(
		private readonly max = INLINE_MAX_ACTIVE,
		private readonly maxQueued = INLINE_MAX_QUEUED,
		private readonly waitMs = INLINE_WAIT_MS,
	) {}

	/** Resolves with a release function once a turn is free. */
	async acquire(signal: AbortSignal): Promise<() => void> {
		if (signal.aborted) throw new InlineBusyError("request aborted");
		if (this.#active < this.max) return this.#grant();
		if (this.#waiters.length >= this.maxQueued)
			throw new InlineBusyError("too many inline loads queued");
		const { promise, resolve, reject } = Promise.withResolvers<void>();
		const wake = (): void => {
			cleanup();
			resolve();
		};
		const fail = (reason: string) => (): void => {
			const at = this.#waiters.indexOf(wake);
			if (at >= 0) this.#waiters.splice(at, 1);
			cleanup();
			reject(new InlineBusyError(reason));
		};
		const onAbort = fail("request aborted");
		const timer = setTimeout(fail("timed out waiting for a turn"), this.waitMs);
		const cleanup = (): void => {
			clearTimeout(timer);
			signal.removeEventListener("abort", onAbort);
		};
		signal.addEventListener("abort", onAbort, { once: true });
		this.#waiters.push(wake);
		await promise;
		return this.#grant();
	}

	#grant(): () => void {
		this.#active += 1;
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.#active -= 1;
			this.#waiters.shift()?.();
		};
	}
}

/**
 * Runs `open` until it stops failing `retryable` (the transport's capture slots are all busy),
 * waiting between tries; gives up with {@link InlineBusyError} at the deadline or when `signal` aborts.
 * Any other error goes to the caller at once.
 */
export async function openCapture<T>(
	open: () => T,
	signal: AbortSignal,
	waitMs = INLINE_WAIT_MS,
	pollMs = 20,
): Promise<T> {
	const deadline = Date.now() + waitMs;
	for (;;) {
		try {
			return open();
		} catch (error) {
			if (!isCallbackError(error) || error.code !== "retryable") throw error;
			if (signal.aborted) throw new InlineBusyError("request aborted");
			if (Date.now() >= deadline)
				throw new InlineBusyError("timed out waiting for a download slot");
			await Bun.sleep(pollMs);
		}
	}
}
