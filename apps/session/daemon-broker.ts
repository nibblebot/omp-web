import type { Model } from "@oh-my-pi/pi-ai";
import { modelKind } from "@oh-my-pi/pi-catalog/types";
import {
	MODEL_ROLE_IDS,
	getKnownRoleIds,
	getRoleInfo,
} from "@oh-my-pi/pi-coding-agent/config/model-roles";
import { sessionModelPresetInEffect } from "@oh-my-pi/pi-coding-agent/config/model-presets";
import { resolveModelRoleValue } from "@oh-my-pi/pi-coding-agent/config/model-resolver";
import { cfgModelRoleStorage } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import {
	canonicalProjectDir,
	daemonClient,
	probeDaemon,
} from "@oh-my-pi/pi-coding-agent/daemon/client";
import {
	type DaemonClient,
	projectScope,
	type UnitScope,
	type UnitSnapshot,
} from "@oh-my-pi/pi-coding-agent/daemon/protocol";
import {
	isSharedBrowserUnit,
	restartSharedBrowser,
} from "@oh-my-pi/pi-coding-agent/tools/browser/shared-daemon";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { buildAvailableSlashCommands } from "@oh-my-pi/pi-coding-agent/slash-commands/available-commands";
import { cfgTaskAgentModelOverrides } from "@oh-my-pi/pi-coding-agent/task/settings";
import { cfgComputerEnabled } from "@oh-my-pi/pi-coding-agent/tools/settings";
import {
	DAEMON_KEY_SEP,
	daemonsKey,
	type DaemonInfo,
	type ModelRoleCatalogEntry,
	type WebSessionState,
	type WebSessionStats,
} from "#lib/wire/protocol";
import type { SessionConfig } from "./config";
import { modelPresetState } from "./graph-model-adapter";
import { planReviewWaiting } from "./review-plan";
import { buildSamplingState } from "./sampling";
import type { SessionEntry } from "./session-entry";
import { webSessionStats } from "./session-stats";
import { broadcast, broadcastTo } from "./client-delivery";
import { openDialogIds } from "./ui-context";
import { extensionAutocompleteAdvert } from "./extension-autocomplete";

// ---------------------------------------------------------------------------
// Session state snapshots + the daemons roster polling/control client over the
// SDK's per-user omp daemon: `state` frames (prime + post-mutation) are built
// from live session getters; the daemons roster (the named services in the
// bound project's scope) is polled every DAEMON_POLL_MS and broadcast only when
// its serialized form changes, or on a DAEMON_HEARTBEAT_MS heartbeat, so late
// joiners and dropped frames converge. The poll runs only while at least one
// stream is live.
// ---------------------------------------------------------------------------

/**
 * Change gate for the daemons roster. Returns true when the roster must be
 * sent: its serialized form differs from the last sent roster, or the
 * heartbeat has elapsed since it was last sent. `now` is injected for tests.
 */
export function createDaemonRosterGate(
	heartbeatMs: number,
): (roster: DaemonInfo[], now: number) => boolean {
	let last: { serialized: string; sentAt: number } | undefined;
	return (roster, now) => {
		const serialized = JSON.stringify(roster);
		if (last && last.serialized === serialized && now - last.sentAt < heartbeatMs) return false;
		last = { serialized, sentAt: now };
		return true;
	};
}

/**
 * Unit kind of a named service: what the SDK's launch/services.ts starts (bash
 * services) and the project-shared browser runs as. The roster lists only these:
 * the daemon's module units (`lsp`, `blob`, ...) restart only by being opened
 * again and keep no output log, and the session-scoped units are `external`
 * registrations of this process's own PTYs and eval kernels, which the daemon
 * can neither stop nor restart.
 */
const SERVICE_KIND = "proc";

/**
 * The daemon unit a roster entry (`projectDir`, `name`) addresses: the named
 * service in the project scope of `projectDir`, the identity launch/services.ts
 * gives it.
 */
export async function serviceUnitRef(
	projectDir: string,
	name: string,
): Promise<{ kind: string; scope: UnitScope; key: string }> {
	return {
		kind: SERVICE_KIND,
		scope: projectScope(await canonicalProjectDir(projectDir)),
		key: name,
	};
}

