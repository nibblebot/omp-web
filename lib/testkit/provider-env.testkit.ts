/**
 * Names of shell env vars that can credential an SDK provider, for suites that
 * spawn real sessions and must keep them model-less (no live model or API).
 *
 * Derived from the SDK's own tables, not a name pattern: the catalog's per-
 * provider `envVars` (`HF_TOKEN`, `CORAL_SUBSCRIPTION_KEY`, ...) and the auth
 * policies' `env.vars`. Providers whose env fallback is a computed hook in the
 * SDK (Anthropic OAuth, Bedrock, Vertex ADC) are not enumerable there, so
 * their variables are listed in {@link HOOKED_PROVIDER_ENV}. The `*_API_KEY` /
 * `*_AUTH_TOKEN` suffixes stay as a net for keys of providers newer than the
 * pinned SDK or search tools the SDK keeps outside its catalog.
 */
import { authProviders } from "@oh-my-pi/pi-catalog/compat/auth";
import { providerEntries } from "@oh-my-pi/pi-catalog/compat/providers";

/** Variables read by the SDK's computed env hooks (`pi-ai` registry/hooks/env.ts, Bedrock and Vertex resolvers). */
const HOOKED_PROVIDER_ENV = [
	"ANTHROPIC_OAUTH_TOKEN",
	"AWS_ACCESS_KEY_ID",
	"AWS_SECRET_ACCESS_KEY",
	"AWS_SESSION_TOKEN",
	"AWS_PROFILE",
	"AWS_BEARER_TOKEN_BEDROCK",
	"GOOGLE_APPLICATION_CREDENTIALS",
] as const;

let sdkNames: ReadonlySet<string> | undefined;

/** Every provider credential variable name the pinned SDK knows. */
export function sdkProviderEnvNames(): ReadonlySet<string> {
	if (sdkNames === undefined) {
		const names = new Set<string>(HOOKED_PROVIDER_ENV);
		for (const provider of Object.values(providerEntries())) {
			for (const name of provider.envVars ?? []) names.add(name);
		}
		for (const policy of authProviders()) {
			if (policy.env !== undefined && "vars" in policy.env) {
				for (const name of policy.env.vars) names.add(name);
			}
		}
		sdkNames = names;
	}
	return sdkNames;
}

/** The keys of `env` that must not reach a spawned session. */
export function providerEnvKeys(env: Record<string, string | undefined> = process.env): string[] {
	const known = sdkProviderEnvNames();
	return Object.keys(env).filter(
		(key) => known.has(key) || key.endsWith("_API_KEY") || key.endsWith("_AUTH_TOKEN"),
	);
}

/** `env -u KEY ... ` command prefix for a spawn template, or "" when nothing needs scrubbing. */
export function providerEnvScrubPrefix(keys: readonly string[]): string {
	return keys.length === 0 ? "" : `env ${keys.map((key) => `-u ${key}`).join(" ")} `;
}
