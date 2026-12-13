import type {
	ManagedSkillSummary,
	ManagedSkillsState,
	McpInspection,
	McpReplacedServer,
	McpServerInput,
	McpServerSummary,
	PluginDetail,
	PluginSettingValue,
	PluginSummary,
	SkillsState,
} from "#lib/wire/protocol";
import type { CallHandlers } from "../session";
import {
	mcpInspectionFewTools,
	mcpInspectionLinear,
	mcpInspectionTools,
	mcpServers,
	skillDetails,
	skillEntries,
	UNTRUSTED_SKILL_LINE,
} from "./overlays";
import { pluginDetail, pluginSummaries } from "./plugins";

/** getMcpState answer: the four fixture servers and both config paths. */
export const mcpStateFixture = {
	servers: mcpServers,
	paths: {
		user: "/home/joshua/.config/omp/mcp.json",
		project: "/home/joshua/Repos/omp-web/.omp/mcp.json",
	},
	projectConfigEnabled: true,
};

const EVAL_REPLACES = "eval already runs JavaScript in a persistent kernel";

/** Codex Desktop's node_repl, which a Codex config registers and the eval built-in replaces. */
export const codexNodeRepl: McpReplacedServer = {
	name: "node_repl",
	kind: "builtin",
	reason: EVAL_REPLACES,
	path: "/home/joshua/.codex/config.toml",
	provider: "OpenAI Codex",
};

/** A node_repl the user mcp.json declares: listed switched off, and replaced for the same reason. */
export const userNodeRepl: McpServerSummary = {
	name: "repl",
	transport: "stdio",
	status: "disabled",
	enabled: false,
	scope: "user",
	writable: true,
	command: "/opt/codex/cua_node/bin/node_repl",
	args: [],
	envKeys: [],
	auth: "none",
	toggleFile: mcpStateFixture.paths.user,
};

/** The replacement of {@link userNodeRepl}, as getMcpState reports it. */
export const userNodeReplReplaced: McpReplacedServer = {
	name: userNodeRepl.name,
	kind: "builtin",
	reason: EVAL_REPLACES,
	path: mcpStateFixture.paths.user,
	provider: "OMP",
};

/** A user mcp.json server whose `platforms` omit this OS: discovery skips it here, not replaces it. */
export const windowsOnlyServer: McpServerSummary = {
	name: "windows-tools",
	transport: "stdio",
	status: "disabled",
	enabled: false,
	scope: "user",
	writable: true,
	command: "C:\\Program Files\\WindowsTools\\tools.exe",
	args: [],
	envKeys: [],
	auth: "none",
	toggleFile: mcpStateFixture.paths.user,
};

/** The platform skip of {@link windowsOnlyServer}, as getMcpState reports it. */
export const windowsOnlySkipped: McpReplacedServer = {
	name: windowsOnlyServer.name,
	kind: "platform",
	reason: "configured for win32, not linux",
	path: mcpStateFixture.paths.user,
	provider: "OMP",
};

/**
 * `answerCalls` handlers for a session where a built-in replaces two node_repl servers: the Codex
 * config's (in no other list) and the user mcp.json's (listed switched off). mcpEnable, which
 * Connect anyway and the switch send, connects one as `/mcp enable <name>` does; the Codex one
 * then joins the list with that config as its source.
 */
export function replacedServerCalls(): CallHandlers {
	let replaced = [codexNodeRepl, userNodeReplReplaced];
	let servers = [...structuredClone(mcpServers), structuredClone(userNodeRepl)];
	return {
		...extensionCalls(),
		getMcpState: () => ({
			...mcpStateFixture,
			servers: structuredClone(servers),
			replaced: structuredClone(replaced),
		}),
		mcpEnable: (args) => {
			const name = String(args[0]);
			const connected = { enabled: true, status: "connected", toolCount: 1 } as const;
			replaced = replaced.filter((server) => server.name !== name);
			servers = servers.some((server) => server.name === name)
				? servers.map((server) => (server.name === name ? { ...server, ...connected } : server))
				: [
						...servers,
						{
							...connected,
							name,
							transport: "stdio",
							scope: "discovered",
							writable: false,
							source: `${codexNodeRepl.provider} (${codexNodeRepl.path})`,
							command: "/opt/codex/cua_node/bin/node_repl",
							auth: "none",
							toggleFile: mcpStateFixture.paths.user,
						},
					];
			return { ok: true, detail: "MCP servers reloaded" };
		},
	};
}

/**
 * `answerCalls` handlers for a session where the user mcp.json's windows-tools lists another OS:
 * discovery skips it here, so it is listed switched off and under Skipped on this platform.
 * mcpEnable, which Connect anyway and the switch send, connects it as `/mcp enable <name>` does.
 */