/** A service unit as a roster entry; `projectDir` is the directory the entry is addressed by. */
export function daemonInfoFromUnit(projectDir: string, unit: UnitSnapshot): DaemonInfo {
	const hold = unit.policy.hold;
	return {
		name: unit.key,
		id: unit.id,
		projectDir,
		state: unit.state,
		pid: unit.pids[0],
		createdAt: unit.createdAt,
		startedAt: unit.startedAt,
		readyAt: unit.readyAt,
		exitedAt: unit.exitedAt,
		exitCode: unit.exitCode,
		restartCount: unit.restartCount,
		owner: unit.owner,
		// A detached service is persistent too, as the launch broker before the daemon reported it.
		persist: hold === "persist" || hold === "detached",
		detached: hold === "detached",
	};
}

export interface DaemonBrokerDeps {
	/** Bound project root: the daemon-poll target and roster scoping. */
	config: SessionConfig;
	/** Read the boot readiness timestamp (R8); set by the session boot once provider/model/auth resolution completes. */
	getReadyAt: () => number | null;
	/** Additive host-owned capability and attachment binding snapshot. */
	getWebState?: (session: AgentSession) => Pick<WebSessionState, "capabilities" | "sessionScope">;
}

export interface DaemonBroker {
	/**
	 * `stats`, when the caller already read `getSessionStats()` for the same frame, supplies the
	 * context figure: that call computes it, so reading it again would recount the history.
	 */
	buildStateSnapshot(entry: SessionEntry, stats?: WebSessionStats): WebSessionState;
	broadcastState(entry: SessionEntry, withStats?: boolean): Promise<void>;
	broadcastAvailableCommands(entry: SessionEntry): Promise<void>;
	/** Log tail (or head) of one roster entry's service. */
	daemonLogs(
		projectDir: string,
		name: string,
		options: { lines: number; head: boolean; grep?: string },
	): Promise<{ text: string; cursor: number; state: string }>;
	/** Stop one roster entry's service; answers its entry after the stop. */
	stopDaemon(projectDir: string, name: string, timeoutMs: number): Promise<DaemonInfo>;
	/** Restart one roster entry's service; answers its entry after the restart. */
	restartDaemon(projectDir: string, name: string): Promise<DaemonInfo>;
	startDaemonPoll(): void;
	stopDaemonPoll(): void;
}

/** Structural slice of the session the catalog builder needs (kept narrow for testability). */
export interface ModelRoleCatalogContext {
	settings: AgentSession["settings"];
	/** Every available model of every kind: roles may name search/tts/judge models, not only chat ones. */
	availableModels: Model[];
	currentModel: Model | undefined;
}

/**
 * Models role values resolve against: the session's chat models, which keep its
 * `enabledModels` scope, plus every available model of another kind (search, tts,
 * judge, ...). The registry's default availability is chat-only, so without the
 * second part a role pointing at an authed `web/exa` would read as unavailable.
 */
export function roleCatalogModels(
	session: Pick<AgentSession, "getAvailableModels" | "modelRegistry">,
): Model[] {
	return [
		...session.getAvailableModels(),
		...session.modelRegistry.getAvailable("all").filter((model) => modelKind(model) !== "chat"),
	];
}

/**
 * Full role catalog for the roles picker: every known role (built-in +
 * custom) in canonical order with its display metadata, effective assignment,
 * and persisted source. Undefined when no models are available.
 *
 * Unlike buildModelRoles, this lists every role whether or not it resolves;
 * unassigned roles render as "auto-selection applies" rows, and hidden roles
 * are emitted with their hidden flag for the client to filter.
 */
