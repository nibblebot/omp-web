/**
 * Stop on a turn the session withdrew (Esc before any output): the abort answer carries the
 * turn's prompt, which returns to the composer ahead of anything typed or attached since Enter.
 * A normal stop answers nothing and leaves the composer alone.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ClientCommand, ImageArg } from "#lib/wire/protocol";
import { connect, promptInsert, setPromptInsert, setState } from "../../state";
import { registerComposerContent, type ComposerContent } from "../../store/drafts";
import { stopTurn } from "../../store/chat";
import { rejectPendingCalls } from "../../store/transport";
import {
	FakeWebSocket,
	callResult,
	dispatch,
	flushMicrotasks,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
} from "../web.testkit";

function callsTo(method: string): Extract<ClientCommand, { type: "call" }>[] {
	return posted.filter(
		(c): c is Extract<ClientCommand, { type: "call" }> => c.type === "call" && c.method === method,
	);
}

/** Answer the pending Stop with the row's answer (none on a normal stop). */
async function answerAbort(data: unknown): Promise<void> {
	await flushMicrotasks();
	const [cmd] = callsTo("abort");
	expect(cmd).toBeDefined();
	dispatch(callResult(cmd!.id, data));
	await flushMicrotasks();
}

const image = (data: string): ImageArg => ({ type: "image", data, mimeType: "image/png" });
const typedFile = { id: "att-typed", name: "typed.txt", size: 5, text: "typed" };
let draft: ComposerContent;
let unregister: () => void;

beforeEach(() => {
	installTransportStubs();
	connect();
	FakeWebSocket.instances.at(-1)!.onopen?.();
	posted.length = 0;
	setState({ streaming: true, readyAt: 1, toasts: [] });
	setPromptInsert(null);
	draft = { text: "", images: [], files: [] };
	unregister = registerComposerContent(() => draft);
});

afterEach(() => {
	unregister();
	setPromptInsert(null);
	setState({ toasts: [], readyAt: undefined });
	rejectPendingCalls(new Error("test teardown"));
	restoreBrowserGlobals();
});

describe("Stop withdrawal", () => {
	test("puts the withdrawn prompt back ahead of the draft typed since Enter", async () => {
		draft = { text: "typed since", images: [image("dHlwZWQ=")], files: [typedFile] };
		const done = stopTurn();
		await answerAbort({
			withdrawn: true,
			editorText: "the question",
			editorImages: [image("cXVlc3Rpb24=")],
		});
		await done;
		expect(promptInsert()).toEqual({
			text: "the question\ntyped since",
			images: [image("cXVlc3Rpb24="), image("dHlwZWQ=")],
			files: [typedFile],
			replace: true,
		});
	});

	test("a file inlined in the withdrawn prompt comes back as a chip", async () => {
		const done = stopTurn();
		await answerAbort({
			withdrawn: true,
			editorText: 'the question\n\n<file path="notes.txt">\nfile body\n</file>',
		});
		await done;
		const insert = promptInsert();
		expect(insert?.text).toBe("the question");
		expect(insert?.files).toEqual([
			{ id: expect.any(String), name: "notes.txt", size: 9, text: "file body" },
		]);
		expect(insert?.replace).toBe(true);
	});

	test("a normal stop answers nothing and leaves the draft alone", async () => {
		draft = { text: "still mine", images: [], files: [] };
		const done = stopTurn();
		await answerAbort(undefined);
		await done;
		expect(promptInsert()).toBeNull();
	});

	test("a withdrawal with no prompt (continue shortcut) leaves the composer alone", async () => {
		const done = stopTurn();
		await answerAbort({ withdrawn: true });
		await done;
		expect(promptInsert()).toBeNull();
	});
});
