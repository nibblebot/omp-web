/**
 * Regression guard for the session's terminal-global bootstrap: the web host
 * runs the pinned SDK in-process with a browser UI context and no TUI, so
 * nothing else starts the SDK's theme service or silences its terminal
 * notifications. apps/session/sdk-tui-globals.ts (called once at boot by
 * index.ts) does, and the ask tool is the case that regressed: AskTool.execute
 * reads the theme's symbols for its "Done selecting" row before it opens any
 * dialog (SDK 19.0 failed the call with `undefined is not an object (evaluating
 * 'theme.status')` before the theme loaded), and its waiting notification writes
 * OSC bytes to stdout, which this session reserves for OMP_SESSION| contract lines.
 *
 * The ask tool's dialog must reach whichever browser is attached. Production
 * browsers ride the callback pair as virtual streams (apps/session/session-control.ts
 * `browserStreamCount`, wired into ui-context by index.ts), which the session's
 * local `/ws` consumer set never sees, so presence and delivery are covered
 * over a local stream, over the callback pair alone, and with nothing attached
 * (the form waits: a browser that attaches later is primed with it and answers
 * it, and the last tab closing does not end it). This file runs the real pinned
 * AskTool against the session's browser UI context with a frame tap playing the
 * browser: it answers the `formDialog` ui_request exactly like index.ts's
 * ui_response dispatch.
 *
 * The same tool call then covers the form dialog's contract: the structured form on the
 * wire, the SDK's answer text and details, notes on chosen options, a `<booldeck>` deck,
 * cancel, the timeout submitting the defaults, an invalid answer, Stop, priming a late
 * client, a message sent instead of answering (the browsers' `ui_given` reports reach the
 * model through the SDK's `onAbandon`), and a collab guest walking the form.
 *
 * initSdkTuiGlobals is idempotent and the SDK's theme service has no reset, so
 * each test calls it in its own setup; only the process globals this file owns
 * (PI_NOTIFICATIONS, the frame tap, its own consumer) are restored, in afterAll.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import { elicitHandler } from "@oh-my-pi/pi-coding-agent/mcp/elicitation";
import type { MCPElicitRequest } from "@oh-my-pi/pi-coding-agent/mcp/protocol";
import { AskTool } from "@oh-my-pi/pi-coding-agent/tools/ask";
import { defaultFormData, formAnswers } from "@oh-my-pi/pi-coding-agent/tools/html-form/data";
import { parseHtmlForm } from "@oh-my-pi/pi-coding-agent/tools/html-form/parse";
import type { AskToolDetails } from "@oh-my-pi/pi-coding-agent/tools/details/ask";
import { formFields, type UiFormParams } from "#lib/wire/ask-form";
import { initSdkTuiGlobals } from "../sdk-tui-globals";
import {
	buildUiContext,
	cancelEntryUiRequests,
	hasBrowserUiClient,
	pendingUiRequestFrames,
	receiveUiGiven,
	rejectStreamUiRequests,
	setCallbackBrowserStreamCount,
} from "../ui-context";
import { setOnFrameTap, streams, type ClientConsumer } from "../client-delivery";
import type { CollabUiRequestDraft } from "@oh-my-pi/pi-coding-agent/collab/protocol";
import type { CollabHostAdapter } from "../collab-host";
import type { SessionEntry } from "../session-entry";

// initSdkTuiGlobals sets PI_NOTIFICATIONS=off process-globally (the session's
// own boot call). `bun run test:isolated` runs every file in one process, so
// hand back the value this file found instead of leaking suppression into the
// files that run after it.
const originalNotifications = process.env.PI_NOTIFICATIONS;

// Settings.init is process-global and idempotent; in-memory settings touch no
// disk (same convention as daemon-broker.test.ts). The returned instance is the
// session's settings layer the tool call reads.
const settings = await Settings.init({ inMemory: true });

/** Only the SessionEntry fields buildUiContext reaches (handle/cwd/collab/pending map). */
const entry = {
	handle: "s1",
	cwd: process.cwd(),
	collab: { adapter: null as CollabHostAdapter | null },
	pendingUiRequests: new Map(),
} as unknown as SessionEntry;

/** The local /ws consumer stand-in: webUiRequest targets a socket attached to s1. */
const consumer = {
	id: 1,
	ws: { readyState: 1, getBufferedAmount: () => 0, send: () => 1, close: () => {} } as never,
	attached: "s1",
	lastSendAt: 0,
} as ClientConsumer;

const originalStdoutWrite = process.stdout.write;

/** Field indices: store 0, checks 1, days 2, notes 3. */
const ASK_FORM_HTML = `<form>
  <input type="hidden" name="source" value="ui">
  <p>Pick a store?</p>
  <label><input type="radio" name="store" value="sqlite" checked> SQLite</label>
  <label><input type="radio" name="store" value="redis"> Redis</label>
  <fieldset>
    <legend>Checks</legend>
    <label><input type="checkbox" name="checks" value="types" checked> types</label>
    <label><input type="checkbox" name="checks" value="lint"> lint</label>
    <label><input type="checkbox" name="checks" value="test"> test</label>
  </fieldset>
  <label>Days <input type="number" name="days" value="30" min="1" max="90"></label>
  <label>Notes <textarea name="notes" rows="3">hello</textarea></label>
</form>`;

