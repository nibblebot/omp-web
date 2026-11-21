import { getOAuthProviders } from "@oh-my-pi/pi-ai/oauth";
import type { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";
import type { SessionEntry } from "./session-entry";
import { broadcastAnswer, notifyEvent, pendingCodeInputs, streams } from "./client-delivery";
import { hasBrowserUiClient } from "./ui-context";

let nextLoginRequestId = 1;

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
