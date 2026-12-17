import { describe, expect, test } from "bun:test";
import {
	createTerminalState,
	decodeTerminalData,
	notifyTerminalExit,
	notifyTerminalOutput,
	subscribeTerminalExit,
	subscribeTerminalOutput,
	terminalOutputOf,
} from "../../store/terminal";

function base64Of(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

describe("terminal store slice", () => {
	test("createTerminalState starts idle with no exit or error", () => {
		expect(createTerminalState()).toEqual({ status: "idle", exitCode: null, error: null });
	});

	test("terminalOutputOf validates offset and data", () => {
		expect(terminalOutputOf({ data: "aGk=", offset: 4 })).toEqual({ data: "aGk=", offset: 4 });
		expect(terminalOutputOf({ data: "", offset: 0 })).toEqual({ data: "", offset: 0 });
		expect(terminalOutputOf({ data: "aGk=", offset: -1 })).toBeNull();
		expect(terminalOutputOf({ data: "aGk=", offset: 1.5 })).toBeNull();
		expect(terminalOutputOf({ data: 3, offset: 0 })).toBeNull();
		expect(terminalOutputOf({ offset: 0 })).toBeNull();
	});

	test("decodeTerminalData round-trips raw UTF-8 bytes and empty data", () => {
		const text = "héllo ✓\r\n";
		const bytes = new TextEncoder().encode(text);
		const decoded = decodeTerminalData(base64Of(bytes));
		expect(Array.from(decoded)).toEqual(Array.from(bytes));
		expect(new TextDecoder().decode(decoded)).toBe(text);
		expect(decodeTerminalData("").length).toBe(0);
	});

	test("output and exit listeners receive notifications until unsubscribed", () => {
		const chunks: Array<{ data: string; offset: number }> = [];
		const exits: number[] = [];
		const offOutput = subscribeTerminalOutput((chunk) => chunks.push(chunk));
		const offExit = subscribeTerminalExit((code) => exits.push(code));
		notifyTerminalOutput({ data: "aGk=", offset: 2 });
		notifyTerminalExit(0);
		offOutput();
		offExit();
		notifyTerminalOutput({ data: "bm8=", offset: 7 });
		notifyTerminalExit(9);
		expect(chunks).toEqual([{ data: "aGk=", offset: 2 }]);
		expect(exits).toEqual([0]);
	});
});
