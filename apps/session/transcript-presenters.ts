/**
 * Extension transcript presenters (the SDK's `registerTranscriptPresenter`, gated by
 * `extensionRenderers.transcriptPresenters`) on the session wire. The SDK's TUI asks its
 * presenters how to draw each tool call, presented session message and todo reminder
 * (modes/interactive/transcript.tsx); the session asks the same questions about the same blocks
 * and ships the answers: live as `presentation` on the block's events, in history as the frame's
 * `presentations` map (lib/wire/protocol.ts `WirePresented`, `presentationKey`).
 *
 * No presenter registered, or the setting off, costs one empty array per presented event type.
 */

import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type {
	TranscriptBlock,
	TranscriptPresenter,
} from "@oh-my-pi/pi-coding-agent/extensibility/extensions/render-types";
import { cfgExtensionTranscriptPresenters } from "@oh-my-pi/pi-coding-agent/extensibility/settings";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session-events";
import {
	ASYNC_NOTIFY_MESSAGE_TYPE,
	LAUNCH_COMPLETION_MESSAGE_TYPE,
	LSP_LATE_DIAGNOSTIC_MESSAGE_TYPE,
	SKILL_PROMPT_MESSAGE_TYPE,
} from "@oh-my-pi/pi-coding-agent/session/transcript/messages";
import {
	messageBlock,
	onTranscriptPresentersChanged,
} from "@oh-my-pi/pi-coding-agent/session/transcript/transcript-presentation";
import {
	presentationKey,
	type WireSessionEvent,
	type WireTranscriptPresentation,
} from "#lib/wire/protocol";

/** The session's presenters in extension load order; none while the setting is off or no runner exists. */
export function sessionPresenters(
	session: Pick<AgentSession, "extensionRunner">,
): readonly TranscriptPresenter[] {
	return session.extensionRunner?.getTranscriptPresenters() ?? [];
}

/** A TspText (a string, or spans whose `t` carry the text) as plain text. */
function plainText(value: string | readonly { readonly t: string }[]): string {
	if (typeof value === "string") return value;
	let text = "";
	for (const span of value) text += span.t;
	return text;
}

/**
 * The presenters' answer for `block` as the wire carries it: the first answer other than
 * `undefined` wins (the TUI's `presentationOf`); `"full"` and no answer are undefined. The
 * runner already guards each presenter (a throw or a malformed answer is `"full"`) and copies
 * `compact` to plain data, so the answer is read as is.
 */
export function presentBlock(
	presenters: readonly TranscriptPresenter[],
	block: TranscriptBlock,
): WireTranscriptPresentation | undefined {
	for (const presenter of presenters) {
		const answer = presenter(block);
		if (answer === undefined) continue;
		if (answer === "full") return undefined;
		if (answer === "hidden" || answer === "compact") return answer;
		const compact: { label?: string; rows?: string[] } = {};
		if (answer.compact.label !== undefined) compact.label = plainText(answer.compact.label);
		const rows: string[] = [];
		for (const row of answer.compact.rows ?? []) {
			const text = plainText(row);
			if (text) rows.push(text);
		}
		if (rows.length > 0) compact.rows = rows;
		return { compact };
	}
	return undefined;
}

/** Custom message types the TUI draws as presented blocks (modes/interactive/messages.tsx `customFace`). */
const PRESENTED_CUSTOM_TYPES: Readonly<Record<string, true>> = {
	advisor: true,
	"async-result": true,
	[SKILL_PROMPT_MESSAGE_TYPE]: true,
	[LSP_LATE_DIAGNOSTIC_MESSAGE_TYPE]: true,
	[ASYNC_NOTIFY_MESSAGE_TYPE]: true,
	[LAUNCH_COMPLETION_MESSAGE_TYPE]: true,
};

/**
 * The `message` block of `message` when the TUI draws it as a presented block, else undefined:
 * a displayed custom (or legacy hook) message of a presented type (late diagnostics only with
 * files, as their face draws nothing otherwise), and every `!`/`$` run.
 */
export function presentedMessageBlock(message: AgentMessage): TranscriptBlock | undefined {
	switch (message.role) {
		case "bashExecution":
		case "pythonExecution":
			return messageBlock(message);
		case "custom":
		case "hookMessage": {
			if (!message.display || !PRESENTED_CUSTOM_TYPES[message.customType]) return undefined;
			if (message.customType === LSP_LATE_DIAGNOSTIC_MESSAGE_TYPE && !hasFiles(message.details))
				return undefined;
			return messageBlock(message);
		}
		default:
			return undefined;
	}
}

/** A late-diagnostics message's details name at least one file (its card draws nothing otherwise). */
function hasFiles(details: unknown): boolean {
	return (
		typeof details === "object" &&
		details !== null &&
		"files" in details &&
		Array.isArray(details.files) &&
		details.files.length > 0
	);
}

/** Per-process id of an `event` block (the TUI's `<type>:<n>`): event blocks exist only live. */
let nextEventId = 0;

/** Where the arguments of a call whose `tool_execution_end` is presented come from (the end event carries none). */
export type CallArgs = (toolCallId: string) => unknown;

