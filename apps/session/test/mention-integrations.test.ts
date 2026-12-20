/**
 * `getIntegrationMentions`: the session answers the composer's `@computer` /
 * `@browser` / `@int:` rows from the SDK's integration mention source (the
 * mentionable eval preludes plus the loaded MCP resource catalogs), and the
 * method is read-only so browsing a draft never broadcasts session state.
 */
import { describe, expect, test } from "bun:test";
import type { MCPManager } from "@oh-my-pi/pi-coding-agent/mcp/manager";
import { READ_ONLY_METHODS, type IntegrationMentionEntry } from "#lib/wire/protocol";
import { createWebMethods } from "../methods";
import type { SessionEntry } from "../session-entry";

function webMethods() {
	return createWebMethods({
		sessionLocks: { change: (_target, run) => run() },
		settings: {} as never,
		authStorage: {} as never,
		collab: {} as never,
		broker: {} as never,
		materializeSession: async () => ({ alreadyPresent: true as const }),
		sessionsDir: "/tmp/mention-integrations-sessions",
		cwd: "/tmp/mention-integrations-cwd",
		hasCallbackPair: () => false,
	});
}

describe("getIntegrationMentions", () => {
	test("lists the eval preludes and the loaded MCP resources, then warms the rest", async () => {
		const warmed: string[] = [];
		const manager = {
			getConnectedServers: () => ["github", "slow"],
			getServerResources: (name: string) =>
				name === "github"
					? {
							resources: [
								{
									uri: "repos/omp-web",
									name: "omp-web",
									title: "omp-web repo",
									description: "The repository",
								},
							],
							templates: [],
						}
					: undefined,
			ensureServerResources: async (name: string) => {
				warmed.push(name);
			},
		} as unknown as MCPManager;
		const entry = { mcpManager: manager } as unknown as SessionEntry;

		const answer = (await webMethods().methods.getIntegrationMentions!(entry, [])) as {
			entries: IntegrationMentionEntry[];
		};

		expect(answer.entries).toEqual([
			{
				url: "help://eval/computer",
				label: "Computer use",
				detail: "Screenshots, input and accessibility on this machine",
				icon: "computer",
			},
			{
				url: "help://eval/browser",
				label: "Browser use",
				detail: "Scripted browser automation",
				icon: "globe",
			},
			{
				url: "mcp://repos/omp-web",
				label: "omp-web repo",
				detail: "repos/omp-web",
				icon: "link",
				server: "github",
			},
		]);
		// The catalog still loading is fetched for the next open, never awaited here.
		await Promise.resolve();
		expect(warmed).toEqual(["slow"]);
	});

	test("a session without an MCP manager still lists the preludes", async () => {
		const entry = {} as unknown as SessionEntry;
		const answer = (await webMethods().methods.getIntegrationMentions!(entry, [])) as {
			entries: IntegrationMentionEntry[];
		};
		expect(answer.entries.map((row) => row.url)).toEqual([
			"help://eval/computer",
			"help://eval/browser",
		]);
	});

	test("is read-only", () => {
		expect(READ_ONLY_METHODS.getIntegrationMentions).toBe(true);
	});
});
