/**
 * omp-fleet headless control plane (Phase 2).
 *
 * A loopback-only HTTP JSON API (default port 4722; opts.port wins;
 * 0 = ephemeral) on a shared Bun.serve; Phase 3 adds the
 * browser WebSocket edge (GET /ws) on the same server. Wires the
 * persistent Registry, the callback transport and the workspace lifecycle:
 *
 *   GET  /ctl/sessions {…}                         → RosterEntry[]
 *   GET  /ctl/projects {…}                         → { projects: RegisteredProject[] }
 *   POST /ctl/projects {path, start?, template?}   → 201 { project, entry? } | 200 { project, existing: true }
 *   DELETE /ctl/projects/:projectId                → 200 { removed } | 409 { error }
 *   GET  /ctl/settings[?paths=a,b]                 -> SettingsModel (SettingValues with ?paths)
 *   GET  /ctl/themes                              -> ThemesPayload (built-ins + <config dir>/themes/*.json; re-read per request, never writes)
 *   GET  /ctl/usage[?background=1]                -> UsageReport[] (502 { error } on failure; background: periodic refresh, on-demand providers from cache)
 *   GET  /ctl/worktrees/:workspaceId/delete-info      -> worktree_delete_info payload
 *   POST /ctl/spawn    {cwd, template?, name?, sessionFile?} -> RosterEntry (always a new row; sessionFile resumes that listed session: 400 not listed, 409 open in another row)
 *   POST /ctl/stop     {selector}                  → { stopped: string[] }
 *   POST /ctl/remove   {selector}                  → { removed: string[] }
 *   POST /ctl/prompt   {selector, text, waitMs?}   → PromptResult[] | { submitted: string[] }
 *   POST /ctl/settings/set {path, value, expectedRevision?, layer?}   -> SettingsModel (400 bad path/value/layer, 409 stale revision)
 *   POST /ctl/settings/unset {path, expectedRevision?, layer?}        -> SettingsModel (same errors)
 *   GET  /ctl/plugins                                 -> installed plugin summaries
 *   GET  /ctl/plugins/:name                           -> one plugin's config detail
 *   POST /ctl/plugins/:name/enabled {enabled}         -> detail after enable/disable
 *   POST /ctl/plugins/:name/features {features|null}  -> detail after feature selection
 *   POST /ctl/plugins/:name/setting {key, value|null} -> detail after setting write (null clears)
 *   POST /ctl/projects/:id/worktrees {name, baseRef?, existingBranch?, start?} -> 201 { entry } | 400 { error } (non-git project: "project is not a git repository")
 *   POST /ctl/clones/:workspaceId/fetch-into-project -> CloneFetchResult | 400/409/503 { error } (local-source clones on a fleet-visible volume only; fast-forward or create, never overwrite)
 *   DELETE /ctl/worktrees/:workspaceId {deleteBranch?: string} -> worktree: stop -> remove entry -> git worktree remove
 *                    (clone workspace: verify-at-deletion gate)
 *   GET  /ctl/logs/orphans                         -> orphaned log-store subtrees
 *   POST /ctl/logs/purge {workspaceId}             -> explicit manual purge
 *
 * Browser auth (optional): when an operator access token is
 * configured (OMP_FLEET_BROWSER_TOKEN / --browser-access-token /
 * config browserAccessToken), the same Bun.serve additionally mounts:
 *
 *   POST /auth/login    {accessToken}  → Set-Cookie omp_session + {csrfToken, expiresAt}
 *   POST /auth/logout                  → revoke the session cookie
 *   GET  /auth/session                 → { sessionIdHash, csrfToken, expiresAt } | 401;
 *                                        { enabled: false } when browser auth is off
 *
 * Non-loopback peers must then hold a live browser session for /ctl/* and the
 * browser socket (GET /ws, whose upgrade must also pass the Origin allowlist:
 * that origin check replaces the per-command CSRF token); other mutations
 * additionally need X-Omp-Csrf + an allowed Origin. Loopback peers stay exempt
 * (the CLI precedent, R14). With no token
 * configured every route behaves exactly as before. /callback/* is NEVER
 * gated by browser auth: the SessionTransportRegistry authenticates it with
 * the workspace enrollment credentials (mounted first for that prefix).
 *
 * Errors: 400 invalid JSON / validation failure, 404 empty selector match,
 * 405 wrong method, 500 {error} on anything else. `waitMs` absent on
 * /ctl/prompt dispatches fire-and-forget: each match gets the prompt in the
 * background and the route returns { submitted } without awaiting the turn.
 *
 * Sessions dial the control plane over the callback pair; the fleet never
 * dials a session. Spawned children run through the lifecycle here.
 */

import type { Server } from "bun";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
	MAX_SETTING_VALUE_PATHS,
	type SessionStatus,
	type PublicProviderProfile,
} from "#lib/wire/protocol";
import type { FleetConfig } from "./config";
import { expandTilde, loadConfig, resolveConfigPath } from "./config";
import { loadThemes, themesDirFor } from "#lib/themes/loader";
import { checkOmpSetup } from "./omp-check";
import { toPublicProfile } from "./provider-profile";
import { isLoopbackHost } from "#lib/platform/hosts";
import { acquireFileLock, type FileLock } from "#lib/platform/file-lock";
import type { DeletionGateError, RegistryEntry } from "./registry";
import { PAIR_LOSS_GRACE_MS, REDIAL_GRACE_MS, Registry } from "./registry";
import { matchSelector } from "./selectors";
import { ProjectSync } from "./project-sync";
import { SessionWaker } from "./session-waker";
import { realpathOf, rowsOfCwd } from "./worktrees";
import type { FanoutDeps } from "./fanout";
import { fanOut } from "./fanout";
import { FleetEdge, toRosterEntry, type BrowserAdmission } from "./edge";
import { FleetEventLog, type FleetFacts } from "./events";
import {
	createFleetSettings,
	FleetSettingsError,
	type FleetSettings,
	type FleetSettingsOptions,
	type SettingsLayer,
} from "./settings";
import { createFleetPlugins, type FleetPlugins } from "./plugins";
import { createFleetUsage, type FleetUsage, type FleetUsageOptions } from "./usage";
import {
	parseFeatureSelection,
	PluginConfigError,
	type PluginStore,
} from "#lib/plugins/installed-plugins";
import { createStatsApp } from "./stats-app";
import type { StatsConfig } from "./stats-config";
import { BrowserAuthStore, clearSessionCookie } from "./browser-auth";
import { browserRequestAllowed, isLoopbackIp } from "#lib/runtime/browser-guard";
import { DEFAULT_FLEET_PORT } from "#lib/runtime/fleet-endpoint";
import { isJsonRequest, PRE_AUTH_IDLE_TIMEOUT_S } from "./browser-guard";
import { SessionTransportRegistry } from "./session-transport";
import { fleetWebSocket, type FleetSocketData } from "./fleet-websocket";
import { BROWSER_SOCKET_PATH } from "#lib/wire/browser-socket";
import { FleetAuthGate, isLoopbackBind, BrowserAuthError } from "./fleet-auth-gate";
import { compileTrustedProxies } from "./trusted-proxy";
import { CALLBACK_TRANSPORT_STREAM_ID, type CallbackEnvelope } from "#lib/wire/callback-protocol";
import { FleetLogStore, LogStoreError, type LogChunk, type LogIngestResult } from "./log-store";
import { createStoredApp, type StoredApp } from "./stored-sessions";
import { verifyWorkspaceLogs, type VerifyResult } from "./verify-store";
import { runProviderOp } from "#lib/runtime/provider-exec";
import type {
	ProviderHandle,
	ProviderProfile,
	ProviderRequest,
	ProviderResponse,
} from "#lib/runtime/provider-protocol";
import { CloneLifecycleError, WorkspaceLifecycle } from "./workspace-lifecycle";
import type { CloneRuntimePolicy } from "./workspace-lifecycle";
import { CloneControlApi, lifecycleStatus } from "./clone-control";
import { compressJson } from "./http-compress";
import { FleetOperations, OperationError, parseCloneSource } from "./operations";

export const DEFAULT_PORT = DEFAULT_FLEET_PORT;
// Fleet log-store ack batching ("Session log
// streaming"): log_ack controls ride the reserved transport stream once per
// batch. Batches flush when the accumulated-chunk budget is hit or the
// time budget elapses, whichever comes first; a high-churn session acking
// every 64 chunks bounds control chatter to ~16/s, and a quiet tail still
// acks within a second of each durable append.
const LOG_ACK_FLUSH_MS = 1_000;
const LOG_ACK_BATCH_MAX = 64;

/**
 * Post-verification provider/storage deletion hook (step 4). Provider
 * implementations supply this; the local-clone default removes the workspace
 * volume after the store flipped read-only. Never removes the store, and the
 * roster removal happens AFTER this resolves (or is left delete-pending-
 * retry with remainingResources when it partially fails).
 */
export interface WorkspaceResourceDeleter {
	/** Delete the provider volume for a verified workspace; throws to leave remainingResources recorded. */
	deleteWorkspaceResources(workspaceId: string, entry: RegistryEntry): Promise<void>;
}

/**
 * Historical transcripts/stats API (read-only stats.db + session files),
 * mounted under /ctl/stats by the control plane. One instance per FleetServer,
 * created inside the constructor (it can then receive the log store); closed
 * in close(). The module-level singleton this replaced could not.
 */

/** Control plane as consumed by the CLI (and, in Phase 3, the edge server). */
export interface FleetServer {
	port: number;
	registry: Registry;
	/** Git-state polling and project sync. */
	sync: ProjectSync;
	/** Workspace lifecycle owner: clone and host (main-checkout/worktree) runtimes. */
	lifecycle: WorkspaceLifecycle;
	/** Session transport registry (callback pairs); tests drive sessions through it. */
	transport: SessionTransportRegistry;
	/** Fleet lifecycle-event ring (backing /ctl/debug; CLI mirrors it to stdout). */
	eventLog: FleetEventLog;
	/** Durable log store (null when the fleet boots without one); the stored-session and log routes read it. */
	readonly logStore: FleetLogStore | null;
	/** Fleet-wide facts (port/startedAt/state paths) for the banner + /ctl/debug. */
	fleetFacts: FleetFacts;
	close(): Promise<void>;
}

/**
 * Secret-free provider-profile catalog: the boot-static config's
 * providerProfiles projected through toPublicProfile, published to the
 * browser on the registered_projects frame and served by GET /ctl/profiles.
 * Absent/empty config → empty catalog (never a failure); values/executables
 * never cross this boundary.
 */
export function publicProfileCatalog(config: {
	providerProfiles?: Record<string, ProviderProfile>;
}): PublicProviderProfile[] {
	return Object.values(config.providerProfiles ?? {}).map((profile) => toPublicProfile(profile));
}

