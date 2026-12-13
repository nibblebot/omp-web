/**
 * Argument parsing for the web's local `/schedule` and `/secrets` routes.
 *
 * Both builtins are terminal-only in the SDK (their handlers are TUI-only), so the
 * browser owns their grammar. The terminal's `/secrets` accepts one token per
 * subcommand (a name with spaces is rejected there), and `/schedule cancel` takes
 * a bare or `#`-prefixed id or `all`; these parsers mirror those verdicts.
 * Scheduling a new prompt stays terminal-only, so any other `/schedule` text is
 * reported as unsupported instead of being sent to the model.
 */

export const SCHEDULE_USAGE = "Usage: /schedule [list] or /schedule cancel <id>|all.";
export const SECRETS_USAGE =
	"Usage: /secrets [list | add [name] | rm <name> | rm #<n>]. Values are entered in the dialog, never in the prompt.";

export type ScheduleCommand =
	| { kind: "list" }
	| { kind: "cancel"; target: number | "all" }
	| { kind: "usage"; message: string }
	/** A `when`/prompt form: scheduling a new prompt is terminal-only. */
	| { kind: "unsupported" };

/** Split into a lower-cased action and its single argument token; extra tokens count as `extra`. */
function verbs(args: string): { action: string; arg?: string; extra: boolean; tokens: number } {
	const words = args.trim() ? args.trim().split(/\s+/) : [];
	return {
		action: (words[0] ?? "").toLowerCase(),
		arg: words[1],
		extra: words.length > 2,
		tokens: words.length,
	};
}

export function scheduleDispatch(args: string): ScheduleCommand {
	const { action, arg, tokens } = verbs(args);
	if (tokens === 0 || (action === "list" && tokens === 1)) return { kind: "list" };
	if (action === "list") return { kind: "usage", message: SCHEDULE_USAGE };
	if (action === "cancel") {
		if (tokens !== 2 || arg === undefined) return { kind: "usage", message: SCHEDULE_USAGE };
		if (arg.toLowerCase() === "all") return { kind: "cancel", target: "all" };
		const match = /^#?(\d+)$/.exec(arg);
		if (!match) return { kind: "usage", message: SCHEDULE_USAGE };
		const id = Number(match[1]);
		if (!Number.isSafeInteger(id)) return { kind: "usage", message: SCHEDULE_USAGE };
		return { kind: "cancel", target: id };
	}
	return { kind: "unsupported" };
}

export type SecretsCommand =
	| { kind: "list" }
	| { kind: "add"; name?: string }
	| { kind: "remove"; ref: string }
	| { kind: "usage"; message: string };

export function secretsDispatch(args: string): SecretsCommand {
	const { action, arg, extra, tokens } = verbs(args);
	if (tokens === 0 || (action === "list" && tokens === 1)) return { kind: "list" };
	if (action === "list") return { kind: "usage", message: SECRETS_USAGE };
	if (action === "add") {
		if (extra) return { kind: "usage", message: SECRETS_USAGE };
		return tokens === 1 ? { kind: "add" } : { kind: "add", name: arg };
	}
	if (action === "rm") {
		if (extra || arg === undefined) return { kind: "usage", message: SECRETS_USAGE };
		return { kind: "remove", ref: arg };
	}
	return { kind: "usage", message: SECRETS_USAGE };
}
