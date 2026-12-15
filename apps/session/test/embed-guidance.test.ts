/**
 * The web never sets tuiTranscript, so the SDK never invites <img>/<iframe> replies by itself;
 * a session adds the SDK's own guidance through the systemPrompt callback while tui.renderEmbeds is on.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import * as sdk from "@oh-my-pi/pi-coding-agent";
import { claimPromptSources } from "@oh-my-pi/pi-coding-agent/session/context-usage";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgTuiRenderEmbeds } from "@oh-my-pi/pi-coding-agent/modes/settings";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { loadBlockGuidance } from "../block-guidance";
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

	test("is a block of its own after the SDK's blocks, which stay untouched", () => {
		const out = withEmbedGuidance(DEFAULT_BLOCKS, Settings.isolated({ "tui.renderEmbeds": true }));
		expect(out).toHaveLength(DEFAULT_BLOCKS.length + 1);
		expect(out.slice(0, DEFAULT_BLOCKS.length)).toEqual(DEFAULT_BLOCKS);
		expect(out.at(-1)).toContain("<iframe");
		expect(out.at(-1)).toStartWith("- Visuals:");
	});

	test("keeps the SDK's prompt source attribution intact", () => {
		const metadata = {
			blocks: DEFAULT_BLOCKS.slice(),
			sources: [
				{ block: 0, start: 10, end: 40, kind: "skill", label: "skills" },
				{ block: 1, start: 0, end: 12, kind: "context", label: "cwd" },
			],
		} as never;
		const withGuidance = withEmbedGuidance(
			DEFAULT_BLOCKS,
			Settings.isolated({ "tui.renderEmbeds": true }),
		);
		const claims = claimPromptSources(withGuidance, metadata);
		expect(claims.left).toEqual([]);
		expect([...claims.byBlock.keys()].sort()).toEqual([0, 1]);
	});

	test("the SDK default is on, and turning the row off drops the guidance", () => {
		expect(withEmbedGuidance(DEFAULT_BLOCKS, Settings.isolated({})).at(-1)).toContain("<iframe");
		expect(
			withEmbedGuidance(DEFAULT_BLOCKS, Settings.isolated({ "tui.renderEmbeds": false })),
		).toEqual(DEFAULT_BLOCKS);
	});

	test("is never added twice, and a prompt that only mentions <iframe> still gets it", () => {
		const settings = Settings.isolated({ "tui.renderEmbeds": true });
		const once = withEmbedGuidance(DEFAULT_BLOCKS, settings);
		expect(withEmbedGuidance(once, settings)).toEqual(once);
		const mention = ["Never put an <iframe> in commit messages."];
		expect(withEmbedGuidance(mention, settings)).toHaveLength(2);
	});
});

describe("the session's systemPrompt option", () => {
	test("rebuilds the prompt from the live setting on every call", async () => {
		const dir = tempDir("omp-embed-guidance-");
		// `task.crossInstance` (on by default) would join this fake to the per-user agent mesh daemon.
		const settings = Settings.isolated({ "tui.renderEmbeds": true, "task.crossInstance": false });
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
					getMountedToolCommandNames: () => [],
					setPlanProposalHandler: () => {},
					// createSession binds the agent mesh to the session, released on dispose.
					addDisposer: () => {},
					// createSession scopes extension widgets to the conversation (browser-ui.ts).
					onBeforeSessionSwitchHooks: () => () => {},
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
				sessionLocks: { change: (_target, run) => run() },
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
		// The rich block guidance is always there (block-guidance.test.ts), the embed guidance follows the row.
		const blocks = loadBlockGuidance();
		const embeds = loadEmbedGuidance()?.text;
		if (blocks === null || embeds === undefined) throw new Error("the SDK template lost a section");
		expect(build?.(DEFAULT_BLOCKS)).toEqual([...DEFAULT_BLOCKS, blocks, embeds]);
		cfgTuiRenderEmbeds.override(settings, false);
		expect(build?.(DEFAULT_BLOCKS)).toEqual([...DEFAULT_BLOCKS, blocks]);
		cfgTuiRenderEmbeds.override(settings, true);
		expect(build?.(DEFAULT_BLOCKS).at(-1)).toContain("<iframe");
	});
});
