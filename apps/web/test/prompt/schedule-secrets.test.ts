/**
 * The web's `/schedule` and `/secrets`: argument grammar, the local slash routes
 * (no agent forwarding), the store calls they issue, and the text the dialogs
 * draw. The session methods behind them are tested in apps/session.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { AddNamedSecretResultDto, ScheduledPromptsDto, SecretsDto } from "#lib/wire/protocol";
import { currentCommandRegistry, dispatchInput, LOCAL_COMMANDS } from "../../prompt/commands";
import type { ChatItem } from "../../state";
import { findCommand } from "../../prompt/command-registry";
import {
	SECRETS_USAGE,
	SCHEDULE_USAGE,
	scheduleDispatch,
	secretsDispatch,
} from "../../prompt/schedule-secrets-dispatch";
import { connect, setState, state } from "../../state";
import {
	addNamedSecret,
	countdownText,
	loadScheduledPrompts,
	loadSecrets,
	removeNamedSecret,
	scheduledPreview,
	scheduledPromptRow,
	scheduleCancelText,
	secretRemovedText,
} from "../../store/schedule-secrets";
import { pendingCalls, rejectPendingCalls, settleCallResult } from "../../store/transport";
import {
	FakeWebSocket,
	flushMicrotasks,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
} from "../web.testkit";

const before = {
	items: state.items,
	modal: state.modal,
	secretsName: state.secretsName,
	connected: state.connected,
};

beforeEach(async () => {
	installTransportStubs();
	connect();
	FakeWebSocket.instances.at(-1)!.onopen?.();
	await flushMicrotasks();
	setState({ modal: null, secretsName: "", error: "", items: [] });
});

afterEach(() => {
	rejectPendingCalls(new Error("test reset"));
	setState({ connected: false, modal: null });
});

afterAll(() => {
	restoreBrowserGlobals();
	setState({
		items: before.items as ChatItem[],
		modal: before.modal,
		secretsName: before.secretsName,
		connected: before.connected,
	});
});

/** The commands the test caused, excluding bootstrap traffic. */
const calls = () => posted.filter((cmd) => cmd.type === "call");
const lastSent = () => calls().at(-1);
const notices = () =>
	state.items.filter((item) => item.kind === "notice").map((item) => item.message);

/** Answer the most recent call with `data`, as the session's call_result frame would. */
async function answerLast(data: unknown): Promise<void> {
	const sent = lastSent();
	if (sent?.type !== "call") throw new Error("expected a call");
	if (!pendingCalls.has(sent.id)) throw new Error("expected a pending call");
	settleCallResult({ type: "call_result", id: sent.id, ok: true, data });
	await flushMicrotasks();
}

describe("scheduleDispatch", () => {
	test("bare and list open the pending list; extra arguments are a usage error", () => {
		expect(scheduleDispatch("")).toEqual({ kind: "list" });
		expect(scheduleDispatch("   ")).toEqual({ kind: "list" });
		expect(scheduleDispatch("list")).toEqual({ kind: "list" });
		expect(scheduleDispatch("LIST")).toEqual({ kind: "list" });
		expect(scheduleDispatch("list everything")).toEqual({ kind: "usage", message: SCHEDULE_USAGE });
	});

	test("cancel takes one id, with or without #, or all", () => {
		expect(scheduleDispatch("cancel 3")).toEqual({ kind: "cancel", target: 3 });
		expect(scheduleDispatch("cancel #3")).toEqual({ kind: "cancel", target: 3 });
		expect(scheduleDispatch("cancel all")).toEqual({ kind: "cancel", target: "all" });
		expect(scheduleDispatch("cancel ALL")).toEqual({ kind: "cancel", target: "all" });
	});

	test("a missing target, a non-numeric one, or extra tokens is a usage error", () => {
		for (const args of ["cancel", "cancel #", "cancel three", "cancel 1 2"]) {
			expect(scheduleDispatch(args)).toEqual({ kind: "usage", message: SCHEDULE_USAGE });
		}
	});

	test("a new prompt form is terminal-only, never agent text", () => {
		expect(scheduleDispatch("2h30m run the release")).toEqual({ kind: "unsupported" });
		expect(scheduleDispatch("14:05 standup notes")).toEqual({ kind: "unsupported" });
		expect(scheduleDispatch("reset check the limit")).toEqual({ kind: "unsupported" });
	});
});

