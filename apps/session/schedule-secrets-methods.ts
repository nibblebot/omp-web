/**
 * `/schedule` and `/secrets` session methods: the terminal UI's two builtins over the
 * SDK's `PromptScheduler` and secret APIs, as browser calls.
 *
 * - `getScheduledPrompts` / `getSecrets` change nothing (READ_ONLY_METHODS); the other
 *   three are mutations, so the session broadcasts state after them as for any mutation.
 * - A cancelled prompt is dropped from the scheduler's persisted snapshot; the SDK owns
 *   delivery and the reload on resume/branch.
 * - A secret value enters here and never leaves: listings carry references and metadata
 *   only, and an add answer carries the canonical id, never the value or its placeholder.
 */

import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { isUnsafeSecretName } from "@oh-my-pi/pi-coding-agent/secrets/detect";
import { normalizeSecretId } from "@oh-my-pi/pi-coding-agent/secrets/id";
import {
	cfgSecretsEnabled,
	isSecretsPasteEnabled,
} from "@oh-my-pi/pi-coding-agent/secrets/settings";
import type {
	AddNamedSecretResultDto,
	RemoveNamedSecretResultDto,
	ScheduledPromptCancelDto,
	ScheduledPromptsDto,
	SecretsDto,
} from "#lib/wire/protocol";
import type { SessionEntry } from "./session-entry";

type ScheduleSecretMethod = (entry: SessionEntry, args: unknown[]) => Promise<unknown>;

/** The session's pending scheduled prompts, soonest first, with the session clock the browser counts from. */
export function scheduledPromptsReply(session: AgentSession): ScheduledPromptsDto {
	return {
		prompts: session.scheduledPrompts.prompts.map((prompt) => ({
			id: prompt.id,
			text: prompt.text,
			dueAt: prompt.dueAt,
			createdAt: prompt.createdAt,
		})),
		now: Date.now(),
	};
}

/** Cancel prompt `id`, or every pending prompt ("all"); answers how many were dropped. */
export function cancelScheduledPrompt(
	session: AgentSession,
	target: unknown,
): ScheduledPromptCancelDto {
	const scheduler = session.scheduledPrompts;
	if (target === "all") return { cancelled: scheduler.cancelAll() };
	if (typeof target !== "number" || !Number.isSafeInteger(target) || target < 0) {
		throw new Error('A scheduled prompt id or "all" is required');
	}
	return { cancelled: scheduler.cancel(target) ? 1 : 0 };
}

/**
 * Arm the session's scheduler. The SDK's host contract: only a host that can show the
 * turn starts timers, so a headless resume never fires overdue prompts. The web session
 * shows every turn in the transcript, so scheduled prompts follow a session resumed here.
 */
export function startScheduledPrompts(
	session: Partial<Pick<AgentSession, "scheduledPrompts">>,
): void {
	// Sessions built by tests and other partial doubles may omit it; the real AgentSession always has one.
	session.scheduledPrompts?.start();
}

/** Saved and session-only secret references, never values. */
export async function secretsReply(session: AgentSession): Promise<SecretsDto> {
	const store = await session.userSecretStore;
	const sessionSecrets = (session.obfuscator?.getNamedSecrets() ?? [])
		.filter((entry) => entry.ephemeral && entry.n !== undefined)
		.sort((a, b) => (a.n ?? 0) - (b.n ?? 0))
		.map((entry) => ({ n: entry.n! }));
	return {
		saved: store.listMeta().map(({ id, createdAt, updatedAt }) => ({ id, createdAt, updatedAt })),
		session: sessionSecrets,
		encrypted: store.encrypted,
		canAdd: isSecretsPasteEnabled(cfgSecretsEnabled.get(session.settings)),
	};
}

/** Validate and canonicalize a name the way the SDK's `/secrets add` does. */
function secretIdOrThrow(rawName: string): string {
	const id = normalizeSecretId(rawName);
	if (!id || isUnsafeSecretName(rawName, "")) throw new Error("Invalid or unsafe secret name.");
	return id;
}

/**
 * `/secrets add <name>`: validate, save in `agent.db` (or the OS-sealed vault), then
 * authorize the value in the live session. An existing different value answers
 * `exists` until the caller passes `overwrite: true`, so a browser never replaces a
 * saved secret without an explicit confirmation.
 */
export async function addNamedSecret(
	session: AgentSession,
	args: readonly unknown[],
): Promise<AddNamedSecretResultDto> {
	const rawName = args[0];
	const value = args[1];
	if (typeof rawName !== "string" || typeof value !== "string") {
		throw new Error("A secret name and value are required.");
	}
	const id = secretIdOrThrow(rawName);
	if (value.length === 0) throw new Error("A secret value cannot be empty.");
	if (id === normalizeSecretId(value) || isUnsafeSecretName(rawName, value)) {
		throw new Error("The name resembles a secret value. Choose a different name.");
	}
	if (!isSecretsPasteEnabled(cfgSecretsEnabled.get(session.settings))) {
		throw new Error("Secret protection is disabled. Change secrets.enabled to add a secret.");
	}
	const overwrite = (args[2] as { overwrite?: unknown } | undefined)?.overwrite === true;
	const store = await session.userSecretStore;
	if (!overwrite && store.has(id) && store.get(id) !== value) return { status: "exists", id };
	store.set(id, value);
	try {
		await session.registerNamedSecret(id, value);
	} catch {
		return { status: "saved", id, active: false, encrypted: store.encrypted };
	}
	return { status: "saved", id, active: true, encrypted: store.encrypted };
}

/**
 * `/secrets rm <name>` or `rm #<n>`: session-only secrets by their number, saved ones
 * by id. Removing a saved secret also drops it from this session's authorized values,
 * as the terminal UI does.
 */
export async function removeNamedSecret(
	session: AgentSession,
	ref: unknown,
): Promise<RemoveNamedSecretResultDto> {
	if (typeof ref !== "string" || ref.trim().length === 0) {
		throw new Error("A secret name or #<n> is required.");
	}
	const numbered = /^#(\d+)$/.exec(ref.trim());
	if (numbered) {
		const n = Number(numbered[1]);
		const obfuscator = session.obfuscator;
		const entry = obfuscator
			?.getNamedSecrets()
			.find((secret) => secret.ephemeral && secret.n === n);
		if (!obfuscator || !entry) throw new Error(`Session-only secret #${n} not found.`);
		obfuscator.removeNamedSecret(entry.id);
		return { removed: "session", n };
	}
	const id = secretIdOrThrow(ref.trim());
	const store = await session.userSecretStore;
	if (!store.delete(id)) throw new Error("Saved secret not found.");
	session.obfuscator?.removeNamedSecret(id);
	return { removed: "saved", id };
}

export function createScheduleSecretsMethods(): Record<string, ScheduleSecretMethod> {
	return {
		getScheduledPrompts: async (entry) => scheduledPromptsReply(entry.session),
		cancelScheduledPrompt: async (entry, args) => cancelScheduledPrompt(entry.session, args[0]),
		getSecrets: async (entry) => secretsReply(entry.session),
		addNamedSecret: async (entry, args) => addNamedSecret(entry.session, args),
		removeNamedSecret: async (entry, args) => removeNamedSecret(entry.session, args[0]),
	};
}
