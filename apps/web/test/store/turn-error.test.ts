/**
 * Live error and retry detail: an errored assistant message keeps its failure
 * layer, request id and support facts; a retry saga's failed attempts become
 * recovered notes when a retry succeeds, and its notices name the retry,
 * the recovery and the fallback reason.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { WireSessionEvent } from "#lib/wire/protocol";
import type { ChatItem } from "../../state";
import { setState, state } from "../../state";
import { createHistoryBuilder } from "../../chat/history-items";
import { applyEvent, resetChatIds } from "../../store/chat";

function ev(event: unknown): void {
	applyEvent(event as WireSessionEvent);
}

function assistantError(over: Record<string, unknown> = {}): WireSessionEvent {
	return {
		type: "message_end",
		message: {
			role: "assistant",
			content: [],
			stopReason: "error",
			timestamp: 1,
			...over,
		},
	} as unknown as WireSessionEvent;
}

function lastAssistant(): Extract<ChatItem, { kind: "assistant" }> {
	const item = state.items.findLast((candidate) => candidate.kind === "assistant");
	if (item?.kind !== "assistant") throw new Error("no assistant item");
	return item;
}

function lastNotice(): Extract<ChatItem, { kind: "notice" }> {
	const item = state.items.findLast((candidate) => candidate.kind === "notice");
	if (item?.kind !== "notice") throw new Error("no notice item");
	return item;
}

afterEach(() => {
	setState("items", []);
	setState("retryInfo", null);
	resetChatIds();
});

describe("live assistant error rows", () => {
	test("a harness failure keeps its label, message, HTTP status and request id", () => {
		ev(
			assistantError({
				errorMessage: "hook exploded",
				errorInternal: true,
				requestId: "req_9",
				errorStatus: 500,
			}),
		);
		expect(lastAssistant().error).toMatchObject({
			kind: "internal",
			label: "Agent run failed",
			message: "hook exploded",
			status: 500,
			requestId: "req_9",
		});
	});

	test("a provider failure carries its provider retry facts", () => {
		ev(
			assistantError({
				errorMessage: "overloaded",
				providerRetries: [
					{ at: 1, attempt: 1, maxAttempts: 2, status: 529, delayMs: 1000 },
					{ at: 2, attempt: 2, maxAttempts: 2, status: 529, delayMs: 2000 },
				],
				longestSilenceMs: 12_000,
			}),
		);
		expect(lastAssistant().error).toMatchObject({ providerRetries: 2, longestSilenceMs: 12_000 });
	});
});

describe("the retry saga in the transcript", () => {
	test("a retry that succeeds turns each failed attempt into a recovered note", () => {
		ev(assistantError({ errorMessage: "rate limited", errorStatus: 429 }));
		ev({
			type: "auto_retry_start",
			attempt: 1,
			maxAttempts: 5,
			delayMs: 1000,
			errorMessage: "rate limited",
			errorId: 1,
		});
		expect(state.retryInfo).toMatchObject({ attempt: 1, maxAttempts: 5 });
		ev({
			type: "auto_retry_end",
			success: true,
			attempt: 1,
			retryErrors: [
				{
					entryId: "e1",
					note: "rate-limited; waited; retried",
					retryRecovery: {
						kind: "auto-retry",
						status: "recovered",
						attempt: 1,
						recoveredAt: "2026-10-09T09:41:30Z",
						recovery: "wait",
						note: "rate-limited; waited; retried",
					},
				},
			],
		});
		expect(lastAssistant().error).toMatchObject({
			recovered: true,
			recoveryNote: "rate-limited; waited; retried",
		});
		expect(lastNotice()).toMatchObject({
			level: "info",
			message: "Retry 1 succeeded (rate-limited; waited; retried)",
		});
		expect(state.retryInfo).toBeNull();
	});

	test("a retry that gives up leaves the failure standing and counts the attempts", () => {
		ev(assistantError({ errorMessage: "first" }));
		ev({
			type: "auto_retry_start",
			attempt: 2,
			maxAttempts: 2,
			delayMs: 1000,
			errorMessage: "first",
		});
		ev({
			type: "auto_retry_end",
			success: false,
			attempt: 2,
			finalError: "still overloaded",
		});
		expect(lastAssistant().error?.recovered).toBeUndefined();
		expect(lastNotice()).toMatchObject({
			level: "error",
			message: "Retry failed after 2 attempts: still overloaded",
		});
	});

	test("a model fallback notice carries the decision-time reason", () => {
		ev({
			type: "retry_fallback_applied",
			from: "anthropic/claude",
			to: "openai/gpt-6",
			role: "default",
			reason: "Request failed: 429",
		});
		expect(lastNotice()).toMatchObject({
			level: "warning",
			message: "Model fallback: anthropic/claude → openai/gpt-6 (Request failed: 429)",
		});
	});
});

describe("stored transcripts", () => {
	function stored(over: Record<string, unknown> = {}): AgentMessage {
		return {
			role: "assistant",
			content: [],
			stopReason: "error",
			errorMessage: "boom",
			timestamp: 5,
			...over,
		} as unknown as AgentMessage;
	}

	test("a stored terminal error rebuilds the same row, request id included", () => {
		const built = createHistoryBuilder().append([
			stored({ requestId: "req_stored", errorFromAgentLoop: true }),
		]);
		expect(built.items[0]).toMatchObject({
			kind: "assistant",
			error: {
				kind: "agent-loop",
				label: "Turn stopped by the agent loop",
				message: "boom",
				requestId: "req_stored",
			},
		});
	});

	test("a stored attempt the retry recovered rebuilds as a recovered note", () => {
		const built = createHistoryBuilder().append([
			stored({
				retryRecovery: {
					kind: "auto-retry",
					status: "recovered",
					attempt: 1,
					recoveredAt: "2026-10-09T09:41:30Z",
					recovery: "credential",
					note: "rate-limited; switched account; retried",
				},
			}),
		]);
		expect(built.items[0]).toMatchObject({
			kind: "assistant",
			error: {
				recovered: true,
				recoveryNote: "rate-limited; switched account; retried",
			},
		});
	});

	test("a stored attempt a retry superseded rebuilds no row", () => {
		const built = createHistoryBuilder().append([
			stored({
				retryRecovery: {
					kind: "auto-retry",
					status: "superseded",
					attempt: 1,
					recovery: "plain",
					note: "error; retried",
				},
			}),
		]);
		expect(built.items[0]).toMatchObject({ kind: "assistant" });
		expect(built.items[0]).not.toHaveProperty("error");
	});
});
