/**
 * `/schedule` and `/secrets` wire calls and presentation text. Components and the
 * slash-command routes mutate through these functions; arg shapes match the
 * session methods positionally.
 *
 * A secret value is only ever an argument to `addNamedSecret`: no function here
 * keeps it, and the answer types carry references and metadata only.
 */

import type {
	AddNamedSecretResultDto,
	RemoveNamedSecretResultDto,
	ScheduledPromptCancelDto,
	ScheduledPromptDto,
	ScheduledPromptsDto,
	SecretsDto,
} from "#lib/wire/protocol";
import { pushNotice } from "./chat";
import { call } from "./transport";

/** Two largest whole units, e.g. `2h 30m`, `45m 10s`, `12s`. */
export function countdownText(ms: number): string {
	const total = Math.max(0, Math.ceil(ms / 1000));
	const days = Math.floor(total / 86_400);
	const hours = Math.floor((total % 86_400) / 3_600);
	const minutes = Math.floor((total % 3_600) / 60);
	const seconds = total % 60;
	const parts = [
		days > 0 ? `${days}d` : "",
		hours > 0 ? `${hours}h` : "",
		minutes > 0 ? `${minutes}m` : "",
		seconds > 0 ? `${seconds}s` : "",
	].filter(Boolean);
	if (parts.length === 0) return "0s";
	return parts.slice(0, 2).join(" ");
}

/** One line for a scheduled prompt's text, capped for a row. */
export function scheduledPreview(text: string, max = 140): string {
	const flat = text.replace(/\s+/g, " ").trim();
	const chars = Array.from(flat);
	return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : flat;
}

/** When a prompt sends: its clock time plus the remaining time, or `sending` once due. */
export function scheduledWhenText(dueAt: number, now: number): string {
	const remaining = dueAt - now;
	if (remaining <= 0) return "sending";
	const time = new Date(dueAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	return `${time} (in ${countdownText(remaining)})`;
}

/** A scheduled prompt row as the dialog draws it. */
export function scheduledPromptRow(
	prompt: ScheduledPromptDto,
	now: number,
): {
	id: number;
	when: string;
	preview: string;
} {
	return {
		id: prompt.id,
		when: scheduledWhenText(prompt.dueAt, now),
		preview: scheduledPreview(prompt.text),
	};
}

/** `@s:` reference for a saved secret. */
export function savedSecretLabel(id: string): string {
	return `@s:${id}`;
}

/** `#n` reference for a session-only secret. */
export function sessionSecretLabel(n: number): string {
	return `#${n}`;
}

/** The pending prompts of the attached session, soonest first. */
export async function loadScheduledPrompts(): Promise<ScheduledPromptsDto> {
	return (await call("getScheduledPrompts", [])) as ScheduledPromptsDto;
}

/** Cancel one prompt id or all pending prompts; answers how many were dropped. */
export async function cancelScheduledPrompt(
	target: number | "all",
): Promise<ScheduledPromptCancelDto> {
	return (await call("cancelScheduledPrompt", [target])) as ScheduledPromptCancelDto;
}

/** What `/schedule cancel` reports for an answer. */
export function scheduleCancelText(cancelled: number, target: number | "all"): string {
	if (target === "all") {
		return cancelled === 0
			? "No scheduled prompts to cancel."
			: `Cancelled ${cancelled} scheduled prompt${cancelled === 1 ? "" : "s"}.`;
	}
	return cancelled > 0
		? `Cancelled scheduled prompt #${target}.`
		: `No scheduled prompt #${target}; /schedule lists them.`;
}

/** `/schedule cancel <id>|all`: the terminal UI's status line, as a transcript notice. */
export function cancelScheduledFromCommand(target: number | "all"): void {
	void cancelScheduledPrompt(target)
		.then((result) => pushNotice("info", scheduleCancelText(result.cancelled, target)))
		.catch((err) => pushNotice("error", err instanceof Error ? err.message : String(err)));
}

/** Saved and session-only secret references of the attached session, never values. */
export async function loadSecrets(): Promise<SecretsDto> {
	return (await call("getSecrets", [])) as SecretsDto;
}

/**
 * Save a named secret and authorize it in this session. `overwrite` is only set
 * after the dialog's explicit replace confirmation; the answer is `exists` while
 * a different saved value holds the id.
 */
export async function addNamedSecret(
	name: string,
	value: string,
	overwrite = false,
): Promise<AddNamedSecretResultDto> {
	return (await call(
		"addNamedSecret",
		overwrite ? [name, value, { overwrite: true }] : [name, value],
	)) as AddNamedSecretResultDto;
}

/** Remove a saved secret by id or a session-only secret by `#n`. */
export async function removeNamedSecret(ref: string): Promise<RemoveNamedSecretResultDto> {
	return (await call("removeNamedSecret", [ref])) as RemoveNamedSecretResultDto;
}

/** What a removal reports. */
export function secretRemovedText(result: RemoveNamedSecretResultDto): string {
	if (result.removed === "session")
		return `Removed session-only secret ${sessionSecretLabel(result.n ?? 0)}.`;
	return `Removed ${savedSecretLabel(result.id ?? "")}.`;
}

/** `/secrets rm <name|#n>`: remove now, as the terminal UI does, and report in the transcript. */
export function removeSecretFromCommand(ref: string): void {
	void removeNamedSecret(ref)
		.then((result) => pushNotice("info", secretRemovedText(result)))
		.catch((err) => pushNotice("error", err instanceof Error ? err.message : String(err)));
}
