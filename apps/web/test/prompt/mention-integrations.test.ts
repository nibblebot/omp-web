/**
 * `@computer` / `@browser` / `@int:` composer mentions: the row rules (mixed vs
 * `@int:` scoped, the SDK mention URL each row inserts), the draft chip
 * detection/removal, and the send path: a completed mention reaches `prompt`
 * byte for byte (the SDK session parses the URL and enables the tool).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ClientCommand, IntegrationMentionEntry } from "#lib/wire/protocol";
import { dispatchInput, parseInput } from "../../prompt/commands";
import {
	integrationMentionRows,
	integrationMentionsInDraft,
	parseIntegrationMention,
	removeIntegrationMention,
} from "../../prompt/mention-integrations";
import { connect, setState } from "../../state";
import {
	FakeWebSocket,
	installTransportStubs,
	posted,
	restoreBrowserGlobals,
} from "../web.testkit";

const entries: IntegrationMentionEntry[] = [
	{
		url: "help://eval/computer",
		label: "Computer use",
		detail: "Screenshots, input and accessibility on this machine",
		icon: "computer",
	},
	{
		url: "help://eval/browser",
		label: "Browser",
		detail: "Scripted browser automation with a microphone",
		icon: "globe",
	},
	{
		url: "mcp://github://repos/omp-web",
		label: "omp-web",
		detail: "github://repos/omp-web",
		icon: "mcp",
		server: "github",
	},
];

beforeEach(() => {
	installTransportStubs();
	setState({ connected: false, sessionId: "sess_mentions", items: [], currentWorkspaceId: "" });
});

afterEach(restoreBrowserGlobals);

describe("parseIntegrationMention", () => {
	test("@int: scopes to integrations, any case", () => {
		expect(parseIntegrationMention("int:")).toEqual({ scoped: true, query: "" });
		expect(parseIntegrationMention("INT:comp")).toEqual({ scoped: true, query: "comp" });
	});

	test("a plain @ body stays mixed and keeps its colons", () => {
		expect(parseIntegrationMention("computer")).toEqual({ scoped: false, query: "computer" });
		expect(parseIntegrationMention("apps/web:10")).toEqual({ scoped: false, query: "apps/web:10" });
		expect(parseIntegrationMention("internal")).toEqual({ scoped: false, query: "internal" });
	});
});

describe("integrationMentionRows", () => {
	test("an empty query keeps the session order: preludes first, then MCP resources", () => {
		expect(integrationMentionRows("", entries).map((row) => row.label)).toEqual([
			"Computer use",
			"Browser",
			"omp-web",
		]);
	});

	test("a row inserts the SDK mention URL unchanged", () => {
		const row = integrationMentionRows("computer", entries)[0]!;
		expect(row.apply).toBe("help://eval/computer ");
		expect(row.entry.url).toBe("help://eval/computer");
	});

	test("@int: ranks the strong label match first and inserts its URL", () => {
		const rows = integrationMentionRows("int:brow", entries);
		expect(rows[0]!.label).toBe("Browser");
		expect(rows[0]!.apply).toBe("help://eval/browser ");
	});

	test("a bare @ query does not match descriptions; @int: does", () => {
		expect(integrationMentionRows("microphone", entries)).toEqual([]);
		expect(integrationMentionRows("int:microphone", entries).map((row) => row.label)).toEqual([
			"Browser",
		]);
	});

	test("the mixed list is capped; @int: shows every entry", () => {
		const many = [
			...entries,
			...entries.map((entry, i) => ({ ...entry, url: `${entry.url}/${i}` })),
		];
		expect(integrationMentionRows("", many)).toHaveLength(4);
		expect(integrationMentionRows("int:", many)).toHaveLength(6);
	});

	test("an MCP row carries its server in the detail", () => {
		const row = integrationMentionRows("github", entries)[0]!;
		expect(row.detail).toBe("github · github://repos/omp-web");
	});
});

describe("draft mentions", () => {
	test("finds known mention URLs and ignores unknown ones", () => {
		const text =
			"help://eval/browser read help://eval/computer then mcp://github://repos/omp-web and help://eval/unknown";
		expect(integrationMentionsInDraft(text, entries).map((m) => m.entry.url)).toEqual([
			"help://eval/browser",
			"help://eval/computer",
			"mcp://github://repos/omp-web",
		]);
	});

	test("removing a mention takes one separator space and keeps the sentence", () => {
		const text = "Screenshot the window help://eval/computer and compare";
		const [mention] = integrationMentionsInDraft(text, entries);
		expect(removeIntegrationMention(text, mention!)).toBe("Screenshot the window and compare");
	});

	test("removing a trailing or sole mention leaves no dangling space", () => {
		const trailing = "Take the screenshot help://eval/computer";
		expect(
			removeIntegrationMention(trailing, integrationMentionsInDraft(trailing, entries)[0]!),
		).toBe("Take the screenshot");
		const sole = "mcp://github://repos/omp-web";
		expect(removeIntegrationMention(sole, integrationMentionsInDraft(sole, entries)[0]!)).toBe("");
	});
});

describe("send path", () => {
	test("a message carrying an SDK mention is plain text, not a command", () => {
		expect(parseInput("help://eval/computer")).toEqual({ kind: "text" });
	});

	test("a completed mention reaches prompt byte for byte", () => {
		connect();
		FakeWebSocket.instances.at(-1)!.onopen?.();
		const text = "Screenshot the settings window help://eval/computer and compare it with the mock";
		dispatchInput(text, undefined, "enter");
		const sent = posted.find(
			(command): command is Extract<ClientCommand, { type: "call" }> =>
				command.type === "call" && command.method === "prompt",
		);
		expect(sent?.args?.[0]).toBe(text);
	});
});
