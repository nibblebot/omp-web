/**
 * The HTTP side of the fleet clients in this directory (`omp-web worktree`,
 * `omp-web prompt`): flag parsing, the control-plane address (the resolution
 * `omp-web ui` and the control verbs share, lib/runtime/fleet-endpoint.ts),
 * sign-in off loopback, and JSON requests against `/ctl/*`. SDK-free: nothing
 * here imports the fleet graph.
 */

import { resolveFleetEndpoint, type FleetEndpoint } from "#lib/runtime/fleet-endpoint";

/** A user-facing CLI failure: one line on stderr, exit 1. */
export class CliError extends Error {}

/** The fleet answered a request with a non-2xx status. */
export class FleetHttpError extends CliError {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

export type FlagValue = string | boolean;

export interface ParsedArgs {
	positionals: string[];
	flags: Map<string, FlagValue>;
}

/** Which `--flags` a verb accepts: `values` take an argument, `booleans` are bare. */
export interface FlagSpec {
	values: readonly string[];
	booleans: readonly string[];
}

/** Flags every fleet client verb takes. */
export const FLEET_FLAGS = {
	values: ["fleet", "port", "token", "timeout"],
	booleans: ["json", "help"],
} as const satisfies FlagSpec;

/**
 * Split argv into positionals and `--flag [value]` / `--flag=value` options.
 * A lone `-` is a positional (stdin), as is any single-dash word; `--` ends
 * option parsing. An unknown option, a missing value, or a value that looks
 * like an option is an error, never a silently dropped flag.
 */
export function parseArgs(argv: string[], spec: FlagSpec): ParsedArgs {
	const positionals: string[] = [];
	const flags = new Map<string, FlagValue>();
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!;
		if (arg === "--") {
			positionals.push(...argv.slice(i + 1));
			break;
		}
		if (!arg.startsWith("--")) {
			positionals.push(arg);
			continue;
		}
		const eq = arg.indexOf("=");
		const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
		if (spec.booleans.includes(name)) {
			if (eq < 0) {
				flags.set(name, true);
				continue;
			}
			const value = arg.slice(eq + 1);
			if (value !== "true" && value !== "false") {
				throw new CliError(`invalid value for --${name}: ${value}`);
			}
			flags.set(name, value === "true");
			continue;
		}
		if (!spec.values.includes(name)) throw new CliError(`unknown option: --${name}`);
		if (eq >= 0) {
			flags.set(name, arg.slice(eq + 1));
			continue;
		}
		const next = argv[i + 1];
		if (next === undefined) throw new CliError(`missing value for --${name}`);
		if (next.startsWith("--")) throw new CliError(`invalid value for --${name}: ${next}`);
		flags.set(name, next);
		i++;
	}
	return { positionals, flags };
}

export function flagString(flags: Map<string, FlagValue>, name: string): string | undefined {
	const value = flags.get(name);
	return typeof value === "string" ? value : undefined;
}

/** `--<name> <seconds>` as milliseconds; `fallbackSeconds` when absent. */
export function timeoutMs(flags: Map<string, FlagValue>, fallbackSeconds: number): number {
	const raw = flagString(flags, "timeout");
	if (raw === undefined) return fallbackSeconds * 1000;
	const seconds = Number(raw);
	if (!Number.isFinite(seconds) || seconds <= 0) throw new CliError(`invalid --timeout: ${raw}`);
	return Math.round(seconds * 1000);
}

/** `--port` as a port number (0-65535); undefined when absent. */
function portFlag(flags: Map<string, FlagValue>): number | undefined {
	const raw = flagString(flags, "port");
	if (raw === undefined) return undefined;
	const n = Number(raw);
	if (Number.isInteger(n) && n >= 0 && n <= 65535) return n;
	throw new CliError(`invalid --port: ${raw}`);
}

/** A client for the control plane the flags (and env) point at. */
export function fleetClientFromFlags(
	flags: Map<string, FlagValue>,
	deadlineMs: number,
): FleetClient {
	try {
		return new FleetClient(
			resolveFleetEndpoint({
				fleet: flagString(flags, "fleet"),
				port: portFlag(flags),
				token: flagString(flags, "token"),
			}),
			deadlineMs,
		);
	} catch (err) {
		if (err instanceof CliError) throw err;
		throw new CliError(err instanceof Error ? err.message : String(err));
	}
}

/** The `error` of a fleet error body: a string, or `{ message }` (the auth routes). */
function errorText(body: unknown): string | undefined {
	const error = recordOf(body)?.error;
	if (typeof error === "string") return error;
	const message = recordOf(error)?.message;
	return typeof message === "string" ? message : undefined;
}

export const SIGN_IN_HINT = "set OMP_FLEET_BROWSER_TOKEN or pass --token";

/** `value` as a string-keyed record for reads that are checked afterwards; undefined for a non-object. */
export function recordOf(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)
		: undefined;
}

function isConnRefused(err: unknown): boolean {
	// Bun reports "ConnectionRefused" (fetch) while node-style sockets use "ECONNREFUSED".
	const code = recordOf(err)?.code ?? recordOf(recordOf(err)?.cause)?.code;
	return code === "ECONNREFUSED" || code === "ConnectionRefused";
}

