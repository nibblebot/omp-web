import { validateServerConfig } from "@oh-my-pi/pi-coding-agent/mcp/config";
import { clearCache as clearFsCache } from "@oh-my-pi/pi-coding-agent/capability/fs";
import {
	connectToServer,
	disconnectServer,
	listPrompts,
	listResources,
	listTools,
} from "@oh-my-pi/pi-coding-agent/mcp/client";
import {
	addMCPServer,
	readDisabledServers,
	readMCPConfigFile,
	removeMCPServer,
	setMcpServerEnabled,
	updateMCPServer,
	validateServerName,
} from "@oh-my-pi/pi-coding-agent/mcp/config-writer";
import { MCPManager } from "@oh-my-pi/pi-coding-agent/mcp/manager";
import {
	mcpOAuthCredentialIdsForServerUrl,
	removeManagedMcpOAuthCredentials,
} from "@oh-my-pi/pi-coding-agent/mcp/oauth-credentials";
import { findMcpServerForAuth } from "@oh-my-pi/pi-coding-agent/mcp/oauth-reauth";
import { cfgMcpEnableProjectConfig } from "@oh-my-pi/pi-coding-agent/mcp/settings";
import {
	resolveMCPTransformContext,
	type MCPDroppedServer,
} from "@oh-my-pi/pi-coding-agent/mcp/transforms";
import type { MCPServerConfig } from "@oh-my-pi/pi-coding-agent/mcp/types";
import { getMCPConfigPath } from "@oh-my-pi/pi-utils";
import { toolParams } from "@oh-my-pi/pi-coding-agent/ui/overlays/panels/extensions-data";
import type {
	McpActionResult,
	McpConnectionState,
	McpInspection,
	McpScope,
	McpServerInput,
	McpServerSummary,
	McpReplacedServer,
	McpState,
	McpTestResult,
	McpTransport,
	WebMethodName,
} from "#lib/wire/protocol";
import type { SessionEntry } from "./session-entry";

// MCP integration methods. Config writes go through the SDK config-writer and
// every change reloads the SDK manager, the same flow the TUI `/mcp` uses.
// Secret values (env, header values, tokens) are never returned: summaries
// carry key names only.

export interface McpMethodsDeps {
	broadcastAvailableCommands(entry: SessionEntry): Promise<void>;
}

type Handler = (entry: SessionEntry, args: unknown[]) => Promise<unknown>;
type Connection = Awaited<ReturnType<typeof connectToServer>>;
type McpMethodName = Extract<WebMethodName, "getMcpState" | "reloadIntegrations" | `mcp${string}`>;

/** Last discovery failure per manager, so a server that never connected can say why. */
const discoveryErrors = new WeakMap<MCPManager, Map<string, string>>();

// Serializes config writes and reloads; a reload disconnects every server, so
// two overlapping reloads would race on the manager.
let tail: Promise<unknown> = Promise.resolve();
function serialized<T>(run: () => Promise<T>): Promise<T> {
	const next = tail.then(run, run);
	tail = next.then(
		() => undefined,
		() => undefined,
	);
	return next;
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function text(value: unknown, field: string): string {
	if (typeof value !== "string" || !value.trim()) throw new Error(`${field} is required`);
	return value.trim();
}

function scopeOf(value: unknown): McpScope {
	if (value !== "user" && value !== "project") throw new Error("scope must be user or project");
	return value;
}

function parseInput(value: unknown): McpServerInput {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("MCP server input must be an object");
	}
	const input = value as McpServerInput;
	if (input.transport !== "stdio" && input.transport !== "http" && input.transport !== "sse") {
		throw new Error("transport must be stdio, http or sse");
	}
	return { ...input, name: text(input.name, "name"), scope: scopeOf(input.scope) };
}

function paths(cwd: string): Record<McpScope, string> {
	return { user: getMCPConfigPath("user", cwd), project: getMCPConfigPath("project", cwd) };
}

async function readServers(filePath: string): Promise<Record<string, MCPServerConfig>> {
	return (await readMCPConfigFile(filePath)).mcpServers ?? {};
}

function requireManager(entry: SessionEntry): MCPManager {
	if (!entry.mcpManager) throw new Error("MCP is not enabled for this session");
	return entry.mcpManager;
}

