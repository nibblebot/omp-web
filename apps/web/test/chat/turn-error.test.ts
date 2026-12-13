/**
 * The error row an assistant turn shows: which layer failed (provider request,
 * agent loop or the harness), its support facts (request id, HTTP status,
 * provider retries, longest stall), and how a retry saga recovered it.
 */
import { describe, expect, test } from "bun:test";
import type { AssistantMessage, AssistantRetryRecovery } from "@oh-my-pi/pi-ai";
import type { ChatItem, ToolItem } from "../../state";
import {
	retryEndNotice,
	retryFallbackNotice,
	TURN_ERROR_LABEL,
	turnErrorDetail,
	turnErrorKind,
	turnErrorMetaText,
	turnErrorNoteText,
} from "../../chat/turn-error";
import { isProseless } from "../../chat/tool-runs";
import { buildWaitRuns, type WaitFoldOptions } from "../../chat/wait-runs";

// The helper reads only the fields set here.
function message(over: Record<string, unknown> = {}): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		stopReason: "error",
		timestamp: 0,
		...over,
	} as unknown as AssistantMessage;
}

const RECOVERED: AssistantRetryRecovery = {
	kind: "auto-retry",
	status: "recovered",
	attempt: 1,
	recoveredAt: "2026-10-09T09:41:30Z",
	recovery: "model",
	note: "switched model; retried",
	supersededBy: { timestamp: 2, provider: "openai", model: "gpt-6" },
};

describe("turnErrorKind (failure layer)", () => {
	test("provider failures are the default; the harness and the agent loop have their own labels", () => {
		expect(TURN_ERROR_LABEL.provider).toBe("Provider request failed");
		expect(turnErrorKind({})).toBe("provider");
		expect(turnErrorKind({ errorInternal: true })).toBe("internal");
		expect(turnErrorKind({ errorFromAgentLoop: true })).toBe("agent-loop");
	});

	test("an agent-loop stop that also reports internal still reads as an agent-loop stop", () => {
		expect(turnErrorKind({ errorFromAgentLoop: true, errorInternal: true })).toBe("agent-loop");
	});
});

describe("turnErrorDetail", () => {
	test("a provider failure keeps its message, status, request id and provider retry facts", () => {
		const detail = turnErrorDetail(
			message({
				errorMessage: "  rate limited\r\nretry later  ",
				errorStatus: 429,
				requestId: " req_123 ",
				providerRetries: [{ at: 0, attempt: 1, maxAttempts: 3, delayMs: 500 }],
				longestSilenceMs: 42_000,
			}),
		);
		expect(detail).toMatchObject({
			kind: "provider",
			label: "Provider request failed",
			message: "rate limited\nretry later",
			status: 429,
			requestId: "req_123",
			providerRetries: 1,
			longestSilenceMs: 42_000,
		});
		expect(turnErrorMetaText(detail!)).toBe(
			"HTTP 429 · request req_123 · 1 provider retry · longest stall 42s",
		);
		expect(turnErrorNoteText(detail!)).toBeUndefined();
	});

	test("an internal failure says the agent run failed, not that the provider did", () => {
		const detail = turnErrorDetail(message({ errorMessage: "hook exploded", errorInternal: true }));
		expect(detail).toMatchObject({ kind: "internal", label: "Agent run failed" });
	});

	test("an agent-loop stop says the loop stopped the turn", () => {
		const detail = turnErrorDetail(
			message({ errorMessage: "unmet: todo", errorFromAgentLoop: true }),
		);
		expect(detail).toMatchObject({
			kind: "agent-loop",
			label: "Turn stopped by the agent loop",
		});
	});

	test("an error with no message draws the label alone", () => {
		const detail = turnErrorDetail(message({ errorMessage: "  " }));
		expect(detail?.message).toBe("");
		expect(turnErrorMetaText(detail!)).toBeUndefined();
	});

	test("a recovered attempt is a note: its provider label, the SDK recovery note and the new model", () => {
		const detail = turnErrorDetail(message({ errorMessage: "boom", retryRecovery: RECOVERED }));
		expect(detail).toMatchObject({
			recovered: true,
			recoveryNote: "switched model; retried",
			recoveredOn: "openai/gpt-6",
			label: "Provider request failed",
		});
		expect(turnErrorNoteText(detail!)).toBe(
			"Provider request failed · switched model; retried · recovered on openai/gpt-6",
		);
	});

	test("a superseded attempt shows nothing: an exhausted retry budget reports only its final error", () => {
		expect(
			turnErrorDetail(
				message({
					errorMessage: "boom",
					retryRecovery: { ...RECOVERED, status: "superseded" } as AssistantRetryRecovery,
				}),
			),
		).toBeUndefined();
	});

	test("non-error stops do not read as errors", () => {
		for (const stopReason of ["stop", "toolUse", "length", "aborted"]) {
			expect(turnErrorDetail(message({ stopReason }))).toBeUndefined();
		}
	});

	test("an error-only assistant draws, so the transcript never hides the failure", () => {
		const error = turnErrorDetail(message({ errorMessage: "boom" }));
		expect(isProseless({ kind: "assistant", id: 1, blocks: [], error: error! })).toBe(false);
	});
});