const form = parseHtmlForm(ASK_FORM_HTML);

/** The browser submitting the form with these answers (a Redis pick and a longer lifetime). */
const SUBMIT_REDIS = {
	kind: "submit",
	answers: [
		{ kind: "choice", index: 0, checked: [1] },
		{ kind: "choice", index: 1, checked: [0, 2] },
		{ kind: "text", index: 2, text: "45" },
		{ kind: "text", index: 3, text: "see you" },
	],
};

/** What the SDK reports for SUBMIT_REDIS. */
const REDIS_DATA = {
	source: "ui",
	store: "redis",
	checks: ["types", "test"],
	days: 45,
	notes: "see you",
};

/** The ui_request params the tool puts on the wire for the form (the AskBar's contract). */
let capturedForm: UiFormParams | undefined;
/** Every dialog method the browser was asked, in order. */
let methodsSeen: string[] = [];
/** Settles when the browser sees the `formDialog` request: the dialog opens after its pictures load. */
let presented = Promise.withResolvers<void>();

/** Leave a `formDialog` unanswered: the browser is still deciding. */
const HOLD = Symbol("hold");
type Responder = (params: UiFormParams) => unknown;
let respond: Responder = () => SUBMIT_REDIS;

/**
 * Play the browser: answer a `formDialog` ui_request the way index.ts's
 * ui_response dispatch does (drop the pending entry, resolve its promise with
 * the raw answer the web form would submit; `undefined` is a cancel). broadcastTo
 * taps every frame whether or not local streams are attached, the same seam
 * index.ts uses to mirror frames to the callback pair's browsers (and the fleet's
 * control stream), so the form is only answered while a browser is present.
 */
const answerFormAsBrowser: NonNullable<Parameters<typeof setOnFrameTap>[0]> = (frame) => {
	if (frame.type !== "ui_request") return;
	methodsSeen.push(frame.method);
	if (frame.method !== "formDialog") return;
	capturedForm = frame.params as UiFormParams;
	presented.resolve();
	const answer = respond(capturedForm);
	if (answer === HOLD || !hasBrowserUiClient(entry)) return;
	const pending = entry.pendingUiRequests.get(frame.id);
	if (!pending) return;
	entry.pendingUiRequests.delete(frame.id);
	pending.resolve(answer);
};

/**
 * Run one test with exactly that test's browser presence installed: `localStream`
 * plays a /ws consumer attached to s1 (this file's consumer, deleted first
 * so a previous test's leftovers never apply) and `callbackBrowsers` counts the
 * browsers riding the callback pair. Torn down before the test returns.
 */
async function withBrowserPresence(
	presence: { localStream: boolean; callbackBrowsers: number },
	run: () => Promise<void>,
): Promise<void> {
	capturedForm = undefined;
	presented = Promise.withResolvers<void>();
	methodsSeen = [];
	respond = () => SUBMIT_REDIS;
	streams.delete(consumer);
	if (presence.localStream) {
		// An earlier test's detach nulls `attached`; re-bind it to this file's session.
		consumer.attached = "s1";
		streams.add(consumer);
	}
	setCallbackBrowserStreamCount(() => presence.callbackBrowsers);
	setOnFrameTap(answerFormAsBrowser);
	try {
		await run();
	} finally {
		streams.delete(consumer);
		setOnFrameTap(null);
		setCallbackBrowserStreamCount(null);
		entry.collab.adapter = null;
	}
}

interface AskRun {
	texts: string[];
	details: AskToolDetails | undefined;
	stdoutChunks: string[];
}

/**
 * Run the real pinned AskTool over the shipped browser UI context with stdout
 * captured: the tool writes OSC/BEL notification bytes there while it waits,
 * and this session reserves stdout for OMP_SESSION| contract lines. `steeringSignal`
 * is the agent loop's: aborted with reason "user" when the user queues a message.
 */
async function runAskTool(
	toolSettings: Settings = settings,
	html = ASK_FORM_HTML,
	steeringSignal?: AbortSignal,
): Promise<AskRun> {
	// The session's boot call (index.ts): the theme service + suppressed
	// terminal notifications.
	initSdkTuiGlobals();

	const session = {
		cwd: process.cwd(),
		hasUI: true,
		settings: toolSettings,
		getPlanModeState: () => undefined,
	} as unknown as ConstructorParameters<typeof AskTool>[0];
	const tool = new AskTool(session);
	const ui = buildUiContext(entry);

	const stdoutChunks: string[] = [];
	process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
		stdoutChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
		return (originalStdoutWrite as unknown as (...args: unknown[]) => boolean).apply(
			process.stdout,
			[chunk, ...rest],
		);
	}) as unknown as typeof process.stdout.write;
	try {
		const result = await tool.execute("call-1", { html }, undefined, undefined, {
			hasUI: true,
			abort: () => {},
			ui,
			...(steeringSignal ? { toolCall: { steeringSignal } } : {}),
		} as unknown as Parameters<AskTool["execute"]>[4]);
		return {
			texts: result.content.flatMap((block) => (block.type === "text" ? [block.text] : [])),
			details: result.details,
			stdoutChunks,
		};
	} finally {
		process.stdout.write = originalStdoutWrite;
	}
}