async function hasServer(entry: SessionEntry, name: string): Promise<boolean> {
	const manager = entry.mcpManager;
	// A server a built-in replaces is known only to the manager's drops; mcpEnable connects it anyway.
	if (manager?.getAllServerNames().includes(name) || manager?.getBuiltinDrops().has(name)) {
		return true;
	}
	const p = paths(entry.cwd);
	return (
		Object.hasOwn(await readServers(p.project), name) ||
		Object.hasOwn(await readServers(p.user), name)
	);
}

async function findConfig(entry: SessionEntry, name: string): Promise<MCPServerConfig> {
	const live = entry.mcpManager?.getServerConfig(name);
	if (live) return live;
	// The SDK's resolver is what `/mcp test` and `/mcp reauth` use: it skips project
	// config while `mcp.enableProjectConfig` is off, so an opted-out project entry
	// (a stdio command from the repo) is never spawned by a test or inspect click.
	const enableProjectConfig = cfgMcpEnableProjectConfig.get(entry.session.settings);
	const found = await findMcpServerForAuth(name, entry.cwd, undefined, { enableProjectConfig });
	if (found) return found.config;
	if (!enableProjectConfig && Object.hasOwn(await readServers(paths(entry.cwd).project), name)) {
		throw new Error(
			`${name} is declared in the project config, which is off (mcp.enableProjectConfig)`,
		);
	}
	throw new Error(`Unknown MCP server: ${name}`);
}

/** Merges env/header edits: a `null` value keeps the stored value; an omitted key is removed. */
function mergeValues(
	prev: Record<string, string> | undefined,
	next: Record<string, string | null> | undefined,
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(next ?? {})) {
		if (value !== null) out[key] = value;
		else if (prev && Object.hasOwn(prev, key)) out[key] = prev[key] as string;
	}
	return out;
}

function buildConfig(input: McpServerInput, prev?: MCPServerConfig): MCPServerConfig {
	const transport = input.transport;
	// Carry unrelated options (timeout, oauth, enabled, ...) only across a same-transport edit.
	const base =
		prev && (prev.type ?? "stdio") === (transport === "stdio" ? "stdio" : transport)
			? prev
			: undefined;
	if (transport === "stdio") {
		return {
			...base,
			type: "stdio",
			command: text(input.command, "command"),
			args: input.args ?? [],
			env: mergeValues(base && "env" in base ? base.env : undefined, input.env),
		} as MCPServerConfig;
	}
	const raw = text(input.url, "url");
	const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
	const headers = mergeValues(base && "headers" in base ? base.headers : undefined, input.headers);
	if (input.token) headers.Authorization = `Bearer ${input.token}`;
	return { ...base, type: transport, url, headers } as MCPServerConfig;
}

function assertValid(name: string, config: MCPServerConfig): void {
	const errors = validateServerConfig(name, config);
	if (errors.length > 0) throw new Error(errors.join("; "));
}

