/**
 * The web never sets tuiTranscript, so the SDK never invites <img>/<iframe> replies by itself;
 * a session adds the SDK's own guidance through the systemPrompt callback while tui.renderEmbeds is on.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import * as sdk from "@oh-my-pi/pi-coding-agent";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgTuiRenderEmbeds } from "@oh-my-pi/pi-coding-agent/modes/settings";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { createCollabSession } from "../collab-session";
import { loadEmbedGuidance, withEmbedGuidance } from "../embed-guidance";

afterAll(cleanupTempDirs);

const DEFAULT_BLOCKS = [
	"You are omp's trusted coding assistant.\n\n# Engineering\n- Correctness.\n- Final chat MAY use LaTeX math (`$`, `$$`) and color (\\textcolor, \\colorbox, \\fcolorbox).\n- Next rule.\n",
	"<project-context>\ncwd\n</project-context>",
];

describe("embed guidance", () => {
	test("is the SDK's own visuals text for embeds, read from its template", () => {
		const guidance = loadEmbedGuidance();
		expect(guidance).not.toBeNull();
		expect(guidance?.text).toContain('<img src="…" alt="…">');
		expect(guidance?.text).toContain('<iframe src="…" title="…"></iframe>');
		expect(guidance?.text).toContain("width");
		// Only embeds are on: no Mermaid, SVG or graph hints come with it.
		expect(guidance?.text).not.toMatch(/mermaid|svg|chart/i);
	});

	test("lands behind the line the SDK template puts it after when the setting is on", () => {
		const [head, project] = withEmbedGuidance(
			DEFAULT_BLOCKS,
			Settings.isolated({ "tui.renderEmbeds": true }),
		);
		const latex = head.indexOf("Final chat MAY use LaTeX");
		const visuals = head.indexOf("- Visuals:");
		expect(latex).toBeGreaterThan(0);
		expect(visuals).toBeGreaterThan(latex);
		expect(head.indexOf("- Next rule.")).toBeGreaterThan(head.indexOf("<iframe"));
		expect(project).toBe(DEFAULT_BLOCKS[1]);
	});

	test("is added to the end of a prompt that lacks that line (a custom prompt)", () => {
		const [head] = withEmbedGuidance(
			["Custom prompt."],
			Settings.isolated({ "tui.renderEmbeds": true }),
		);
		expect(head).toStartWith("Custom prompt.\n\n- Visuals:");
	});

	test("the SDK default is on, and turning the row off drops the guidance", () => {
		expect(withEmbedGuidance(DEFAULT_BLOCKS, Settings.isolated({}))[0]).toContain("<iframe");
		expect(
			withEmbedGuidance(DEFAULT_BLOCKS, Settings.isolated({ "tui.renderEmbeds": false })),
		).toEqual(DEFAULT_BLOCKS);
	});

	test("is never added twice", () => {
		const settings = Settings.isolated({ "tui.renderEmbeds": true });
		const once = withEmbedGuidance(DEFAULT_BLOCKS, settings);
		expect(withEmbedGuidance(once, settings)).toEqual(once);
	});
});

describe("the session's systemPrompt option", () => {
	test("rebuilds the prompt from the live setting on every call", async () => {
		const dir = tempDir("omp-embed-guidance-");
		const settings = Settings.isolated({ "tui.renderEmbeds": true });
		let options: { systemPrompt?: unknown; tuiTranscript?: unknown } | undefined;
		const create = spyOn(sdk, "createAgentSession").mockImplementation((async (
			opts: typeof options,
		) => {
			options = opts;
			return {
				session: {
					sessionFile: undefined,
					settings,
					subscribe: () => () => {},
					getEnabledToolNames: () => [],
					getMountedXdevToolNames: () => [],
					setPlanProposalHandler: () => {},
					getAllToolNames: () => [],
					sessionManager: {
						getSessionId: () => "boot-session",
						getCwd: () => dir,
						onSessionNameChanged: () => () => {},
					},
				} as unknown as AgentSession,
				mcpManager: undefined,
				setToolUIContext: () => {},
				modelFallbackMessage: undefined,
			};
		}) as never);
		try {
			const collab = createCollabSession({
				config: { idleTimeoutMs: 0 } as never,
				agentDir: dir,
				authStorage: {} as never,
				modelRegistry: {} as never,
				settings,
				broker: {
					broadcastState: async () => {},
					broadcastAvailableCommands: async () => {},
				} as never,
			});
			await collab.createSession(dir);
		} finally {
			create.mockRestore();
		}
		const build = options?.systemPrompt as ((blocks: string[]) => string[]) | undefined;
		expect(typeof build).toBe("function");
		// tuiTranscript stays unset: it would also switch on the Mermaid, SVG and graph hints.
		expect(options?.tuiTranscript).toBeUndefined();
		expect(build?.(DEFAULT_BLOCKS)[0]).toContain("<iframe");
		cfgTuiRenderEmbeds.override(settings, false);
		expect(build?.(DEFAULT_BLOCKS)).toEqual(DEFAULT_BLOCKS);
		cfgTuiRenderEmbeds.override(settings, true);
		expect(build?.(DEFAULT_BLOCKS)[0]).toContain("<iframe");
	});
});