export function resolveStatePath(explicit?: string, configPath?: string): string {
	if (explicit !== undefined && explicit !== "") return resolve(expandTilde(explicit));
	const env = process.env.OMP_FLEET_STATE;
	if (env !== undefined && env !== "") return resolve(expandTilde(env));
	// Default: the state file lives NEXT TO the config file; the first-run
	// data-home choice moves config + state + workspaces together. With no
	// config that is the default data home (~/.omp-web), the historic path.
	return resolve(join(dirname(configPath ?? resolveConfigPath()), "fleet-state.json"));
}

/** An error whose message is safe to return to the caller (400/404/…). */
class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

function json(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { "content-type": "application/json" },
	});
}

/** Pre-auth bodies (POST /auth/login) are one token and a few bytes. */
const PRE_AUTH_BODY_MAX_BYTES = 4 * 1024;

/** Reads at most `maxBytes` of body, refusing before buffering more (FEDGE-11). */
async function readBodyText(req: Request, maxBytes: number): Promise<string> {
	const declared = Number(req.headers.get("content-length") ?? 0);
	if (declared > maxBytes) throw new HttpError(413, "request body too large");
	if (req.body === null) return "";
	const reader = req.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel();
			throw new HttpError(413, "request body too large");
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString("utf8");
}

async function readJson(req: Request, maxBytes?: number): Promise<Record<string, unknown>> {
	if (!isJsonRequest(req)) throw new HttpError(415, "request body must be application/json");
	let raw: unknown;
	try {
		raw = maxBytes === undefined ? await req.json() : JSON.parse(await readBodyText(req, maxBytes));
	} catch (err) {
		if (err instanceof HttpError) throw err;
		throw new HttpError(400, "invalid JSON body");
	}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new HttpError(400, "request body must be a JSON object");
	}
	return raw as Record<string, unknown>;
}

function requireString(body: Record<string, unknown>, key: string): string {
	const value = body[key];
	if (typeof value !== "string" || value.trim() === "") {
		throw new HttpError(400, `missing or invalid field: ${key}`);
	}
	return value;
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
	const value = body[key];
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new HttpError(400, `invalid field: ${key}`);
	return value;
}

function optionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
	const value = body[key];
	if (value === undefined) return undefined;
	if (typeof value !== "boolean") throw new HttpError(400, `invalid field: ${key}`);
	return value;
}

function optionalWaitMs(body: Record<string, unknown>): number | undefined {
	const value = body["waitMs"];
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
		throw new HttpError(400, "waitMs must be a non-negative number");
	}
	return value;
}

/** `{expectedRevision?, layer?}` for settings writes; semantic checks (stale, project-layer) live in FleetSettings. */
function settingsWriteGuards(body: Record<string, unknown>): {
	expectedRevision: number | undefined;
	layer: SettingsLayer | undefined;
} {
	const expectedRevision = body["expectedRevision"];
	if (expectedRevision !== undefined && typeof expectedRevision !== "number") {
		throw new HttpError(400, "invalid field: expectedRevision");
	}
	const layer = optionalString(body, "layer");
	if (layer !== undefined && layer !== "global" && layer !== "project") {
		throw new HttpError(400, "invalid field: layer");
	}
	return { expectedRevision, layer };
}

/** Worktree route patterns (workspace ids / project ids are [^/]+ segments). */
const PROJECT_WORKTREES_ROUTE = /^\/ctl\/projects\/([^/]+)\/worktrees$/;
const WORKTREE_DELETE_ROUTE = /^\/ctl\/worktrees\/([^/]+)$/;
const CLONE_FETCH_ROUTE = /^\/ctl\/clones\/([^/]+)\/fetch-into-project$/;
const WORKTREE_INFO_ROUTE = /^\/ctl\/worktrees\/([^/]+)\/delete-info$/;
/** Installed-plugin routes; the name segment is URI-encoded (scoped names contain "/"). */
const PLUGIN_DETAIL_ROUTE = /^\/ctl\/plugins\/([^/]+)$/;
const PLUGIN_WRITE_ROUTE = /^\/ctl\/plugins\/([^/]+)\/(enabled|features|setting)$/;

/**
 * Post-verification local clone deletion follows persisted volume provenance,
 * not the current default worktree destination. Validate identity and layout
 * independently so a substituted directory cannot authorize recursive removal.
 */
class LocalCloneResourceDeleter implements WorkspaceResourceDeleter {
	async deleteWorkspaceResources(workspaceId: string, entry: RegistryEntry): Promise<void> {
		const cwd = entry.cwd ?? "";
		if (cwd === "") return; // No volume to remove (a placeholder).
		const workspace = entry.workspace;
		if (workspace?.kind !== "clone" || workspaceId !== entry.workspaceId) {
			throw new Error(`refusing to delete non-clone volume: ${workspaceId}`);
		}
		const realCwd = realpathOf(cwd);
		if (realCwd !== join(realpathOf(dirname(cwd)), workspaceId) || basename(cwd) !== workspaceId) {
			throw new Error(`refusing to delete substituted clone volume: ${cwd}`);
		}
		// A missing volume is already removed; never follow a renamed/symlinked
		// checkout or trust a directory name alone as clone creation evidence.
		if (!existsSync(cwd)) return;
		const marker = JSON.parse(readFileSync(join(realCwd, ".omp-workspace-init.json"), "utf8"));
		if (
			!workspace.pinnedRevision ||
			(!workspace.source?.local && !workspace.source?.remote) ||
			marker.workspaceId !== workspaceId ||
			marker.resolvedCommit !== workspace.pinnedRevision ||
			marker.source?.local !==
				(workspace.source?.local ? resolve(workspace.source.local) : undefined) ||
			marker.source?.remote !== workspace.source?.remote ||
			realpathOf(join(realCwd, ".checkout")) !== join(realCwd, ".checkout")
		) {
			throw new Error(`refusing to delete clone volume with mismatched provenance: ${cwd}`);
		}
		// The volume is the workspace root itself: .checkout + .home + the
		// init marker live under it. Remove it as a unit.
		rmSync(realCwd, { recursive: true, force: true });
	}
}

class FleetServerImpl implements FleetServer {
	readonly port: number;
	readonly registry: Registry;
	readonly sync: ProjectSync;
	readonly config: FleetConfig;
	readonly edge: FleetEdge;
	readonly #waker: SessionWaker;
	readonly #ops: FleetOperations;
	readonly fleetSettings: FleetSettings;
	readonly fleetPlugins: FleetPlugins;
	readonly fleetUsage: FleetUsage;
	readonly eventLog = new FleetEventLog();
	readonly startedAt: number;
	readonly fleetFacts: FleetFacts;
	/** Optional browser-session auth; null when disabled (no token
	 *  configured). Loopback peer exemptions + CSRF/origin live behind this. */
	readonly authGate: FleetAuthGate | null;
	/** Callback enrollment for roster sessions (mirrors the
	 *  session-half enrollment the lifecycle hands out). */
	readonly transport: SessionTransportRegistry;
	/** Fleet log store; null when the logs dir is not writable at boot.
	 *  Loaded after the state lock is held; closed only in close(). */
	readonly logStore: FleetLogStore | null;
	/** Post-verification provider/storage deletion hook. The default
	 *  removes a local clone's volume; a provider may inject its own. */
	readonly resourceDeleter: WorkspaceResourceDeleter;
	/** Clone lifecycle owner (single create/ensure/stop/delete authority). */
	readonly lifecycle: WorkspaceLifecycle;
	/** Clones control API (route layer over the lifecycle service). */
	readonly cloneApi: CloneControlApi;
	readonly cloneRoot: string;
	/** State-file lock: taken in startFleet, released in close(). */
	readonly lock: FileLock;

	/** Per-workspace log_ack batching: chunks acked since the last flush. */
	readonly #logAckChunks = new Map<string, Map<string, number>>();
	/** Per-workspace flush timer; one timer per workspace with pending acks. */
	readonly #logAckTimers = new Map<string, ReturnType<typeof setTimeout>>();
	/** Per-workspace transport tap unsubscribe; cleared in close(). */
	readonly #logTaps = new Map<string, () => void>();
	/** Callback-pair watch per non-clone entry; unsubscribed in close(). */
	readonly #pairWatches = new Map<string, () => void>();
	/** Boot redial grace timers for enrolled sessions; cleared on pair or close(). */
	readonly #redialTimers = new Map<string, ReturnType<typeof setTimeout>>();
	readonly #redialGraceMs: number;
	/** Pair-loss grace timers for ready non-clone entries; cleared on re-pair, entry removal, or close(). */
	readonly #pairLossTimers = new Map<string, ReturnType<typeof setTimeout>>();
	readonly #pairLossGraceMs: number;
	/** Historical transcripts/stats API: per-instance stats app,
	 *  constructed in the constructor so it can receive the log store when it
	 *  loads; closed in close(). */
	readonly #statsApp: ReturnType<typeof createStatsApp>;
	/** Stored-sessions read API: mounted under /ctl/stored once the
	 *  fleet log store loads; null when the store is unavailable. Read-only,
	 *  never wakes compute. */
	readonly storedApp: StoredApp | null = null;

	readonly #server: Server<FleetSocketData>;
	/** Boot-time sha-256 digest of the operator browser-access token (the
	 *  store adopts it on first login; the login route verifies against it).
	 *  Empty when auth is disabled (never used). */
	readonly #expectedTokenHash: string;
	/** Configured browser origin (config.browserOrigin), admitted by the loopback browser guard. */
	readonly #browserOrigin: string | undefined;
	/** Custom themes directory (`<config dir>/themes`), read on every GET /ctl/themes. */
	readonly #themesDir: string;

	/**
	 * workspaceIds mid-eviction for a poll-detected, vanished worktree. The
	 * project sync can fire per poll tick; the first report wins and the set
	 * is cleared when the eviction settles.
	 */
	readonly #evictingWorktrees = new Set<string>();

