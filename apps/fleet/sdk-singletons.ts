/**
 * Process-global SDK singletons shared by the unattached fleet services
 * (settings panel, usage). Both are lazy: static fleet loading stays SDK-free,
 * and the SDK is only imported on first use.
 */

import type { AuthStorage } from "@oh-my-pi/pi-ai";
import type { ModelRegistry, Settings } from "@oh-my-pi/pi-coding-agent";

export interface SdkModelRegistry {
	readonly authStorage: AuthStorage;
	readonly registry: ModelRegistry;
}

let settingsInit: Promise<Settings> | null = null;
let modelRegistryInit: Promise<SdkModelRegistry> | null = null;

/**
 * The process-global Settings singleton. Settings.init is process-global and
 * idempotent (whoever initializes first wins), so an in-memory test instance
 * is used when present and nothing touches disk. Concurrent callers share one
 * in-flight init; a failed init is not cached, so the next caller retries.
 */
export function ensureSettings(): Promise<Settings> {
	if (settingsInit === null) {
		const init = (async () => {
			const [{ Settings }, { getAgentDir }] = await Promise.all([
				import("@oh-my-pi/pi-coding-agent"),
				import("@oh-my-pi/pi-utils"),
			]);
			try {
				return Settings.instance;
			} catch {
				// Not yet initialized in this process (no session/session
				// has run): boot the singleton against the agent dir.
				const settings = await Settings.init({ agentDir: getAgentDir() });
				// Edits to config.yml made by sessions or by hand must reach this view; the SDK CLI starts the same watch.
				settings.startWatching();
				return settings;
			}
		})();
		settingsInit = init;
		init.catch(() => {
			if (settingsInit === init) settingsInit = null;
		});
	}
	return settingsInit;
}

/**
 * The process-global auth storage and ModelRegistry over discoverAuthStorage
 * (the agent dir's auth DB). Created once and shared by concurrent callers. A
 * failed creation is not cached, so the next caller retries. A browser request
 * waits on it, so an unreachable auth broker fails at once rather than hold the
 * request for the SDK's 30 s startup retry (its default for non-interactive hosts).
 * Like the SDK CLI, the storage then follows the global auth settings for the
 * life of the process: `usage.refreshInterval`, `auth.accountPolicies` and
 * `retry.usageReservePct`, `auth.unpausedProviders`, and `auth.broker.*` edits.
 */
export function ensureModelRegistry(): Promise<SdkModelRegistry> {
	if (modelRegistryInit === null) {
		const init = (async (): Promise<SdkModelRegistry> => {
			// Settings come first: the registry reads `disabledProviders` while it loads, when it registers LiteLLM usage providers (SDK 18.18.7).
			const [
				{ discoverAuthStorage, ModelRegistry },
				{ createAuthStorageSettingsSync },
				{ getAgentDir },
				settings,
			] = await Promise.all([
				import("@oh-my-pi/pi-coding-agent"),
				import("@oh-my-pi/pi-coding-agent/session/auth-broker-config"),
				import("@oh-my-pi/pi-utils"),
				ensureSettings(),
			]);
			const authStorage = await discoverAuthStorage(getAgentDir(), {
				retryUnreachableBroker: false,
			});
			const registry = new ModelRegistry(authStorage, undefined, { settings });
			// The same live link the SDK CLI starts (main.ts); without it the storage keeps the
			// defaults it opened with, e.g. the 5-minute usage refresh whatever `usage.refreshInterval` says.
			createAuthStorageSettingsSync(settings, authStorage, registry);
			return { authStorage, registry };
		})();
		modelRegistryInit = init;
		init.catch(() => {
			if (modelRegistryInit === init) modelRegistryInit = null;
		});
	}
	return modelRegistryInit;
}
