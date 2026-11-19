/**
 * The defaults a web session holds that the SDK keeps on only in its interactive TUI.
 *
 * `out://` replies: on while `out.enabled` is unset in every layer (the SDK alone would refuse
 * them, since the web is not a `tuiTranscript`), and any layer that sets the row wins. Writes go
 * through the SDK's own `out://` handler, the gate every reply passes.
 *
 * Tool-call intents: on while `tools.intentTracing` is unset in every layer (the SDK alone turns
 * them off outside an interactive host), read back from the agent a real `createAgentSession` builds.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createAgentSession, Settings } from "@oh-my-pi/pi-coding-agent";
import { OutProtocolHandler } from "@oh-my-pi/pi-coding-agent/internal-urls/out-protocol";
import type { InternalUrl, WriteContext } from "@oh-my-pi/pi-coding-agent/internal-urls/types";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { createSubagentSettings } from "@oh-my-pi/pi-coding-agent/task/executor";
import { cfgOutEnabled, cfgToolsIntentTracing } from "@oh-my-pi/pi-coding-agent/tools/settings";
import { getAgentDir, isInteractiveHost, setAgentDir } from "@oh-my-pi/pi-utils";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { settingView } from "#lib/sdk-settings/settings-model";
import { pinWebDefaults } from "../default-pins";

afterAll(cleanupTempDirs);

const handler = new OutProtocolHandler();
const url = { href: "out://status.md" } as unknown as InternalUrl;

/** The refusal an `out://` write from a session over `settings` gets, or "accepted". */
async function writeReply(settings: Settings, taskDepth = 0): Promise<string> {
	// A web session: the SDK's tuiTranscript option is never passed, so the tool session leaves it off.
	const session = { settings, taskDepth } as unknown as NonNullable<WriteContext["session"]>;
	try {
		await handler.write(url, "**hello**", { session } as WriteContext);
		return "accepted";
	} catch (error) {
		return (error as Error).message;
	}
}

async function webSettings(config?: string) {
	const dir = tempDir("omp-default-pins-");
	if (config !== undefined) writeFileSync(join(dir, "config.yml"), config);
	const settings = await Settings.loadIsolated({ agentDir: dir, cwd: dir });
	return { dir, settings };
}

describe("out:// replies in a web session", () => {
	test("the SDK alone refuses them while the row is unset", async () => {
		const { settings } = await webSettings();
		expect(cfgOutEnabled.isConfigured(settings)).toBe(false);
		expect(await writeReply(settings)).toContain("out:// is off in this session");
	});

	test("unset in every layer, replies are accepted once the session process pins the default", async () => {
		const { dir, settings } = await webSettings();
		pinWebDefaults(settings);
		expect(await writeReply(settings)).toBe("accepted");
		expect(cfgOutEnabled.get(settings)).toBe(true);
		// The pin is a runtime override: nothing reaches config.yml.
		await settings.flush();
		expect(() => readFileSync(join(dir, "config.yml"), "utf8")).toThrow();
	});

	test("an explicit false from config.yml refuses them, an explicit true accepts them", async () => {
		const off = await webSettings("out:\n  enabled: false\n");
		pinWebDefaults(off.settings);
		expect(await writeReply(off.settings)).toContain("out:// is off in this session");
		const on = await webSettings("out:\n  enabled: true\n");
		pinWebDefaults(on.settings);
		expect(await writeReply(on.settings)).toBe("accepted");
	});

	test("a later write to the row is effective live, and an unset falls back to on once re-pinned", async () => {
		const { settings } = await webSettings();
		pinWebDefaults(settings);
		expect(await writeReply(settings)).toBe("accepted");

		cfgOutEnabled.set(settings, false);
		expect(await writeReply(settings)).toContain("out:// is off in this session");
		// Re-asserting the pin never overrides a configured value.
		pinWebDefaults(settings);
		expect(await writeReply(settings)).toContain("out:// is off in this session");

		cfgOutEnabled.set(settings, true);
		expect(await writeReply(settings)).toBe("accepted");

		// Unsetting drops the pin with the value; the settings method re-pins it.
		cfgOutEnabled.unset(settings);
		expect(await writeReply(settings)).toContain("out:// is off in this session");
		pinWebDefaults(settings);
		expect(await writeReply(settings)).toBe("accepted");
	});

	test("a config.yml edit by another process wins over the pin, in either direction", async () => {
		const { dir, settings } = await webSettings();
		pinWebDefaults(settings);
		writeFileSync(join(dir, "config.yml"), "out:\n  enabled: false\n");
		await settings.reloadFromDisk();
		expect(await writeReply(settings)).toContain("out:// is off in this session");
		writeFileSync(join(dir, "config.yml"), "out:\n  enabled: true\n");
		await settings.reloadFromDisk();
		expect(await writeReply(settings)).toBe("accepted");
	});

	test("subagents stay refused, the SDK's rule, even through the pin", async () => {
		const { settings } = await webSettings();
		pinWebDefaults(settings);
		expect(await writeReply(settings, 1)).toContain("Subagents cannot reply");
	});

	test("the Settings sheet shows the row ON from the default, not as a runtime override", async () => {
		const { settings } = await webSettings();
		pinWebDefaults(settings);
		expect(settingView("out.enabled", settings)).toMatchObject({
			effective: true,
			source: "default",
			canUnset: false,
			warnings: [],
		});
		cfgOutEnabled.set(settings, false);
		expect(settingView("out.enabled", settings)).toMatchObject({
			effective: false,
			source: "global",
			canUnset: true,
		});
	});
});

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