	constructor(
		registry: Registry,
		config: FleetConfig,
		port: number,
		facts: { statePath: string; configPath: string | null; themesDir: string },
		lock: FileLock,
		settingsOptions?: FleetSettingsOptions,
		resourceDeleter?: WorkspaceResourceDeleter,
		statsConfig?: Pick<StatsConfig, "statsDbPath" | "sessionsDir">,
		serveUi = true,
		redialGraceMs = REDIAL_GRACE_MS,
		pluginStore?: () => Promise<PluginStore>,
		pairLossGraceMs = PAIR_LOSS_GRACE_MS,
		usageOptions?: FleetUsageOptions,
		cloneRuntime?: Partial<CloneRuntimePolicy>,
	) {
		this.registry = registry;
		this.#themesDir = facts.themesDir;
		this.#redialGraceMs = redialGraceMs;
		this.#pairLossGraceMs = pairLossGraceMs;
		this.config = config;
		this.lock = lock;
		this.cloneRoot = join(dirname(facts.statePath), "clones");
		this.resourceDeleter = resourceDeleter ?? new LocalCloneResourceDeleter();
		this.startedAt = Date.now();
		this.fleetFacts = {
			port: 0,
			startedAt: this.startedAt,
			statePath: facts.statePath,
			configPath: facts.configPath,
			bind: config.bind,
		};
		this.transport = new SessionTransportRegistry();
		// Fleet log store: loaded under the state lock (the state dir is
		// this fleet's alone) so restarts rebuild in-memory offset state from
		// the durable index before any session pair streams. A boot-time logs
		// dir that cannot be created/made writable is logged and disables log
		// streaming for this process; it must not take the whole fleet down.
		let logStore: FleetLogStore | null = null;
		try {
			logStore = FleetLogStore.load(join(dirname(facts.statePath), "logs"));
		} catch (err) {
			console.error(
				`fleet: log store unavailable at ${join(dirname(facts.statePath), "logs")}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
		if (logStore !== null && logStore.loadReport.repairs.length > 0) {
			this.eventLog.add(
				"warn",
				"server",
				`log store repaired ${logStore.loadReport.repairs.length} drifted stream(s) at boot`,
			);
		}
		this.logStore = logStore;
		// Stored-sessions + stats store coverage: BOTH consume the
		// same secret-free provenance resolver over live registry records
		// (never tokens/endpoints). Built only when the log store loaded;
		// absent store → storedApp null and stats stays fleet-local-only.
		const storedProvenance = (
			workspaceId: string,
		):
			| {
					projectId: string;
					kind: "clone" | "worktree" | "direct";
					profileId?: string;
					branch?: string;
					pinnedRevision?: string;
					source?: { local?: string; remote?: string };
			  }
			| undefined => {
			const entry = registry.get(workspaceId);
			const record = entry?.workspace;
			if (record === undefined) return undefined;
			return {
				projectId: record.projectId,
				kind: record.kind,
				...(record.profileId !== undefined ? { profileId: record.profileId } : {}),
				...(record.branch !== undefined ? { branch: record.branch } : {}),
				...(record.pinnedRevision !== undefined ? { pinnedRevision: record.pinnedRevision } : {}),
				...(record.source !== undefined ? { source: record.source } : {}),
			};
		};
		if (logStore !== null) {
			this.storedApp = createStoredApp({
				store: logStore,
				provenance: storedProvenance,
			});
			// Stats mounts the SAME store so /ctl/stats/health reports
			// fleetStore coverage and sessions carry origin/stored labels +
			// dedup. Without this the store stays invisible to stats.
			this.#statsApp = createStatsApp({
				...statsConfig,
				stored: { store: logStore, provenance: storedProvenance },
			});
		} else {
			this.#statsApp = createStatsApp(statsConfig);
		}
		// Boot re-enrollment: enrollments are NOT memory-only. Every roster
		// entry whose workspace record persists a callback-enrollment binding
		// (digest + generation only) is re-enrolled before anything else
		// acts on the roster, so a fleet restart accepts session redials with
		// their original credential; the raw credential never survives the
		// process, only its sha-256 digest.
		for (const { workspaceId, enrollment } of this.registry.workspaceEnrollments()) {
			this.transport.enrollPersisted(workspaceId, enrollment.generation, enrollment.credentialHash);
		}
		// Browser auth: hash-only store next to the state file. loopbackDev is
		// ON only when the bind is a loopback address (the explicit dev cookie
		// exception, never inferred for a public bind).
		const loopbackDev = isLoopbackBind(config.bind);
		this.#expectedTokenHash = config.browserAccessTokenHash ?? "";
		this.#browserOrigin = config.browserOrigin;
		const authEnabled = config.browserAccessTokenHash !== undefined;
		// Compiled trusted-proxy rules for the gate. loadConfig already
		// rejects malformed literals, but config objects constructed directly
		// (tests) could carry one; an invalid literal NEVER matches (fail
		// closed), and reaching here at all means the value was a raw config,
		// drop-and-warn rather than silently trusting a subset.
		const { rules: trustedProxyRules, invalid: invalidProxies } = compileTrustedProxies(
			config.trustedProxies ?? [],
		);
		for (const literal of invalidProxies) {
			console.error(`fleet: config: dropped invalid trusted proxy literal "${literal}"`);
		}
		this.authGate = authEnabled
			? new FleetAuthGate({
					enabled: true,
					loopbackDev,
					store: new BrowserAuthStore(join(dirname(facts.statePath), "browser-auth.json"), {
						loopbackDev,
						configuredTokenHash: config.browserAccessTokenHash,
					}),
					browserOrigin: config.browserOrigin,
					trustedProxies: trustedProxyRules,
				})
			: null;
		let edge: FleetEdge | null = null;
		// Lifecycle owner: the single create/ensure/stop/delete
		// authority for provider-managed clone workspaces, shared by the
		// control-plane routes and the edge command dispatch. Constructed
		// BEFORE the edge (the edge takes it as a hook object); its deps are
		// registry/config/transport/eventLog/resourceDeleter + injected
		// log-tap attach and callback-URL provider, no edge dependency.
		this.lifecycle = new WorkspaceLifecycle({
			registry,
			config,
			statePath: facts.statePath,
			cloneRoot: this.cloneRoot,
			transport: this.transport,
			logStore: this.logStore,
			resourceDeleter: this.resourceDeleter,
			eventLog: this.eventLog,
			attachLogTap: (workspaceId) => this.#attachLogStoreTap(workspaceId),
			callbackUrl: () => this.#callbackUrl(),
			runtime: { pairLossGraceMs, ...cloneRuntime },
			onEnrolled: (workspaceId) => this.#watchPair(workspaceId),
			onSpawned: (workspaceId) => this.sync.probeGitState(workspaceId),
		});
		// Git-state polling and project sync: observes rows, never runs them.
		this.sync = new ProjectSync(registry, this.lifecycle, {
			onEvent: (level, message, workspaceId) =>
				this.eventLog.add(level, "server", message, workspaceId),
			onWorktreeRemoved: (entry) => void this.#onWorktreeVanished(entry),
		});
		this.cloneApi = new CloneControlApi({
			config: { providerProfiles: config.providerProfiles },
		});
		// One session waker per fleet (FLC-23): the edge and fan-out prompts share
		// its rule set. Built after the transport and lifecycle exist.
		this.#waker = new SessionWaker({
			registry,
			lifecycle: this.lifecycle,
			transport: this.transport,
			redialGraceMs: this.#redialGraceMs,
		});
		// Shared roster/workspace mutations (operations.ts): the control API
		// here and the edge command table call the same methods.
		this.#ops = new FleetOperations({
			registry,
			lifecycle: this.lifecycle,
			sync: this.sync,
			config,
			eventLog: this.eventLog,
			eviction: {
				evictRow: (workspaceId, removal) => this.#evictRow(workspaceId, removal),
				evictProject: (projectId) => this.#evictProject(projectId),
			},
		});
		// Historical transcripts/stats API: per-instance, constructed
		// with the log store (fleetStore coverage) once the store loads in the
		// block above; never a bare store-less app.
		edge = new FleetEdge({
			registry,
			lifecycle: this.lifecycle,
			sync: this.sync,
			config,
			eventLog: this.eventLog,
			fleet: this.fleetFacts,
			transport: this.transport,
			waker: this.#waker,
			eviction: {
				evictRow: (workspaceId, removal) => this.#evictRow(workspaceId, removal),
				evictProject: (projectId) => this.#evictProject(projectId),
			},
			logStore: this.logStore ?? undefined,
			providerProfiles: publicProfileCatalog(config),
			serveUi,
			sessionsDir: statsConfig?.sessionsDir,
		});
		this.edge = edge;
		// Unattached settings service (the fleet control plane's /ctl/settings): lazy
		// Settings.init + ModelRegistry, no live session required. Injectable
		// provider source for tests (must not open the real auth DB).
		this.fleetSettings = createFleetSettings(settingsOptions);
		this.fleetPlugins = createFleetPlugins({ openStore: pluginStore });
		// Unattached usage service (the fleet control plane's /ctl/usage): provider
		// account usage from the SDK auth storage, no session. Injectable source for tests.
		this.fleetUsage = createFleetUsage(usageOptions);
		// #3: statuses persisted by a previous fleet process describe dead
		// children/sockets; map them to a truthful boot state and redial
		// remote entries BEFORE anything else starts acting on the roster.
		this.#reconcileBootStatuses();
		// Tag pre-existing local entries with their owning repo (roster
		// grouping); per-entry git failures are swallowed inside.
		void this.sync.backfillWorktrees();
		// Keep branch + dirty counts fresh for local entries; close() clears
		// the timer via sync.close().
		this.sync.startGitStatePolling();
		this.#server = Bun.serve<FleetSocketData>({
			hostname: config.bind,
			port,
			// Long-lived HTTP responses (a fleet-proxied download waits on its
			// session's bulk transfer) are quiet for longer than Bun's default 10s
			// fetch idleTimeout. (The WebSocket idle timeout, for the callback pair
			// and the browser socket, lives in `websocket`.)
			idleTimeout: 0,
			websocket: fleetWebSocket(this.transport, this.edge),
			fetch: async (req, srv) => {
				// Pre-auth routes read a small body and get a bounded idle window
				// (FEDGE-11); the other routes stay on idleTimeout 0.
				if (new URL(req.url).pathname.startsWith("/auth/"))
					srv.timeout(req, PRE_AUTH_IDLE_TIMEOUT_S);
				const res = await this.#fetch(req, srv, srv.requestIP(req)?.address);
				// undefined = a WebSocket upgrade, which has no response to encode.
				return res === undefined ? res : compressJson(req, res);
			},
		});
		this.port = this.#server.port!;
		this.fleetFacts.port = this.port;
		// Provider-managed clone workspaces reconcile SEPARATELY; their
		// compute survived the restart (it is not an in-memory child), so the
		// legacy boot downgrade above must never touch them. Runs AFTER the
		// port binds so checkout callbacks dial a real address. Inspect-
		// before-act: reattach live sandboxes, recreate desired-running ones,
		// leave desired-stopped ones alone. Fire-and-forget; failures log.
		void this.lifecycle.reconcile();
		// Wake materialization: the transport serves stored session
		// bytes over the bulk channel from this store.
		if (this.logStore !== null) {
			this.transport.setMaterializeStore(this.logStore);
			// Log taps ride the session callback pairs. Enrollment is the tap's
			// gate (the transport authenticates every envelope against it).
			// Boot enrollments above include persisted re-enrollments (a fleet
			// restart accepts session redials with their original credential),
			// so the static attach below covers every tap the fleet will ever
			// need; runtime attach happens on enrollment.
			for (const workspaceId of this.transport.enrolledWorkspaceIds()) {
				this.#attachLogStoreTap(workspaceId);
			}
		}
	}

	async close(): Promise<void> {
		const errors: unknown[] = [];
		try {
			this.edge.close();
		} catch (err) {
			errors.push(err);
		}
		// Unsubscribe before transport.close() so a pair dropping during
		// shutdown cannot write status. Sessions keep running; enrollments stay.
		for (const unwatch of this.#pairWatches.values()) unwatch();
		this.#pairWatches.clear();
		for (const timer of this.#redialTimers.values()) clearTimeout(timer);
		this.#redialTimers.clear();
		for (const timer of this.#pairLossTimers.values()) clearTimeout(timer);
		this.#pairLossTimers.clear();
		this.#closeLogStoreWiring();
		try {
			this.transport.close();
		} catch (err) {
			errors.push(err);
		}
		try {
			this.sync.close();
		} catch (err) {
			errors.push(err);
		}
		try {
			this.#server.stop();
		} catch (err) {
			errors.push(err);
		}
		try {
			this.lifecycle.close();
		} catch (err) {
			errors.push(err);
		}
		try {
			this.#statsApp.close();
		} catch (err) {
			errors.push(err);
		}
		// Write the coalesced registry state once the sync has stopped mutating it.
		try {
			this.registry.close();
		} catch (err) {
			errors.push(err);
		}
		// Release the state lock last: another fleet may start on this state
		// path once everything above is torn down. release() never throws.
		this.lock.release();
		if (errors.length > 0) throw errors[0];
	}

	// --- fleet log store ---

	/**
	 * Per-workspace log-frame tap: durability-append session log chunks and
	 * ack via batched transport controls. Attached at startup for every
	 * enrolled workspace (transport enrollments are never revoked at
	 * runtime today, so the static attach covers the live fleet). Unknown
	 * workspaces never reach here: the transport gates every envelope by
	 * enrollment. Also fire-and-forget (a slow disk must not stall the
	 * session connection pump); the session's ring window absorbs slack and
	 * its acked-offset resume point is only ever advanced by acked chunks.
	 */
	#attachLogStoreTap(workspaceId: string): void {
		if (this.#logTaps.has(workspaceId)) return;
		const store = this.logStore;
		if (store === null) return;
		const unsubscribe = this.transport.onSessionEnvelope(workspaceId, (envelope) => {
			this.#onLogEnvelope(store, workspaceId, envelope);
		});
		this.#logTaps.set(workspaceId, unsubscribe);
	}

	/**
	 * One session callback envelope on a log-tapped workspace. Frame chunks
	 * append to the store; a `control` envelope carrying the additive
	 * workspace-side session-deletion notice purges that session's
	 * fleet copy; the workspace wins. Read-only workspaces refuse the purge
	 * (their verified store is Retention's; explicit purgeWorkspace is the
	 * manual path).
	 */
	#onLogEnvelope(store: FleetLogStore, workspaceId: string, envelope: CallbackEnvelope): void {
		if (envelope.kind === "control") {
			const payload = envelope.payload as { type?: unknown; sessionId?: unknown };
			if (payload?.type === "session_deleted") {
				const sessionId = payload.sessionId;
				if (typeof sessionId !== "string" || sessionId.length === 0) return;
				try {
					store.purgeSession(workspaceId, sessionId);
				} catch {
					// Read-only (verified) or invalid id: the workspace's
					// verified state wins; nothing to surface.
				}
			}
			return;
		}
		if (envelope.kind !== "frame") return;
		const streamId = envelope.streamId;
		if (!streamId.startsWith("logs/")) return;
		const rest = streamId.slice("logs/".length);
		const slash = rest.indexOf("/");
		if (slash <= 0) return; // Malformed; nothing to append.
		const sessionId = rest.slice(0, slash);
		const relpath = rest.slice(slash + 1);
		if (relpath.length === 0) return;
		let result: LogIngestResult;
		try {
			result = store.ingestDeferred(workspaceId, sessionId, relpath, envelope.payload as LogChunk);
		} catch (err) {
			// Read-only (verified), invalid ids/paths, or a malformed chunk:
			// the workspace's verified state wins; nothing to ack. A truly
			// unexpected store failure (disk) is surfaced once per workspace.
			if (err instanceof LogStoreError && err.code !== "read_only") {
				console.error(`fleet: log store rejected ${streamId} (${err.code}): ${err.message}`);
			}
			return;
		}
		if (result.status === "acked") {
			const pending = this.#pendingLogAcks(workspaceId);
			pending.set(streamId, result.offset);
			this.#armLogAckFlush(workspaceId);
			if (pending.size >= LOG_ACK_BATCH_MAX) this.#flushLogAcks(workspaceId);
		} else if (result.status === "gap") {
			// The session owns repair: it re-streams [from, to) once this
			// lands. Sent immediately; the gap is a stall, not chatter.
			// The envelope's streamId names the AFFECTED log stream (the
			// session half's handleControl requires it: controls on the
			// reserved transport stream carry the target in the payload or
			// the envelope, and a missing target is an invalid_request; a
			// mid-file hole would otherwise gap-lock permanently).
			void this.transport
				.sendToSession(workspaceId, {
					streamId,
					kind: "control",
					payload: { type: "log_gap", from: result.from, to: result.to },
				})
				.then(
					() => {
						// Sent; the session repairs.
					},
					() => {
						// No live pair; the session's ring/continuity check
						// will re-raise the same gap after reconnect.
					},
				);
		}
		// duplicate / obsolete: post-reconnect re-send below the acked
		// offset, or a stale generation; nothing to do.
	}

	/** Pending log_ack offsets per stream, flushed when a flush lands. */
	#pendingLogAcks(workspaceId: string): Map<string, number> {
		let pending = this.#logAckChunks.get(workspaceId);
		if (pending === undefined) {
			pending = new Map();
			this.#logAckChunks.set(workspaceId, pending);
		}
		return pending;
	}

	#armLogAckFlush(workspaceId: string): void {
		if (this.#logAckTimers.has(workspaceId)) return;
		const timer = setTimeout(() => {
			this.#flushLogAcks(workspaceId);
		}, LOG_ACK_FLUSH_MS);
		this.#logAckTimers.set(workspaceId, timer);
	}

	/**
	 * Send one batched control envelope to the session with every pending
	 * acked offset, then clear the batch. Never throws.
	 */
	#flushLogAcks(workspaceId: string): void {
		const timer = this.#logAckTimers.get(workspaceId);
		if (timer !== undefined) {
			clearTimeout(timer);
			this.#logAckTimers.delete(workspaceId);
		}
		const pending = this.#logAckChunks.get(workspaceId);
		if (pending === undefined || pending.size === 0) return;
		this.#logAckChunks.delete(workspaceId);
		// An ack names only durable offsets: group-commit the deferred appends
		// first. On failure the batch is dropped and the store rolled the
		// streams back, so the session's resend (or a log_gap) heals them.
		try {
			this.logStore?.commit(workspaceId);
		} catch (err) {
			console.error(
				`fleet: log commit failed for ${workspaceId}; acks dropped: ${err instanceof Error ? err.message : String(err)}`,
			);
			return;
		}
		const offsets: Record<string, number> = {};
		for (const [streamId, offset] of pending) offsets[streamId] = offset;
		void this.transport
			.sendToSession(workspaceId, {
				streamId: CALLBACK_TRANSPORT_STREAM_ID,
				kind: "control",
				payload: { type: "log_ack", offsets },
			})
			.then(
				() => {
					// Sent; nothing further to do.
				},
				() => {
					// No live down half (reconnect in progress): the batch is
					// dropped; the session re-streams from its last acked
					// offset once the pair is live again, so nothing is lost.
				},
			);
	}

	/** Cancel pending log-ack flush timers and detach all taps (close()). */
	#closeLogStoreWiring(): void {
		for (const timer of this.#logAckTimers.values()) clearTimeout(timer);
		this.#logAckTimers.clear();
		this.#logAckChunks.clear();
		for (const unsubscribe of this.#logTaps.values()) unsubscribe();
		this.#logTaps.clear();
	}

	/**
	 * Watch one entry's callback pair. Idempotent: the watch lives until
	 * close(), so re-enrolling the same session keeps its subscription.
	 */
	#watchPair(workspaceId: string): void {
		if (this.#pairWatches.has(workspaceId)) return;
		this.#pairWatches.set(
			workspaceId,
			this.transport.onPairChange(workspaceId, (status) =>
				this.#onPairChange(workspaceId, status.paired),
			),
		);
	}

	/** Drops a removed entry's pair watch and any pending redial grace. */
	#forgetPair(workspaceId: string): void {
		this.#pairWatches.get(workspaceId)?.();
		this.#pairWatches.delete(workspaceId);
		this.#logTaps.get(workspaceId)?.();
		this.#logTaps.delete(workspaceId);
		this.#clearRedialGrace(workspaceId);
		this.#clearPairLossGrace(workspaceId);
	}

	/**
	 * Pair transitions drive the status of non-clone entries. A paired session
	 * is "ready". A ready session that loses its pair stays "ready" for
	 * PAIR_LOSS_GRACE_MS: a brief re-dial re-pairs
	 * inside that window with no status flicker. Only a drop that outlasts the
	 * grace becomes "reconnecting". Connecting/asleep/error belong to the
	 * lifecycle's host runtime, so pair loss in those states changes nothing here.
	 */
	#onPairChange(workspaceId: string, paired: boolean): void {
		const entry = this.registry.get(workspaceId);
		if (entry === undefined || entry.workspace?.kind === "clone") return;
		if (paired) {
			this.#clearRedialGrace(workspaceId);
			this.#clearPairLossGrace(workspaceId);
			if (entry.status === "ready") return;
			this.registry.update(workspaceId, { readyAt: Date.now() });
			this.#setSessionStatus(workspaceId, "ready");
		} else if (entry.status === "ready" && !this.#pairLossTimers.has(workspaceId)) {
			this.#armPairLossGrace(workspaceId);
		}
	}

	/**
	 * Status transition driven by the callback pair: registry write, the
	 * `session_status` broadcast, and the event ring.
	 */
	#setSessionStatus(workspaceId: string, status: SessionStatus, error?: string): void {
		this.registry.setStatus(workspaceId, status, error);
		const entry = this.registry.get(workspaceId);
		if (entry === undefined) return;
		this.edge.onSessionStatus(entry);
		this.eventLog.add(
			status === "error" ? "error" : status === "reconnecting" ? "warn" : "info",
			"server",
			status === "error" ? `error: ${error ?? "error"}` : status,
			workspaceId,
		);
	}

	/** Redial grace: a reconnecting enrolled session not re-paired by the deadline is shown asleep. Armed at boot and on every pair-loss transition to reconnecting. */
	#armRedialGrace(workspaceId: string): void {
		this.#clearRedialGrace(workspaceId);
		const timer = setTimeout(() => {
			this.#redialTimers.delete(workspaceId);
			if (this.registry.get(workspaceId)?.status !== "reconnecting") return;
			this.#setSessionStatus(workspaceId, "asleep");
		}, this.#redialGraceMs);
		this.#redialTimers.set(workspaceId, timer);
	}

	#clearRedialGrace(workspaceId: string): void {
		const timer = this.#redialTimers.get(workspaceId);
		if (timer === undefined) return;
		clearTimeout(timer);
		this.#redialTimers.delete(workspaceId);
	}

	/** Pair-loss grace: a ready session still unpaired at the deadline is shown reconnecting. */
	#armPairLossGrace(workspaceId: string): void {
		const timer = setTimeout(() => {
			this.#pairLossTimers.delete(workspaceId);
			const entry = this.registry.get(workspaceId);
			if (entry?.status !== "ready") return;
			if (this.transport.pairStatus(workspaceId).paired) return;
			this.#setSessionStatus(workspaceId, "reconnecting");
			this.#armRedialGrace(workspaceId);
		}, this.#pairLossGraceMs);
		this.#pairLossTimers.set(workspaceId, timer);
	}

	#clearPairLossGrace(workspaceId: string): void {
		const timer = this.#pairLossTimers.get(workspaceId);
		if (timer === undefined) return;
		clearTimeout(timer);
		this.#pairLossTimers.delete(workspaceId);
	}

	/**
	 * Reconcile statuses persisted by a previous fleet process. Every enrolled
	 * non-clone row is watched for its pair again; the lifecycle's host runtime
	 * then marks a local spawned session proven dead by its live file lock or
	 * recorded pid (or an unenrolled row) "asleep", and leaves other enrolled
	 * rows "reconnecting" until their pair returns or the redial grace expires.
	 * Remote entries are never probed. Clones are reconciled by the lifecycle's
	 * clone reconcile.
	 */
	#reconcileBootStatuses(): void {
		for (const entry of this.registry.list()) {
			if (entry.workspace?.kind === "clone") continue;
			if (entry.workspace?.enrollment !== undefined) this.#watchPair(entry.workspaceId);
		}
		for (const workspaceId of this.lifecycle.reconcileHostBoot()) this.#armRedialGrace(workspaceId);
	}

	/**
	 * POST /ctl/start {workspaceId} (alias POST /ctl/wake): the fleet-side start
	 * for ANY workspace through the lifecycle's one start verb (a provider
	 * clone ensure-running, or a host session's launch; the lifecycle picks by
	 * kind). A row whose pair is already up answers running without touching
	 * its runtime. On success a clone's workspace record rides: fresh
	 * enrollment, provider handle, and desiredState "running"; a missing or
	 * untyped profile is a typed `unavailable`, never a fake spawn.
	 */
	async #handleStart(req: Request): Promise<Response> {
		const body = await readJson(req);
		const workspaceId = requireString(body, "workspaceId");
		if (!this.registry.get(workspaceId))
			throw new HttpError(404, `unknown session: ${workspaceId}`);
		// Never HTTP-self-fetch; resolves when the runtime is up (clone: provider
		// confirms compute + enrollment persisted; host: child launched).
		// callback→ready rides the roster. Typed lifecycle failures map onto the
		// same frozen HTTP statuses as create/remove/delete (an
		// uncertain-predecessor conflict is a 409, never an untyped 500).
		if (!this.transport.pairStatus(workspaceId).paired) {
			try {
				await this.lifecycle.start(workspaceId);
			} catch (err) {
				if (err instanceof CloneLifecycleError) {
					throw new HttpError(lifecycleStatus(err.code), err.message);
				}
				throw new HttpError(
					500,
					`start failed: ${err instanceof Error ? err.message : String(err)}`,
				);
			}
		}
		return json({
			workspaceId,
			observed: "running",
		});
	}

	#fanoutDeps(): FanoutDeps {
		// Fanout trigger: every prompt wakes its session through the shared
		// SessionWaker (clones via the lifecycle owner; spawned and remote entries
		// via the host runtime and the callback pair).
		return {
			registry: this.registry,
			transport: this.transport,
			waker: this.#waker,
		};
	}

	/** Fleet callback base URL the sandbox session dials for the pair. */
	#callbackUrl(): string {
		// Explicit operator override wins; otherwise derive from the fleet's
		// own bind+port (loopback http for a loopback bind, which the session
		// accepts when its --fleet-stdin payload sets callback.allowHttp).
		const explicit = process.env.OMP_FLEET_CALLBACK_URL;
		if (explicit !== undefined && explicit !== "") return explicit.replace(/\/+$/, "");
		return `http://${this.config.bind}:${this.port}`;
	}

	/**
	 * GET /ws: admit one browser socket (OMP_PROTO 6). Admission follows the
	 * rules the retired SSE downlink had: with browser auth enabled a non-loopback
	 * client (the socket peer, or the trusted proxy's X-Forwarded-For client
	 * hop) must hold a live session cookie, and the upgrade must also pass
	 * `checkOrigin` (cross-site WebSocket hijacking: a cross-site page can open
	 * a socket carrying the victim's cookie, and unlike an HTTP mutation it
	 * carries no CSRF header, so the origin-checked handshake is what replaces
	 * `requireCsrf` for the commands sent over it). A loopback peer is held to
	 * FEDGE-02's browserRequestAllowed (foreign Host/Origin/Sec-Fetch-Site).
	 * A refusal is not an HTTP status (a browser cannot read one): the socket
	 * upgrades and closes at once with 4401 (no session) or 4403 (origin or
	 * host refused); a proto claim other than OMP_PROTO closes 4426 (the edge
	 * judges it). A request that is no WebSocket upgrade gets an HTTP 426.
	 */
	#browserSocket(
		req: Request,
		server: Server<FleetSocketData>,
		remoteAddress: string | null | undefined,
	): Response | undefined {
		if (req.method !== "GET") {
			return new Response(JSON.stringify({ error: `${BROWSER_SOCKET_PATH} is GET only` }), {
				status: 405,
				headers: { "content-type": "application/json", allow: "GET" },
			});
		}
		if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
			return new Response(
				JSON.stringify({ error: `${BROWSER_SOCKET_PATH} requires a WebSocket upgrade` }),
				{ status: 426, headers: { "content-type": "application/json", upgrade: "websocket" } },
			);
		}
		const admission: BrowserAdmission = { refusal: null, session: null };
		if (isLoopbackIp(remoteAddress) && !browserRequestAllowed(req, this.#browserOrigin)) {
			admission.refusal = { kind: "forbidden", message: "request host or origin refused" };
		} else if (this.authGate !== null) {
			const client = this.authGate.clientAddress(req, remoteAddress);
			if (!isLoopbackIp(client)) {
				if (!this.authGate.checkOrigin(req)) {
					admission.refusal = { kind: "forbidden", message: "origin not allowed" };
				} else {
					const session = this.authGate.authenticate(req, client);
					if (session === null) {
						admission.refusal = { kind: "unauthorized", message: "sign in required" };
					} else {
						admission.session = { hash: session.sessionIdHash, expiresAt: session.expiresAt };
					}
				}
			}
		}
		return this.edge.acceptBrowserSocket(req, server, admission);
	}

	#fetch = async (
		req: Request,
		server: Server<FleetSocketData>,
		remoteAddress?: string | null,
	): Promise<Response | undefined> => {
		const url0 = new URL(req.url);
		const path0 = url0.pathname;
		// /callback/* is the transport's, mounted BEFORE everything else and
		// NEVER gated by browser auth: the registry authenticates with the
		// workspace enrollment credentials (the callback pair every session, host
		// or clone, dials out with).
		if (path0.startsWith("/callback")) {
			const transportHandled = await this.transport.handleFetch(req, server);
			if (transportHandled !== null) return transportHandled;
		}
		// The browser socket is admitted (or refused with a typed close) by its own
		// rules below, not by the HTTP gate: a browser cannot read a 401/403 on a
		// WebSocket handshake.
		if (path0 === BROWSER_SOCKET_PATH) return this.#browserSocket(req, server, remoteAddress);
		// Loopback peers skip browser auth below, so a request a browser sent on a
		// page's behalf (foreign Host, Origin, or Sec-Fetch-Site) is refused here,
		// before any route runs (FEDGE-02). Header-less CLI calls pass.
		if (isLoopbackIp(remoteAddress) && !browserRequestAllowed(req, this.#browserOrigin)) {
			return json({ error: "forbidden" }, 403);
		}
		// Browser auth: /auth/* is public (the login/session/logout surface),
		// mounted BEFORE the browser-session gate so the client can always
		// probe. Disabled (no token configured) → the session route answers
		// { enabled: false } and everything below behaves exactly as before.
		if (path0.startsWith("/auth/")) return await this.#handleAuth(req, remoteAddress);
		// Everything remaining is protected when browser auth is enabled:
		// the edge's browser routes (/ctl/*, static) AND
		// the control-plane /ctl/* routes. Non-loopback clients must hold a
		// live browser session; mutations additionally need the X-Omp-Csrf
		// header and an allowed Origin. Loopback clients (CLI + local UI
		// dev) are exempt; the R14 precedent, so fleet/cli.ts keeps
		// working. The client is the socket peer unless the peer is a
		// configured trusted proxy, whose X-Forwarded-For client hop (the
		// rightmost untrusted one) wins; forwarded headers from any
		// untrusted peer are ignored, so
		// a non-loopback deployment behind an unlisted proxy still requires
		// a session.
		if (this.authGate !== null) {
			// Data routes (/ctl/*) and every mutation are
			// gated. The static UI shell stays public: it carries no data, and
			// the client must boot to reach /auth/login at all. A fresh browser
			// loads the shell, probes /auth/session ({ enabled: false } when
			// disabled, 401 signed-out), and signs in from there.
			const isDataRoute = path0.startsWith("/ctl");
			const isMutation = req.method !== "GET" && req.method !== "HEAD";
			if (isDataRoute || isMutation) {
				const client = this.authGate.clientAddress(req, remoteAddress);
				if (!isLoopbackIp(client)) {
					const session = this.authGate.authenticate(req, client);
					if (session === null) return json({ error: "unauthorized" }, 401);
					if (req.method !== "GET" && req.method !== "HEAD") {
						if (!this.authGate.requireCsrf(req, session)) return json({ error: "forbidden" }, 403);
						if (!this.authGate.checkOrigin(req)) return json({ error: "forbidden" }, 403);
					}
				}
			}
		}
		// Edge routes first: the /ctl routes and static dist. null = not an edge route.
		const edgeHandled = await this.edge.handleFetch(req);
		if (edgeHandled !== null) return edgeHandled;
		try {
			const url = new URL(req.url);
			const path = url.pathname;
			// Historical transcripts/stats API: /ctl/stats/* is stats-owned
			// (statsApp returns null for unowned paths; the control-plane
			// switch below owns the 404/405 for those).
			if (path.startsWith("/ctl/stats")) {
				const statsHandled = await this.#statsApp.handleFetch(req, url);
				if (statsHandled !== null) return statsHandled;
			}
			if (path.startsWith("/ctl/stored") && this.storedApp !== null) {
				const storedHandled = await this.storedApp.handleFetch(req, url);
				if (storedHandled !== null) return storedHandled;
			}
			if (req.method === "GET") {
				// Delete-confirmation evidence for one worktree session.
				const infoMatch = WORKTREE_INFO_ROUTE.exec(path);
				if (infoMatch) return await this.#handleWorktreeDeleteInfo(infoMatch[1]);
				// Installed-plugin detail: GET /ctl/plugins/:name (name URI-encoded).
				const pluginMatch = PLUGIN_DETAIL_ROUTE.exec(path);
				if (pluginMatch) {
					return await this.#pluginRoute(() =>
						this.fleetPlugins.get(decodeURIComponent(pluginMatch[1])),
					);
				}
				switch (path) {
					case "/ctl/sessions":
						return json(this.registry.list().map(toRosterEntry));
					case "/ctl/profiles":
						// Secret-free provider-profile catalog for CLI/browser.
						return json(this.cloneApi.profiles());
					case "/ctl/omp-setup":
						// Read-only probe for the web first-run panel. Never writes config.
						return json(await checkOmpSetup());
					case "/ctl/projects":
						// The registered set is the only project source (no root scanning).
						return json({ projects: this.registry.projects() });
					case "/ctl/plugins":
						// Installed-plugin list: unattached fleet, lock-file backed.
						return await this.#pluginRoute(() => this.fleetPlugins.list());
					case "/ctl/settings": {
						// Unattached settings model: the fleet service lazily
						// initializes the process-global Settings singleton +
						// ModelRegistry, no session. `?paths=a,b` answers just those values.
						const requested = url.searchParams.get("paths");
						if (requested === null) return json(await this.fleetSettings.getModel());
						const paths = requested === "" ? [] : requested.split(",");
						if (paths.length > MAX_SETTING_VALUE_PATHS)
							throw new HttpError(
								400,
								`paths must name at most ${MAX_SETTING_VALUE_PATHS} settings`,
							);
						return json(await this.fleetSettings.getValues(paths));
					}
					case "/ctl/themes":
						// Built-ins plus custom theme files, read fresh each request (no cache, no watcher, never writes).
						return json(await loadThemes(this.#themesDir));
					case "/ctl/usage":
						// Provider account usage: unattached fleet, auth-storage backed, no session.
						// `?background=1` marks a periodic refresh: on-demand providers answer from cache.
						try {
							const background = url.searchParams.get("background") === "1";
							return json(await this.fleetUsage.getReports({ background }));
						} catch (err) {
							// Provider errors can echo request details; the detail goes to the fleet log only.
							console.error("fleet: usage reports failed", err);
							return json({ error: "Usage unavailable (see the fleet log)" }, 502);
						}
					case "/ctl/logs/orphans":
						// Log-store subtrees with no live roster identity
						// (deleted-without-verification workspaces), never
						// auto-GC'd; explicit POST /ctl/logs/purge removes them.
						return json(await this.#handleLogOrphans());
					default:
						return json({ error: "not found" }, 404);
				}
			}
			if (req.method === "POST") {
				// Create a worktree: {name, baseRef?, existingBranch?, start?}.
				const worktreesMatch = PROJECT_WORKTREES_ROUTE.exec(path);
				if (worktreesMatch) return await this.#handleCreateWorktree(req, worktreesMatch[1]);
				// Fetch a local-source clone's branch into its project (lifecycle-owned git).
				const cloneFetchMatch = CLONE_FETCH_ROUTE.exec(path);
				if (cloneFetchMatch) {
					const workspaceId = decodeURIComponent(cloneFetchMatch[1]);
					return json(await this.#operate(() => this.#ops.fetchCloneIntoProject(workspaceId)));
				}
				// Installed-plugin writes: POST /ctl/plugins/:name/{enabled|features|setting}.
				const pluginWriteMatch = PLUGIN_WRITE_ROUTE.exec(path);
				if (pluginWriteMatch) {
					return await this.#handlePluginWrite(req, pluginWriteMatch[1], pluginWriteMatch[2]);
				}
				switch (path) {
					case "/ctl/projects":
						return await this.#handleAddProject(req);
					case "/ctl/clones":
						// Create a clone workspace (frozen contract).
						// Validate the payload, then delegate ENTIRELY to the
						// lifecycle service, the same create the edge uses.
						return await this.#handleCreateClone(req);
					case "/ctl/spawn":
						return await this.#handleSpawn(req);
					// Clone lifecycle: ensure-running / wake for a
					// provider-managed clone workspace (UI rides later).
					case "/ctl/start":
					case "/ctl/wake":
						return await this.#handleStart(req);
					case "/ctl/stop":
						return await this.#handleStop(req);
					case "/ctl/remove":
						return await this.#handleRemove(req);
					case "/ctl/prompt":
						return await this.#handlePrompt(req);
					case "/ctl/settings/set":
						return await this.#handleSettingsWrite(req, false);
					case "/ctl/settings/unset":
						return await this.#handleSettingsWrite(req, true);
					case "/ctl/logs/purge":
						// Explicit manual purge of orphaned (or verified
						// read-only) workspace logs. Never automatic.
						return await this.#handleLogPurge(req);
					default:
						return json({ error: "not found" }, 404);
				}
			}
			if (req.method === "DELETE") {
				const projectMatch = /^\/ctl\/projects\/([^/]+)$/.exec(path);
				if (projectMatch) return await this.#handleRemoveProject(projectMatch[1]);
				// DELETE /ctl/worktrees/:workspaceId. Worktree workspaces keep the
				// legacy path (stop → remove entry → git worktree remove)
				// UNCHANGED. Clone workspaces run the verify-at-deletion gate
				// Admission refusal on active work, writer
				// quiesce, fleet-store verification, read-only flip, provider
				// deletion, THEN roster removal.
				const worktreeMatch = WORKTREE_DELETE_ROUTE.exec(path);
				if (worktreeMatch) return await this.#handleDeleteWorkspace(req, worktreeMatch[1]);
				return json({ error: "not found" }, 404);
			}
			return json({ error: "method not allowed" }, 405);
		} catch (err) {
			if (err instanceof HttpError) return json({ error: err.message }, err.status);
			const message = err instanceof Error ? err.message : String(err);
			console.error("fleet: control request failed", err);
			this.eventLog.add(
				"error",
				"server",
				`request ${req.method} ${new URL(req.url).pathname} failed: ${message}`,
			);
			return json({ error: message }, 500);
		}
	};

	async #handleAuth(req: Request, remoteAddress: string | null | undefined): Promise<Response> {
		// /auth/* is PUBLIC by design (it IS the login surface); mounted
		// before the browser-session gate. With auth disabled the session
		// probe answers { enabled: false } (a 200, so the page's boot probe
		// logs no failed request) and every other /auth/* route answers 404.
		if (this.authGate === null) {
			if (req.method === "GET" && new URL(req.url).pathname === "/auth/session") {
				return json({ enabled: false });
			}
			return json({ error: "not found" }, 404);
		}
		const url = new URL(req.url);
		const path = url.pathname;
		const gate = this.authGate;
		switch (`${req.method} ${path}`) {
			case "POST /auth/login": {
				let body: Record<string, unknown>;
				try {
					body = await readJson(req, PRE_AUTH_BODY_MAX_BYTES);
				} catch (err) {
					if (err instanceof HttpError) return json({ error: err.message }, err.status);
					throw err;
				}
				const accessToken = typeof body.accessToken === "string" ? body.accessToken : "";
				if (accessToken === "") {
					return json({ error: "missing or invalid field: accessToken" }, 400);
				}
				try {
					const client = gate.clientAddress(req, remoteAddress);
					const login = gate.login(accessToken, this.#expectedTokenHash, client);
					return new Response(
						JSON.stringify(gate.sessionBody(login.sessionId, login.csrfToken, login.expiresAt)),
						{
							status: 200,
							headers: {
								"content-type": "application/json",
								"set-cookie": login.setCookie,
							},
						},
					);
				} catch (err) {
					if (err instanceof BrowserAuthError) {
						const status =
							err.code === "unauthorized" ? 401 : err.code === "rate_limited" ? 429 : 400;
						return json({ error: { code: err.code, message: err.message } }, status);
					}
					throw err;
				}
			}
			case "POST /auth/logout": {
				const sessionId = gate.sessionCookie(req);
				if (sessionId !== null) {
					gate.logout(sessionId);
					// The revoked session's browser sockets close 4401 now, not at their next reconnect.
					this.edge.closeAuthSession(gate.sessionIdHash(sessionId));
				}
				return new Response(JSON.stringify({ ok: true }), {
					headers: {
						"content-type": "application/json",
						"set-cookie": clearSessionCookie(isLoopbackBind(this.config.bind)),
					},
				});
			}
			case "GET /auth/session": {
				const resolved = gate.resolveSession(req);
				if (resolved === null) {
					return json({ error: { code: "unauthorized", message: "no session" } }, 401);
				}
				const { session, csrfToken } = resolved;
				return json(gate.sessionBody(session.sessionIdHash, csrfToken, session.expiresAt));
			}
			default:
				return json({ error: "not found" }, 404);
		}
	}
	/** Presence-check the create_clone payload, then the shared create (the SAME create the edge uses). */
	async #handleCreateClone(req: Request): Promise<Response> {
		const body = await readJson(req);
		const raw = body["source"];
		const entry = await this.#operate(() =>
			this.#ops.createClone({
				projectId: typeof body["projectId"] === "string" ? body["projectId"] : "",
				name: typeof body["name"] === "string" ? body["name"] : "",
				profileId: typeof body["profileId"] === "string" ? body["profileId"] : "",
				source: raw === undefined || raw === null ? undefined : parseCloneSource(raw),
				revision: typeof body["revision"] === "string" ? body["revision"] : undefined,
				branch: typeof body["branch"] === "string" ? body["branch"] : undefined,
				start: typeof body["start"] === "boolean" ? body["start"] : undefined,
			}),
		);
		return json({ entry: toRosterEntry(entry) }, 201);
	}