describe("secretsDispatch", () => {
	test("bare and list open the dialog; extra arguments are a usage error", () => {
		expect(secretsDispatch("")).toEqual({ kind: "list" });
		expect(secretsDispatch("list")).toEqual({ kind: "list" });
		expect(secretsDispatch("list all")).toEqual({ kind: "usage", message: SECRETS_USAGE });
	});

	test("add takes at most one name token, like the terminal's parser", () => {
		expect(secretsDispatch("add")).toEqual({ kind: "add" });
		expect(secretsDispatch("add stripe-api-key")).toEqual({ kind: "add", name: "stripe-api-key" });
		expect(secretsDispatch("add stripe key")).toEqual({ kind: "usage", message: SECRETS_USAGE });
	});

	test("rm takes exactly one reference, name or #n", () => {
		expect(secretsDispatch("rm stripe-api-key")).toEqual({ kind: "remove", ref: "stripe-api-key" });
		expect(secretsDispatch("rm #2")).toEqual({ kind: "remove", ref: "#2" });
		expect(secretsDispatch("rm")).toEqual({ kind: "usage", message: SECRETS_USAGE });
		expect(secretsDispatch("rm a b")).toEqual({ kind: "usage", message: SECRETS_USAGE });
	});

	test("anything else is a usage error, never forwarded", () => {
		expect(secretsDispatch("show")).toEqual({ kind: "usage", message: SECRETS_USAGE });
		expect(secretsDispatch("list add x")).toEqual({ kind: "usage", message: SECRETS_USAGE });
	});
});

describe("local slash routes", () => {
	test("the registry marks both commands local, in the Session group, not terminal-only", () => {
		const registry = currentCommandRegistry();
		expect(findCommand(registry, "schedule")).toMatchObject({ kind: "local", group: "Session" });
		expect(findCommand(registry, "secrets")).toMatchObject({ kind: "local", group: "Session" });
	});

	test("/schedule and /schedule list open the dialog without calling the session", () => {
		LOCAL_COMMANDS.schedule?.("");
		expect(state.modal).toBe("schedule");
		setState("modal", null);
		LOCAL_COMMANDS.schedule?.("list");
		expect(state.modal).toBe("schedule");
		expect(calls()).toEqual([]);
	});

	test("/schedule cancel posts the target and reports the count", async () => {
		LOCAL_COMMANDS.schedule?.("cancel #2");
		expect(lastSent()).toMatchObject({ method: "cancelScheduledPrompt", args: [2] });
		await answerLast({ cancelled: 1 });
		expect(notices()).toContain("Cancelled scheduled prompt #2.");
	});

	test("/schedule cancel all posts all", async () => {
		LOCAL_COMMANDS.schedule?.("cancel all");
		expect(lastSent()).toMatchObject({ method: "cancelScheduledPrompt", args: ["all"] });
		await answerLast({ cancelled: 2 });
		expect(notices()).toContain("Cancelled 2 scheduled prompts.");
	});

	test("/schedule <when> <prompt> reports terminal-only and sends nothing", () => {
		LOCAL_COMMANDS.schedule?.("2h30m run the release");
		expect(calls()).toEqual([]);
		expect(notices().at(-1)).toContain("terminal-only");
	});

	test("/secrets and /secrets list open the dialog with no prefilled name", () => {
		setState("secretsName", "stale");
		LOCAL_COMMANDS.secrets?.("");
		expect(state.modal).toBe("secrets");
		expect(state.secretsName).toBe("");
		expect(calls()).toEqual([]);
	});

	test("/secrets add prefills the name and opens the dialog", () => {
		LOCAL_COMMANDS.secrets?.("add stripe-api-key");
		expect(state.modal).toBe("secrets");
		expect(state.secretsName).toBe("stripe-api-key");
		expect(calls()).toEqual([]);
	});

	test("/secrets rm posts the reference immediately", async () => {
		LOCAL_COMMANDS.secrets?.("rm #1");
		expect(lastSent()).toMatchObject({ method: "removeNamedSecret", args: ["#1"] });
		await answerLast({ removed: "session", n: 1 });
		expect(notices()).toContain("Removed session-only secret #1.");
	});

	test("a usage error is a transcript notice and never a call; dispatchInput stays local", async () => {
		dispatchInput("/secrets add a b", undefined, "enter");
		expect(calls()).toEqual([]);
		expect(notices().at(-1)).toBe(SECRETS_USAGE);
		dispatchInput("/schedule", undefined, "enter");
		expect(state.modal).toBe("schedule");
		expect(calls()).toEqual([]);
	});
});

