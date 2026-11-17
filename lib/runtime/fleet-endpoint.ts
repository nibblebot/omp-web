/**
 * Where a CLI client finds the fleet control plane. One resolution shared by
 * every verb that talks to it (`omp-web ui` proxies to the same address, the
 * control verbs and `omp-web worktree` / `omp-web prompt` call it): the
 * port flag, else OMP_FLEET_PORT, else {@link DEFAULT_FLEET_PORT}, on
 * loopback. `--fleet <url>` (or OMP_FLEET_URL) names a fleet elsewhere
 * instead. SDK-free: the CLI client path loads this without the fleet graph.
 *
 * Auth follows the fleet's browser auth: loopback needs no credential; off
 * loopback the operator access token (plaintext, from `--token` or
 * OMP_FLEET_BROWSER_TOKEN, never the config file's stored digest) signs the
 * client in.
 */

import { isLoopbackHost } from "#lib/platform/hosts";

/** Control plane port when neither the flag nor OMP_FLEET_PORT names one. */
export const DEFAULT_FLEET_PORT = 4722;

/** Env var naming a fleet by URL (the `--fleet` override). */
export const FLEET_URL_ENV = "OMP_FLEET_URL";
/** Env var carrying the operator access token (the fleet reads the same one). */
export const FLEET_TOKEN_ENV = "OMP_FLEET_BROWSER_TOKEN";

/** OMP_FLEET_PORT as a port (0-65535); undefined when unset or empty. Throws on a bad value. */
export function fleetPortFromEnv(
	env: Readonly<Record<string, string | undefined>> = process.env,
): number | undefined {
	const value = env.OMP_FLEET_PORT;
	if (value === undefined || value === "") return undefined;
	const n = Number(value);
	if (Number.isInteger(n) && n >= 0 && n <= 65535) return n;
	throw new Error(`invalid OMP_FLEET_PORT: ${value}`);
}

/** A resolved control plane address. */
export interface FleetEndpoint {
	/** `http(s)://host[:port]`, no path, no trailing slash. */
	baseUrl: string;
	/** Same as the URL's origin: sent as `Origin` once signed in off loopback. */
	origin: string;
	/** True when the host is loopback (no credential is sent). */
	loopback: boolean;
	/** Plaintext operator access token, used only off loopback. */
	token?: string;
}

export interface FleetEndpointInput {
	/** `--fleet <url>`. */
	fleet?: string;
	/** The resolved port flag (`--port`), used for the loopback default. */
	port?: number;
	/** `--token`. */
	token?: string;
	env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Resolve the fleet address: `--fleet`, else an explicit port flag (loopback),
 * else OMP_FLEET_URL, else loopback on OMP_FLEET_PORT / the default. Throws a one-line Error for a
 * URL that is not plain `http(s)://host[:port]`.
 */
export function resolveFleetEndpoint(input: FleetEndpointInput = {}): FleetEndpoint {
	const env = input.env ?? process.env;
	const raw =
		input.fleet ?? (input.port === undefined ? env[FLEET_URL_ENV] || undefined : undefined);
	let url: URL;
	if (raw === undefined) {
		const port = input.port ?? fleetPortFromEnv(env) ?? DEFAULT_FLEET_PORT;
		url = new URL(`http://127.0.0.1:${port}`);
	} else {
		try {
			url = new URL(raw);
		} catch {
			throw new Error(`invalid fleet URL: ${raw}`);
		}
		if (url.protocol !== "http:" && url.protocol !== "https:") {
			throw new Error(`invalid fleet URL: ${raw} (expected http:// or https://)`);
		}
		if ((url.pathname !== "/" && url.pathname !== "") || url.search !== "" || url.hash !== "") {
			throw new Error(`invalid fleet URL: ${raw} (expected a bare origin, no path)`);
		}
	}
	const loopback = isLoopbackHost(url.hostname.replace(/^\[|\]$/g, ""));
	const token = input.token ?? (env[FLEET_TOKEN_ENV] || undefined);
	return {
		baseUrl: url.origin,
		origin: url.origin,
		loopback,
		...(!loopback && token !== undefined ? { token } : {}),
	};
}