export function platformDropCalls(): CallHandlers {
	let replaced = [windowsOnlySkipped];
	let servers = [...structuredClone(mcpServers), structuredClone(windowsOnlyServer)];
	return {
		...extensionCalls(),
		getMcpState: () => ({
			...mcpStateFixture,
			servers: structuredClone(servers),
			replaced: structuredClone(replaced),
		}),
		mcpEnable: (args) => {
			const name = String(args[0]);
			const connected = { enabled: true, status: "connected", toolCount: 1 } as const;
			replaced = replaced.filter((server) => server.name !== name);
			servers = servers.map((server) =>
				server.name === name ? { ...server, ...connected } : server,
			);
			return { ok: true, detail: "MCP servers reloaded" };
		},
	};
}

/** getSkillsState answer: the two fixture skills with one warning. */
export const skillsStateFixture: SkillsState = {
	skills: skillEntries,
	warnings: [
		"Skipped /home/joshua/Repos/omp-web/.omp/skills/broken/SKILL.md: missing description.",
	],
};

/** The isolated directory auto-learn writes to, named by the Skills tab's Learned section. */
export const managedSkillsRoot = "/home/joshua/.omp/agent/managed-skills";

/** Learned skills: one with full provenance and one the agent learned before provenance stamping. */
export const managedSkillEntries: ManagedSkillSummary[] = [
	{
		name: "pdf-tables",
		description: "Extract tables from PDF attachments into markdown.",
		path: `${managedSkillsRoot}/pdf-tables/SKILL.md`,
		provenance: {
			generator: "learn",
			created: "2026-11-28T16:20:00.000Z",
			updated: "2026-12-11T09:42:00.000Z",
			sessions: ["sess_9d2c", "sess_09a41c"],
			projects: ["/home/joshua/Repos/omp-web"],
		},
	},
	{
		name: "release-notes",
		description: "Draft release notes from the commits since the last tag.",
		path: `${managedSkillsRoot}/release-notes/SKILL.md`,
	},
];

/** getManagedSkills answer: the learned fixtures in the managed directory. */
export const managedSkillsStateFixture: ManagedSkillsState = {
	root: managedSkillsRoot,
	skills: managedSkillEntries,
};

/** The inspection `mcpInspect` answers per server name; any other server reports nothing. */
const inspections: Record<string, McpInspection> = {
	filesystem: mcpInspectionTools.inspection,
	github: mcpInspectionFewTools.inspection,
	linear: mcpInspectionLinear.inspection,
	postgres: {
		server: { name: "mcp-server-postgres", version: "0.6.2" },
		tools: [
			{
				name: "query",
				description: "Run a read-only SQL query.",
				parameters: [{ name: "sql", type: "string", required: true }],
			},
			{ name: "list_tables", description: "List the tables of the database.", parameters: [] },
			{
				name: "describe_table",
				description: "Columns, types and indexes of a table.",
				parameters: [{ name: "table", type: "string", required: true }],
			},
		],
		resources: [],
		prompts: [],
	},
};

/**
 * `answerCalls` handlers for the Extensions dialog: both inventories, skill detail by name, and
 * MCP inspection by server. Pass overrides to make one of them slow or fail.
 */
export function extensionCalls(overrides: CallHandlers = {}): CallHandlers {
	return {
		getMcpState: () => mcpStateFixture,
		getSkillsState: () => skillsStateFixture,
		getManagedSkills: () => structuredClone(managedSkillsStateFixture),
		getSkillDetail: (args) => {
			const detail = skillDetails[String(args[0])];
			if (!detail) throw new Error(`Unknown skill: ${String(args[0])}`);
			return detail;
		},
		mcpInspect: (args) => inspections[String(args[0])] ?? { tools: [], resources: [], prompts: [] },
		...overrides,
	};
}

/** The fixture servers with every enabled one connected: the oauth server signed in, no errors. */
function connectedServers(): McpServerSummary[] {
	return mcpServers.map(({ error: _error, ...server }) =>
		server.enabled
			? { ...server, status: "connected", toolCount: inspections[server.name]?.tools.length }
			: server,
	);
}

/**
 * Every Extensions dialog call over one in-memory inventory, as a healthy session answers it:
 * every enabled MCP server connected, no skill warnings, and writes that stick (toggling a
 * server, skill or plugin, adding, editing and removing a server, plugin features and settings).
 */
