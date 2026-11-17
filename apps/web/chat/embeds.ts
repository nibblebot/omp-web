import { state } from "../state";
import { parseEmbedSize, type EmbedTag } from "../text/embeds";

/**
 * Turns the placeholders `text/embeds.ts` leaves in sanitized markdown into the real embed.
 * Model text decides every input here, so each placeholder is judged again from its data
 * attributes, whoever wrote it:
 *
 * - `<img>`: an http(s) URL or a `data:image/…` URI loads as it is; any other value that is
 *   not a URL (a path relative to the session's working directory, or absolute) loads through
 *   the session's realpath-jailed download route, which serves only an image or HTML file
 *   inline and sandboxes what it serves. Any other scheme (`javascript:`, `file:`, `blob:`)
 *   draws no embed.
 * - `<iframe>`: an http(s) URL or a local HTML file (the same route). The frame is sandboxed
 *   without `allow-same-origin`, so its page gets an opaque origin: no cookies, storage or
 *   access to the app, and no top navigation.
 *
 * Every embed keeps a visible link that opens in a new tab, and an image that fails to load
 * falls back to that link and its alt text.
 */

export interface EmbedRequest {
	tag: EmbedTag;
	src: string;
	label: string;
	width?: string;
	height?: string;
}

/** What to draw: the element's URL, the link, or only the text when nothing may be loaded. */
export interface EmbedPlan {
	tag: EmbedTag;
	/** URL the `<img>`/`<iframe>` loads; absent when the source is refused or cannot be reached. */
	src?: string;
	/** Link that opens the same content in a new tab; absent with `src`. */
	href?: string;
	/** Text of the link and the fallback (alt, title, or the source itself). */
	text: string;
	width?: string;
	height?: string;
}

const IMAGE_DATA_URI = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|svg\+xml)[;,]/i;
const HTTP_URL = /^https?:\/\/[^\s/]/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Route that serves one file of a session inline, inside the session's download jail. */
export function sessionFileUrl(workspaceId: string, path: string): string {
	return `/ctl/sessions/${encodeURIComponent(workspaceId)}/download?path=${encodeURIComponent(path)}&inline=1`;
}

/** Judges one embed: where it loads from, or that it may not load at all. */
export function planEmbed(request: EmbedRequest, workspaceId: string | undefined): EmbedPlan {
	const { tag, src } = request;
	const plan: EmbedPlan = { tag, text: request.label === "" ? src : request.label };
	const width = parseEmbedSize(request.width);
	const height = parseEmbedSize(request.height);
	if (width !== undefined) plan.width = width;
	if (height !== undefined) plan.height = height;
	if (HTTP_URL.test(src)) {
		plan.src = src;
		plan.href = src;
	} else if (tag === "img" && IMAGE_DATA_URI.test(src)) {
		// Too large and opaque to be a useful link: the image alone, with its alt text as the fallback.
		plan.src = src;
	} else if (!SCHEME.test(src) && !src.startsWith("//") && workspaceId !== undefined) {
		const url = sessionFileUrl(workspaceId, src);
		plan.src = url;
		plan.href = url;
	}
	return plan;
}

const IFRAME_SANDBOX = "allow-scripts";

function linkOf(plan: EmbedPlan): HTMLElement {
	if (plan.href === undefined) {
		const text = document.createElement("span");
		text.className = "md-embed-label";
		text.textContent = plan.text;
		return text;
	}
	const link = document.createElement("a");
	link.className = "md-embed-link";
	link.href = plan.href;
	link.target = "_blank";
	link.rel = "noopener noreferrer";
	link.textContent = plan.text;
	return link;
}

function sizeOf(el: HTMLElement, plan: EmbedPlan): void {
	if (plan.width !== undefined) el.style.setProperty("--embed-w", plan.width);
	if (plan.height !== undefined) el.style.setProperty("--embed-h", plan.height);
	el.dataset.sized =
		plan.width !== undefined
			? plan.height !== undefined
				? "both"
				: "w"
			: plan.height !== undefined
				? "h"
				: "none";
}

function build(host: HTMLElement, plan: EmbedPlan): void {
	host.replaceChildren();
	host.dataset.embedReady = "";
	if (plan.src === undefined) {
		host.classList.add("md-embed-failed");
		host.append(linkOf(plan));
		return;
	}
	if (plan.tag === "img") {
		const img = document.createElement("img");
		img.alt = plan.text;
		img.loading = "lazy";
		img.decoding = "async";
		img.referrerPolicy = "no-referrer";
		img.addEventListener(
			"error",
			() => {
				// A 404, a blocked host or a file that is no image: the link and the alt text stay, in place of the picture.
				img.remove();
				host.classList.add("md-embed-failed");
			},
			{ once: true },
		);
		sizeOf(img, plan);
		img.src = plan.src;
		host.append(img);
	} else {
		const frame = document.createElement("iframe");
		frame.title = plan.text;
		frame.loading = "lazy";
		frame.referrerPolicy = "no-referrer";
		frame.setAttribute("sandbox", IFRAME_SANDBOX);
		sizeOf(frame, plan);
		frame.src = plan.src;
		host.append(frame);
	}
	host.append(linkOf(plan));
}

/** Draws every embed placeholder under `root` that has not been drawn yet. */
export function decorateEmbeds(root: HTMLElement): void {
	const workspaceId = state.currentWorkspaceId ?? undefined;
	for (const host of root.querySelectorAll<HTMLElement>(".md-embed[data-embed]")) {
		if (host.dataset.embedReady !== undefined) continue;
		const tag =
			host.dataset.embed === "iframe" ? "iframe" : host.dataset.embed === "img" ? "img" : null;
		const src = host.dataset.src?.trim();
		if (tag === null || src === undefined || src === "") continue;
		build(
			host,
			planEmbed(
				{
					tag,
					src,
					label: host.dataset.label?.trim() ?? "",
					width: host.dataset.width,
					height: host.dataset.height,
				},
				workspaceId,
			),
		);
	}
}