function eventBlock(event: AgentSessionEvent, callArgs: CallArgs): TranscriptBlock | undefined {
	switch (event.type) {
		case "tool_execution_start":
			return {
				type: "toolCall",
				id: event.toolCallId,
				toolName: event.toolName,
				args: event.args,
				isError: false,
				isPartial: true,
			};
		case "tool_execution_end": {
			const result: { content?: unknown[]; details?: unknown } | undefined = event.result;
			return {
				type: "toolCall",
				id: event.toolCallId,
				toolName: event.toolName,
				args: callArgs(event.toolCallId),
				result: { content: result?.content ?? [], details: result?.details },
				isError: event.isError === true,
				isPartial: false,
			};
		}
		case "message_end":
			return presentedMessageBlock(event.message);
		case "todo_reminder":
			return {
				type: "event",
				id: `todo_reminder:${++nextEventId}`,
				event: {
					type: "todo_reminder",
					todos: event.todos,
					attempt: event.attempt,
					maxAttempts: event.maxAttempts,
				},
			};
		default:
			return undefined;
	}
}

/** Event types that carry a presented block (never `tool_execution_update`). */
const PRESENTED_EVENTS: Readonly<Record<string, true>> = {
	tool_execution_start: true,
	tool_execution_end: true,
	message_end: true,
	todo_reminder: true,
};

/**
 * `wire` (the slimmed form of `event`) with the presenters' `presentation` for the block the
 * event draws, or `wire` itself when the event draws none or no presenter changes how it is drawn.
 */
export function presentedWireEvent(
	session: Pick<AgentSession, "extensionRunner">,
	event: AgentSessionEvent,
	wire: WireSessionEvent,
	callArgs: CallArgs,
): WireSessionEvent {
	if (!PRESENTED_EVENTS[event.type]) return wire;
	const presenters = sessionPresenters(session);
	if (presenters.length === 0) return wire;
	const block = eventBlock(event, callArgs);
	if (block === undefined) return wire;
	const presentation = presentBlock(presenters, block);
	return presentation === undefined ? wire : { ...wire, presentation };
}

/** The arguments of tool call `toolCallId` in the latest assistant message that holds it, searched from the end. */
export function recordedCallArgs(messages: readonly AgentMessage[], toolCallId: string): unknown {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role !== "assistant") continue;
		for (const block of message.content)
			if (block.type === "toolCall" && block.id === toolCallId) return block.arguments;
	}
	return undefined;
}

/** A message's `presentations` entries (`presentationKey` to answer); undefined when it has none. */
export type MessagePresentations = (
	message: AgentMessage,
) => Record<string, WireTranscriptPresentation> | undefined;

/**
 * The history presentations of `messages` per message, or undefined when no presenter is
 * registered: an assistant message's tool calls (each with the last tool result recorded for it,
 * so a job's settled frame wins over its running start) and a presented message by its timestamp.
 */
export function historyPresentations(
	presenters: readonly TranscriptPresenter[],
	messages: readonly AgentMessage[],
): MessagePresentations | undefined {
	if (presenters.length === 0) return undefined;
	const results = new Map<string, Extract<AgentMessage, { role: "toolResult" }>>();
	for (const message of messages)
		if (message.role === "toolResult") results.set(message.toolCallId, message);
	return (message) => {
		let entries: Record<string, WireTranscriptPresentation> | undefined;
		if (message.role === "assistant") {
			for (const call of message.content) {
				if (call.type !== "toolCall") continue;
				const result = results.get(call.id);
				const presentation = presentBlock(presenters, {
					type: "toolCall",
					id: call.id,
					toolName: call.name,
					args: call.arguments,
					...(result ? { result: { content: result.content, details: result.details } } : {}),
					isError: result?.isError === true,
					isPartial: result === undefined,
				});
				if (presentation !== undefined)
					(entries ??= {})[presentationKey({ type: "toolCall", toolCallId: call.id })] =
						presentation;
			}
			return entries;
		}
		const block = presentedMessageBlock(message);
		if (block === undefined) return undefined;
		const presentation = presentBlock(presenters, block);
		if (presentation === undefined) return undefined;
		return {
			[presentationKey({ type: "message", timestamp: message.timestamp })]: presentation,
		};
	};
}

/** Delay that folds a burst of presenter changes (an extension reload registering several) into one resync. */
const PRESENTER_RESYNC_DELAY_MS = 25;

/**
 * Calls `resync` (a history reload to attached clients) whenever the session's presenter set
 * changes: the `extensionRenderers.transcriptPresenters` setting flips (any writer), an extension
 * registers or disposes a presenter, or an extension is suspended or resumed. Bursts coalesce,
 * and a change that leaves the set as it was (the setting turned on with none registered) does
 * not resync. Returns the unsubscribe.
 */
export function watchTranscriptPresenters(
	session: Pick<AgentSession, "extensionRunner" | "settings">,
	resync: () => void,
	delayMs = PRESENTER_RESYNC_DELAY_MS,
): () => void {
	let current = sessionPresenters(session);
	let timer: Timer | undefined;
	const check = (): void => {
		timer = undefined;
		const next = sessionPresenters(session);
		if (next.length === current.length && next.every((presenter, i) => presenter === current[i]))
			return;
		current = next;
		resync();
	};
	const schedule = (): void => {
		if (timer === undefined) timer = setTimeout(check, delayMs);
	};
	const unlisteners = [
		cfgExtensionTranscriptPresenters.listen(session.settings, schedule),
		onTranscriptPresentersChanged(schedule),
	];
	const runner = session.extensionRunner;
	if (runner) unlisteners.push(runner.onSuspensionChange(schedule));
	return () => {
		clearTimeout(timer);
		timer = undefined;
		for (const unlisten of unlisteners) unlisten();
	};
}
