import type { IntegrationMentionEntry } from "#lib/wire/protocol";
import type { AcItem } from "../../web/components/chat/composer/AutocompletePopup";

/** Slash-command rows as the composer lists them (label, detail, text inserted on apply). */
export const slashCommandItems: AcItem[] = [
	{ label: "/model", detail: "Switch the active model", apply: "/model " },
	{ label: "/thinking", detail: "Set reasoning effort for the next turn", apply: "/thinking " },
	{ label: "/compact", detail: "Summarize the transcript to free context", apply: "/compact " },
	{ label: "/resume", detail: "Pick an earlier session to resume", apply: "/resume " },
	{ label: "/review", detail: "Review the staged changes", apply: "/review " },
];

/** A full command list, long enough to scroll inside the popup. */
export const longSlashCommandItems: AcItem[] = [
	...slashCommandItems,
	{ label: "/new", detail: "Start a new session in this project", apply: "/new " },
	{ label: "/fork", detail: "Branch the conversation from an earlier turn", apply: "/fork " },
	{ label: "/tree", detail: "Browse the session tree", apply: "/tree " },
	{ label: "/settings", detail: "Open the settings panel", apply: "/settings " },
	{ label: "/usage", detail: "Show token usage and cost", apply: "/usage " },
	{ label: "/export", detail: "Export the transcript to HTML", apply: "/export " },
	{ label: "/copy", detail: "Copy the last assistant reply", apply: "/copy " },
	{ label: "/init", detail: "Create an AGENTS.md for this repo", apply: "/init " },
];

/** Repo paths as the @-file completer lists them for this project. */
export const fileMentionItems: AcItem[] = [
	"apps/web/components/chat/composer/PromptComposer.tsx",
	"apps/web/components/chat/composer/AutocompletePopup.tsx",
	"apps/web/components/chat/composer/usePromptAutocomplete.ts",
	"apps/web/state.ts",
	"apps/design-system/fixtures/screen.ts",
].map((path) => ({ label: `@${path}`, apply: `@${path} ` }));

/** The session's `getIntegrationMentions` rows: the two eval preludes, then an MCP resource. */
export const screenIntegrationMentions: IntegrationMentionEntry[] = [
	{
		url: "help://eval/computer",
		label: "Computer use",
		detail: "Screenshots, input and accessibility on this machine",
		icon: "computer",
	},
	{
		url: "help://eval/browser",
		label: "Browser",
		detail: "Scripted browser automation",
		icon: "globe",
	},
	{
		url: "mcp://github://repos/omp-web",
		label: "omp-web",
		detail: "github://repos/omp-web",
		icon: "mcp",
		server: "github",
	},
];

/** The `@` popup's integration rows, as accepting each one inserts its SDK mention URL. */
export const integrationMentionItems: AcItem[] = screenIntegrationMentions.map((entry) => ({
	label: entry.label,
	detail: entry.server ? `${entry.server} · ${entry.detail}` : entry.detail,
	apply: `${entry.url} `,
}));

/** Files of the omp-web checkout as the session's `list_files` lists them (the demo's @-file completer). */
export const repoFiles: string[] = [
	"AGENTS.md",
	"README.md",
	"package.json",
	"apps/web/App.tsx",
	"apps/web/state.ts",
	"apps/web/components/ui/CopyButton.tsx",
	"apps/web/components/ui/Markdown.tsx",
	"apps/web/components/chat/composer/PromptComposer.tsx",
	"apps/web/components/chat/composer/AutocompletePopup.tsx",
	"apps/web/components/chat/composer/usePromptAutocomplete.ts",
	"apps/web/components/chat/transcript/ThinkingBlock.tsx",
	"apps/web/components/chat/tools/ToolCard.tsx",
	"apps/web/components/chat/tools/ToolMarkdown.tsx",
	"apps/web/styles/chat.css",
	"apps/web/styles/tokens.css",
	"apps/web/test/copy-button.test.ts",
	"apps/design-system/fixtures/screen.ts",
	"apps/design-system/stories/ui/CopyButton.tsx",
	"lib/wire/protocol.ts",
	"lib/wire/browser-socket.ts",
];

/** The next-message predictions `predictNextMessage` answers with `composer.predictionAlternatives` on, most likely first. */
export const screenPredictions: string[] = [
	"Run the tests",
	"Run the tests again after the fix",
	"Commit the change",
	"Open a PR",
];
