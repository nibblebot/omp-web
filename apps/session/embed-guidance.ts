import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgTuiRenderEmbeds } from "@oh-my-pi/pi-coding-agent/modes/settings";
import { prompt } from "@oh-my-pi/pi-utils";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * The SDK tells a model it may reply with `<img>` and `<iframe>` lines only when its
 * `renderEmbeds` prompt input is on, and derives that input from `tuiTranscript`, which
 * the web never passes (it also switches on the Mermaid, SVG and graph hints and the TUI's
 * `out://` behavior). The web draws those lines itself, so a session advertises them through
 * the `systemPrompt` callback of `createAgentSession`: the SDK's own template text for the
 * visuals section, rendered with only `renderEmbeds` on, as a block of its own. The callback runs on every prompt build, and `tui.renderEmbeds` is one of the SDK's
 * prompt inputs, so toggling the row rebuilds the prompt and adds or drops the guidance live.
 * Subagents build their own prompt without this callback, as the TUI's `tuiTranscript` only
 * ever applies to the main session.
 */

const TEMPLATE_PATH = "prompts/system/system-prompt.md";
const SECTION_OPEN = "{% if renderMermaid or renderSvg or renderEmbeds or autoGraph %}";
/** The template's `if` and `endif` tags: the section ends at the `endif` that closes its own `if`. */
const IF_TAG = /\{%-?\s*(if|endif)\b.*?-?%\}/g;

/** End offset of the `if` block opening at `open`, or -1 when it is never closed. */
function blockEnd(template: string, open: number): number {
	let depth = 0;
	for (const tag of template.slice(open).matchAll(IF_TAG)) {
		depth += tag[1] === "if" ? 1 : -1;
		if (depth === 0) return open + tag.index + tag[0].length;
	}
	return -1;
}

interface Guidance {
	/** The section rendered with only the embed guidance on. */
	text: string;
	/** The embed lines of that section: what a prompt that already carries the guidance contains, whatever else shares its section. */
	body: string;
}

let guidance: Guidance | null | undefined;

/** The SDK's visuals section for embeds, read from its bundled template once; null when the template no longer has that shape. */
export function loadEmbedGuidance(): Guidance | null {
	if (guidance !== undefined) return guidance;
	guidance = null;
	try {
		const entry = Bun.resolveSync("@oh-my-pi/pi-coding-agent", import.meta.dir);
		const template = readFileSync(join(dirname(entry), TEMPLATE_PATH), "utf8");
		const open = template.indexOf(SECTION_OPEN);
		const end = open < 0 ? -1 : blockEnd(template, open);
		if (end >= 0) {
			const section = template.slice(open, end);
			const text = prompt.render(section, { renderEmbeds: true }).trim();
			const lines = text.split("\n");
			// First line is the section heading, last the "Otherwise" fallback: the lines between are the embed guidance.
			const body = lines.slice(1, -1).join("\n");
			if (body.includes("<iframe")) guidance = { text, body };
		}
	} catch {
		// Reported below, once.
	}
	if (guidance === null) {
		console.error(
			"omp-session: the SDK system prompt has no embed guidance section; replies will not advertise <img>/<iframe> embeds",
		);
	}
	return guidance;
}

/**
 * The prompt blocks with the embed guidance added as a block of its own, last, when `tui.renderEmbeds`
 * is on. The SDK attributes a prompt's sources (skills, rules, context files) by block index and
 * exact block text, and only for blocks the callback left unchanged: editing the first block, or
 * inserting before the project block, would drop every attribution in the context view, while a
 * block appended at the end leaves them all intact. Blocks come back untouched when the row is off,
 * the guidance could not be loaded, or a block already carries the guidance text (the SDK rendered it).
 */
export function withEmbedGuidance(blocks: string[], settings: Settings): string[] {
	if (blocks.length === 0 || !cfgTuiRenderEmbeds.get(settings)) return blocks;
	const loaded = loadEmbedGuidance();
	if (loaded === null || blocks.some((block) => block.includes(loaded.body))) return blocks;
	return [...blocks, loaded.text];
}
