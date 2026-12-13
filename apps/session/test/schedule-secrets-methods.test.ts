/**
 * `/schedule` and `/secrets` session methods against a real AgentSession: the
 * SDK's PromptScheduler list/cancel, saved and session-only secret references,
 * the add existing-value handshake, and removal. Values must never appear in an
 * answer, so every listing is checked as JSON text for the entered value.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createAgentSession, Settings } from "@oh-my-pi/pi-coding-agent";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { getAgentDir, setAgentDir } from "@oh-my-pi/pi-utils";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import type {
	AddNamedSecretResultDto,
	RemoveNamedSecretResultDto,
	ScheduledPromptCancelDto,
	ScheduledPromptsDto,
	SecretsDto,
} from "#lib/wire/protocol";
import { READ_ONLY_METHODS } from "#lib/wire/protocol";
import {
	addNamedSecret,
	cancelScheduledPrompt,
	createScheduleSecretsMethods,
	removeNamedSecret,
	scheduledPromptsReply,
	secretsReply,
	startScheduledPrompts,
} from "../schedule-secrets-methods";
import type { SessionEntry } from "../session-entry";

afterAll(cleanupTempDirs);

const previousAgentDir = getAgentDir();
const previousAgentDirEnv = process.env.PI_CODING_AGENT_DIR;
afterAll(() => {
	setAgentDir(previousAgentDir);
	if (previousAgentDirEnv === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previousAgentDirEnv;
});

let session: AgentSession;
let entry: SessionEntry;

beforeEach(async () => {
	setAgentDir(tempDir("omp-schedule-secrets-agent-"));
	const cwd = tempDir("omp-schedule-secrets-");
	const result = await createAgentSession({
		cwd,
		agentDir: getAgentDir(),
		settings: Settings.isolated(),
		sessionManager: SessionManager.inMemory(cwd),
		agentRegistry: new AgentRegistry(),
		disableExtensionDiscovery: true,
		enableLsp: false,
	});
	session = result.session;
	entry = { session } as unknown as SessionEntry;
});

afterEach(async () => {
	await session.dispose();
});

const prompts = (): ScheduledPromptsDto => scheduledPromptsReply(session);
const cancel = (target: unknown) =>
	cancelScheduledPrompt(session, target) as ScheduledPromptCancelDto;
const secrets = (): Promise<SecretsDto> => secretsReply(session);
const add = (args: unknown[]) => addNamedSecret(session, args) as Promise<AddNamedSecretResultDto>;
const remove = (ref: unknown) =>
	removeNamedSecret(session, ref) as Promise<RemoveNamedSecretResultDto>;

describe("scheduled prompts", () => {
	test("lists pending prompts soonest first with their ids, times and text", () => {
		const late = session.scheduledPrompts.add("summarize the release notes", 5_000);
		const soon = session.scheduledPrompts.add("run the focused tests", 2_000);
		const answer = prompts();
		expect(answer.prompts.map((prompt) => prompt.id)).toEqual([soon.id, late.id]);
		expect(answer.prompts[0]).toMatchObject({
			id: soon.id,
			text: "run the focused tests",
			dueAt: 2_000,
			createdAt: soon.createdAt,
		});
		expect(answer.now).toBeGreaterThan(0);
	});

	test("cancel drops one prompt and reports the count, 0 for an unknown id", () => {
		const first = session.scheduledPrompts.add("one", 1_000);
		session.scheduledPrompts.add("two", 2_000);
		expect(cancel(first.id)).toEqual({ cancelled: 1 });
		expect(prompts().prompts.map((prompt) => prompt.text)).toEqual(["two"]);
		expect(cancel(first.id)).toEqual({ cancelled: 0 });
	});

	test("cancel all empties the list and reports how many were pending", () => {
		session.scheduledPrompts.add("one", 1_000);
		session.scheduledPrompts.add("two", 2_000);
		expect(cancel("all")).toEqual({ cancelled: 2 });
		expect(prompts().prompts).toEqual([]);
		expect(cancel("all")).toEqual({ cancelled: 0 });
	});

	test("refuses a target that is neither a safe id nor all", () => {
		for (const target of [undefined, null, -1, 1.5, "3", {}]) {
			expect(() => cancel(target)).toThrow("A scheduled prompt id or");
		}
	});

	test("the web host arms the scheduler, so resumed prompts are delivered", () => {
		let started = 0;
		startScheduledPrompts({
			scheduledPrompts: { start: () => started++ },
		} as unknown as AgentSession);
		expect(started).toBe(1);
	});

	test("the methods table exposes the two calls, and the list is read-only", async () => {
		const methods = createScheduleSecretsMethods();
		session.scheduledPrompts.add("hello", 1_000);
		const list = (await methods.getScheduledPrompts(entry, [])) as ScheduledPromptsDto;
		expect(list.prompts).toHaveLength(1);
		expect(await methods.cancelScheduledPrompt(entry, [1])).toEqual({ cancelled: 1 });
		expect(READ_ONLY_METHODS.getScheduledPrompts).toBe(true);
		expect(READ_ONLY_METHODS.cancelScheduledPrompt).toBeUndefined();
	});
});

describe("named secrets", () => {
	const VALUE = "sk-live-9f2b41c7-hidden";

	test("an empty vault lists no references and allows adding", async () => {
		const answer = await secrets();
		expect(answer).toEqual({ saved: [], session: [], encrypted: false, canAdd: true });
	});

	test("a saved secret lists its id and metadata, and no value ever crosses back", async () => {
		const result = await add(["stripe-api-key", VALUE]);
		expect(result).toEqual({
			status: "saved",
			id: "stripe-api-key",
			active: true,
			encrypted: false,
		});
		const answer = await secrets();
		expect(answer.saved.map(({ id }) => id)).toEqual(["stripe-api-key"]);
		expect(answer.saved[0]!.updatedAt).toBeGreaterThan(0);
		expect(answer.session).toEqual([]);
		expect(JSON.stringify({ result, answer })).not.toContain(VALUE);
	});

	test("re-adding the same value saves again; a different value needs an explicit overwrite", async () => {
		await add(["api-key", VALUE]);
		expect(await add(["api-key", VALUE])).toMatchObject({ status: "saved", id: "api-key" });
		expect(await add(["api-key", "sk-other-8a1c2e4d-new"])).toEqual({
			status: "exists",
			id: "api-key",
		});
		const replaced = await add(["api-key", "sk-other-8a1c2e4d-new", { overwrite: true }]);
		expect(replaced).toMatchObject({ status: "saved", id: "api-key", active: true });
		expect((await session.userSecretStore).get("api-key")).toBe("sk-other-8a1c2e4d-new");
	});

	test("the canonical id is what the list shows for a loosely typed name", async () => {
		const result = await add(["  Stripe API Key  ", VALUE]);
		expect(result).toMatchObject({ status: "saved", id: "stripe-api-key" });
		expect((await secrets()).saved.map(({ id }) => id)).toEqual(["stripe-api-key"]);
	});

	test("refuses invalid, unsafe, empty and self-describing entries without saving", async () => {
		await expect(add(["!!!", VALUE])).rejects.toThrow("Invalid or unsafe secret name");
		await expect(add(["  ", VALUE])).rejects.toThrow("Invalid or unsafe secret name");
		await expect(add(["api-key", ""])).rejects.toThrow("A secret value cannot be empty");
		await expect(add(["hunter2", "hunter2"])).rejects.toThrow("The name resembles a secret value");
		await expect(add([42, VALUE])).rejects.toThrow("A secret name and value are required");
		expect((await secrets()).saved).toEqual([]);
	});

	test("removing a saved secret drops it from the vault and the session's authorized set", async () => {
		await add(["api-key", VALUE]);
		expect(session.obfuscator?.hasNamedSecret("api-key")).toBe(true);
		expect(await remove("api-key")).toEqual({ removed: "saved", id: "api-key" });
		expect(session.obfuscator?.hasNamedSecret("api-key")).toBe(false);
		expect((await secrets()).saved).toEqual([]);
		await expect(remove("api-key")).rejects.toThrow("Saved secret not found");
	});

	test("a session-only secret lists as #n and is removed by that number", async () => {
		await session.registerNamedSecret("ephemeral-value", VALUE, { ephemeral: true });
		expect((await secrets()).session).toEqual([{ n: 1 }]);
		expect(await remove("#1")).toEqual({ removed: "session", n: 1 });
		expect((await secrets()).session).toEqual([]);
		await expect(remove("#1")).rejects.toThrow("Session-only secret #1 not found");
	});

	test("with secrets off the list still works but adding is refused", async () => {
		await session.dispose();
		const cwd = tempDir("omp-schedule-secrets-off-");
		const result = await createAgentSession({
			cwd,
			agentDir: getAgentDir(),
			settings: Settings.isolated({ "secrets.enabled": "off" }),
			sessionManager: SessionManager.inMemory(cwd),
			agentRegistry: new AgentRegistry(),
			disableExtensionDiscovery: true,
			enableLsp: false,
		});
		session = result.session;
		expect((await secrets()).canAdd).toBe(false);
		await expect(add(["api-key", VALUE])).rejects.toThrow("Secret protection is disabled");
	});
});

describe("the secrets method table", () => {
	test("exposes the three calls and classifies the list read-only", () => {
		const methods = createScheduleSecretsMethods();
		expect(Object.keys(methods).sort()).toEqual([
			"addNamedSecret",
			"cancelScheduledPrompt",
			"getScheduledPrompts",
			"getSecrets",
			"removeNamedSecret",
		]);
		expect(READ_ONLY_METHODS.getSecrets).toBe(true);
		expect(READ_ONLY_METHODS.addNamedSecret).toBeUndefined();
		expect(READ_ONLY_METHODS.removeNamedSecret).toBeUndefined();
	});
});