afterAll(() => {
	streams.delete(consumer);
	setOnFrameTap(null);
	setCallbackBrowserStreamCount(null);
	process.stdout.write = originalStdoutWrite;
	if (originalNotifications === undefined) delete process.env.PI_NOTIFICATIONS;
	else process.env.PI_NOTIFICATIONS = originalNotifications;
});

describe("ask tool over the session's browser UI context", () => {
	test("runs the pinned ask tool over the browser UI context", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			const { texts, details, stdoutChunks } = await runAskTool();

			// The browser contract: the form rides one formDialog request, never a field-by-field walk.
			expect(methodsSeen).toEqual(["formDialog"]);
			expect(capturedForm).toBeDefined();
			const fields = formFields(capturedForm!);
			expect(fields.map((f) => [f.index, f.name, f.question])).toEqual([
				[0, "store", "Pick a store?"],
				[1, "checks", "Checks"],
				[2, "days", "Days"],
				[3, "notes", "Notes"],
			]);
			expect(capturedForm!.hidden).toEqual([["source", "ui"]]);
			expect(capturedForm!.sections.map((s) => s.title.map((span) => span.text).join(""))).toEqual([
				"",
				"Checks",
				"",
			]);
			// No timeout setting: no deadline on the wire, and the ask tool's form has no Decline.
			expect(capturedForm!.deadline).toBeUndefined();
			expect(capturedForm!.declinable).toBeUndefined();

			// The SDK's text and details for the submitted form data.
			expect(texts).toEqual([`User answers:\n${JSON.stringify(REDIS_DATA, null, 2)}`]);
			expect(details).toEqual({ answers: formAnswers(form, REDIS_DATA) });
			expect(details?.answers.find((a) => a.name === "store")).toMatchObject({
				question: "Pick a store?",
				answer: "Redis",
			});
			expect(entry.pendingUiRequests.size).toBe(0);

			// Terminal notifications must never land on this session's stdout
			// (OMP_SESSION| contract lines only): PI_NOTIFICATIONS=off is set by
			// initSdkTuiGlobals, exactly like the SDK's own RPC mode does. Cheap
			// guard: bun may already suppress notifications under test.
			expect(stdoutChunks.filter((chunk) => chunk.includes("\x1b"))).toEqual([]);
		});
	});

	test("a browser attached through the callback pair answers without a local stream", async () => {
		// Production: the fleet dials the session, so no /ws consumer is
		// attached and the browser exists only as a pair-side virtual stream.
		await withBrowserPresence({ localStream: false, callbackBrowsers: 1 }, async () => {
			const { texts } = await runAskTool();

			// The frame rode the mirror tap to the browser and the browser
			// answered: the form's params plus the tool's answer JSON.
			expect(capturedForm).toBeDefined();
			expect(formFields(capturedForm!)).toHaveLength(4);
			expect(texts).toEqual([`User answers:\n${JSON.stringify(REDIS_DATA, null, 2)}`]);
			expect(entry.pendingUiRequests.size).toBe(0);
		});
	});

	/**
	 * A browser that attaches now: index.ts primes it with the open dialogs, and it answers the
	 * form the way the ui_response dispatch does. Returns the id it was primed with.
	 */
	function attachLateBrowserAndAnswer(answer: unknown): string {
		const frames = pendingUiRequestFrames(entry);
		expect(frames).toEqual([
			{ type: "ui_request", id: expect.any(String), method: "formDialog", params: capturedForm },
		]);
		const frame = frames[0];
		if (frame?.type !== "ui_request") throw new Error("no open form to prime");
		const id = frame.id;
		const pending = entry.pendingUiRequests.get(id)!;
		entry.pendingUiRequests.delete(id);
		pending.resolve(answer);
		return id;
	}

	test("with no browser attached the form waits, and a browser that attaches later answers it", async () => {
		await withBrowserPresence({ localStream: false, callbackBrowsers: 0 }, async () => {
			respond = () => HOLD;
			const run = runAskTool();
			// The form opened with nobody watching: it rode the control mirror (the fleet's blocked
			// signal) and stays pending instead of failing the tool call.
			await presented.promise;
			expect(entry.pendingUiRequests.size).toBe(1);

			attachLateBrowserAndAnswer(SUBMIT_REDIS);
			const { texts } = await run;
			expect(texts).toEqual([`User answers:\n${JSON.stringify(REDIS_DATA, null, 2)}`]);
			expect(entry.pendingUiRequests.size).toBe(0);
		});
	});

	test("closing the last tab mid-ask keeps the form, and a reattach is primed with it", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => HOLD;
			const ended: string[] = [];
			setOnFrameTap((frame) => {
				if (frame.type === "ui_request_end") ended.push(frame.id);
				answerFormAsBrowser(frame);
			});
			const run = runAskTool();
			await presented.promise;

			// The only tab closes: client-delivery's detach hook runs with nothing left attached.
			streams.delete(consumer);
			rejectStreamUiRequests(entry, consumer, "client closed");
			expect(entry.pendingUiRequests.size).toBe(1);
			expect(ended).toEqual([]);

			const id = attachLateBrowserAndAnswer(SUBMIT_REDIS);
			const { texts } = await run;
			expect(texts).toEqual([`User answers:\n${JSON.stringify(REDIS_DATA, null, 2)}`]);
			expect(ended).not.toContain(id);
		});
	});

	test("Stop with no browser attached cancels the waiting form", async () => {
		await withBrowserPresence({ localStream: false, callbackBrowsers: 0 }, async () => {
			respond = () => HOLD;
			const ended: string[] = [];
			const opened: string[] = [];
			setOnFrameTap((frame) => {
				if (frame.type === "ui_request") opened.push(frame.id);
				if (frame.type === "ui_request_end") ended.push(frame.id);
				answerFormAsBrowser(frame);
			});
			const run = runAskTool();
			await presented.promise;
			cancelEntryUiRequests(entry);
			await expect(run).rejects.toThrow(/cancel/i);
			expect(ended).toEqual(opened);
			expect(entry.pendingUiRequests.size).toBe(0);
		});
	});

	test("a cancel from the browser cancels the ask", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => undefined;
			await expect(runAskTool()).rejects.toThrow(/cancelled by the user/);
			expect(entry.pendingUiRequests.size).toBe(0);
		});
	});

	test("declinableFormDialog marks the wire form and resolves a refusal as decline", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			initSdkTuiGlobals();
			respond = () => ({ kind: "decline" });
			const result = await buildUiContext(entry).declinableFormDialog!(ASK_FORM_HTML);

			// The browser sees an ordinary formDialog request that also offers Decline.
			expect(methodsSeen).toEqual(["formDialog"]);
			expect(capturedForm!.declinable).toBe(true);
			expect(result).toBe("decline");
			expect(entry.pendingUiRequests.size).toBe(0);
		});
	});

	test("a declinable form closed without an answer is a cancel; the ask tool's form has no Decline", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			initSdkTuiGlobals();
			respond = () => undefined;
			const ui = buildUiContext(entry);

			expect(await ui.declinableFormDialog!(ASK_FORM_HTML)).toBe("cancel");
			expect(capturedForm!.declinable).toBe(true);

			// The ask tool's own form has no refusal outcome: no field, and no answer is read as one.
			expect(await ui.formDialog!(ASK_FORM_HTML)).toBeUndefined();
			expect(capturedForm!.declinable).toBeUndefined();
			respond = () => ({ kind: "decline" });
			expect(await ui.formDialog!(ASK_FORM_HTML)).toBeUndefined();
			expect(entry.pendingUiRequests.size).toBe(0);
		});
	});

	test("an MCP elicitation rides a declinable form and a Decline reaches the server", async () => {
		/** A form-mode elicitation: a message and one titled choice the server accepts. */
		const request: MCPElicitRequest = {
			message: "Which **profile** should I read?",
			requestedSchema: {
				type: "object",
				properties: {
					profile: {
						type: "string",
						title: "Profile",
						enum: ["dev", "prod"],
						enumNames: ["Development", "Production"],
					},
				},
				required: ["profile"],
			},
		};
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			initSdkTuiGlobals();
			respond = () => ({ kind: "decline" });
			const ui = buildUiContext(entry);
			const ask = elicitHandler({ hasUI: true, ui, toolCall: undefined })!;

			expect(await ask("formats", request, undefined)).toEqual({ action: "decline" });
			expect(capturedForm!.declinable).toBe(true);
			// The server's message and the schema's labelled choices ride the one form.
			const fields = formFields(capturedForm!);
			expect(fields.map((field) => [field.name, field.question])).toEqual([["profile", "Profile"]]);
			expect(
				capturedForm!.sections
					.flatMap((section) => section.blocks)
					.filter((block) => block.kind === "text")
					.map((block) => block.spans.map((span) => span.text).join("")),
			).toContain("formats asks:");
			expect(entry.pendingUiRequests.size).toBe(0);
		});
	});

	test("an answer that breaks the form's rules is submitted as entered, never refused", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => ({ kind: "submit", answers: [{ kind: "text", index: 2, text: "500" }] });
			const { details } = await runAskTool();
			expect(details?.answers.find((answer) => answer.name === "days")?.answer).toBe("500");
			expect(entry.pendingUiRequests.size).toBe(0);
		});
	});

	test("the ask timeout submits the form's defaults as timedOut and ends the web dialog", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => HOLD;
			const ended: string[] = [];
			const opened: string[] = [];
			setOnFrameTap((frame) => {
				if (frame.type === "ui_request") opened.push(frame.id);
				if (frame.type === "ui_request_end") ended.push(frame.id);
				answerFormAsBrowser(frame);
			});
			const before = Date.now();
			const { texts, details } = await runAskTool(Settings.isolated({ "ask.timeout": 1 }));

			const defaults = defaultFormData(form);
			expect(texts).toEqual([
				`No answer before the timeout; submitted the form's current values:\n${JSON.stringify(defaults, null, 2)}`,
			]);
			expect(details).toEqual({ answers: formAnswers(form, defaults), timedOut: true });
			// The deadline rode the wire (a fixed one second from presentation) and the dialog ended.
			expect(capturedForm!.deadline).toBeGreaterThanOrEqual(before + 1000);
			expect(capturedForm!.deadline).toBeLessThanOrEqual(Date.now() + 1000);
			expect(opened).toHaveLength(1);
			expect(ended).toEqual(opened);
			expect(entry.pendingUiRequests.size).toBe(0);
		});
	});

	test("formDialog's timeout calls onTimeout and a late answer changes nothing", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => HOLD;
			const ui = buildUiContext(entry);
			let timeouts = 0;
			const result = await ui.formDialog!(ASK_FORM_HTML, {
				timeout: 30,
				onTimeout: () => timeouts++,
			});
			expect(result).toEqual({ data: defaultFormData(form), timedOut: true });
			expect(timeouts).toBe(1);
			expect(entry.pendingUiRequests.size).toBe(0);
		});
	});

	test("an answer before the deadline wins and stops the timer", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			const ui = buildUiContext(entry);
			let timeouts = 0;
			const result = await ui.formDialog!(ASK_FORM_HTML, {
				timeout: 40,
				onTimeout: () => timeouts++,
			});
			expect(result).toEqual({ data: REDIS_DATA });
			// An answer before the deadline never reaches onTimeout.
			expect(timeouts).toBe(0);
		});
	});

	test("notes on chosen options reach the model as the SDK's Option notes block", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			const answers = SUBMIT_REDIS.answers;
			respond = () => ({
				kind: "submit",
				answers: [
					{ ...answers[0], notes: [{ option: 1, text: "needs a\nservice" }] },
					{
						...answers[1],
						// A note on lint, which is not checked, is a draft: never sent on.
						notes: [
							{ option: 0, text: "strict" },
							{ option: 1, text: "draft" },
						],
					},
					answers[2],
					answers[3],
				],
			});
			const { texts, details } = await runAskTool();

			const notes = [
				{
					name: "store",
					question: "Pick a store?",
					option: "Redis",
					value: "redis",
					text: "needs a\nservice",
				},
				{ name: "checks", question: "Checks", option: "types", value: "types", text: "strict" },
			];
			expect(details).toEqual({ answers: formAnswers(form, REDIS_DATA), notes });
			expect(texts).toEqual([
				[
					"User answers:",
					JSON.stringify(REDIS_DATA, null, 2),
					"Option notes:",
					// A multiline note keeps its line breaks, indented under its bullet.
					'- Pick a store?: Redis [store="redis"] — needs a',
					"  service",
					'- Checks: types [checks="types"] — strict',
				].join("\n"),
			]);

			// formDialog itself: the data plus the notes, the shape the SDK's TUI dialog returns.
			const result = await buildUiContext(entry).formDialog!(ASK_FORM_HTML);
			expect(result).toEqual({ data: REDIS_DATA, notes });
		});
	});

	test("a <booldeck> deck reaches the browser as radio groups, and its verdicts reach the model", async () => {
		const deckHtml = `<form>
  <booldeck yes="Fix" no="Ignore">
    <card name="n_plus_one"><p>N+1 queries in /orders</p></card>
    <card name="stale_badge"><p>Badge lags after logout</p></card>
    <card name="flaky"><p>Flaky login test</p></card>
  </booldeck>
</form>`;
		const deck = parseHtmlForm(deckHtml);
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => ({
				kind: "submit",
				answers: [
					{ kind: "choice", index: 0, checked: [0], notes: [{ option: 0, text: "this sprint" }] },
					{ kind: "choice", index: 1, checked: [1] },
					// Skip: the card is left out of the data.
					{ kind: "choice", index: 2, checked: [2] },
				],
			});
			const { texts, details } = await runAskTool(settings, deckHtml);

			expect(methodsSeen).toEqual(["formDialog"]);
			const fields = formFields(capturedForm!);
			expect(
				fields.map((f) => [
					f.name,
					f.question,
					f.kind === "choice" && f.options.map((o) => o.label.map((s) => s.text).join("")),
				]),
			).toEqual([
				["n_plus_one", "N+1 queries in /orders", ["Fix", "Ignore", "Skip"]],
				["stale_badge", "Badge lags after logout", ["Fix", "Ignore", "Skip"]],
				["flaky", "Flaky login test", ["Fix", "Ignore", "Skip"]],
			]);

			const data = { n_plus_one: true, stale_badge: false };
			const notes = [
				{
					name: "n_plus_one",
					question: "N+1 queries in /orders",
					option: "Fix",
					value: true,
					text: "this sprint",
				},
			];
			expect(details).toEqual({ answers: formAnswers(deck, data), notes });
			expect(details?.answers.map((a) => a.answer)).toEqual(["Fix", "Ignore", ""]);
			expect(texts).toEqual([
				[
					"User answers:",
					JSON.stringify(data, null, 2),
					"Option notes:",
					"- N+1 queries in /orders: Fix [n_plus_one=true] — this sprint",
				].join("\n"),
			]);
		});
	});

	test("Stop cancels a pending ask: the dialog ends and the turn does not hang", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			const opened: string[] = [];
			const ended: string[] = [];
			setOnFrameTap((frame) => {
				if (frame.type === "ui_request" && frame.method === "formDialog") {
					opened.push(frame.id);
					// Stop lands while the browser is still deciding; defer past the broadcast.
					queueMicrotask(() => cancelEntryUiRequests(entry));
				}
				if (frame.type === "ui_request_end") ended.push(frame.id);
			});
			await expect(runAskTool()).rejects.toThrow(/cancel/i);
			expect(opened).toHaveLength(1);
			expect(ended).toEqual(opened);
			expect(entry.pendingUiRequests.size).toBe(0);
		});
	});

	test("priming replays an open ask to a late client but never browser_ui requests", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => HOLD;
			const ui = buildUiContext(entry);
			const open = ui.formDialog!(ASK_FORM_HTML);
			await presented.promise;
			try {
				const { promise, resolve, reject } = Promise.withResolvers<unknown>();
				promise.catch(() => {});
				entry.pendingUiRequests.set("ui901", {
					streams: new Set<ClientConsumer>(),
					method: "browser_ui",
					params: {},
					resolve,
					reject,
				});
				// A real open form: the same params a client attached now would be primed with.
				const frames = pendingUiRequestFrames(entry);
				expect(frames).toHaveLength(1);
				expect(frames[0]).toMatchObject({ type: "ui_request", method: "formDialog" });
				expect(frames[0]).toEqual({
					type: "ui_request",
					id: expect.any(String),
					method: "formDialog",
					params: capturedForm,
				});
			} finally {
				entry.pendingUiRequests.delete("ui901");
				cancelEntryUiRequests(entry);
			}
			expect(await open).toBeUndefined();
		});
	});
});

