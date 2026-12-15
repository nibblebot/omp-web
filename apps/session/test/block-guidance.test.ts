/**
 * The web never sets tuiTranscript, so the SDK never tells the model about rich reply blocks by
 * itself; a session always adds the SDK's own guidance through the systemPrompt callback, because
 * the web always draws them (the callback's wiring is checked in embed-guidance.test.ts).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { buildSystemPrompt } from "@oh-my-pi/pi-coding-agent/system-prompt";
import { claimPromptSources } from "@oh-my-pi/pi-coding-agent/session/context-usage";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { loadBlockGuidance, withBlockGuidance } from "../block-guidance";
import { sdkPromptTemplate } from "../prompt-template";

afterAll(cleanupTempDirs);

const DEFAULT_BLOCKS = [
	"You are omp's trusted coding assistant.\n\n# Engineering\n- Correctness.\n- Next rule.\n",
	"<project-context>\ncwd\n</project-context>",
];

/** The guidance text, failing loudly when the SDK template no longer has the section. */
function guidance(): string {
	const text = loadBlockGuidance();
	if (text === null) throw new Error("the SDK system prompt has no rich block section");
	return text;
}

/**
 * The SDK's own prompt for an empty project, with or without its rich block section. The bundled
 * template is passed explicitly: left out, the SDK would take a developer's own `SYSTEM.md` or
 * `SYSTEM_TEMPLATE.md` (agent dir or project) instead.
 */
async function sdkPrompt(renderBlocks: boolean): Promise<string[]> {
	const template = sdkPromptTemplate();
	if (template === null) throw new Error("the SDK system prompt template could not be read");
	const cwd = tempDir("omp-block-guidance-");
	const built = await buildSystemPrompt({
		systemPromptTemplate: template,
		cwd,
		renderBlocks,
		contextFiles: [],
		noContextFiles: true,
		skills: [],
	});
	return built.systemPrompt;
}

describe("rich block guidance", () => {
	test("is the SDK's own text for every block kind, chips and diff fences, and nothing else", () => {
		const text = guidance();
		for (const phrase of [
			"`:::name Title` … `:::`",
			"`note`, `tip`, `important`, `warning`, `caution`, `insight`",
			"`details`",
			"`tabs` of `tab Label`",
			"`columns` of `column Title`",
			"`cards` of `card Title`",
			"`steps`",
			"`stats`",
			"`tree`",
			"`path:line`",
			"```diff",
		]) {
			expect(text).toContain(phrase);
		}
		// Only the blocks section: no embed, Mermaid, SVG or graph hints come with it.
		expect(text).not.toMatch(/<iframe|mermaid|svg|chart/i);
	});

	test("is a block of its own after the SDK's blocks, which stay untouched", () => {
		const out = withBlockGuidance(DEFAULT_BLOCKS);
		expect(out).toEqual([...DEFAULT_BLOCKS, guidance()]);
		expect(out.at(-1)).toStartWith("- Structure:");
	});

	test("keeps the SDK's prompt source attribution intact", () => {
		const metadata = {
			blocks: DEFAULT_BLOCKS.slice(),
			sources: [
				{ block: 0, start: 10, end: 40, kind: "skill", label: "skills" },
				{ block: 1, start: 0, end: 12, kind: "context", label: "cwd" },
			],
		} as never;
		const claims = claimPromptSources(withBlockGuidance(DEFAULT_BLOCKS), metadata);
		expect(claims.left).toEqual([]);
		expect([...claims.byBlock.keys()].sort()).toEqual([0, 1]);
	});

	test("is never added twice, nor to a prompt the SDK rendered it into", async () => {
		const once = withBlockGuidance(DEFAULT_BLOCKS);
		expect(withBlockGuidance(once)).toEqual(once);
		const rendered = await sdkPrompt(true);
		expect(withBlockGuidance(rendered)).toEqual(rendered);
		const plain = await sdkPrompt(false);
		expect(withBlockGuidance(plain)).toEqual([...plain, guidance()]);
	});

	test("an empty prompt stays empty", () => {
		expect(withBlockGuidance([])).toEqual([]);
	});
});
