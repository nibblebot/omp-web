/**
 * The defaults a web session holds that the SDK keeps on only in its interactive TUI.
 *
 * Tool-call intents: on while `tools.intentTracing` is unset in every layer (the SDK alone turns
 * them off outside an interactive host), read back from the agent a real `createAgentSession`
 * builds. Any layer that sets the row wins over the pin, which never reaches config.yml.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createAgentSession, Settings } from "@oh-my-pi/pi-coding-agent";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { createSubagentSettings } from "@oh-my-pi/pi-coding-agent/task/executor";
import { cfgToolsIntentTracing } from "@oh-my-pi/pi-coding-agent/tools/settings";
import { getAgentDir, isInteractiveHost, setAgentDir } from "@oh-my-pi/pi-utils";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { settingView } from "#lib/sdk-settings/settings-model";
import { pinWebDefaults } from "../default-pins";

afterAll(cleanupTempDirs);

async function webSettings(config?: string) {
	const dir = tempDir("omp-default-pins-");
	if (config !== undefined) writeFileSync(join(dir, "config.yml"), config);
	const settings = await Settings.loadIsolated({ agentDir: dir, cwd: dir });
	return { dir, settings };
}

describe("tool-call intents in a web session", () => {
	// A real session reads the agent dir (auth storage, model catalog); keep it off the real one, and
	// keep an operator's PI_INTENT_TRACING out: it configures the row in every layer.
	const previousEnv = process.env.PI_CODING_AGENT_DIR;
	const previousDir = getAgentDir();
	const previousTracing = process.env.PI_INTENT_TRACING;
	beforeAll(() => {
		setAgentDir(tempDir("omp-default-pins-agent-"));
		delete process.env.PI_INTENT_TRACING;
	});
	afterAll(() => {
		setAgentDir(previousDir);
		if (previousEnv === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousEnv;
		if (previousTracing === undefined) delete process.env.PI_INTENT_TRACING;
		else process.env.PI_INTENT_TRACING = previousTracing;
	});

	/** A real session over `settings`, as omp-session builds one, with `use` run against it before it is disposed. */
	async function withSession<T>(
		settings: Settings,
		use: (agent: { intentTracing: boolean }) => T | Promise<T>,
	): Promise<T> {
		const cwd = tempDir("omp-default-pins-cwd-");
		const { session } = await createAgentSession({
			cwd,
			settings,
			sessionManager: SessionManager.inMemory(cwd),
			agentRegistry: new AgentRegistry(),
			disableExtensionDiscovery: true,
			enableLsp: false,
		});
		try {
			return await use(session.agent);
		} finally {
			await session.dispose();
		}
	}

	test("the SDK alone leaves them off while the row is unset: omp-session is no interactive host", async () => {
		const { settings } = await webSettings();
		expect(isInteractiveHost()).toBe(false);
		expect(cfgToolsIntentTracing.isConfigured(settings)).toBe(false);
		expect(await withSession(settings, (agent) => agent.intentTracing)).toBe(false);
	});

	test("unset in every layer, the pin turns them on, and a subagent inherits it", async () => {
		const { settings } = await webSettings();
		pinWebDefaults(settings);
		expect(cfgToolsIntentTracing.isConfigured(settings)).toBe(true);
		expect(await withSession(settings, (agent) => agent.intentTracing)).toBe(true);
		const subagent = createSubagentSettings(settings);
		expect(await withSession(subagent, (agent) => agent.intentTracing)).toBe(true);
	});

	test("the pin never reaches config.yml, and a config.yml edit by another process wins over it", async () => {
		const { dir, settings } = await webSettings();
		pinWebDefaults(settings);
		await settings.flush();
		expect(() => readFileSync(join(dir, "config.yml"), "utf8")).toThrow();
		writeFileSync(join(dir, "config.yml"), "tools:\n  intentTracing: false\n");
		await settings.reloadFromDisk();
		expect(cfgToolsIntentTracing.get(settings)).toBe(false);
		writeFileSync(join(dir, "config.yml"), "tools:\n  intentTracing: true\n");
		await settings.reloadFromDisk();
		expect(cfgToolsIntentTracing.get(settings)).toBe(true);
	});

	test("an explicit false wins over the pin, and an unset falls back to on once re-pinned", async () => {
		const off = await webSettings("tools:\n  intentTracing: false\n");
		pinWebDefaults(off.settings);
		expect(await withSession(off.settings, (agent) => agent.intentTracing)).toBe(false);

		const { settings } = await webSettings();
		pinWebDefaults(settings);
		await withSession(settings, async (agent) => {
			// The SDK's settings listeners run once per microtask, coalescing a burst of writes.
			cfgToolsIntentTracing.set(settings, false);
			await Promise.resolve();
			expect(agent.intentTracing).toBe(false);
			cfgToolsIntentTracing.unset(settings);
			pinWebDefaults(settings);
			await Promise.resolve();
			expect(agent.intentTracing).toBe(true);
		});
	});

	test("the Settings sheet shows the row ON from the default", async () => {
		const { settings } = await webSettings();
		pinWebDefaults(settings);
		expect(settingView("tools.intentTracing", settings)).toMatchObject({
			effective: true,
			source: "default",
			canUnset: false,
		});
	});
});