/** What a failed connection to the fleet reads as, for HTTP and the socket alike. */
export function unreachableMessage(endpoint: FleetEndpoint, cause?: unknown): string {
	if (endpoint.loopback && (cause === undefined || isConnRefused(cause))) {
		return `omp-web not running on ${endpoint.baseUrl}. Start it: omp-web`;
	}
	const reason =
		cause === undefined ? "" : `: ${cause instanceof Error ? cause.message : String(cause)}`;
	return `cannot reach the fleet at ${endpoint.baseUrl}${reason}`;
}

/**
 * JSON client for one fleet. Loopback requests carry no credential; off
 * loopback with a token the client signs in once (`POST /auth/login`) and
 * sends the session cookie, CSRF header and Origin on every request and on the
 * browser socket's upgrade, as the web page does.
 */
export class FleetClient {
	readonly endpoint: FleetEndpoint;
	/** The whole command's budget, as given. */
	readonly timeoutMs: number;
	readonly #deadlineAt: number;
	#session: { cookie: string; csrf: string } | null = null;

	/** `timeoutMs` is one budget for everything this client does: the deadline starts now. */
	constructor(endpoint: FleetEndpoint, timeoutMs: number) {
		this.endpoint = endpoint;
		this.timeoutMs = timeoutMs;
		this.#deadlineAt = Date.now() + timeoutMs;
	}

	/** Milliseconds left of the budget (never negative). */
	remainingMs(): number {
		return Math.max(0, this.#deadlineAt - Date.now());
	}

	/** The timeout message for `what`, naming the whole budget. */
	timedOut(what: string): CliError {
		return new CliError(`timed out after ${Number((this.timeoutMs / 1000).toFixed(1))}s ${what}`);
	}

	/** One JSON request against `path`; throws {@link CliError} on refusal or a non-2xx answer. */
	async request(path: string, init: { method?: string; body?: unknown } = {}): Promise<unknown> {
		const headers = await this.#authHeaders(init.method ?? "GET");
		if (init.body !== undefined) headers["content-type"] = "application/json";
		const res = await this.#fetch(path, {
			method: init.method ?? "GET",
			headers,
			body: init.body === undefined ? undefined : JSON.stringify(init.body),
		});
		return await this.#answer(res, path);
	}

	/** Upgrade headers for the browser socket: the session cookie and Origin once signed in, none on loopback. */
	async socketHeaders(): Promise<Record<string, string>> {
		return await this.#authHeaders("GET");
	}

	async #fetch(path: string, init: RequestInit): Promise<Response> {
		try {
			return await fetch(`${this.endpoint.baseUrl}${path}`, {
				...init,
				signal: AbortSignal.timeout(Math.max(1, this.remainingMs())),
			});
		} catch (err) {
			if (recordOf(err)?.name === "TimeoutError") {
				throw this.timedOut(`on ${path}`);
			}
			throw new CliError(unreachableMessage(this.endpoint, err));
		}
	}

	async #answer(res: Response, path: string): Promise<unknown> {
		let body: unknown = null;
		try {
			body = await res.json();
		} catch {
			// Non-JSON body; fall through with null.
		}
		if (res.ok) return body;
		if (res.status === 401) {
			throw new FleetHttpError(401, `fleet requires sign-in (401): ${SIGN_IN_HINT}`);
		}
		throw new FleetHttpError(
			res.status,
			`fleet error (${res.status}): ${errorText(body) ?? `HTTP ${res.status} on ${path}`}`,
		);
	}

	/** Headers a request of `method` needs; signs in first when the fleet is off loopback and a token is set. */
	async #authHeaders(method: string): Promise<Record<string, string>> {
		const { endpoint } = this;
		if (endpoint.loopback || endpoint.token === undefined) return {};
		this.#session ??= await this.#signIn(endpoint.token);
		const headers: Record<string, string> = {
			cookie: this.#session.cookie,
			origin: endpoint.origin,
		};
		if (method !== "GET" && method !== "HEAD") headers["x-omp-csrf"] = this.#session.csrf;
		return headers;
	}

	async #signIn(token: string): Promise<{ cookie: string; csrf: string }> {
		const res = await this.#fetch("/auth/login", {
			method: "POST",
			headers: { "content-type": "application/json", origin: this.endpoint.origin },
			body: JSON.stringify({ accessToken: token }),
		});
		if (res.status === 401 || res.status === 429) {
			const detail = errorText(await res.json().catch(() => null)) ?? "refused";
			throw new CliError(`sign-in to the fleet failed (${res.status}): ${detail}`);
		}
		const csrf = recordOf(await this.#answer(res, "/auth/login"))?.csrfToken;
		const cookie = res.headers.getSetCookie()[0]?.split(";")[0];
		if (cookie === undefined || typeof csrf !== "string") {
			throw new CliError("fleet sign-in answered without a session");
		}
		return { cookie, csrf };
	}
}