	/**
	 * Run one shared operation (operations.ts) and map its refusals to HTTP:
	 * an OperationError keeps its status, a lifecycle refusal maps through
	 * lifecycleStatus. Anything else is unexpected and propagates.
	 */
	async #operate<T>(run: () => Promise<T>): Promise<T> {
		try {
			return await run();
		} catch (err) {
			if (err instanceof OperationError) throw new HttpError(err.status, err.message);
			if (err instanceof CloneLifecycleError) {
				throw new HttpError(lifecycleStatus(err.code), err.message);
			}
			throw err;
		}
	}

	async #handleSpawn(req: Request): Promise<Response> {
		const body = await readJson(req);
		const cwd = requireString(body, "cwd");
		const entry = await this.#operate(() =>
			this.#ops.spawn({
				cwd,
				template: optionalString(body, "template"),
				name: optionalString(body, "name"),
				sessionFile: optionalString(body, "sessionFile"),
			}),
		);
		return json(toRosterEntry(entry));
	}

	/**
	 * POST /ctl/projects { path, start?, template? }: register the project
	 * behind `path`. resolveProjectRoot accepts a main checkout, a linked
	 * worktree or a subdirectory of a git repo (all resolve to the main
	 * checkout), or a plain directory with no git repo above it (registered
	 * as a non-git project); a missing directory or a bare repo answers 400
	 * with the reason. A project that is already registered answers
	 * 200 { project, existing: true } and changes nothing. A new project
	 * answers 201 { project, entry? }: its default roster entry comes
	 * from registerProjectMainEntry, spawned only when start is true
	 * (template passthrough, returned as `entry`) and asleep otherwise.
	 * Staged: registration happens first, so a failed spawn reports 500
	 * (stage named in the message) but the project stays registered.
	 */
	async #handleAddProject(req: Request): Promise<Response> {
		const body = await readJson(req);
		const path = requireString(body, "path");
		const start = optionalBoolean(body, "start") ?? false;
		const template = optionalString(body, "template");
		const result = await this.#operate(() => this.#ops.addProject({ path, start, template }));
		if (result.existing) return json({ project: result.project, existing: true });
		return json(
			{
				project: result.project,
				...(start && result.entry ? { entry: toRosterEntry(result.entry) } : {}),
			},
			201,
		);
	}

	/**
	 * DELETE /ctl/projects/:projectId: deregister a project (never touches
	 * disk). A project with clone workspaces is refused with 409 naming them,
	 * before anything is stopped. Otherwise each running row is stopped (its
	 * pair closed, host runtime state deleted) and every row of the project is
	 * dropped; transcripts stay on disk. Unknown ids → 404.
	 */
	async #handleRemoveProject(projectId: string): Promise<Response> {
		await this.#operate(() => this.#ops.removeProject(projectId));
		return json({ removed: projectId });
	}

	async #handleStop(req: Request): Promise<Response> {
		const body = await readJson(req);
		const selector = requireString(body, "selector");
		const matches = matchSelector(this.registry.list(), selector);
		if (matches.length === 0) throw new HttpError(404, `no session matches selector: ${selector}`);
		const stopped: string[] = [];
		for (const entry of matches) {
			await this.#operate(() => this.#ops.stop(entry.workspaceId));
			stopped.push(entry.workspaceId);
		}
		return json({ stopped });
	}

	/**
	 * A sync-detected worktree removal: the session's cwd vanished between
	 * git-state poll ticks (git worktree remove run outside the fleet), or its
	 * project lost `.git`, leaving the asleep linked worktree row stale. Mirror
	 * #handleRemove's eviction: prune/drop + registry.remove (the roster
	 * broadcast rides registry.onChange automatically), then announce ONE
	 * worktree_removed toast when a row had a session and its folder is
	 * gone (a `.git`-loss eviction leaves the folder, so it stays silent). Never fired for
	 * UI-initiated delete_worktree/remove paths, which evict directly and must
	 * not toast.
	 *
	 * A vanished folder takes every row of that cwd with it (several sessions
	 * may share one workspace; none can keep running in a deleted directory),
	 * under one toast. A `.git`-loss eviction stays per row: the sync reports
	 * each row once it is asleep.
	 */
	async #onWorktreeVanished(entry: RegistryEntry): Promise<void> {
		// A clone workspace's compute is provider-owned and its
		// volume never vanishes under it (unlike a git worktree); the
		// lifecycle + boot reconcile own clone eviction. Never route a clone
		// through this legacy worktree-eviction path.
		if (entry.workspace?.kind === "clone") return;
		// Dedup: consecutive poll ticks can report the same vanished worktree
		// before the eviction settles, and a concurrent UI delete_worktree/
		// remove may have already evicted the entry (presence check below).
		if (this.#evictingWorktrees.has(entry.workspaceId)) return;
		if (!this.registry.get(entry.workspaceId)) return;
		// The folder is still there when the row was evicted because its
		// project lost `.git`; "removed on disk" would be false then.
		const vanished = !existsSync(entry.cwd);
		const rows = vanished
			? rowsOfCwd(this.registry.list(), entry.cwd).filter(
					(row) => !this.#evictingWorktrees.has(row.workspaceId),
				)
			: [entry];
		// Claimed synchronously, so a sibling reported in the same pass is skipped.
		for (const row of rows) this.#evictingWorktrees.add(row.workspaceId);
		try {
			for (const row of rows) {
				if (!this.registry.get(row.workspaceId)) continue;
				await this.#evictRow(row.workspaceId, async () => {});
				this.eventLog.add(
					"info",
					"server",
					vanished
						? `worktree vanished on disk: ${row.cwd}`
						: `worktree of a project without .git removed: ${row.cwd}`,
					row.workspaceId,
				);
			}
			// `this.edge` is assigned AFTER the sync in the constructor,
			// but this hook can only fire during git-state polling, which
			// starts after the edge assignment, so optional chaining guards any
			// earlier synchronous trigger regardless.
			// A row that never ran has no transcript to lose, so its eviction
			// stays silent; only a vanished workspace with a session gets the toast.
			const announced = rows.find((row) => row.lastSessionFile !== undefined);
			if (vanished && announced !== undefined) {
				this.edge?.announceWorktreeRemoved({
					workspaceId: announced.workspaceId,
					name: announced.name,
					cwd: announced.cwd,
				});
			}
		} finally {
			for (const row of rows) this.#evictingWorktrees.delete(row.workspaceId);
		}
	}

	/**
	 * Orphan provenance: when a roster identity is removed WITHOUT a
	 * passed verification gate but its fleet log-store subtree survives,
	 * persist a storeOrphan marker so Retention can distinguish
	 * deleted-without-verification logs (manual purge only) from verified
	 * read-only history. Never fired for the verified clone-delete path (the
	 * store flips read-only instead); the log store itself is never touched.
	 */
	#markStoreOrphanIfStored(entry: RegistryEntry): void {
		const store = this.logStore;
		if (store === null) return;
		const workspaceId = entry.workspaceId;
		if (store.isReadOnly(workspaceId)) return; // Verified; not an orphan.
		// Only mark when a subtree actually exists (a store with no data has
		// nothing to retain).
		if (!existsSync(join(store.rootDir, workspaceId))) return;
		if (this.registry.storeOrphans()[workspaceId] !== undefined) return;
		const gate = entry.workspace?.deletion;
		this.registry.markStoreOrphan(
			workspaceId,
			gate?.state === "delete-pending-retry"
				? `removed while deletion was pending retry (${gate.error?.code ?? "retryable"}); logs kept as orphaned`
				: "removed without deletion verification; logs kept as orphaned",
		);
	}

	/**
	 * The single eviction of a non-clone roster row (FLC-21/FLC-22). Stops the
	 * session and drops its runtime state (`lifecycle.delete`), then runs `removal`. Only once it resolves are
	 * the pair watch and log tap forgotten, the store-orphan marker persisted,
	 * and the row dropped. A rejecting `removal` leaves the row registered
	 * (asleep) with its resume state, and rejects with its error.
	 */
	async #evictRow<T>(workspaceId: string, removal: () => Promise<T>): Promise<T> {
		const entry = this.registry.get(workspaceId);
		if (entry === undefined) throw new Error(`unknown session: ${workspaceId}`);
		await this.lifecycle.delete(workspaceId);
		const result = await removal();
		this.#forgetPair(workspaceId);
		this.#markStoreOrphanIfStored(entry);
		this.registry.remove(workspaceId);
		return result;
	}

	/** Stops each running row of a project, drops its pair state and orphan marker, then deregisters the project. Clone rows are refused by the caller. */
	async #evictProject(projectId: string): Promise<void> {
		for (const entry of this.registry.list()) {
			if (entry.projectId !== projectId) continue;
			if (entry.status !== "asleep") await this.lifecycle.delete(entry.workspaceId);
			this.#forgetPair(entry.workspaceId);
			this.#markStoreOrphanIfStored(entry);
		}
		this.registry.removeProject(projectId);
	}

	async #handleRemove(req: Request): Promise<Response> {
		const body = await readJson(req);
		const selector = requireString(body, "selector");
		const matches = matchSelector(this.registry.list(), selector);
		if (matches.length === 0) throw new HttpError(404, `no session matches selector: ${selector}`);
		const removed: string[] = [];
		const verified: string[] = [];
		for (const entry of matches) {
			// A clone takes the verified delete gate; anything else is evicted
			// through the single path (#evictRow). Both run in the shared operation.
			const result = await this.#operate(() => this.#ops.remove(entry.workspaceId));
			verified.push(...result.verified);
			removed.push(entry.workspaceId);
		}
		return json({ removed, ...(verified.length > 0 ? { verified } : {}) });
	}

	async #handlePrompt(req: Request): Promise<Response> {
		const body = await readJson(req);
		const selector = requireString(body, "selector");
		const text = requireString(body, "text");
		const waitMs = optionalWaitMs(body);
		const matches = matchSelector(this.registry.list(), selector);
		if (matches.length === 0) throw new HttpError(404, `no session matches selector: ${selector}`);
		if (waitMs === undefined) {
			// Fire-and-forget: dispatch to each match without awaiting turn
			// completion; the caller gets the target list back immediately.
			void fanOut(this.#fanoutDeps(), matches, text, undefined).catch((err: unknown) =>
				console.error("fleet: background prompt failed", err),
			);
			return json({ submitted: matches.map((entry) => entry.workspaceId) });
		}
		const results = await fanOut(this.#fanoutDeps(), matches, text, waitMs);
		return json(results);
	}

	/**
	 * POST /ctl/settings/set {path, value, expectedRevision?, layer?} and
	 * POST /ctl/settings/unset {path, expectedRevision?, layer?}: coerce +
	 * persist (or remove) one schema setting through the unattached fleet
	 * settings service and return a fresh model. Unknown paths, uncoercible
	 * values and project-layer writes are client errors (400, safe messages);
	 * a stale expectedRevision is 409; anything else falls through to the
	 * request-level 500 catch.
	 */
	async #handleSettingsWrite(req: Request, unset: boolean): Promise<Response> {
		const body = await readJson(req);
		const path = requireString(body, "path");
		const { expectedRevision, layer } = settingsWriteGuards(body);
		try {
			if (unset) return json(await this.fleetSettings.unset(path, expectedRevision, layer));
			// value is arbitrary JSON (boolean/number/string/array/object);
			// coercion happens schema-side, so never requireString it.
			return json(await this.fleetSettings.set(path, body["value"], expectedRevision, layer));
		} catch (err) {
			if (err instanceof HttpError) throw err;
			if (err instanceof FleetSettingsError) throw new HttpError(err.status, err.message);
			throw new HttpError(400, err instanceof Error ? err.message : String(err));
		}
	}

	/**
	 * Installed-plugin writes for the unattached fleet (lock-file backed, see
	 * apps/fleet/plugins.ts). Client errors are 400/404 with safe messages and
	 * setting values are never echoed. Secret settings carry only `set`, so no
	 * response can leak a token.
	 */
	async #handlePluginWrite(req: Request, rawName: string, action: string): Promise<Response> {
		const body = await readJson(req);
		return await this.#pluginRoute(() => {
			const name = decodeURIComponent(rawName);
			if (action === "enabled") {
				const enabled = body["enabled"];
				if (typeof enabled !== "boolean") throw new HttpError(400, "enabled must be a boolean");
				return this.fleetPlugins.setEnabled(name, enabled);
			}
			if (action === "features") {
				return this.fleetPlugins.setFeatures(name, parseFeatureSelection(body["features"]));
			}
			const key = requireString(body, "key");
			if (!("value" in body)) throw new HttpError(400, "setting value required (null clears it)");
			return this.fleetPlugins.setSetting(name, key, body["value"]);
		});
	}

	/** Maps plugin-service failures to HTTP: client errors keep their status and message. */
	async #pluginRoute(run: () => Promise<unknown>): Promise<Response> {
		try {
			return json(await run());
		} catch (err) {
			if (err instanceof HttpError) throw err;
			if (err instanceof PluginConfigError) throw new HttpError(err.status, err.message);
			throw new HttpError(400, err instanceof Error ? err.message : String(err));
		}
	}

	/**
	 * POST /ctl/projects/:projectId/worktrees { name, baseRef?, existingBranch?, start? }:
	 * git worktree add under workspaceDir (lazily creating the workspace root),
	 * then the roster row (projectId + worktreeOf tagged), spawned only when
	 * start is true. Returns 201 { entry }. Staged: a failure names its stage;
	 * a created worktree that never gets a row still surfaces via the git-state sync.
	 */
	async #handleCreateWorktree(req: Request, projectId: string): Promise<Response> {
		const body = await readJson(req);
		const name = requireString(body, "name");
		const entry = await this.#operate(() =>
			this.#ops.createWorktree(projectId, {
				name,
				baseRef: optionalString(body, "baseRef"),
				existingBranch: optionalString(body, "existingBranch"),
				start: optionalBoolean(body, "start"),
			}),
		);
		return json({ entry: toRosterEntry(entry) }, 201);
	}

	/**
	 * GET /ctl/worktrees/:workspaceId/delete-info: guard evidence for the
	 * delete confirmation (worktree_delete_info payload). Never deletes.
	 */
	async #handleWorktreeDeleteInfo(workspaceId: string): Promise<Response> {
		const info = await this.#operate(() => this.#ops.worktreeDeleteInfo(workspaceId));
		return json({ workspaceId, ...info });
	}

	/**
	 * DELETE /ctl/worktrees/:workspaceId {deleteBranch?}. A clone runs the shared
	 * verify-at-deletion gate; any other workspace is a worktree removal whose
	 * guards (403 not linked / 409 dirty, never --force) run before any
	 * mutation. The body is optional and applies to worktrees only.
	 */
	async #handleDeleteWorkspace(req: Request, workspaceId: string): Promise<Response> {
		const raw = await req.text();
		if (this.registry.get(workspaceId)?.workspace?.kind === "clone") {
			return json(await this.#operate(() => this.#ops.deleteWorkspace(workspaceId)));
		}
		const deleteBranch = this.#parseDeleteBody(raw);
		return json(
			await this.#operate(() => this.#ops.deleteWorkspace(workspaceId, { deleteBranch })),
		);
	}

	/**
	 * Log-store subtrees with no live roster identity (and no
	 *  delete-pending-retry workspace). Retention-governed: never auto-GC'd. */
	async #handleLogOrphans(): Promise<unknown> {
		const store = this.logStore;
		if (store === null) return { orphans: [] };
		const live = new Set(this.registry.list().map((entry) => entry.workspaceId));
		const orphans = store.listOrphans([...live]);
		// Orphaned workspaces carry a registry-level storeOrphan marker
		// (deleted without verification); surface it with the listing.
		const marked = this.registry.storeOrphans();
		return {
			orphans: orphans.map((orphan) => ({
				...orphan,
				storeOrphan: orphan.workspaceId in marked,
			})),
		};
	}

	/** Explicit manual purge (never automatic). Removes one workspace's
	 *  stored logs (orphaned or verified read-only) and its storeOrphan
	 *  marker. A live, non-read-only workspace is refused; its store is
	 *  still being written. */
	async #handleLogPurge(req: Request): Promise<Response> {
		const store = this.logStore;
		if (store === null) throw new HttpError(503, "fleet log store unavailable");
		const body = await readJson(req);
		const workspaceId = requireString(body, "workspaceId");
		const liveEntry = this.registry.get(workspaceId);
		if (liveEntry && !store.isReadOnly(workspaceId)) {
			throw new HttpError(
				409,
				`workspace ${workspaceId} is live and its store is still writable; purge only applies to orphaned or verified read-only logs`,
			);
		}
		const result = store.purgeWorkspace(workspaceId);
		if (this.registry.storeOrphans()[workspaceId] !== undefined) {
			this.registry.clearStoreOrphan(workspaceId);
		}
		return json({ purged: workspaceId, sessions: result.sessions });
	}

	/** The optional DELETE body (`{ deleteBranch?: string }`): empty means none; anything else must be a JSON object. */
	#parseDeleteBody(raw: string): string | undefined {
		if (raw.trim() === "") return undefined;
		let body: unknown;
		try {
			body = JSON.parse(raw);
		} catch {
			throw new HttpError(400, "invalid JSON body");
		}
		if (typeof body !== "object" || body === null || Array.isArray(body)) {
			throw new HttpError(400, "request body must be a JSON object");
		}
		return optionalString(body as Record<string, unknown>, "deleteBranch");
	}
}

