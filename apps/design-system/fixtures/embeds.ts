import type { ChatItem } from "../../web/state";

/** A 96x48 swatch as a data: URI, so the story needs no network and no file. */
const SWATCH_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 48"><rect width="96" height="48" rx="6" fill="#89b4fa"/><circle cx="24" cy="24" r="12" fill="#1e1e2e"/><rect x="44" y="14" width="40" height="8" rx="3" fill="#1e1e2e"/><rect x="44" y="28" width="28" height="8" rx="3" fill="#1e1e2e"/></svg>';
export const swatchDataUri = `data:image/svg+xml;base64,${btoa(SWATCH_SVG)}`;

/** The setting row that turns embeds on, as the app's boot read answers it. */
export const embedSettings = { "tui.renderEmbeds": true };

/** Files the design server serves through the session download route (`server.ts`, `?inline=1`). */
export const EMBED_FIXTURE_PAGE = "fixtures/embeds/dashboard.html";
export const EMBED_FIXTURE_IMAGE = "fixtures/embeds/coverage.svg";

/** A turn whose replies carry embeds: a data: image, a session file image, a local page, sized images. */
export const embedItems: ChatItem[] = [
	{ kind: "user", id: 1, text: "Show me the coverage picture and the build dashboard." },
	{
		kind: "assistant",
		id: 2,
		blocks: [
			{
				kind: "text",
				text: [
					"Coverage by package, from the report in the working directory:",
					"",
					`<img src="${EMBED_FIXTURE_IMAGE}" alt="Coverage by package">`,
					"",
					"The same swatch inline as a `data:` image, at half the width:",
					"",
					`<img src="${swatchDataUri}" alt="Swatch" width="50%">`,
					"",
					"And the build dashboard, a local page that runs in a sandbox:",
					"",
					`<iframe src="${EMBED_FIXTURE_PAGE}" title="Build dashboard"></iframe>`,
					"",
					"A page on another site never loads until the reader asks:",
					"",
					'<iframe src="https://docs.example.org/guide" title="Provider guide"></iframe>',
					"",
					'Everything else in this reply is ordinary markdown, and a tag inside a sentence like <img src="x"> stays plain.',
				].join("\n"),
			},
		],
	},
];

/** Embeds that cannot load: a missing file, a refused scheme, a page with a remote address that never answers. */
export const embedFailureItems: ChatItem[] = [
	{ kind: "user", id: 1, text: "Show the screenshots." },
	{
		kind: "assistant",
		id: 2,
		blocks: [
			{
				kind: "text",
				text: [
					'<img src="fixtures/embeds/missing.png" alt="A screenshot that is not there">',
					"",
					'<img src="javascript:alert(1)" alt="A refused source">',
					"",
					'<iframe src="file:///etc/passwd" title="A local file address"></iframe>',
					"",
					"Failed embeds keep their link or alt text and never break the layout.",
				].join("\n"),
			},
		],
	},
];

/** The same reply as it streams: an embed line is held back until the next block starts, then drawn once. */
export const embedStreamingBlocks = [
	{
		kind: "text" as const,
		text: [
			"Here is the coverage picture:",
			"",
			`<img src="${EMBED_FIXTURE_IMAGE}" alt="Coverage by package">`,
			"",
			"Streaming goes on after it while the picture stays put, and a tag still being typed shows nothing:",
			"",
			'<iframe src="fixtures/embeds/da',
		].join("\n"),
	},
];