describe("a message sent instead of answering the form", () => {
	/** The open form's request id, as the browser was sent it. */
	function openFormId(): string {
		const frame = pendingUiRequestFrames(entry)[0];
		if (frame?.type !== "ui_request") throw new Error("no open form");
		return frame.id;
	}

	/** A browser's report of the open form: these answers under its `reportGiven` token. */
	function report(answers: unknown[], form = capturedForm!.reportGiven): unknown {
		return { kind: "given", form, answers };
	}

	/**
	 * The form so far: Redis picked with a note on it, the notes text shortened, checks and days
	 * left at their defaults (field indices: store 0, checks 1, days 2, notes 3).
	 */
	const REDIS_SO_FAR = [
		{ kind: "choice", index: 0, checked: [1], notes: [{ option: 1, text: "needs a\nservice" }] },
		{ kind: "choice", index: 1, checked: [0] },
		{ kind: "text", index: 2, text: "30" },
		{ kind: "text", index: 3, text: "hel" },
	];

	/** What onAbandon gets for REDIS_SO_FAR: only what differs from the defaults, and the note. */
	const GIVEN_REDIS_RESULT = {
		data: { store: "redis", notes: "hel" },
		notes: [
			{
				name: "store",
				question: "Pick a store?",
				option: "Redis",
				value: "redis",
				text: "needs a\nservice",
			},
		],
	};

	/** The form opened straight through formDialog, with the SDK's signal and an onAbandon that records. */
	function openForm(): {
		open: Promise<unknown>;
		sdkSignal: AbortController;
		abandoned: unknown[];
	} {
		const sdkSignal = new AbortController();
		const abandoned: unknown[] = [];
		const open = buildUiContext(entry).formDialog!(ASK_FORM_HTML, {
			signal: sdkSignal.signal,
			onAbandon: (given) => abandoned.push(given),
		});
		return { open, sdkSignal, abandoned };
	}

	test("the model gets the answers given so far with the interruption, and the form closes", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => HOLD;
			const ended: string[] = [];
			setOnFrameTap((frame) => {
				if (frame.type === "ui_request_end") ended.push(frame.id);
				answerFormAsBrowser(frame);
			});
			const steering = new AbortController();
			const run = runAskTool(settings, ASK_FORM_HTML, steering.signal);
			await presented.promise;
			// The ask tool takes the answers given before a message, so the browser is asked to report them.
			expect(capturedForm!.reportGiven).toEqual(expect.any(String));
			const id = openFormId();
			receiveUiGiven(entry, id, report(REDIS_SO_FAR));

			// The user sends a message: the agent loop raises the tool's steering signal.
			steering.abort("user");
			const error = await run.then(
				() => undefined,
				(e: unknown) => e,
			);
			expect((error as Error).message).toBe(
				[
					"Ask interrupted by message. Answers the user gave before it:",
					JSON.stringify(GIVEN_REDIS_RESULT.data, null, 2),
					"Option notes:",
					'- Pick a store?: Redis [store="redis"] — needs a service',
				].join("\n"),
			);
			expect(ended).toEqual([id]);
			expect(entry.pendingUiRequests.size).toBe(0);
		});
	});

	test("with nothing reported the interruption carries no answers", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => HOLD;
			const steering = new AbortController();
			const run = runAskTool(settings, ASK_FORM_HTML, steering.signal);
			await presented.promise;
			steering.abort("user");
			await expect(run).rejects.toThrow(/^Ask interrupted by message$/);
		});
	});

	test("the latest report stands: one back at the defaults calls nothing", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => HOLD;
			const { open, sdkSignal, abandoned } = openForm();
			await presented.promise;
			const id = openFormId();
			receiveUiGiven(entry, id, report(REDIS_SO_FAR));
			// Another tab, or the same one undoing its edits: SQLite again and the original text.
			receiveUiGiven(
				entry,
				id,
				report([
					{ kind: "choice", index: 0, checked: [0] },
					{ kind: "text", index: 3, text: "hello" },
				]),
			);
			sdkSignal.abort();
			expect(await open).toBeUndefined();
			expect(abandoned).toEqual([]);
		});
	});

	test("partial answers skip the form's rules, and a malformed report keeps the last good one", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => HOLD;
			const warn = spyOn(console, "warn").mockImplementation(() => {});
			try {
				const { open, sdkSignal, abandoned } = openForm();
				await presented.promise;
				const id = openFormId();
				// 500 is over the field's max: still what the user typed so far.
				receiveUiGiven(entry, id, report([{ kind: "text", index: 2, text: "500" }]));
				// A submit is no report, even under the form's token: dropped, the last good report stands.
				receiveUiGiven(entry, id, { ...SUBMIT_REDIS, form: capturedForm!.reportGiven });
				expect(warn).toHaveBeenCalledTimes(1);
				sdkSignal.abort();
				expect(await open).toBeUndefined();
				expect(abandoned).toEqual([{ data: { days: 500 }, notes: [] }]);
			} finally {
				warn.mockRestore();
			}
		});
	});

	test("a submitted form never calls onAbandon, and a report after the answer is dropped", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => HOLD;
			const { open, sdkSignal, abandoned } = openForm();
			await presented.promise;
			const id = openFormId();
			receiveUiGiven(entry, id, report(REDIS_SO_FAR));
			// The browser submits, as index.ts's ui_response dispatch delivers it.
			const pending = entry.pendingUiRequests.get(id)!;
			entry.pendingUiRequests.delete(id);
			pending.resolve(SUBMIT_REDIS);
			expect(await open).toEqual({ data: REDIS_DATA });
			receiveUiGiven(entry, id, report(REDIS_SO_FAR));
			// The turn moves on: its signal aborting later changes nothing.
			sdkSignal.abort();
			expect(abandoned).toEqual([]);
		});
	});

	test("Stop after a report calls nothing: only the SDK's signal abandons the form", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => HOLD;
			const { open, sdkSignal, abandoned } = openForm();
			await presented.promise;
			receiveUiGiven(entry, openFormId(), report(REDIS_SO_FAR));
			// Stop cancels the dialogs before it aborts the turn.
			cancelEntryUiRequests(entry);
			sdkSignal.abort();
			expect(await open).toBeUndefined();
			expect(abandoned).toEqual([]);
		});
	});

	test("a report for another form under the same request id never counts", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => HOLD;
			const { open, sdkSignal, abandoned } = openForm();
			await presented.promise;
			const id = openFormId();
			// Request ids count per session process: a report made in an earlier form that had this
			// id (another session process, or this one before a restart, replayed after a reconnect)
			// names that form's token, and a report without one names none.
			receiveUiGiven(entry, id, report(REDIS_SO_FAR, crypto.randomUUID()));
			receiveUiGiven(entry, id, { kind: "given", answers: REDIS_SO_FAR });
			sdkSignal.abort();
			expect(await open).toBeUndefined();
			expect(abandoned).toEqual([]);
		});
	});

	test("a form opened without onAbandon asks for no reports", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			respond = () => HOLD;
			const sdkSignal = new AbortController();
			const open = buildUiContext(entry).formDialog!(ASK_FORM_HTML, { signal: sdkSignal.signal });
			await presented.promise;
			expect(capturedForm!.reportGiven).toBeUndefined();
			sdkSignal.abort();
			expect(await open).toBeUndefined();
		});
	});
});

