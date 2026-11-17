/**
 * Inline serving for the session-file download route (`?inline=1`): what lets a reply's
 * embedded image or local HTML page load from the app origin. Only the types an embed can
 * show are served inline, chosen by the requested file name (never sniffed), and every
 * inline answer carries a Content-Security-Policy `sandbox`, so the file gets an opaque
 * origin even when opened on its own in a tab: no cookies, no storage, no access to the app.
 * Everything else keeps the attachment answer.
 */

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

/** Headers for an inline answer of `bytes` bytes, or null when the file's type may not be served inline. */
export function inlineDownloadHeaders(path: string, bytes: number): Record<string, string> | null {
	const ext = extensionOf(path);
	const image = IMAGE_TYPES[ext];
	const page = HTML_TYPES[ext];
	const type = image ?? page;
	if (type === undefined) return null;
	return {
		"content-type": type,
		"content-disposition": "inline",
		"content-length": String(bytes),
		"content-security-policy": image !== undefined ? IMAGE_CSP : PAGE_CSP,
		"x-content-type-options": "nosniff",
		"cross-origin-resource-policy": "same-origin",
		"referrer-policy": "no-referrer",
		"cache-control": "private, no-cache",
	};
}
