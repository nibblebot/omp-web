/**
 * `switchModel` over a real SDK session: a session-only switch that names no level keeps the
 * session's level (auto included), clamped to the target model, and the model's own default
 * fills in only when the session has no level. The web's switch slider shows exactly that
 * level for an untouched pick (`apps/web/usage/model-switch.ts`), so this pins the SDK side.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createAgentSession, Settings } from "@oh-my-pi/pi-coding-agent";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import type { ConfiguredThinkingLevel } from "@oh-my-pi/pi-coding-agent/utils/render-utils";
import { getAgentDir, setAgentDir } from "@oh-my-pi/pi-utils";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { createWebMethods } from "../methods";
import type { SessionEntry } from "../session-entry";

afterAll(cleanupTempDirs);

/** A keyless provider with three ladders: wide, narrow (no medium), and one with its own default. */
const MODELS_YML = `providers:
  fake:
    baseUrl: http://127.0.0.1:9/v1
    api: openai-completions
    auth: none
    models:
      - id: wide
        reasoning: true
        thinking: { mode: effort, efforts: [low, medium, high, xhigh] }
      - id: narrow
        reasoning: true
        thinking: { mode: effort, efforts: [low, high] }
      - id: defaulted
        reasoning: true
        thinking: { mode: effort, efforts: [low, medium, high], defaultLevel: high }
`;

const previousDir = getAgentDir();
const previousEnv = process.env.PI_CODING_AGENT_DIR;
let session: AgentSession;
let entry: SessionEntry;
beforeAll(async () => {
	const agentDir = tempDir("omp-model-switch-agent-");
	await Bun.write(join(agentDir, "models.yml"), MODELS_YML);
	setAgentDir(agentDir);
	const cwd = tempDir("omp-model-switch-");
	const settings = Settings.isolated();
	// A role with an explicit level for `narrow`: a bare switch no longer applies it.
	settings.setModelRole("smol", "fake/narrow:low");
	session = (
		await createAgentSession({
			cwd,
			settings,
			sessionManager: SessionManager.inMemory(cwd),
			agentRegistry: new AgentRegistry(),
			disableExtensionDiscovery: true,
			enableLsp: false,
		})
	).session;
	entry = { session } as unknown as SessionEntry;
});
afterAll(async () => {
	await session.dispose();
	setAgentDir(previousDir);
	if (previousEnv === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previousEnv;
});

const { methods } = createWebMethods({
	sessionLocks: { change: (_target, run) => run() },
	settings: {} as never,
	authStorage: {} as never,
	collab: {} as never,
	broker: {} as never,
	materializeSession: async () => ({ alreadyPresent: true as const }),
	sessionsDir: "/tmp/fleet-test-sessions",
	cwd: "/tmp/fleet-test-cwd",
	hasCallbackPair: () => false,
});

/** Put the session on `fake/wide` at `level`, then switch to `selector` with `args` after it. */
async function switchFrom(level: string, selector: string, ...args: string[]) {
	await methods.switchModel!(entry, ["fake/wide"]);
	session.setThinkingLevel(level as ConfiguredThinkingLevel);
	expect<string | undefined>(session.configuredThinkingLevel()).toBe(
		level === "inherit" ? undefined : level,
	);
	const result = (await methods.switchModel!(entry, [selector, ...args])) as {
		provider: string;
		id: string;
		thinkingLevel?: string;
	};
	expect(`${result.provider}/${result.id}`).toBe(selector.split(":")[0]!);
	// The answer reports what the session runs after the switch.
	expect(result.thinkingLevel).toBe(session.configuredThinkingLevel());
	return result.thinkingLevel;
}

describe("switchModel without a level", () => {
	test("keeps the session's level when the target supports it, over any role level", async () => {
		expect(await switchFrom("high", "fake/narrow")).toBe("high");
		expect(await switchFrom("low", "fake/narrow")).toBe("low");
		expect(await switchFrom("off", "fake/narrow")).toBe("off");
	});

	test("clamps a level the target lacks to the nearest one below", async () => {
		expect(await switchFrom("medium", "fake/narrow")).toBe("low");
		expect(await switchFrom("xhigh", "fake/narrow")).toBe("high");
	});

	test("keeps auto", async () => {
		expect(await switchFrom("auto", "fake/narrow")).toBe("auto");
	});

	test("applies the target's own default only when the session has no level", async () => {
		expect(await switchFrom("low", "fake/defaulted")).toBe("low");
		expect(await switchFrom("inherit", "fake/defaulted")).toBe("high");
	});
});

describe("switchModel with a level", () => {
	test("the picker's level wins over a selector suffix and the session's level", async () => {
		expect(await switchFrom("high", "fake/narrow:high", "low")).toBe("low");
	});

	test("a selector suffix wins over the session's level", async () => {
		expect(await switchFrom("high", "fake/narrow:low")).toBe("low");
	});
});