describe("a collab guest answering the form", () => {
	/** A writable guest whose answers come from `script(draft, index)`; records every draft it saw. */
	function guest(script: (draft: CollabUiRequestDraft, index: number) => string | undefined): {
		adapter: CollabHostAdapter;
		drafts: CollabUiRequestDraft[];
	} {
		const drafts: CollabUiRequestDraft[] = [];
		const adapter = {
			isLive: true,
			writableGuestCount: 1,
			hostName: "host",
			announceDialogAnswered: () => {},
			requestGuestUi: (draft: CollabUiRequestDraft) => {
				drafts.push(draft);
				return Promise.resolve({
					kind: "answered",
					value: script(draft, drafts.length - 1),
					by: "guest",
					peer: 2,
				});
			},
		} as unknown as CollabHostAdapter;
		return { adapter, drafts };
	}

	test("walks every named field: a select per choice group, an editor per text field, re-asked until valid", async () => {
		await withBrowserPresence({ localStream: false, callbackBrowsers: 0 }, async () => {
			const answers = [
				"Other (type your own)", // store: pick the free-text row
				"mysql", // ... and type it
				"lint", // checks: toggle lint on
				"Next →",
				"500", // days: out of range
				"45", // ... re-asked with the error
				"bye", // notes
			];
			const { adapter, drafts } = guest((_draft, i) => answers[i]);
			entry.collab.adapter = adapter;

			const { texts } = await runAskTool();

			// No browser was there to answer the waiting web form; the guest's walk did, and ended it.
			expect(entry.pendingUiRequests.size).toBe(0);
			expect(drafts).toEqual([
				{
					kind: "select",
					title: "Pick a store?",
					options: ["SQLite", "Redis", "Other (type your own)"],
					initialIndex: 0,
					selectionMarker: "radio",
				},
				{ kind: "editor", title: "Pick a store?", prefill: "" },
				{
					kind: "select",
					title: "Checks",
					options: ["types", "lint", "test", "Other (type your own)", "Next →"],
					selectionMarker: "checkbox",
					checkedIndices: [0],
					markableCount: 4,
				},
				{
					kind: "select",
					title: "Checks",
					options: ["types", "lint", "test", "Other (type your own)", "Next →"],
					selectionMarker: "checkbox",
					checkedIndices: [0, 1],
					markableCount: 4,
				},
				{ kind: "editor", title: "Days", prefill: "30" },
				{ kind: "editor", title: "Days (Must be at most 90)", prefill: "500" },
				{ kind: "editor", title: "Notes", prefill: "hello" },
			]);
			expect(texts).toEqual([
				`User answers:\n${JSON.stringify(
					{ source: "ui", store: "mysql", checks: ["types", "lint"], days: 45, notes: "bye" },
					null,
					2,
				)}`,
			]);
		});
	});

	test("walks a deck's cards as selects of their sides and Skip, as the SDK's guest walk does", async () => {
		const deckHtml = `<form>
  <booldeck yes="Fix" no="Ignore">
    <card name="n_plus_one"><p>N+1 queries in /orders</p></card>
    <card name="stale_badge" no="Keep"><p>Badge lags after logout</p></card>
  </booldeck>
</form>`;
		await withBrowserPresence({ localStream: false, callbackBrowsers: 0 }, async () => {
			const answers = ["Ignore", "Skip"];
			const { adapter, drafts } = guest((_draft, i) => answers[i]);
			entry.collab.adapter = adapter;

			const { texts } = await runAskTool(settings, deckHtml);

			expect(drafts).toEqual([
				{
					kind: "select",
					title: "N+1 queries in /orders",
					options: ["Fix", "Ignore", "Skip"],
					initialIndex: 0,
					selectionMarker: "radio",
				},
				{
					kind: "select",
					title: "Badge lags after logout",
					options: ["Fix", "Keep", "Skip"],
					initialIndex: 0,
					selectionMarker: "radio",
				},
			]);
			expect(texts).toEqual([`User answers:\n${JSON.stringify({ n_plus_one: false }, null, 2)}`]);
		});
	});

	test("a guest cancel cancels the ask; a cancelled Other editor returns to the options", async () => {
		await withBrowserPresence({ localStream: false, callbackBrowsers: 0 }, async () => {
			const answers: Array<string | undefined> = ["Other (type your own)", undefined, undefined];
			const { adapter, drafts } = guest((_draft, i) => answers[i]);
			entry.collab.adapter = adapter;
			await expect(runAskTool()).rejects.toThrow(/cancelled by the user/);
			// select, Other editor (cancelled), the options again (cancelled: the whole dialog).
			expect(drafts.map((d) => d.kind)).toEqual(["select", "editor", "select"]);
		});
	});

	test("the browser answering first closes the guest's walk", async () => {
		await withBrowserPresence({ localStream: true, callbackBrowsers: 0 }, async () => {
			let guestAborted = false;
			entry.collab.adapter = {
				isLive: true,
				writableGuestCount: 1,
				hostName: "host",
				announceDialogAnswered: () => {},
				requestGuestUi: (_draft: unknown, signal: AbortSignal) => {
					const { promise, resolve } = Promise.withResolvers<{ kind: "unavailable" }>();
					signal.addEventListener("abort", () => {
						guestAborted = true;
						resolve({ kind: "unavailable" });
					});
					return promise;
				},
			} as unknown as CollabHostAdapter;

			const { texts } = await runAskTool();
			expect(texts).toEqual([`User answers:\n${JSON.stringify(REDIS_DATA, null, 2)}`]);
			expect(guestAborted).toBe(true);
		});
	});
});
