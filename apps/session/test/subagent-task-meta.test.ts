/**
 * Durable Task metadata read back after a resume: the parent session file's
 * `task` tool results carry the model and fallback flag a finished agent ran on
 * (SDK 19.4.1 result rows), which live progress no longer has.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import type { SessionEntry } from "../session-entry";
import { persistedTaskMeta } from "../subagent-task-meta";

afterAll(cleanupTempDirs);

/** One persisted `task` tool-result line, as the session file records it. */
function taskResultLine(details: unknown): string {
	return JSON.stringify({
		message: {
			role: "toolResult",
			toolName: "task",
			toolCallId: "call_1",
			details,
		},
	});
}

async function readFileOf(lines: readonly string[]) {
	const file = join(tempDir("omp-task-meta-"), "session.jsonl");
	await writeFile(file, `${lines.join("\n")}\n`);
	return persistedTaskMeta({} as SessionEntry, file);
}

describe("persistedTaskMeta", () => {
	test("reads each agent's resolved model and fallback flag from its Task result", async () => {
		const metas = await readFileOf([
			taskResultLine({
				progress: [
					{
						id: "RetryAgent",
						resolvedModel: "openai/gpt-5",
						resolvedModelIsFallback: true,
					},
					{ id: "PlainAgent", resolvedModel: "anthropic/claude-sonnet-5-5" },
				],
				results: [
					{
						id: "RetryAgent",
						resolvedModel: "anthropic/claude-sonnet-5-5",
						resolvedModelIsFallback: false,
					},
				],
			}),
		]);
		// The result row is the final word over the progress row before it.
		expect(metas.get("RetryAgent")).toMatchObject({
			resolvedModel: "anthropic/claude-sonnet-5-5",
			resolvedModelIsFallback: false,
		});
		expect(metas.get("PlainAgent")).toMatchObject({
			resolvedModel: "anthropic/claude-sonnet-5-5",
		});
	});

	test("a progress-only row keeps its fallback flag", async () => {
		const metas = await readFileOf([
			taskResultLine({
				progress: [
					{ id: "WarmAgent", resolvedModel: "google/gemini-3", resolvedModelIsFallback: true },
				],
			}),
		]);
		expect(metas.get("WarmAgent")).toMatchObject({
			resolvedModel: "google/gemini-3",
			resolvedModelIsFallback: true,
		});
	});

	test("a row without model fields leaves them unset", async () => {
		const metas = await readFileOf([taskResultLine({ progress: [{ id: "Quiet" }] })]);
		expect(metas.get("Quiet")?.resolvedModel).toBeUndefined();
		expect(metas.get("Quiet")?.resolvedModelIsFallback).toBeUndefined();
	});
});
