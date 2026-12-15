/**
 * The TUI's bash frame facts for a card drawn the way the TUI draws it (`display.shellVisualization`
 * on): the footer's run time against the call's timeout and a failed run's exit code, which the
 * TUI shows in place of the model-facing `[took …]` and `[exit code N]` notices at the end of the
 * output (pi-coding-agent `ui/tools/bash.tsx`: `footerStats`, `stripNotices`).
 */

/** The facts of a bash result's details the frame reads (the SDK's `BashToolDetails`). */
interface BashRunDetails {
	exitCode: number | undefined;
	timeoutSeconds: number | undefined;
	timeoutDisabled: boolean;
	wallTimeMs: number | undefined;
	/** The session appended a `[took …]` notice (it does from a second of run time). */
	wallTimeNoticeEmitted: boolean;
}

/** What the footer of a settled run shows. */
export interface BashRunFoot {
	/** `6.1s/5m`: the run time against the timeout (`disabled` when the call had none). */
	time?: string;
	/** A failed run's exit code. */
	exitCode?: number;
}

function runDetails(details: unknown): BashRunDetails {
	const record =
		typeof details === "object" && details !== null ? (details as Record<string, unknown>) : {};
	const number = (key: string): number | undefined => {
		const value = record[key];
		return typeof value === "number" && Number.isFinite(value) ? value : undefined;
	};
	return {
		exitCode: number("exitCode"),
		timeoutSeconds: number("timeoutSeconds"),
		timeoutDisabled: record.timeoutDisabled === true,
		wallTimeMs: number("wallTimeMs"),
		wallTimeNoticeEmitted: record.wallTimeNoticeEmitted !== false,
	};
}

/** `850ms`, `1.5s`, `30.0s`, `5m`, `2m30s`, `1h5m`: a duration as the TUI's bash footer writes it (`shortDuration`). */
export function formatRunDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "0ms";
	if (ms < 1000) return `${Math.floor(ms)}ms`;
	if (ms < 60_000) {
		const tenths = Math.round(ms / 100);
		return tenths < 600 ? `${(tenths / 10).toFixed(1)}s` : "1m";
	}
	if (ms < 3_600_000) {
		const mins = Math.floor(ms / 60_000);
		const secs = Math.floor((ms % 60_000) / 1000);
		return secs > 0 ? `${mins}m${secs}s` : `${mins}m`;
	}
	const hours = Math.floor(ms / 3_600_000);
	const mins = Math.floor((ms % 3_600_000) / 60_000);
	return mins > 0 ? `${hours}h${mins}m` : `${hours}h`;
}

/** `text` without the last `notice` and the line breaks around it, trimmed at the end (the SDK's `stripTrailingNotice`). */
function stripTrailingNotice(text: string, notice: string): string {
	let start = text.lastIndexOf(notice);
	if (start === -1) return text;
	let end = start + notice.length;
	if (text[start - 1] === "\n") start -= 1;
	if (text[end] === "\n") end += 1;
	return (text.slice(0, start) + text.slice(end)).trimEnd();
}

/**
 * A bash result's output without the `[exit code N]` and `[took X.XXs]` notices the session appends
 * for the model; the footer shows both. Running output and output without them come back as they are.
 */
export function bashRunOutput(output: string, details: unknown): string {
	const facts = runDetails(details);
	let text = output;
	if (facts.exitCode !== undefined)
		text = stripTrailingNotice(text, `[exit code ${facts.exitCode}]`);
	if (facts.wallTimeMs !== undefined && facts.wallTimeNoticeEmitted)
		text = stripTrailingNotice(text, `[took ${(facts.wallTimeMs / 1000).toFixed(2)}s]`);
	return text;
}

/** The footer of a settled run: its time against the timeout and, when it failed, its exit code. */
export function bashRunFoot(details: unknown): BashRunFoot {
	const facts = runDetails(details);
	const timeout = facts.timeoutDisabled
		? "disabled"
		: facts.timeoutSeconds === undefined
			? undefined
			: formatRunDuration(facts.timeoutSeconds * 1000);
	return {
		...(facts.wallTimeMs === undefined
			? {}
			: {
					time:
						timeout === undefined
							? formatRunDuration(facts.wallTimeMs)
							: `${formatRunDuration(facts.wallTimeMs)}/${timeout}`,
				}),
		...(facts.exitCode !== undefined && facts.exitCode !== 0 ? { exitCode: facts.exitCode } : {}),
	};
}

/** The timeout a running call asked for (`timeout`, seconds), as the footer writes it after the live clock. */
export function bashRequestedTimeout(args: unknown): string | undefined {
	const timeout =
		typeof args === "object" && args !== null
			? (args as Record<string, unknown>).timeout
			: undefined;
	if (typeof timeout !== "number" || !Number.isFinite(timeout)) return undefined;
	return timeout === 0 ? "disabled" : formatRunDuration(timeout * 1000);
}