export function buildModelRoleCatalog(
	ctx: ModelRoleCatalogContext,
): WebSessionState["modelRoleCatalog"] {
	const { settings, availableModels, currentModel } = ctx;
	if (availableModels.length === 0) return undefined;
	const catalog: ModelRoleCatalogEntry[] = [];
	for (const role of getKnownRoleIds(settings)) {
		const info = getRoleInfo(role, settings);
		const entry: ModelRoleCatalogEntry = {
			role,
			name: info.name,
			hidden: info.hidden ?? false,
			source: settings.getModelRoleSource(role),
		};
		// Tag-first label parity with the TUI roles panel (model-hub.ts):
		// built-ins carry an uppercase tag; custom roles leave it unset.
		if (info.tag !== undefined) entry.tag = info.tag;
		const configured = settings.getModelRole(role);
		if (configured) entry.value = configured;
		// The default role falls back to the active model when unassigned
		// (same fallback the SDK's getRoleModelCycle uses).
		const value =
			role === "default"
				? (settings.getModelRole("default") ??
					(currentModel ? `${currentModel.provider}/${currentModel.id}` : undefined))
				: settings.getModelRole(role);
		if (value) {
			const resolved = resolveModelRoleValue(value, availableModels, { settings });
			if (resolved.model) {
				entry.provider = resolved.model.provider;
				entry.id = resolved.model.id;
				// Surface the thinking selector only when it is baked into the
				// role value and resolvable; the "auto" sentinel cannot
				// round-trip through `provider/model:level`.
				if (
					resolved.explicitThinkingLevel &&
					resolved.thinkingLevel !== undefined &&
					resolved.thinkingLevel !== "auto"
				) {
					entry.thinkingLevel = resolved.thinkingLevel;
				}
			}
		}
		catalog.push(entry);
	}
	return catalog;
}

