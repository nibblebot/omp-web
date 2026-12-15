import { createSignal, Show } from "solid-js";
import { Markdown } from "../../../web/components/ui/Markdown";
import { chatCitationRefs } from "../../fixtures/chat";
import {
	markdownAnswer,
	markdownCodeFences,
	markdownDiffFences,
	markdownLong,
	markdownRichCallouts,
	markdownRichInline,
	markdownRichLayout,
	markdownRichLists,
	markdownRichUnclosed,
	markdownTableAnswer,
	markdownUntrusted,
} from "../../fixtures/shared";
import { defineStory } from "../../registry";

/** Chips that hand their path to the host, which shows what it was asked to open. */
function FileChips() {
	const [asked, setAsked] = createSignal<string>();
	return (
		<>
			<Markdown src={markdownRichInline} onFileChip={setAsked} />
			<Show when={asked()}>{(path) => <p>The host was asked to download {path()}.</p>}</Show>
		</>
	);
}

export default defineStory({
	id: "ui-markdown",
	title: "Markdown",
	component: { file: "apps/web/components/ui/Markdown.tsx", export: "Markdown" },
	variants: [
		{
			name: "Assistant answer",
			description:
				"Headings, inline code, a fenced block, a list, and a link, as in a typical agent reply.",
			render: () => <Markdown src={markdownAnswer} />,
		},
		{
			name: "Answer with a table",
			description:
				"A heading, a table with centered and left aligned columns, inline code and a fenced block.",
			render: () => <Markdown src={markdownTableAnswer} />,
		},
		{
			name: "Code fences",
			description:
				"Closed fences (ts, bash, json) are syntax highlighted and a diff fence classes its lines; unlabelled, unknown-language, and still-streaming fences stay plain.",
			render: () => <Markdown src={markdownCodeFences} />,
		},
		{
			name: "Callouts and alerts",
			description:
				"`:::note`, `:::tip`, `:::important`, `:::warning` (here by its alias `warn`), `:::caution` and `:::insight`, each in its tone with its icon; a title replaces the kind's label. GitHub `> [!KIND]` alerts are the same callouts, and a longer fence nests a shorter one.",
			render: () => <Markdown src={markdownRichCallouts} />,
		},
		{
			name: "Folds, tabs, columns and cards",
			description:
				"`:::details` and an HTML `<details>` fold closed. A settled tab group becomes a tab strip (arrows, Home and End move between tabs); columns and cards sit side by side while they fit and wrap on narrow widths.",
			render: () => <Markdown src={markdownRichLayout} />,
		},
		{
			name: "Steps, stats and trees",
			description:
				"Steps number through the block with ✓, ✗ or ○; stat tiles show `before → after` with the change in percent; a tree draws guide lines and marks directories.",
			render: () => <Markdown src={markdownRichLists} />,
		},
		{
			name: "Inference badge and file chips",
			description:
				"`[INFERENCE]` is a badge. `path:line` references are compact chips with the whole location in their title; with `onFileChip` (the transcript passes the session download) they are buttons. A URL and a link label keep the text as written.",
			render: () => <FileChips />,
		},
		{
			name: "Diff fences",
			description:
				"Added, removed, hunk and header lines each in their color, the file's path from the info string or the `+++` header above each file's section.",
			render: () => <Markdown src={markdownDiffFences} />,
		},
		{
			name: "Unclosed blocks",
			description:
				"A reply that ended before its closers: the tab group and the callout in its last tab run to the end of the text and render whole, never as raw `:::` lines.",
			render: () => <Markdown src={markdownRichUnclosed} />,
		},
		{
			name: "Untrusted HTML",
			description:
				"Raw script, image handler, style block, style attribute, and javascript: link in the source. None of them may execute, restyle the page or render as live markup.",
			render: () => <Markdown src={markdownUntrusted} />,
		},
		{
			name: "Long review",
			description:
				"Several sections, a long fenced block, and a wide table, to check wrapping and scrolling.",
			render: () => <Markdown src={markdownLong} />,
		},
		{
			name: "Attachment citations",
			description:
				"With a session citation table, `$$IMG1$$`, `$$ATT1$$` and `$$MDL1$$` become chips after DOMPurify has sanitized the HTML: hover previews the image, the kept paste, or the model selector. An unresolved `$$IMG9$$` and a token inside a code span stay text.",
			render: () => (
				<Markdown
					src={[
						"The failure in $$IMG1$$ comes from the stack in $$ATT1$$; $$MDL1$$ reads the anchor as possibly undefined.",
						"",
						"An unresolved $$IMG9$$ stays literal, and an inline `$$IMG1$$` code span stays source.",
					].join("\n")}
					refs={chatCitationRefs}
				/>
			),
		},
	],
});