export async function startFleet(
	opts: {
		port?: number;
		statePath?: string;
		configPath?: string;
		workspaceDir?: string;
		bind?: string;
		browserAccessToken?: string;
		browserOrigin?: string;
		/** CLI `--trusted-proxy` literals (repeatable/csv); forwarded headers
		 *  honored only from these proxies. */
		trustedProxy?: string[];
		settings?: FleetSettingsOptions;
		/** Test seam: hermetic stats.db/sessions locations. Production leaves
		 *  this unset so stats resolves the operator defaults ($PI_CONFIG_DIR). */
		statsConfig?: Pick<StatsConfig, "statsDbPath" | "sessionsDir">;
		/** Serve the static UI and its routes (default true). The control-only process passes false. */
		serveUi?: boolean;
		/** Test seam: redial grace before a session with no pair is marked asleep (default REDIAL_GRACE_MS). */
		redialGraceMs?: number;
		/** Test seam: plugin lock store (the real SDK-backed store otherwise). */
		pluginStore?: () => Promise<PluginStore>;
		/** Test seam: pair-loss grace before a ready session that lost its pair is shown reconnecting (default PAIR_LOSS_GRACE_MS). */
		pairLossGraceMs?: number;
		/** Test seam: usage source (the SDK auth storage otherwise). */
		usage?: FleetUsageOptions;
		/** Test seam: clone runtime supervision timings and restart budget (defaults: restart-policy.ts). */
		cloneRuntime?: Partial<CloneRuntimePolicy>;
	} = {},
): Promise<FleetServer> {
	const configPath = resolveConfigPath(opts.configPath);
	const config = await loadConfig(opts.configPath, {
		workspaceDir: opts.workspaceDir,
		bind: opts.bind,
		browserAccessToken: opts.browserAccessToken,
		browserOrigin: opts.browserOrigin,
		trustedProxy: opts.trustedProxy,
	});
	const statePath = resolveStatePath(opts.statePath, configPath);
	// One fleet per state file: the O_EXCL pidfile lock fails loudly when a
	// second fleet starts against the same state (no clobbering writes).
	// The lock is handed to the server and released in close(); any failure
	// below releases it before rethrowing.
	const lock = acquireFileLock(`${statePath}.lock`, "omp-fleet");
	try {
		const registry = new Registry(statePath);
		await registry.load();
		// Browser auth + non-loopback binds: opening the bind address must
		// never create an unauthenticated control plane. A
		// non-loopback bind without browser auth configured is a startup
		// error, mirroring the session's R14 rule.
		if (!isLoopbackHost(config.bind) && config.browserAccessTokenHash === undefined) {
			throw new Error(
				`refusing to bind non-loopback address "${config.bind}" without browser auth; ` +
					"set OMP_FLEET_BROWSER_TOKEN (or --browser-access-token / config browserAccessToken)",
			);
		}
		return new FleetServerImpl(
			registry,
			config,
			opts.port ?? DEFAULT_PORT,
			{
				statePath,
				// Null when no config file exists at the resolved location (defaults apply).
				configPath: existsSync(configPath) ? configPath : null,
				themesDir: themesDirFor(configPath),
			},
			lock,
			opts.settings,
			undefined,
			opts.statsConfig,
			opts.serveUi,
			opts.redialGraceMs,
			opts.pluginStore,
			opts.pairLossGraceMs,
			opts.usage,
			opts.cloneRuntime,
		);
	} catch (err) {
		lock.release();
		throw err;
	}
}
