/**
 * The MCP tab's "Replaced by built-ins" group, rendered with solid's SSR runtime: a server a
 * built-in replaces shows its reason, the file that declares it and Connect anyway, and the
 * group is absent when nothing is replaced.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { McpReplacedServer } from "#lib/wire/protocol";
import { McpTab } from "../../components/settings/integrations/McpTab";
import { setState } from "../../state";
import { createIntegrationState } from "../../store/slices/integrations";
import { installJsxShim, restoreJsxShim } from "../web.testkit";

beforeEach(() => installJsxShim());
afterEach(() => setState("integrations", createIntegrationState()));
afterAll(() => restoreJsxShim());

const kernel: McpReplacedServer = {
	name: "kernel",
	reason: "eval already runs JavaScript in a persistent kernel",
	path: "/home/u/.codex/config.toml",
	provider: "OpenAI Codex",
};

const render = (replaced: McpReplacedServer[], query = "") => {
	setState("integrations", {
		mcpServers: [],
		mcpPaths: { user: "/u/mcp.json", project: "/p/mcp.json" },
		mcpReplaced: replaced,
		extensionsQuery: query,
	});
	return renderToString(() => createComponent(McpTab, {}));
};

describe("McpTab replaced servers", () => {
	test("a replaced server shows its reason, its file and Connect anyway, not the empty note", () => {
		const html = render([kernel]);
		expect(html).toContain("Replaced by built-ins");
		expect(html).toContain(kernel.reason);
		expect(html).toContain(kernel.path);
		expect(html).toContain("Connect anyway");
		expect(html).not.toContain("No MCP servers configured");
	});

	test("the search finds a replaced server by the tool that declares it", () => {
		expect(render([kernel], "codex")).toContain("Connect anyway");
		const missed = render([kernel], "zzz");
		expect(missed).not.toContain("Connect anyway");
		expect(missed).toContain("Nothing matches the search.");
	});

	test("nothing replaced shows no group", () => {
		const html = render([]);
		expect(html).not.toContain("Replaced by built-ins");
		expect(html).toContain("No MCP servers configured");
	});
});
