/**
 * The MCP tab's drop groups, rendered with solid's SSR runtime: a server a built-in replaces
 * shows its reason, the file that declares it and Connect anyway; a server its `platforms` skip
 * shows the same under "Skipped on this platform". A group is absent when its kind is.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { McpReplacedServer, McpServerSummary } from "#lib/wire/protocol";
import { McpServerDetailPanel } from "../../components/settings/integrations/McpServerDetailPanel";
import { McpTab } from "../../components/settings/integrations/McpTab";
import { setState } from "../../state";
import { createIntegrationState } from "../../store/slices/integrations";
import { installJsxShim, restoreJsxShim } from "../web.testkit";

beforeEach(() => installJsxShim());
afterEach(() => setState("integrations", createIntegrationState()));
afterAll(() => restoreJsxShim());

const kernel: McpReplacedServer = {
	name: "kernel",
	kind: "builtin",
	reason: "eval already runs JavaScript in a persistent kernel",
	path: "/home/u/.codex/config.toml",
	provider: "OpenAI Codex",
};

const windowsTools: McpServerSummary = {
	name: "windows-tools",
	transport: "stdio",
	status: "disabled",
	enabled: false,
	scope: "user",
	writable: true,
	command: "C:\\Program Files\\WindowsTools\\tools.exe",
	auth: "none",
};

const platformSkip: McpReplacedServer = {
	name: windowsTools.name,
	kind: "platform",
	reason: "configured for win32, not linux",
	path: "/home/u/mcp.json",
	provider: "OMP",
};

const render = (replaced: McpReplacedServer[], query = "", servers: McpServerSummary[] = []) => {
	setState("integrations", {
		mcpServers: servers,
		mcpPaths: { user: "/u/mcp.json", project: "/p/mcp.json" },
		mcpReplaced: replaced,
		extensionsQuery: query,
	});
	return renderToString(() => createComponent(McpTab, {}));
};

const renderPanel = (server: McpServerSummary, replaced: McpReplacedServer[]) => {
	setState("integrations", { mcpServers: [server], mcpReplaced: replaced });
	return renderToString(() => createComponent(McpServerDetailPanel, { server, onEdit: () => {} }));
};

describe("McpTab dropped servers", () => {
	test("a replaced server shows its reason, its file and Connect anyway, not the empty note", () => {
		const html = render([kernel]);
		expect(html).toContain("Replaced by built-ins");
		expect(html).toContain("<span >replaced</span>");
		expect(html).toContain(kernel.reason);
		expect(html).toContain(kernel.path);
		expect(html).toContain("Connect anyway");
		expect(html).not.toContain("No MCP servers configured");
	});

	test("a platform skip is labelled skipped on this platform, with no replaced group", () => {
		const html = render([platformSkip]);
		expect(html).toContain("Skipped on this platform");
		expect(html).toContain("<span >skipped on this platform</span>");
		expect(html).toContain(platformSkip.reason);
		expect(html).toContain("Connect anyway");
		expect(html).not.toContain("Replaced by built-ins");
		expect(html).not.toContain("No MCP servers configured");
	});

	test("both kinds show their own group, and the list badge says skipped for a platform skip", () => {
		const html = render([kernel, platformSkip], "", [windowsTools]);
		expect(html).toContain("Replaced by built-ins");
		expect(html).toContain("Skipped on this platform");
		expect(html).toMatch(/integrations-badge[^>]*>skipped</);
	});

	test("the search finds a dropped server by the tool that declares it", () => {
		expect(render([kernel], "codex")).toContain("Connect anyway");
		const missed = render([kernel], "zzz");
		expect(missed).not.toContain("Connect anyway");
		expect(missed).toContain("Nothing matches the search.");
	});

	test("nothing dropped shows no group", () => {
		const html = render([]);
		expect(html).not.toContain("Replaced by built-ins");
		expect(html).not.toContain("Skipped on this platform");
		expect(html).toContain("No MCP servers configured");
	});
});

describe("McpServerDetailPanel dropped servers", () => {
	test("a platform skip says skipped on this platform, not replaced by a built-in", () => {
		const html = renderPanel(windowsTools, [platformSkip]);
		expect(html).toContain(
			`Skipped on this platform: ${platformSkip.reason}. Turn it on to connect it anyway.`,
		);
		expect(html).not.toContain("Replaced by a built-in");
	});

	test("a builtin drop still says replaced by a built-in", () => {
		const html = renderPanel({ ...windowsTools, name: kernel.name }, [kernel]);
		expect(html).toContain(
			`Replaced by a built-in: ${kernel.reason}. Turn it on to connect it anyway.`,
		);
	});
});
