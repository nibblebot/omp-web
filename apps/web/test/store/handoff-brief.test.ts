/**
 * The /handoff --local brief download: the notice's marker reaches the card,
 * and the card's action asks the session for the file it saved. The browser
 * never sends a path: it posts `downloadHandoffBrief` and then streams the
 * answer through the same fleet-proxied download route every export uses.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ClientCommand, ServerFrame, WireSessionEvent } from "#lib/wire/protocol";
import { connect, setState, state } from "../../state";
import { applyEvent } from "../../store/chat";
import { downloadHandoffBrief } from "../../store/downloads";
import {
	callResult,
	dispatch,
	FakeWebSocket,
	flushMicrotasks,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
	setBrowserGlobal,
} from "../web.testkit";

const WORKSPACE = "ws-handoff";
const SERVER_PATH = "/home/joshua/.omp/sessions/project/sess-handoff/brief-copy.md";
const FILENAME = "session-sess-handoff-handoff-brief.md";

const fetched: string[] = [];
const saved: string[] = [];
const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");

function installAnchorDocument(): void {
	const anchor = {
		href: "",
		download: "",
		click() {
			saved.push(this.download);
		},
		remove() {
			// The real anchor is removed from the body; nothing to undo here.
		},
	};
	Object.defineProperty(globalThis, "document", {
		configurable: true,
		value: {
			createElement: () => anchor,
			body: { appendChild() {} },
		},
	});
}

function restoreAnchorDocument(): void {
	if (documentDescriptor === undefined) Reflect.deleteProperty(globalThis, "document");
	else Object.defineProperty(globalThis, "document", documentDescriptor);
}

function answerCall(method: string, data: unknown): void {
	FakeWebSocket.reply = (cmd, ws) => {
		ws.ack(cmd.id);
		if (cmd.type === "call" && cmd.method === method) dispatch(callResult(cmd.id, data));
	};
}

/** The download route answers `status`; every other fetch is the bootstrap's empty JSON answer. */
function installFetch(status = 200, body = "brief bytes"): void {
	setBrowserGlobal("fetch", (async (input: string | URL | Request) => {
		const url = String(input);
		if (url.includes("/download?path=")) {
			fetched.push(url);
			return new Response(body, { status });
		}
		return {
			ok: true,
			status: 200,
			json: async () => ({}),
		} as unknown as Response;
	}) as unknown as typeof fetch);
}

function postedCall(method: string): Extract<ClientCommand, { type: "call" }> {
	const cmd = posted.findLast(
		(c): c is Extract<ClientCommand, { type: "call" }> => c.type === "call" && c.method === method,
	);
	if (cmd === undefined) throw new Error(`expected a ${method} call`);
	return cmd;
}

beforeAll(() => {
	installAnchorDocument();
});

beforeEach(() => {
	installTransportStubs();
	fetched.length = 0;
	saved.length = 0;
	FakeWebSocket.reply = null;
	// No deadline or toast timers to wait out; the fake socket answers at once.
	setBrowserGlobal("window", {
		setTimeout: () => 1,
	} as unknown as Window & typeof globalThis);
	installFetch();
	connect();
	FakeWebSocket.instances.at(-1)!.onopen?.();
	setState({ currentWorkspaceId: WORKSPACE, connected: true, error: "" });
});

afterEach(() => {
	mock.restore();
	FakeWebSocket.reply = null;
	setState({ connected: false, currentWorkspaceId: "", error: "" });
});

afterAll(() => {
	restoreBrowserGlobals();
	restoreAnchorDocument();
});

describe("/handoff --local notice", () => {
	const savedNotice = {
		type: "notice",
		level: "info",
		message:
			"Local handoff: /home/joshua/.omp/sessions/project/sess-handoff/brief.md\nReview it, then use /new in the same workspace and attach that file.",
		command: "/handoff",
		download: "handoff-brief",
	} as unknown as WireSessionEvent;

	test("the notice's download marker reaches the card item", () => {
		const before = state.items.length;
		applyEvent(savedNotice);
		expect(state.items.slice(before)).toMatchObject([
			{ kind: "notice", command: "/handoff", download: "handoff-brief" },
		]);
	});

	test("a notice without the marker offers no download", () => {
		const before = state.items.length;
		applyEvent({
			type: "notice",
			level: "info",
			message: "Handoff committed in place.",
			command: "/handoff",
		} as unknown as WireSessionEvent);
		const [item] = state.items.slice(before);
		expect(item).toMatchObject({ kind: "notice" });
		expect(item && "download" in item ? item.download : undefined).toBeUndefined();
	});
});

describe("downloadHandoffBrief", () => {
	test("saves the file the session names through the jailed download route", async () => {
		answerCall("downloadHandoffBrief", { path: SERVER_PATH, clientFilename: FILENAME });
		const pending = downloadHandoffBrief();
		await flushMicrotasks();
		// The browser names no file: the session resolves the brief it saved.
		expect(postedCall("downloadHandoffBrief").args ?? []).toEqual([]);
		await pending;

		expect(fetched).toEqual([
			`/ctl/sessions/${WORKSPACE}/download?path=${encodeURIComponent(SERVER_PATH)}`,
		]);
		expect(saved).toEqual([FILENAME]);
		expect(state.toasts.at(-1)?.text).toBe(`Saved ${FILENAME} (11 bytes).`);
	});

	test("a session with no brief reports the refusal and saves nothing", async () => {
		FakeWebSocket.reply = (cmd, ws) => {
			ws.ack(cmd.id);
			if (cmd.type === "call") {
				dispatch({
					type: "call_result",
					id: cmd.id,
					ok: false,
					error: "No /handoff --local brief is saved in this session.",
				} satisfies ServerFrame);
			}
		};
		const pending = downloadHandoffBrief();
		await flushMicrotasks();
		postedCall("downloadHandoffBrief");
		await pending;

		expect(fetched).toEqual([]);
		expect(saved).toEqual([]);
		expect(state.toasts.at(-1)?.text).toContain("No /handoff --local brief is saved");
	});

	test("a refused transfer reports the jail refusal and saves nothing", async () => {
		answerCall("downloadHandoffBrief", { path: SERVER_PATH, clientFilename: FILENAME });
		installFetch(403, "forbidden");
		const pending = downloadHandoffBrief();
		await flushMicrotasks();
		postedCall("downloadHandoffBrief");
		await pending;

		expect(saved).toEqual([]);
		expect(state.toasts.at(-1)?.text).toBe(
			"Download failed: Download blocked: path escapes the authorized roots.",
		);
	});
});
