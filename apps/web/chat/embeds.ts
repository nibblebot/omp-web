import { EMBED_KEY, parseEmbedSize, type EmbedTag } from "../text/embeds";
import type { EmbedContext } from "./embed-hosts";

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
 *   access to the app, and no top navigation. A remote page loads only on a click (Load), and
 *   so does a local one past {@link MAX_LIVE_FRAMES} in a reply; a reply still streaming draws
 *   no frame at all (`ctx.live`), so a frame is never mounted twice as the reply settles.
 *
 * Every embed keeps a visible link that opens in a new tab (a local file's link is the
 * attachment URL, never the inline one), and an image that fails to load falls back to that
 * link and its alt text.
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
	/** Link that opens the content in a new tab (a local file's is its attachment URL); absent for a `data:` image and a refused source. */
	href?: string;
	/** Text of the link and the fallback (alt, title, or the source itself). */
	text: string;
	/** The page or picture lives on another site (an http(s) address). */
	remote: boolean;
	width?: string;
	height?: string;
}

const IMAGE_DATA_URI = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|svg\+xml)[;,]/i;
const HTTP_URL = /^https?:\/\/[^\s/]/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Wait before a picture that failed to load is tried once more. */
const IMAGE_RETRY_MS = 1500;

/** Local pages that mount without a click, per reply. */
export const MAX_LIVE_FRAMES = 3;

/** Route that serves one file of a session: inline for an embed's own element, as an attachment for a link. */
export function sessionFileUrl(workspaceId: string, path: string, inline: boolean): string {
	return `/ctl/sessions/${encodeURIComponent(workspaceId)}/download?path=${encodeURIComponent(path)}${inline ? "&inline=1" : ""}`;
}

/** Judges one embed: where it loads from, or that it may not load at all. */
export function planEmbed(request: EmbedRequest, workspaceId: string | undefined): EmbedPlan {
	const { tag, src } = request;
	const plan: EmbedPlan = {
		tag,
		text: request.label === "" ? src : request.label,
		remote: false,
	};
	const width = parseEmbedSize(request.width);
	const height = parseEmbedSize(request.height);
	if (width !== undefined) plan.width = width;
	if (height !== undefined) plan.height = height;
	if (HTTP_URL.test(src)) {
		plan.src = src;
		plan.href = src;
		plan.remote = true;
	} else if (tag === "img" && IMAGE_DATA_URI.test(src)) {
		// Too large and opaque to be a useful link: the image alone, with its alt text as the fallback.
		plan.src = src;
	} else if (!SCHEME.test(src) && !src.startsWith("//") && workspaceId !== undefined) {
		plan.src = sessionFileUrl(workspaceId, src, true);
		// A page's link is a download of the file, never the inline answer: the server shows a page only inside the app's frame.
		plan.href = sessionFileUrl(workspaceId, src, false);
	}
	return plan;
}

const IFRAME_SANDBOX = "allow-scripts";

/** What {@link elementSpec} says to build: a tag, its attributes, and the size custom properties. */
export interface ElementSpec {
	tag: EmbedTag;
	attrs: Record<string, string>;
	/** `--embed-w`/`--embed-h`: always both, `initial` when the model gave no size, so nothing is inherited from markup around the embed. */
	vars: Record<"--embed-w" | "--embed-h", string>;
	/** Which sides the model sized, for the stylesheet's aspect-ratio rules. */
	sized: "none" | "w" | "h" | "both";
}

/** The element an embed becomes: every attribute it carries, in one place (never `srcdoc`, never `allow-same-origin`). */
export function elementSpec(plan: EmbedPlan & { src: string }): ElementSpec {
	const vars = { "--embed-w": plan.width ?? "initial", "--embed-h": plan.height ?? "initial" };
	const sized =
		plan.width !== undefined
			? plan.height !== undefined
				? "both"
				: "w"
			: plan.height !== undefined
				? "h"
				: "none";
	if (plan.tag === "img") {
		return {
			tag: "img",
			attrs: {
				alt: plan.text,
				loading: "lazy",
				decoding: "async",
				referrerpolicy: "no-referrer",
				src: plan.src,
			},
			vars,
			sized,
		};
	}
	return {
		tag: "iframe",
		attrs: {
			title: plan.text,
			loading: "lazy",
			referrerpolicy: "no-referrer",
			sandbox: IFRAME_SANDBOX,
			src: plan.src,
		},
		vars,
		sized,
	};
}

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

