import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Sections of the SDK's own system prompt template, for guidance a session appends through the
 * `systemPrompt` callback of `createAgentSession` (`embed-guidance.ts`, `block-guidance.ts`) when
 * the SDK keeps the section off for the web: the template's text, never a copy of it.
 */

const TEMPLATE_PATH = "prompts/system/system-prompt.md";
/** The template's `if` and `endif` tags: a section ends at the `endif` that closes its own `if`. */
const IF_TAG = /\{%-?\s*(if|endif)\b.*?-?%\}/g;

let template: string | null | undefined;

/** The SDK's bundled system prompt template, read once; null when it cannot be read. */
export function sdkPromptTemplate(): string | null {
	if (template !== undefined) return template;
	try {
		const entry = Bun.resolveSync("@oh-my-pi/pi-coding-agent", import.meta.dir);
		template = readFileSync(join(dirname(entry), TEMPLATE_PATH), "utf8");
	} catch {
		template = null;
	}
	return template;
}

/**
 * The template's `{% if … %}` block that opens with `open` exactly, its tags included, or null
 * when the template has no such block (or it is never closed).
 */
export function promptTemplateSection(open: string): string | null {
	const source = sdkPromptTemplate();
	const start = source?.indexOf(open) ?? -1;
	if (source == null || start < 0) return null;
	let depth = 0;
	for (const tag of source.slice(start).matchAll(IF_TAG)) {
		depth += tag[1] === "if" ? 1 : -1;
		if (depth === 0) return source.slice(start, start + tag.index + tag[0].length);
	}
	return null;
}
