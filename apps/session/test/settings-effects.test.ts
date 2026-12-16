import { describe, expect, test } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import type { TodoPhase } from "@oh-my-pi/pi-coding-agent/tools/details/todo";
import { applySettingSideEffects } from "../settings-effects";

const PHASES: TodoPhase[] = [{ name: "Work", tasks: [{ content: "Ship it", status: "pending" }] }];

function fakeSession(backend?: string) {
	const calls: string[] = [];
	const synced: Array<{ backend: string; phases: TodoPhase[] }> = [];
	const settings = Settings.isolated(backend === undefined ? {} : { todo: { backend } });
	return {
		calls,
		synced,
		session: {
			settings,
			getTodoPhases: () => PHASES,
			extensionRunner: {
				syncTodoBackend: (name: string, phases: TodoPhase[]) => {
					synced.push({ backend: name, phases });
				},
			},
			settleMemoryBackend: async () => {
				calls.push("settleMemoryBackend");
			},
		},
	};
}

describe("applySettingSideEffects", () => {
	test("a memory backend edit waits for the SDK-owned transition", async () => {
		const { calls, session } = fakeSession();
		await applySettingSideEffects(session, "memory.backend");
		expect(calls).toEqual(["settleMemoryBackend"]);
	});

	test("a default thinking level edit leaves the attached session alone", async () => {
		const { calls, session } = fakeSession();
		await applySettingSideEffects(session, "defaultThinkingLevel");
		expect(calls).toEqual([]);
	});

	test("an unrelated edit has no side effect", async () => {
		const { calls, synced, session } = fakeSession("kata");
		await applySettingSideEffects(session, "steeringMode");
		expect(calls).toEqual([]);
		expect(synced).toEqual([]);
	});

	test("selecting an extension todo backend hands it the current list at once", async () => {
		const { synced, session } = fakeSession("kata");
		await applySettingSideEffects(session, "todo.backend");
		expect(synced).toEqual([{ backend: "kata", phases: PHASES }]);
	});

	test("going back to the native todo list sends nothing", async () => {
		const { synced, session } = fakeSession("native");
		await applySettingSideEffects(session, "todo.backend");
		expect(synced).toEqual([]);
	});
});
