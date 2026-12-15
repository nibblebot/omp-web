import { prompt } from "@oh-my-pi/pi-utils";
import { promptTemplateSection } from "./prompt-template";

/**
 * The SDK tells a model it may structure replies with rich blocks (callouts, folds, tabs, columns,
 * cards, steps, stats, trees), `path:line` chips and diff fences only when its `renderBlocks`
 * prompt input is on, and derives that input from `tuiTranscript`, which the web never passes
 * (`embed-guidance.ts` says why). The web draws every one of them (`apps/web/text/rich-blocks.ts`),
 * so a session always advertises them through the `systemPrompt` callback of `createAgentSession`:
 * the SDK's own template text for that section, rendered with `renderBlocks` on, as a block of its
 * own. No setting gates it, because no setting turns the rendering off. Subagents build their own
 * prompt without this callback, as the TUI's `tuiTranscript` only ever applies to the main session.
 */

const SECTION_OPEN = "{% if renderBlocks %}";

let guidance: string | null | undefined;

/** The SDK's rich block section, rendered from its bundled template once; null when the template no longer has it. */
export function loadBlockGuidance(): string | null {
	if (guidance !== undefined) return guidance;
	guidance = null;
	const section = promptTemplateSection(SECTION_OPEN);
	try {
		if (section !== null) {
			const text = prompt.render(section, { renderBlocks: true }).trim();
			if (text.includes(":::")) guidance = text;
		}
	} catch {
		// Reported below, once.
	}
	if (guidance === null) {
		console.error(
			"omp-session: the SDK system prompt has no rich block section; replies will not advertise callouts, tabs and the other blocks",
		);
	}
	return guidance;
}

/**
 * The prompt blocks with the rich block guidance added as a block of its own, last. Appending keeps
 * the SDK's prompt source attribution intact, as for the embed guidance (`withEmbedGuidance`).
 * Blocks come back untouched when the guidance could not be loaded or a block already carries it
 * (the SDK rendered it).
 */
export function withBlockGuidance(blocks: string[]): string[] {
	if (blocks.length === 0) return blocks;
	const loaded = loadBlockGuidance();
	if (loaded === null || blocks.some((block) => block.includes(loaded))) return blocks;
	return [...blocks, loaded];
}
