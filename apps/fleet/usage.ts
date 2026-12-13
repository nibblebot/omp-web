/**
 * Unattached-fleet usage service (the fleet control plane's /ctl/usage).
 *
 * Provider usage reports are provider-account data read from the auth storage
 * in the agent dir, not session state. The session RPC fetchUsageReports needs
 * an attached AgentSession, so it fails before the browser socket connects and before any
 * session is attached. This service reads the same SDK source without a
 * session: the base URL resolution and the `background` flag match
 * AgentSession.fetchUsageReports, and no usage support (authStorage.usage.reports
 * absent) yields []. The SDK caches provider usage upstream (`usage.refreshInterval`,
 * 5 minutes by default), so each GET may call it.
 */

import type { UsageReport } from "@oh-my-pi/pi-ai";
import { ensureModelRegistry } from "./sdk-singletons";

export interface FleetUsageRequest {
	/**
	 * A periodic status refresh, not one a user asked for: providers that only
	 * report on demand (Google AI Ultra) answer from the usage cache instead of
	 * being probed, as for the TUI status line.
	 */
	background: boolean;
}

export interface FleetUsage {
	getReports(request: FleetUsageRequest): Promise<UsageReport[]>;
}

export interface FleetUsageOptions {
	/**
	 * Provider usage source, injectable for tests (tests must not open the real
	 * auth DB or reach the network). Defaults to the SDK auth storage. Resolving
	 * null means no usage support; a rejection is reported as a failure.
	 */
	source?: (request: FleetUsageRequest) => Promise<UsageReport[] | null>;
}

export function createFleetUsage(options: FleetUsageOptions = {}): FleetUsage {
	const source = options.source ?? fetchAccountUsage;
	return {
		getReports: async (request) => (await source(request)) ?? [],
	};
}

async function fetchAccountUsage(request: FleetUsageRequest): Promise<UsageReport[] | null> {
	const { authStorage, registry } = await ensureModelRegistry();
	if (!authStorage.usage.reports) return null;
	return authStorage.usage.reports({
		// Same resolution as AgentSession.fetchUsageReports: the registry's configured base URL.
		baseUrlResolver: (provider) => registry.getProviderBaseUrl?.(provider),
		background: request.background,
	});
}