export function createDaemonBroker(deps: DaemonBrokerDeps): DaemonBroker {
	/** Resolved model-role assignments via the SDK's getRoleModelCycle (skips unconfigured/unavailable roles). */
	function buildModelRoles(session: AgentSession): WebSessionState["modelRoles"] {
		// Canonical built-in order, then any custom roles from settings (deduped).
		const customRoles = Object.keys(session.settings.getModelRoles()).filter(
			(role) => !(MODEL_ROLE_IDS as readonly string[]).includes(role),
		);
		const cycle = session.getRoleModelCycle([...MODEL_ROLE_IDS, ...customRoles]);
		if (!cycle) return undefined;
		return cycle.models.map((entry) => ({
			role: entry.role,
			provider: entry.model.provider,
			id: entry.model.id,
		}));
	}

	function buildStateSnapshot(entry: SessionEntry, stats?: WebSessionStats): WebSessionState {
		const session = entry.session;
		const taskOverride = cfgTaskAgentModelOverrides.get(session.settings).task;
		const taskModel = Array.isArray(taskOverride) ? taskOverride[0] : taskOverride;
		return {
			...deps.getWebState?.(session),
			model: session.model,
			modelRoles: buildModelRoles(session),
			modelRoleCatalog: buildModelRoleCatalog({
				settings: session.settings,
				availableModels: roleCatalogModels(session),
				currentModel: session.model,
			}),
			// A session on a model preset keeps role edits to itself, as the TUI model hub reports.
			modelRoleStorage: sessionModelPresetInEffect(session.settings)
				? "session"
				: cfgModelRoleStorage.get(session.settings),
			thinkingLevel: session.thinkingLevel,
			autoThinking: session.isAutoThinking,
			thinkingSelectors: session.getAvailableEffortSelectors(),
			modelPresets: modelPresetState(session.settings),
			taskModel: taskModel || undefined,
			isStreaming: session.isStreaming,
			runActive: session.isRunActive,
			// Dialogs only: an extension's status or widget never makes the session look blocked.
			pendingUiRequestIds: openDialogIds(entry),
			// A background `/compact handoff` (SDK 19.0.0) leaves isCompacting false; browsers still show it as compacting.
			isCompacting: session.isCompacting || session.isBackgroundCompacting,
			sessionFile: session.sessionFile,
			...(session.sessionManager.isSessionOnDisk() ? { sessionPersisted: true as const } : {}),
			sessionId: session.sessionId,
			readyAt: deps.getReadyAt() ?? undefined,
			sessionName: session.sessionName,
			autoCompactionEnabled: session.autoCompactionEnabled,
			autoRetryEnabled: session.autoRetryEnabled,
			messageCount: session.messages.length,
			queuedMessageCount: session.queuedMessageCount + entry.queuedCommands.commands.length,
			pausedQueueCount:
				entry.pausedQueue.length +
				(entry.queuedCommands.paused ? entry.queuedCommands.commands.length : 0),
			todoPhases: session.getTodoPhases(),
			contextUsage: stats ? stats.contextUsage : session.getContextUsage(),
			// Phase 9: cheap sync getters, refreshed on every state broadcast.
			goalModeState: session.getGoalModeState(),
			planModeEnabled: session.getPlanModeState()?.enabled ?? false,
			planReviewPending: planReviewWaiting(entry),
			fastModeEnabled: session.isFastModeEnabled(),
			ultrafastModeEnabled: session.isUltrafastModeEnabled(),
			preciseModeEnabled: session.getPreciseModeState()?.enabled ?? false,
			sampling: buildSamplingState(session),
			// 18.1.9 turned computer use into an eval prelude gated by the
			// session-scoped `computer.enabled` setting; there is no longer a
			// top-level `computer` tool to query.
			computerToolEnabled: cfgComputerEnabled.get(session.settings),
			// Absent while no extension registered a provider: the composer then never asks.
			extensionAutocomplete: extensionAutocompleteAdvert(entry),
		};
	}

	async function broadcastState(entry: SessionEntry, withStats = false): Promise<void> {
		const stats = withStats ? webSessionStats(entry.session) : undefined;
		broadcastTo(entry.handle, { type: "state", state: buildStateSnapshot(entry, stats), stats });
	}

	async function broadcastAvailableCommands(entry: SessionEntry): Promise<void> {
		broadcastTo(entry.handle, {
			type: "available_commands",
			commands: await buildAvailableSlashCommands(entry.session),
		});
	}

	const DAEMON_POLL_MS = 3000;
	const DAEMON_HEARTBEAT_MS = 30_000;
	const rosterGate = createDaemonRosterGate(DAEMON_HEARTBEAT_MS);
	let daemonPoll: ReturnType<typeof setInterval> | undefined;
	/**
	 * The non-spawning daemon connection the poll lists over, kept across ticks
	 * and dropped on a failure or when the poll stops. Like `omp ps`, listing
	 * never starts the daemon; the controls go through the SDK's shared client,
	 * which does, so it re-adopts detached services before acting on them.
	 */
	let rosterClient: Promise<DaemonClient | undefined> | undefined;

	function dropRosterClient(): void {
		const pending = rosterClient;
		rosterClient = undefined;
		void pending?.then((client) => client?.close());
	}

	/**
	 * Per-daemon ready endpoint cache keyed by projectDir+name. Unit ids are
	 * stable across restarts of a service and change only when a new unit
	 * replaces it (new spec), so id equality invalidates stale specs.
	 */
	const readyEndpointCache = new Map<string, { id: string; port?: number; host?: string }>();

	/**
	 * Resolve a service's ready host/port from its launch spec via the daemon's
	 * describe op, cached by unit id. Any failure (service gone between list and
	 * describe, daemon hiccup) resolves undefined without propagating; the next
	 * poll tick retries.
	 */
	async function readyEndpointFor(
		client: DaemonClient,
		dir: string,
		unit: UnitSnapshot,
	): Promise<{ port?: number; host?: string } | undefined> {
		const key = daemonsKey({ projectDir: dir, name: unit.key });
		const cached = readyEndpointCache.get(key);
		if (cached?.id === unit.id) return cached;
		try {
			const ready = (await client.request({ op: "describe", unit: unit.id })).proc?.ready;
			const endpoint = { id: unit.id, port: ready?.port, host: ready?.host };
			readyEndpointCache.set(key, endpoint);
			return endpoint;
		} catch {
			// Service gone between list and describe, or daemon hiccup: retry next tick.
			return undefined;
		}
	}

	async function daemonInfoWithEndpoint(
		client: DaemonClient,
		dir: string,
		unit: UnitSnapshot,
	): Promise<DaemonInfo> {
		const info = daemonInfoFromUnit(dir, unit);
		const endpoint = await readyEndpointFor(client, dir, unit);
		if (endpoint?.port !== undefined) {
			info.readyPort = endpoint.port;
			info.readyHost = endpoint.host ?? "127.0.0.1";
		}
		return info;
	}

	/**
	 * List the named services of the bound cwd's project scope (the `list`
	 * launch/services.ts runs for the session's own services) and broadcast the
	 * roster when it changes, or on the heartbeat (see createDaemonRosterGate).
	 * No running daemon, or a daemon failure, yields an empty roster, which is
	 * broadcast once on transition, not every tick.
	 */
	async function refreshDaemons(): Promise<void> {
		const dir = deps.config.cwd;
		let roster: DaemonInfo[] = [];
		const pending = (rosterClient ??= probeDaemon());
		try {
			const client = await pending;
			if (client) {
				const { units } = await client.request({
					op: "list",
					scope: projectScope(await canonicalProjectDir(dir)),
					kind: SERVICE_KIND,
				});
				// Describe calls run concurrently; the daemon's order (live units first) is kept.
				roster = await Promise.all(units.map((unit) => daemonInfoWithEndpoint(client, dir, unit)));
			} else if (rosterClient === pending) {
				// No daemon runs: probe again next tick.
				rosterClient = undefined;
			}
		} catch {
			// The daemon went away mid-request: empty roster, a fresh probe next tick.
			if (rosterClient === pending) dropRosterClient();
		}
		// Drop cached endpoints for project dirs that left the roster scope. The
		// \u0000 separator cannot appear in paths, so a plain prefix check is
		// unambiguous.
		const dirPrefixes = [`${dir}${DAEMON_KEY_SEP}`];
		for (const key of [...readyEndpointCache.keys()]) {
			if (!dirPrefixes.some((prefix) => key.startsWith(prefix))) readyEndpointCache.delete(key);
		}
		if (rosterGate(roster, Date.now())) broadcast({ type: "daemons", daemons: roster });
	}

	async function daemonLogs(
		projectDir: string,
		name: string,
		options: { lines: number; head: boolean; grep?: string },
	): Promise<{ text: string; cursor: number; state: string }> {
		const client = await daemonClient();
		const result = await client.request({
			op: "logs",
			unit: await serviceUnitRef(projectDir, name),
			lines: options.lines,
			head: options.head,
			grep: options.grep,
			follow: false,
			timeoutMs: 30_000,
		});
		return { text: result.text, cursor: result.cursor, state: result.unit.state };
	}

	async function stopDaemon(
		projectDir: string,
		name: string,
		timeoutMs: number,
	): Promise<DaemonInfo> {
		const client = await daemonClient();
		const { unit } = await client.request({
			op: "stop",
			unit: await serviceUnitRef(projectDir, name),
			timeoutMs,
		});
		return daemonInfoWithEndpoint(client, projectDir, unit);
	}

	async function restartDaemon(projectDir: string, name: string): Promise<DaemonInfo> {
		const client = await daemonClient();
		const { unit } = await client.request({
			op: "describe",
			unit: await serviceUnitRef(projectDir, name),
		});
		// As `omp ps` restarts it: the project-shared browser goes through its
		// profile claim, so Chromium does not reopen the previous process's pages.
		const restarted = isSharedBrowserUnit(unit)
			? await restartSharedBrowser(unit)
			: (await client.request({ op: "restart", unit: unit.id })).unit;
		return daemonInfoWithEndpoint(client, projectDir, restarted);
	}

	function startDaemonPoll(): void {
		if (daemonPoll) return;
		daemonPoll = setInterval(() => void refreshDaemons(), DAEMON_POLL_MS);
	}

	function stopDaemonPoll(): void {
		if (!daemonPoll) return;
		clearInterval(daemonPoll);
		daemonPoll = undefined;
		dropRosterClient();
	}

	return {
		buildStateSnapshot,
		broadcastState,
		broadcastAvailableCommands,
		daemonLogs,
		stopDaemon,
		restartDaemon,
		startDaemonPoll,
		stopDaemonPoll,
	};
}