describe("an errored turn against folded wait runs", () => {
	const waitTool = (id: number): ToolItem => ({
		kind: "tool",
		id,
		toolCallId: `w${id}`,
		name: "wait",
		args: {},
		status: "done",
		output: "",
		details: { op: "wait", jobs: [] },
	});
	const options: WaitFoldOptions = {
		hideThinking: false,
		proseOnlyThinking: true,
		usageItems: new Set(),
		turnMeta: new Map(),
	};
	const failed: ChatItem = {
		kind: "assistant",
		id: 2,
		blocks: [],
		error: {
			kind: "provider",
			label: "Provider request failed",
			message: "boom",
		},
	};

	test("the error row ends the run instead of folding into it", () => {
		const runs = buildWaitRuns([waitTool(1), failed, waitTool(3)], options);
		expect(runs.get(1)?.items.map((item) => item.id)).toEqual([1]);
		expect(runs.get(3)?.items.map((item) => item.id)).toEqual([3]);
	});

	test("a prose-less, error-less assistant still folds (the contrast case)", () => {
		const runs = buildWaitRuns(
			[waitTool(1), { kind: "assistant", id: 2, blocks: [] }, waitTool(3)],
			options,
		);
		expect(runs.get(3)).toBe(runs.get(1));
	});
});

describe("retry notices", () => {
	test("a successful retry names the attempt and the recovery the SDK recorded", () => {
		expect(
			retryEndNotice({
				success: true,
				attempt: 2,
				retryErrors: [{ note: "error; retried" }, { note: "rate-limited; waited; retried" }],
			}),
		).toEqual({ level: "info", message: "Retry 2 succeeded (rate-limited; waited; retried)" });
		expect(retryEndNotice({ success: true, attempt: 1 })).toEqual({
			level: "info",
			message: "Retry 1 succeeded",
		});
	});

	test("a failed retry counts every attempt and carries the final error", () => {
		expect(retryEndNotice({ success: false, attempt: 1, finalError: "overloaded" })).toEqual({
			level: "error",
			message: "Retry failed after 1 attempt: overloaded",
		});
		expect(retryEndNotice({ success: false, attempt: 3 })).toEqual({
			level: "error",
			message: "Retry failed after 3 attempts: unknown error",
		});
	});

	test("a model fallback shows the decision-time reason", () => {
		expect(
			retryFallbackNotice({
				from: "anthropic/claude",
				to: "openai/gpt-6",
				reason: "Request failed: 429",
			}),
		).toEqual({
			level: "warning",
			message: "Model fallback: anthropic/claude → openai/gpt-6 (Request failed: 429)",
		});
		expect(retryFallbackNotice({ from: "a/one", to: "b/two", reason: "   " })).toEqual({
			level: "warning",
			message: "Model fallback: a/one → b/two",
		});
	});
});