export function extensionStateCalls(): CallHandlers {
	let servers = connectedServers();
	let skills = structuredClone(skillEntries);
	let managed = structuredClone(managedSkillEntries);
	let plugins: PluginSummary[] = structuredClone(pluginSummaries);
	const details = new Map<string, PluginDetail>([
		[pluginDetail.name, structuredClone(pluginDetail)],
		...plugins
			.filter((plugin) => plugin.name !== pluginDetail.name)
			.map((plugin): [string, PluginDetail] => [
				plugin.name,
				{ ...plugin, features: [], featuresCustomized: false, settings: [] },
			]),
	]);
	const done = (detail: string) => ({ ok: true, detail });
	const setServer = (name: string, patch: Partial<McpServerSummary>) => {
		servers = servers.map((server) => (server.name === name ? { ...server, ...patch } : server));
	};
	const fromInput = (input: McpServerInput): McpServerSummary => ({
		name: input.name,
		transport: input.transport,
		status: "connected",
		enabled: true,
		scope: input.scope,
		writable: true,
		...(input.transport === "stdio"
			? { command: input.command, args: input.args ?? [], envKeys: Object.keys(input.env ?? {}) }
			: { url: input.url, headerNames: Object.keys(input.headers ?? {}) }),
		auth: input.token ? "token" : "none",
		toolCount: 4,
		toggleFile:
			input.scope === "project" ? mcpStateFixture.paths.project : mcpStateFixture.paths.user,
	});
	const plugin = (name: unknown): PluginDetail => {
		const detail = details.get(String(name));
		if (detail === undefined) throw new Error(`Unknown plugin: ${String(name)}`);
		return detail;
	};
	const savePlugin = (detail: PluginDetail): PluginDetail => {
		details.set(detail.name, detail);
		plugins = plugins.map((row) =>
			row.name === detail.name ? { ...row, enabled: detail.enabled } : row,
		);
		return structuredClone(detail);
	};
	return {
		...extensionCalls(),
		getMcpState: () => ({ ...mcpStateFixture, servers: structuredClone(servers) }),
		getSkillsState: () => ({ skills: structuredClone(skills), warnings: [] }),
		getSkillDetail: (args) => {
			const detail = skillDetails[String(args[0])];
			if (!detail) throw new Error(`Unknown skill: ${String(args[0])}`);
			// The sanitizer check belongs to the stories: a real SKILL.md has no such line.
			return { ...detail, body: detail.body.replace(`\n\n${UNTRUSTED_SKILL_LINE}`, "") };
		},
		mcpEnable: (args) => {
			setServer(String(args[0]), {
				enabled: true,
				status: "connected",
				toolCount: inspections[String(args[0])]?.tools.length,
			});
			return done(`Enabled ${String(args[0])}.`);
		},
		mcpDisable: (args) => {
			setServer(String(args[0]), { enabled: false, status: "disabled" });
			return done(`Disabled ${String(args[0])}.`);
		},
		mcpReconnect: (args) => done(`Reconnected ${String(args[0])}.`),
		mcpOAuthRevoke: (args) => done(`Signed out of ${String(args[0])}.`),
		mcpTest: (args) => ({
			ok: true,
			detail: "Connected in 84 ms.",
			tools: (inspections[String(args[0])]?.tools ?? []).map((tool) => tool.name),
		}),
		mcpAdd: (args) => {
			const input = args[0] as McpServerInput;
			servers = [...servers, fromInput(input)];
			return done(`Added ${input.name}.`);
		},
		mcpUpdate: (args) => {
			const input = args[0] as McpServerInput;
			servers = servers.map((server) => (server.name === input.name ? fromInput(input) : server));
			return done(`Saved ${input.name}.`);
		},
		mcpRemove: (args) => {
			servers = servers.filter((server) => server.name !== String(args[0]));
			return done(`Removed ${String(args[0])}.`);
		},
		setSkillEnabled: (args) => {
			skills = skills.map((skill) =>
				skill.name === String(args[0]) ? { ...skill, enabled: args[1] === true } : skill,
			);
			return { skills: structuredClone(skills), warnings: [] } satisfies SkillsState;
		},
		getManagedSkills: () => ({
			root: managedSkillsRoot,
			skills: structuredClone(managed),
		}),
		deleteManagedSkill: (args) => {
			const name = String(args[0]);
			if (!managed.some((entry) => entry.name === name))
				throw new Error(`Managed skill "${name}" does not exist.`);
			managed = managed.filter((entry) => entry.name !== name);
			skills = skills.filter((skill) => skill.name !== name);
			return { root: managedSkillsRoot, skills: structuredClone(managed) };
		},
		reloadIntegrations: () => done("Reloaded skills, commands and MCP servers."),
		listPlugins: () => structuredClone(plugins),
		getPluginConfig: (args) => structuredClone(plugin(args[0])),
		setPluginEnabled: (args) => savePlugin({ ...plugin(args[0]), enabled: args[1] === true }),
		setPluginFeatures: (args) => {
			const detail = plugin(args[0]);
			const picked = args[1] as string[] | null;
			return savePlugin({
				...detail,
				featuresCustomized: picked !== null,
				features: detail.features.map((feature) => ({
					...feature,
					enabled: picked === null ? feature.default : picked.includes(feature.name),
				})),
			});
		},
		setPluginSetting: (args) => {
			const detail = plugin(args[0]);
			const value = args[2] as PluginSettingValue | null;
			return savePlugin({
				...detail,
				settings: detail.settings.map((setting) =>
					setting.key !== String(args[1])
						? setting
						: value === null
							? { ...setting, value: undefined, set: false }
							: { ...setting, value, set: true },
				),
			});
		},
	};
}