/** Drops userinfo, query and fragment; a URL may embed credentials or tokens. */
function sanitizeUrl(url: string): string {
	return url.replace(/\/\/[^@/]*@/, "//").split(/[?#]/)[0] ?? "";
}

interface ReadContext {
	manager?: MCPManager;
	disabled: Set<string>;
	replaced: ReadonlyMap<string, MCPDroppedServer>;
	errors: Map<string, string>;
	toolCounts: Map<string, number>;
	toggleFiles: Map<string, string>;
}

/**
 * The server's own config file, passed to `setMcpServerEnabled` as `sourcePath`. Only formats
 * this codebase owns qualify (the TUI dashboard applies the same rule); tool-owned configs
 * (opencode.json, claude.json, ...) are never mutated, so the toggle falls back to the user file.
 * A server a built-in replaces never connected, so its drop names the file.
 */
function ownedSourcePath(manager: MCPManager | undefined, name: string): string | undefined {
	const source = manager?.getSource(name) ?? manager?.getBuiltinDrops().get(name)?.source;
	return source && (source.provider === "native" || source.provider === "mcp-json")
		? source.path
		: undefined;
}

/**
 * The file `setMcpServerEnabled` writes for `name`: the first of sourcePath, project, user that
 * declares it (same order as the SDK), else the user mcp.json denylist/allowlist.
 */
async function toggleFileFor(
	name: string,
	sourcePath: string | undefined,
	p: Record<McpScope, string>,
): Promise<string> {
	for (const filePath of new Set([sourcePath, p.project, p.user])) {
		if (filePath === undefined) continue;
		const servers = await readServers(filePath).catch(
			() => ({}) as Record<string, MCPServerConfig>,
		);
		if (servers[name] !== undefined) return filePath;
	}
	return p.user;
}

function summarize(
	name: string,
	config: MCPServerConfig,
	scope: McpServerSummary["scope"],
	writable: boolean,
	ctx: ReadContext,
	source?: string,
): McpServerSummary {
	// A server a built-in replaces, or another platform's list skips, shows switched off, as the
	// SDK's extensions dashboard shows it: switching it on is mcpEnable, which connects it anyway.
	const enabled = config.enabled !== false && !ctx.disabled.has(name) && !ctx.replaced.has(name);
	const status: McpConnectionState = enabled
		? (ctx.manager?.getConnectionStatus(name) ?? "disconnected")
		: "disabled";
	let transport: McpTransport = "stdio";
	if ("url" in config) transport = config.type === "sse" ? "sse" : "http";
	const headerNames = "url" in config && config.headers ? Object.keys(config.headers) : undefined;
	const hasAuthHeader = headerNames?.some((key) => key.toLowerCase() === "authorization") ?? false;
	let auth: McpServerSummary["auth"] = "none";
	if (config.auth?.type === "oauth") auth = "oauth";
	else if (config.auth || hasAuthHeader) auth = "token";
	return {
		name,
		transport,
		status,
		enabled,
		scope,
		writable,
		toggleFile: ctx.toggleFiles.get(name),
		source,
		command: "command" in config ? config.command : undefined,
		args: "args" in config ? config.args : undefined,
		envKeys: "command" in config && config.env ? Object.keys(config.env) : undefined,
		url: "url" in config ? sanitizeUrl(config.url) : undefined,
		headerNames,
		auth,
		toolCount: ctx.toolCounts.get(name) ?? 0,
		error: ctx.errors.get(name),
	};
}

async function readState(entry: SessionEntry): Promise<McpState> {
	const manager = entry.mcpManager;
	const p = paths(entry.cwd);
	const [project, user, disabledList] = await Promise.all([
		readServers(p.project),
		readServers(p.user),
		readDisabledServers(p.user),
	]);
	const toolCounts = new Map<string, number>();
	for (const tool of manager?.getTools() ?? []) {
		const server = (tool as { mcpServerName?: string }).mcpServerName;
		if (server) toolCounts.set(server, (toolCounts.get(server) ?? 0) + 1);
	}
	const names = new Set([
		...Object.keys(project),
		...Object.keys(user),
		...(manager?.getAllServerNames() ?? []),
	]);
	const toggleFiles = new Map<string, string>();
	await Promise.all(
		[...names].map(async (name) =>
			toggleFiles.set(name, await toggleFileFor(name, ownedSourcePath(manager, name), p)),
		),
	);
	const replaced = manager?.getBuiltinDrops() ?? new Map<string, MCPDroppedServer>();
	const ctx: ReadContext = {
		manager,
		disabled: new Set(disabledList),
		replaced,
		errors: (manager && discoveryErrors.get(manager)) ?? new Map(),
		toolCounts,
		toggleFiles,
	};
	const servers: McpServerSummary[] = [];
	const seen = new Set<string>();
	for (const [name, config] of Object.entries(project)) {
		seen.add(name);
		servers.push(summarize(name, config, "project", true, ctx));
	}
	for (const [name, config] of Object.entries(user)) {
		if (seen.has(name)) continue;
		seen.add(name);
		servers.push(summarize(name, config, "user", true, ctx));
	}
	for (const name of manager?.getAllServerNames() ?? []) {
		if (seen.has(name)) continue;
		const config = manager?.getServerConfig(name);
		if (!config) continue;
		const source = manager?.getSource(name);
		servers.push(
			summarize(
				name,
				config,
				"discovered",
				false,
				ctx,
				source ? `${source.providerName} (${source.path})` : undefined,
			),
		);
	}
	return {
		servers,
		paths: { user: p.user, project: p.project },
		projectConfigEnabled: cfgMcpEnableProjectConfig.get(entry.session.settings),
		replaced: [...replaced].map(([name, drop]): McpReplacedServer => ({
			name,
			kind: drop.kind,
			reason: drop.reason,
			path: drop.source.path,
			provider: drop.source.providerName,
		})),
	};
}

/** Discovers servers with the session's filters and returns their connection errors. */
async function discoverServers(
	entry: SessionEntry,
	manager: MCPManager,
): Promise<Map<string, string>> {
	// External edits to mcp.json otherwise keep a stale command or env after reload.
	clearFsCache();
	const result = await manager.discoverAndConnect({
		enableProjectConfig: cfgMcpEnableProjectConfig.get(entry.session.settings),
		filterExa: true,
		filterBrowser: entry.session
			.getEvalPreludes()
			.some((definition) => definition.name === "browser"),
		extensionRoots: entry.session.effectiveExtensionRoots,
		// Resolved as the SDK's own reloads resolve them; without them a web reload would
		// connect every server a built-in replaces.
		builtinTransforms: resolveMCPTransformContext(entry.session.settings, {
			evalActive: entry.session.getActiveToolNames().includes("eval"),
		}),
	});
	return result.errors;
}

/** Disconnects and rediscovers every server, then rebinds MCP tools. Used by `reloadIntegrations`. */
async function reloadServers(entry: SessionEntry): Promise<McpActionResult> {
	const manager = requireManager(entry);
	await manager.disconnectAll();
	// Clear prompt commands before rediscovery so removed servers leave no stale `/server:prompt` entries.
	entry.session.setMCPPromptCommands([]);
	const errors = await discoverServers(entry, manager);
	discoveryErrors.set(manager, errors);
	await entry.session.refreshMCPTools(manager.getTools());
	const failed = errors.size;
	return {
		ok: failed === 0,
		detail:
			failed === 0 ? "MCP servers reloaded" : `MCP servers reloaded, ${failed} failed to connect`,
	};
}

/**
 * Applies one server's change without touching the others: drops that server's live
 * connection and prompt commands, then rediscovers. The SDK skips servers it already
 * owns, so unrelated connections and their tools stay up.
 */
async function reloadServer(entry: SessionEntry, name: string): Promise<McpActionResult> {
	const manager = requireManager(entry);
	await manager.disconnectServer(name);
	entry.session.setMCPPromptCommands(
		entry.session.mcpPromptCommands.filter(
			(command) => !command.command.name.startsWith(`${name}:`),
		),
	);
	const errors = new Map(discoveryErrors.get(manager));
	errors.delete(name);
	for (const [server, detail] of await discoverServers(entry, manager)) errors.set(server, detail);
	discoveryErrors.set(manager, errors);
	await entry.session.refreshMCPTools(manager.getTools());
	const failed = errors.size;
	return {
		ok: !errors.has(name),
		detail:
			failed === 0 ? "MCP servers reloaded" : `MCP servers reloaded, ${failed} failed to connect`,
	};
}

async function withConnection<T>(
	entry: SessionEntry,
	name: string,
	config: MCPServerConfig,
	run: (connection: Connection) => Promise<T>,
): Promise<T> {
	// A short-lived manager resolves auth the same way the live one does, without touching the session's connections.
	const probe = new MCPManager(entry.cwd);
	probe.setAuthStorage(entry.session.modelRegistry.authStorage);
	const prepared = await probe.prepareConfig(config);
	// Live, as the SDK's `/mcp test` connects: an answer from the MCP host's store would pass for a server
	// that is down. `cwd` roots the server where the session's own manager would.
	const connection = await connectToServer(name, prepared, { live: true, cwd: entry.cwd });
	try {
		return await run(connection);
	} finally {
		await disconnectServer(connection);
	}
}

export function createMcpMethods(deps: McpMethodsDeps): Record<McpMethodName, Handler> {
	// Every mutation also refreshes slash commands, since MCP prompts and tools feed them.
	const mutating =
		(op: Handler): Handler =>
		(entry, args) =>
			serialized(async () => {
				const result = await op(entry, args);
				await deps.broadcastAvailableCommands(entry);
				return result;
			});

	const add = mutating(async (entry, args) => {
		const input = parseInput(args[0]);
		const nameError = validateServerName(input.name);
		if (nameError) throw new Error(nameError);
		if (await hasServer(entry, input.name))
			throw new Error(`An MCP server named "${input.name}" already exists`);
		const config = buildConfig(input);
		assertValid(input.name, config);
		await addMCPServer(paths(entry.cwd)[input.scope], input.name, config);
		return reloadServer(entry, input.name);
	});

	const update = mutating(async (entry, args) => {
		const input = parseInput(args[0]);
		const file = paths(entry.cwd)[input.scope];
		const prev = (await readServers(file))[input.name];
		if (!prev) throw new Error(`${input.name} is not declared in the ${input.scope} config`);
		const config = buildConfig(input, prev);
		assertValid(input.name, config);
		await updateMCPServer(file, input.name, config);
		return reloadServer(entry, input.name);
	});

	const remove = mutating(async (entry, args) => {
		const name = text(args[0], "name");
		const scope = scopeOf(args[1]);
		const file = paths(entry.cwd)[scope];
		if (!Object.hasOwn(await readServers(file), name)) {
			throw new Error(`${name} is not declared in the ${scope} config`);
		}
		await removeMCPServer(file, name);
		return reloadServer(entry, name);
	});

	const setEnabled = (enabled: boolean) =>
		mutating(async (entry, args) => {
			const name = text(args[0], "name");
			if (!(await hasServer(entry, name))) throw new Error(`Unknown MCP server: ${name}`);
			const p = paths(entry.cwd);
			await setMcpServerEnabled({
				userPath: p.user,
				projectPath: p.project,
				sourcePath: ownedSourcePath(entry.mcpManager, name),
				name,
				enabled,
			});
			return reloadServer(entry, name);
		});

	const reconnect = mutating(async (entry, args): Promise<McpActionResult> => {
		const name = text(args[0], "name");
		const manager = requireManager(entry);
		try {
			const connection = await manager.reconnectServer(name, { manual: true });
			if (!connection) {
				discoveryErrors.get(manager)?.set(name, "Server did not connect");
				return { ok: false, detail: `${name} did not connect` };
			}
			discoveryErrors.get(manager)?.delete(name);
			await entry.session.refreshMCPTools(manager.getTools());
			return { ok: true, detail: `${name} reconnected` };
		} catch (error) {
			const detail = messageOf(error);
			discoveryErrors.get(manager)?.set(name, detail);
			return { ok: false, detail };
		}
	});

	const revoke = mutating(async (entry, args): Promise<McpActionResult> => {
		const name = text(args[0], "name");
		const config = await findConfig(entry, name);
		const url = "url" in config ? config.url : undefined;
		const removed = await removeManagedMcpOAuthCredentials(
			entry.session.modelRegistry.authStorage,
			[...mcpOAuthCredentialIdsForServerUrl(url), config.auth?.credentialId],
		);
		if (removed) await reloadServer(entry, name);
		return {
			ok: true,
			detail: removed
				? `Revoked stored OAuth credentials for ${name}`
				: `No stored OAuth credentials for ${name}`,
		};
	});

	const test = async (entry: SessionEntry, args: unknown[]): Promise<McpTestResult> => {
		const name = text(args[0], "name");
		const config = await findConfig(entry, name);
		try {
			const tools = await withConnection(entry, name, config, async (connection) =>
				(await listTools(connection)).map((tool) => tool.name),
			);
			return { ok: true, detail: `Connected, ${tools.length} tools`, tools };
		} catch (error) {
			return { ok: false, detail: messageOf(error), tools: [] };
		}
	};

	const inspect = async (entry: SessionEntry, args: unknown[]): Promise<McpInspection> => {
		const name = text(args[0], "name");
		const config = await findConfig(entry, name);
		return withConnection(entry, name, config, async (connection) => {
			const [tools, resources, prompts] = await Promise.all([
				listTools(connection).catch(() => []),
				listResources(connection).catch(() => []),
				listPrompts(connection).catch(() => []),
			]);
			return {
				server: { name: connection.serverInfo.name, version: connection.serverInfo.version },
				tools: tools.map((tool) => ({
					name: tool.name,
					title: tool.title,
					description: tool.description,
					parameters: toolParams(tool.inputSchema).map(({ name, type, required, description }) => ({
						name,
						type,
						required,
						description,
					})),
				})),
				resources: resources.map((resource) => ({
					uri: resource.uri,
					name: resource.name,
					description: resource.description,
				})),
				prompts: prompts.map((prompt) => ({ name: prompt.name, description: prompt.description })),
			};
		});
	};

	return {
		getMcpState: async (entry) => readState(entry),
		mcpAdd: add,
		mcpUpdate: update,
		mcpRemove: remove,
		mcpTest: test,
		mcpInspect: inspect,
		mcpReconnect: reconnect,
		mcpEnable: setEnabled(true),
		mcpDisable: setEnabled(false),
		mcpOAuthRevoke: revoke,
		reloadIntegrations: mutating(async (entry) => {
			const result = await reloadServers(entry);
			await entry.session.refreshSkillsAndCommands();
			return result;
		}),
	};
}
