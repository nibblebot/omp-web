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
 * visuals section, rendered with only `renderEmbeds` on, placed where the SDK would have put
 * it. The callback runs on every prompt build, and `tui.renderEmbeds` is one of the SDK's
 * prompt inputs, so toggling the row rebuilds the prompt and adds or drops the guidance live.
 * Subagents build their own prompt without this callback, as the TUI's `tuiTranscript` only
 * ever applies to the main session.
 */

const TEMPLATE_PATH = "prompts/system/system-prompt.md";
const SECTION_OPEN = "{{#ifAny renderMermaid renderSvg renderEmbeds autoGraph}}";
const SECTION_CLOSE = "{{/ifAny}}";

interface Guidance {
	/** The template line before the visuals section, or "" when the section opens the template. */
	anchor: string;
	/** The section rendered with only the embed guidance on. */
	text: string;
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
		const close = open < 0 ? -1 : template.indexOf(SECTION_CLOSE, open);
		if (open >= 0 && close >= 0) {
			const section = template.slice(open, close + SECTION_CLOSE.length);
			const text = prompt.render(section, { renderEmbeds: true }).trim();
			const before = template.slice(0, open).trimEnd().split("\n").pop() ?? "";
			if (text.includes("<iframe") && !before.includes("{{")) {
				guidance = { anchor: before, text };
			}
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
 * The prompt blocks with the embed guidance added to the first one when `tui.renderEmbeds` is
 * on: after the line the SDK's template puts it behind when the block has that line (the
 * default prompt), at the end otherwise (a custom prompt). Blocks come back untouched when the
 * row is off, the guidance could not be loaded, or the SDK already rendered it.
 */
export function withEmbedGuidance(blocks: string[], settings: Settings): string[] {
	if (blocks.length === 0 || !cfgTuiRenderEmbeds.get(settings)) return blocks;
	const loaded = loadEmbedGuidance();
	if (loaded === null) return blocks;
	const [head, ...rest] = blocks;
	if (head.includes("<iframe")) return blocks;
	const at = loaded.anchor === "" ? -1 : head.indexOf(`${loaded.anchor}\n`);
	const next =
		at < 0
			? `${head.trimEnd()}\n\n${loaded.text}\n`
			: `${head.slice(0, at + loaded.anchor.length + 1)}${loaded.text}\n${head.slice(at + loaded.anchor.length + 1)}`;
	return [next, ...rest];
}
