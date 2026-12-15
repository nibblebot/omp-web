/**
 * createAgentSession reports an unavailable default model through `modelFallbackMessage` instead
 * of failing. The boot session has no client yet, so the warning is held and handed to the first
 * priming as a `notice` event frame, once.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import * as sdk from "@oh-my-pi/pi-coding-agent";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { createCollabSession } from "../collab-session";

afterAll(cleanupTempDirs);

async function bootWith(modelFallbackMessage: string | undefined) {
	const dir = tempDir("omp-startup-model-notice-");
	const create = spyOn(sdk, "createAgentSession").mockImplementation((async () => ({
		session: {
			sessionFile: undefined,
			// Cross-instance messaging off: the mesh would join the per-user daemon with this fake.
			settings: Settings.isolated({ "task.crossInstance": false }),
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
		modelFallbackMessage,
	})) as never);
	try {
		const collab = createCollabSession({
			sessionLocks: { change: (_target, run) => run() },
			config: { idleTimeoutMs: 0 } as never,
			agentDir: dir,
			authStorage: {} as never,
			modelRegistry: {} as never,
			settings: {} as never,
			broker: {
				broadcastState: async () => {},
				broadcastAvailableCommands: async () => {},
			} as never,
		});
		await collab.createSession(dir);
		return collab;
	} finally {
		create.mockRestore();
	}
}

describe("start-up model fallback notice", () => {
	test("a fallback message becomes one warning notice for the first priming only", async () => {
		const message = "Default model acme/gone not found. Using acme/other";
		const collab = await bootWith(message);

		expect(collab.takeStartupNoticeFrames()).toEqual([
			{ type: "event", event: { type: "notice", level: "warning", message } },
		]);
		expect(collab.takeStartupNoticeFrames()).toEqual([]);
	});

	test("a session that started on its model primes no notice", async () => {
		const collab = await bootWith(undefined);

		expect(collab.takeStartupNoticeFrames()).toEqual([]);
	});

	test("a boot warning held after start-up (a resumed file on unsaved preset edits) follows the model fallback, once", async () => {
		const fallback = "Default model acme/gone not found. Using acme/other";
		const preset =
			'Session is on unsaved edits to model preset "fast": /modelpreset save fast keeps them, /modelpreset switch fast drops them';
		const collab = await bootWith(fallback);
		collab.holdStartupNotice(preset);

		expect(collab.takeStartupNoticeFrames()).toEqual([
			{ type: "event", event: { type: "notice", level: "warning", message: fallback } },
			{ type: "event", event: { type: "notice", level: "warning", message: preset } },
		]);
		expect(collab.takeStartupNoticeFrames()).toEqual([]);
	});
});
