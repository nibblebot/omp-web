/**
 * Mermaid diagrams in ask forms: the model's diagram source is drawn by Mermaid and handed
 * back as a `data:` URI for an `<img>`. Two boundaries keep model HTML out of the page: the
 * diagram is rendered with Mermaid's `securityLevel: "strict"` (labels encoded, click
 * handlers off) and the SVG is sanitized with DOMPurify before it becomes an image source.
 * An image document cannot run its scripts or load external resources either, so a diagram
 * that slipped through the sanitizer still cannot touch the app. The Mermaid bundle loads on
 * the first diagram, so it stays out of the entry chunk.
 */
import DOMPurify from "dompurify";
import type mermaid from "mermaid";

type MermaidApi = typeof mermaid;

let loading: Promise<MermaidApi> | undefined;
let counter = 0;

/** Theme variables read from the app's tokens, so diagrams sit in the page's colors. */
function themeVariables(): Record<string, string> {
	const css = getComputedStyle(document.documentElement);
	const token = (name: string, fallback: string): string =>
		css.getPropertyValue(name).trim() || fallback;
	return {
		background: "transparent",
		primaryColor: token("--panel", "#313244"),
		primaryTextColor: token("--text", "#cdd6f4"),
		primaryBorderColor: token("--border", "#585b70"),
		secondaryColor: token("--bg", "#1e1e2e"),
		secondaryTextColor: token("--text", "#cdd6f4"),
		secondaryBorderColor: token("--border", "#585b70"),
		tertiaryColor: token("--panel", "#313244"),
		lineColor: token("--muted-2", "#a6adc8"),
		fontFamily: token("--font-sans", "sans-serif"),
	};
}

function loadMermaid(): Promise<MermaidApi> {
	loading ??= import("mermaid").then((module) => {
		const api = module.default;
		api.initialize({
			startOnLoad: false,
			// Mermaid 13 draws labels as SVG text unless @mermaid-js/plugin-html-labels is
			// registered, which keeps HTML out of the diagram as `htmlLabels: false` did in 12.
			securityLevel: "strict",
			theme: "base",
			themeVariables: themeVariables(),
		});
		return api;
	});
	return loading;
}

/** The drawn diagram as an image source, or undefined when Mermaid cannot draw it. */
export async function renderMermaid(source: string): Promise<string | undefined> {
	if (typeof document === "undefined" || source.trim() === "") return undefined;
	try {
		const api = await loadMermaid();
		const { svg } = await api.render(`ask-mermaid-${++counter}`, source);
		const clean = DOMPurify.sanitize(svg, {
			USE_PROFILES: { svg: true, svgFilters: true },
			FORBID_TAGS: ["script", "foreignObject"],
		});
		return clean.includes("<svg")
			? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean)}`
			: undefined;
	} catch {
		return undefined;
	}
}