function mount(spec: ElementSpec): HTMLElement {
	const el = document.createElement(spec.tag);
	for (const [name, value] of Object.entries(spec.attrs)) el.setAttribute(name, value);
	for (const [name, value] of Object.entries(spec.vars)) el.style.setProperty(name, value);
	el.dataset.sized = spec.sized;
	return el;
}

function hostOf(src: string): string {
	try {
		return new URL(src).host;
	} catch {
		return src;
	}
}

/** A page that has not loaded: its title and address, a Load button when the viewer may start it, and the link. */
function gateOf(host: HTMLElement, plan: EmbedPlan & { src: string }, canLoad: boolean): void {
	const gate = document.createElement("div");
	gate.className = "md-embed-gate";
	const title = document.createElement("span");
	title.className = "md-embed-gate-title";
	title.textContent = plan.text;
	gate.append(title);
	if (plan.remote) {
		const origin = document.createElement("span");
		origin.className = "md-embed-gate-host";
		origin.textContent = hostOf(plan.src);
		gate.append(origin);
	}
	if (canLoad) {
		const load = document.createElement("button");
		load.type = "button";
		load.className = "md-embed-load";
		load.textContent = "Load page";
		load.addEventListener(
			"click",
			() => {
				gate.replaceWith(mount(elementSpec(plan)));
				host.dataset.embedState = "live";
			},
			{ once: true },
		);
		gate.append(load);
	}
	host.dataset.embedState = "gated";
	host.append(gate);
}

function liveFrames(host: HTMLElement): number {
	return (host.closest(".msg-assistant") ?? host).querySelectorAll("iframe").length;
}

function build(host: HTMLElement, plan: EmbedPlan, ctx: EmbedContext): void {
	host.replaceChildren();
	// Exactly the app's own class: nothing the markup around it carried survives.
	host.className = "md-embed";
	if (plan.src === undefined) {
		host.dataset.embedState = "failed";
		host.classList.add("md-embed-failed");
		host.append(linkOf(plan));
		return;
	}
	const ready = plan as EmbedPlan & { src: string };
	if (plan.tag === "img") {
		const img = mount(elementSpec(ready)) as HTMLImageElement;
		let retried = false;
		img.addEventListener("error", () => {
			// One retry: a busy server answers 503 while a reply's pictures queue for their turn.
			if (!retried && img.isConnected) {
				retried = true;
				setTimeout(() => {
					if (img.isConnected) img.src = ready.src;
				}, IMAGE_RETRY_MS);
				return;
			}
			// A 404, a blocked host or a file that is no image: the link and the alt text stay, in place of the picture.
			img.remove();
			host.dataset.embedState = "failed";
			host.classList.add("md-embed-failed");
		});
		host.dataset.embedState = "live";
		host.append(img);
	} else if (!plan.remote && ctx.live && liveFrames(host) < MAX_LIVE_FRAMES) {
		host.dataset.embedState = "live";
		host.append(mount(elementSpec(ready)));
	} else {
		// A remote page, a local page past the cap, and any page while the reply streams wait; only a settled card offers Load.
		gateOf(host, ready, ctx.live);
	}
	host.append(linkOf(plan));
}

/** Draws every embed placeholder under `root` that has not been drawn yet. */
export function decorateEmbeds(root: HTMLElement, ctx: EmbedContext): void {
	for (const host of root.querySelectorAll<HTMLElement>(".md-embed[data-embed]")) {
		if (host.dataset.embedKey !== EMBED_KEY || host.dataset.embedState !== undefined) continue;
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
				ctx.workspaceId,
			),
			ctx,
		);
	}
}
