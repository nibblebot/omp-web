import {
	getOAuthCredentialProvider,
	getOAuthProviders,
	isLoginListed,
} from "@oh-my-pi/pi-ai/oauth";
import {
	authPolicyFor,
	providerConnectedName,
	providerLogo,
} from "@oh-my-pi/pi-catalog/compat/auth";
import type { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";
import type { LoginProviderInfo } from "#lib/wire/protocol";
import type { SessionEntry } from "./session-entry";
import { broadcastAnswer, notifyEvent, pendingCodeInputs, streams } from "./client-delivery";
import { hasBrowserUiClient } from "./ui-context";

let nextLoginRequestId = 1;

/**
 * Every login the SDK's `/login` picker currently lists, as the web dialog
 * shows it: `isLoginListed` keeps a login whose `listed-from` instant is ahead
 * of now hidden until it holds a credential here, and `loginGroup`,
 * `providerLogo` and `connected-name` carry the TUI's grouping, borrowed
 * vendor mark and linked-account label. `accountCount` says how many stored
 * logins a sign-out would remove, so a runtime/env-only login offers none.
 */
export function listLoginProviders(
	authStorage: Pick<AuthStorage, "credentials" | "keys">,
): LoginProviderInfo[] {
	return getOAuthProviders()
		.filter((provider) => isLoginListed(provider, authStorage.credentials))
		.map((provider) => {
			// An alias login (`openai-codex-device`) authenticates the provider it stores under.
			const storedProvider = provider.storeCredentialsAs ?? provider.id;
			const policy = authPolicyFor(provider.id);
			const logo = providerLogo(provider.id);
			const connectedName = providerConnectedName(provider.id);
			return {
				id: provider.id,
				name: provider.name,
				available: provider.available,
				authenticated: authStorage.keys.source(storedProvider) !== undefined,
				...(provider.loginGroup !== undefined ? { loginGroup: provider.loginGroup } : {}),
				...(logo !== undefined ? { logo } : {}),
				...(connectedName !== undefined ? { connectedName } : {}),
				accountCount: authStorage.credentials.list(storedProvider).length,
				...(policy?.signOut !== undefined
					? {
							signOut: {
								revokes: true,
								...(policy.signOut.label !== undefined ? { label: policy.signOut.label } : {}),
							},
						}
					: {}),
			} satisfies LoginProviderInfo;
		});
}

/** Outcome of {@link signOutLogins}: the stored provider to refresh plus the removed count. */
export interface SignOutLoginsOutcome {
	/** The credential provider the logins were stored under (alias resolved). */
	provider: string;
	removed: number;
	signOutError?: string;
}

/**
 * Remove every stored login for `loginProviderId` (OAuth logins and API keys
 * a `/login` persisted), revoking OAuth grants through the SDK's provider
 * `sign-out` hook. Reloads first so a row another process stored is found.
 * The caller refreshes the provider's models; a hook failure removes the login
 * anyway and reports `signOutError`.
 */
export async function signOutLogins(
	authStorage: Pick<AuthStorage, "credentials" | "oauth">,
	loginProviderId: string,
): Promise<SignOutLoginsOutcome> {
	const provider = getOAuthCredentialProvider(loginProviderId);
	await authStorage.credentials.reload();
	let removed = 0;
	let signOutError: string | undefined;
	for (const row of authStorage.credentials.list(provider)) {
		const result = await authStorage.oauth.signOut(provider, row.id);
		if (result.removed) removed++;
		if (result.signOutError !== undefined) signOutError = result.signOutError;
	}
	return { provider, removed, ...(signOutError !== undefined ? { signOutError } : {}) };
}

/**
 * Run a provider login with the browser as its terminal: the sign-in URL goes out as
 * `login_url`, and every prompt (a method menu or field before the URL, the pasted code
 * after it, masked input, the login-warning acceptance) as `login_code_request` with the
 * prompt's flags. The dispatch-time streams own those prompts until login settles. An
 * answer is handed to the SDK only; it is never logged or echoed in a frame.
 */
export async function loginWithCallbacks(
	entry: SessionEntry,
	providerId: string,
	authStorage: AuthStorage,
	onAuthenticated: (credentialProviderId: string) => Promise<void>,
): Promise<{ providerId: string }> {
	const provider = getOAuthProviders().find((candidate) => candidate.id === providerId);
	if (!provider) throw new Error(`Unknown OAuth provider: ${providerId}`);
	const promptStreams = new Set(streams);
	try {
		const identity = await authStorage.oauth.login(provider.id, {
			onAuth: (info) => {
				broadcastAnswer({
					type: "login_url",
					url: info.url,
					launchUrl: info.launchUrl,
					instructions: info.instructions,
				});
			},
			onProgress: (message) => notifyEvent(entry, message),
			onPrompt: (prompt) => {
				// Production browsers ride the callback pair (no local /ws socket), so ask the
				// same question dialogs ask: is a browser attached to this session?
				if (!hasBrowserUiClient(entry)) {
					return Promise.reject(new Error("login streams closed"));
				}
				const requestId = `lr${nextLoginRequestId++}`;
				const { promise, resolve, reject } = Promise.withResolvers<string>();
				pendingCodeInputs.set(requestId, {
					owner: entry.handle,
					streams: promptStreams,
					resolve,
					reject,
				});
				broadcastAnswer({
					type: "login_code_request",
					requestId,
					title: prompt.message,
					placeholder: prompt.placeholder,
					...(prompt.secret && { secret: true }),
					...(prompt.allowEmpty && { allowEmpty: true }),
					...(prompt.riskAcknowledgement && { riskAcknowledgement: true }),
				});
				return promise;
			},
		});
		if (!identity) throw new Error(`Login did not store credentials for provider: ${providerId}`);
		await onAuthenticated(provider.storeCredentialsAs ?? providerId);
		return { providerId };
	} finally {
		for (const [id, pending] of pendingCodeInputs) {
			if (pending.streams === promptStreams) {
				pending.reject(new Error("login ended"));
				pendingCodeInputs.delete(id);
			}
		}
	}
}