describe("store calls", () => {
	test("loadScheduledPrompts sends the read method and returns its answer", async () => {
		const answer: ScheduledPromptsDto = {
			prompts: [{ id: 1, text: "later", dueAt: 2_000, createdAt: 1_000 }],
			now: 1_500,
		};
		const pending = loadScheduledPrompts();
		expect(lastSent()).toMatchObject({ method: "getScheduledPrompts", args: [] });
		await answerLast(answer);
		expect(await pending).toEqual(answer);
	});

	test("loadSecrets sends the read method and never sees a value field", async () => {
		const answer: SecretsDto = {
			saved: [{ id: "api-key", createdAt: 1, updatedAt: 2 }],
			session: [{ n: 1 }],
			encrypted: true,
			canAdd: true,
		};
		const pending = loadSecrets();
		expect(lastSent()).toMatchObject({ method: "getSecrets", args: [] });
		await answerLast(answer);
		expect(await pending).toEqual(answer);
	});

	test("addNamedSecret sends the value only as an argument and carries overwrite only on the confirm", async () => {
		const pending = addNamedSecret("api-key", "sk-test-value-1234");
		expect(lastSent()).toMatchObject({
			method: "addNamedSecret",
			args: ["api-key", "sk-test-value-1234"],
		});
		const saved: AddNamedSecretResultDto = {
			status: "saved",
			id: "api-key",
			active: true,
			encrypted: false,
		};
		await answerLast(saved);
		expect(await pending).toEqual(saved);

		const overwrite = addNamedSecret("api-key", "sk-test-value-5678", true);
		expect(lastSent()).toMatchObject({
			method: "addNamedSecret",
			args: ["api-key", "sk-test-value-5678", { overwrite: true }],
		});
		await answerLast({ status: "exists", id: "api-key" });
		expect(await overwrite).toEqual({ status: "exists", id: "api-key" });
	});

	test("removeNamedSecret sends the reference", async () => {
		const pending = removeNamedSecret("#3");
		expect(lastSent()).toMatchObject({ method: "removeNamedSecret", args: ["#3"] });
		await answerLast({ removed: "session", n: 3 });
		expect(await pending).toEqual({ removed: "session", n: 3 });
	});
});

describe("dialog text", () => {
	test("countdown uses the two largest whole units", () => {
		expect(countdownText(0)).toBe("0s");
		expect(countdownText(1_000)).toBe("1s");
		expect(countdownText(65_000)).toBe("1m 5s");
		expect(countdownText(90 * 60_000)).toBe("1h 30m");
		expect(countdownText(26 * 3_600_000)).toBe("1d 2h");
	});

	test("a prompt preview is one flat line, cut at the row width", () => {
		expect(scheduledPreview("  run\n the   tests  ")).toBe("run the tests");
		const long = "x".repeat(200);
		expect(scheduledPreview(long, 20)).toHaveLength(20);
		expect(scheduledPreview(long, 20).endsWith("…")).toBe(true);
	});

	test("a due prompt reads sending; a future one carries its clock time and countdown", () => {
		const now = Date.parse("2026-10-09T12:00:00Z");
		const row = scheduledPromptRow(
			{ id: 4, text: "tomorrow", dueAt: now + 90 * 60_000, createdAt: now },
			now,
		);
		expect(row.id).toBe(4);
		expect(row.when).toContain("1h 30m");
		expect(
			scheduledPromptRow({ id: 5, text: "now", dueAt: now - 1, createdAt: now }, now).when,
		).toBe("sending");
	});

	test("cancel and removal replies name what happened", () => {
		expect(scheduleCancelText(0, "all")).toBe("No scheduled prompts to cancel.");
		expect(scheduleCancelText(1, "all")).toBe("Cancelled 1 scheduled prompt.");
		expect(scheduleCancelText(0, 9)).toBe("No scheduled prompt #9; /schedule lists them.");
		expect(secretRemovedText({ removed: "saved", id: "api-key" })).toBe("Removed @s:api-key.");
		expect(secretRemovedText({ removed: "session", n: 2 })).toBe("Removed session-only secret #2.");
	});
});
