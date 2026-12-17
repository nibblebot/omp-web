/**
 * Header label of a thinking block: the plain `thinking` label, plus the
 * SDK-measured thinking time when there is one (`ThinkingContent.duration`).
 * A block cut off before its `thinking_end`, or recorded before the SDK
 * measured durations, reads plain `thinking`; one still streaming (`live`)
 * reads `thinking…` until its time arrives.
 */
import { formatDuration } from "../subagents/format";

export function thinkingHeader(duration: number | undefined, live = false): string {
	return duration === undefined || !Number.isFinite(duration) || duration <= 0
		? live
			? "thinking…"
			: "thinking"
		: `thinking · ${formatDuration(duration)}`;
}
