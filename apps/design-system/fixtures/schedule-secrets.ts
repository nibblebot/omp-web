import type {
	AddNamedSecretResultDto,
	RemoveNamedSecretResultDto,
	ScheduledPromptCancelDto,
	ScheduledPromptsDto,
	SecretsDto,
} from "#lib/wire/protocol";
import type { CallHandlers } from "../session";
import { FIXTURE_NOW } from "./session";

const MINUTE = 60_000;

/**
 * Pending `/schedule` prompts for the stories and the demo. Due times are built
 * from the moment the answer is made, so countdowns start sensible rather than
 * showing a past date from a fixed fixture clock.
 */
export function scheduledPromptsFixture(now = Date.now()): ScheduledPromptsDto {
	return {
		now,
		prompts: [
			{
				id: 1,
				text: "Run the focused test suite and summarize any failures",
				dueAt: now + 42 * MINUTE,
				createdAt: now - 3 * MINUTE,
			},
			{
				id: 2,
				text: "Check the release notes for the SDK bump and flag follow-ups",
				dueAt: now + 3 * 60 * MINUTE + 12 * MINUTE,
				createdAt: now - 10 * MINUTE,
			},
		],
	};
}

/** Saved and session-only secret references; never a value. */
export const secretsFixture: SecretsDto = {
	saved: [
		{
			id: "stripe-api-key",
			createdAt: FIXTURE_NOW - 86_400_000,
			updatedAt: FIXTURE_NOW - 3_600_000,
		},
		{ id: "npm-token", createdAt: FIXTURE_NOW - 172_800_000, updatedAt: FIXTURE_NOW - 7_200_000 },
	],
	session: [{ n: 1 }],
	encrypted: true,
	canAdd: true,
};

/** The same references with the OS keychain unavailable, as the dialog warns. */
export const secretsUnsealedFixture: SecretsDto = { ...secretsFixture, encrypted: false };

/** The canonical `@s:` id the session's save path derives for a typed name. */
function canonicalSecretId(raw: string): string {
	return raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/-{2,}/g, "-")
		.replace(/^[-._]+|[-._]+$/g, "")
		.slice(0, 64);
}

/**
 * In-memory `/schedule` and `/secrets` answers for a story or the demo. The
 * handlers are closures over one copy, so a cancel, add or removal shows on the
 * dialog's next load; a value only ever arrives as an `addNamedSecret` argument.
 */
export function scheduleSecretCalls(
	options: { secrets?: SecretsDto; prompts?: ScheduledPromptsDto } = {},
): CallHandlers {
	let secrets: SecretsDto = {
		...structuredClone(options.secrets ?? secretsFixture),
		saved: [...(options.secrets ?? secretsFixture).saved],
		session: [...(options.secrets ?? secretsFixture).session],
	};
	let prompts = [...(options.prompts ?? scheduledPromptsFixture()).prompts];
	return {
		getScheduledPrompts: () => ({ prompts, now: Date.now() }),
		cancelScheduledPrompt: (args): ScheduledPromptCancelDto => {
			const target = args[0];
			const before = prompts.length;
			if (target === "all") prompts = [];
			else if (typeof target === "number")
				prompts = prompts.filter((prompt) => prompt.id !== target);
			return { cancelled: before - prompts.length };
		},
		getSecrets: () => ({ ...secrets, saved: [...secrets.saved], session: [...secrets.session] }),
		addNamedSecret: (args): AddNamedSecretResultDto => {
			const id = canonicalSecretId(String(args[0] ?? ""));
			const value = String(args[1] ?? "");
			const overwrite = (args[2] as { overwrite?: unknown } | undefined)?.overwrite === true;
			if (!overwrite && secrets.saved.some((secret) => secret.id === id)) {
				return { status: "exists", id };
			}
			const now = Date.now();
			const existing = secrets.saved.find((secret) => secret.id === id);
			secrets = {
				...secrets,
				saved: [
					...(existing === undefined
						? secrets.saved
						: secrets.saved.filter((secret) => secret.id !== id)),
					{ id, createdAt: existing?.createdAt ?? now, updatedAt: now },
				],
			};
			return { status: "saved", id, active: value.length > 0, encrypted: secrets.encrypted };
		},
		removeNamedSecret: (args): RemoveNamedSecretResultDto => {
			const ref = String(args[0] ?? "");
			const numbered = /^#(\d+)$/.exec(ref);
			if (numbered) {
				const n = Number(numbered[1]);
				secrets = {
					...secrets,
					session: secrets.session.filter((secret) => secret.n !== n),
				};
				return { removed: "session", n };
			}
			const id = canonicalSecretId(ref);
			secrets = { ...secrets, saved: secrets.saved.filter((secret) => secret.id !== id) };
			return { removed: "saved", id };
		},
	};
}
