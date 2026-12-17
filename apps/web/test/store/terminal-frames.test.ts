import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ServerFrame } from "#lib/wire/protocol";
import { connect, setState, state } from "../../state";
import {
	subscribeTerminalExit,
	subscribeTerminalOutput,
	type TerminalOutputChunk,
} from "../../store/terminal";
import { rejectPendingAttach, rejectPendingCalls } from "../../store/transport";
import {
	FakeWebSocket,
	attached,
	dispatch,
	installTransportStubs,
	restoreBrowserGlobals,
} from "../web.testkit";

let chunks: TerminalOutputChunk[] = [];
let exits: number[] = [];
let offOutput: () => void = () => {};
let offExit: () => void = () => {};

beforeEach(() => {
	installTransportStubs();
	setState({
		currentWorkspaceId: "",
		connected: false,
		terminal: { status: "idle", exitCode: null, error: null },
	});
	chunks = [];
	exits = [];
	offOutput = subscribeTerminalOutput((chunk) => chunks.push(chunk));
	offExit = subscribeTerminalExit((code) => exits.push(code));
	connect();
	FakeWebSocket.instances.at(-1)?.onopen?.();
});

afterEach(() => {
	offOutput();
	offExit();
	rejectPendingCalls(new Error("test teardown"));
	rejectPendingAttach(new Error("test teardown"));
	setState("terminal", { status: "idle", exitCode: null, error: null });
	restoreBrowserGlobals();
});

describe("terminal frames", () => {
	test("terminal_output delivers bytes for the attached scope to the pane listener", () => {
		dispatch(attached("a"));
		const frame: ServerFrame = { type: "terminal_output", data: "aGk=", offset: 4, scope: "a" };
		dispatch(frame);
		expect(chunks).toEqual([{ data: "aGk=", offset: 4 }]);
	});

	test("terminal_exit marks the store exited and notifies listeners", () => {
		dispatch(attached("a"));
		dispatch({ type: "terminal_exit", exitCode: 3, scope: "a" });
		expect(state.terminal).toEqual({ status: "exited", exitCode: 3, error: null });
		expect(exits).toEqual([3]);
	});

	test("frames for another scope are dropped by the stale-session guard", () => {
		dispatch(attached("a"));
		dispatch({ type: "terminal_output", data: "aGk=", offset: 0, scope: "b" });
		dispatch({ type: "terminal_exit", exitCode: 1, scope: "b" });
		expect(chunks).toEqual([]);
		expect(exits).toEqual([]);
		expect(state.terminal.status).toBe("idle");
	});

	test("a malformed terminal_output frame is ignored", () => {
		dispatch(attached("a"));
		const malformed = {
			type: "terminal_output",
			data: 7,
			offset: 0,
			scope: "a",
		} as unknown as ServerFrame;
		dispatch(malformed);
		expect(chunks).toEqual([]);
	});
});
