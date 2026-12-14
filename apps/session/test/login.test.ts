import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { AuthStorage, SqliteAuthCredentialStore } from "@oh-my-pi/pi-ai";
import {
	loginRiskWarning,
	registerOAuthProvider,
	unregisterOAuthProvider,
	type OAuthProviderInterface,
} from "@oh-my-pi/pi-ai/oauth";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { parseServerMessage } from "#lib/wire/browser-socket";
import type { ServerFrame } from "#lib/wire/protocol";
import { listLoginProviders, loginWithCallbacks, signOutLogins } from "../login";
import { createWebMethods } from "../methods";
import type { SessionEntry } from "../session-entry";
import {
	detachConsumer,
	pendingCodeInputs,
	rejectOwnedCodeInputs,
	streams,
	type ClientConsumer,
} from "../client-delivery";
import { setCallbackBrowserStreamCount } from "../ui-context";

afterAll(cleanupTempDirs);

const PROVIDER = "omp-web-offline-login-test";
const CREDENTIAL_PROVIDER = `${PROVIDER}-credential`;
let store: SqliteAuthCredentialStore;
let auth: AuthStorage;
let dbPath: string;
let consumer: ClientConsumer;
let received: ServerFrame[];
/** Called after each frame the browser receives (set while a test waits for a prompt). */
let frameListener: (() => void) | undefined;
const entry = { handle: "s1" } as SessionEntry;

beforeEach(async () => {
	dbPath = join(tempDir("omp-login-"), "auth.db");
	store = await SqliteAuthCredentialStore.open(dbPath);
	auth = new AuthStorage(store);
	await auth.credentials.reload();
	received = [];
	consumer = {
		id: 9876,
		attached: "s1",
		lastSendAt: 0,
		ws: {
			readyState: 1,
			getBufferedAmount: () => 0,
			send: (text: string) => {
				const message = parseServerMessage(text);
				if (message?.kind === "frame") received.push(message.frame);
				frameListener?.();
				return text.length;
			},
			close: () => {},
		} as unknown as ClientConsumer["ws"],
	};
	streams.add(consumer);
});

afterEach(() => {
	detachConsumer(consumer, "test cleanup");
	setCallbackBrowserStreamCount(null);
	unregisterOAuthProvider(PROVIDER);
	store.close();
});

function provider(login: OAuthProviderInterface["login"]): void {
	registerOAuthProvider({
		id: PROVIDER,
		name: "Offline login",
		storeCredentialsAs: CREDENTIAL_PROVIDER,
		login,
	});
}

type LoginPrompt = Extract<ServerFrame, { type: "login_code_request" }>;

const prompts = (): LoginPrompt[] =>
	received.filter((frame): frame is LoginPrompt => frame.type === "login_code_request");

/** The `index`-th (0-based) login prompt the browser receives; fails once the login settles first. */
async function promptAt(index: number, login: Promise<unknown>): Promise<LoginPrompt> {
	if (prompts().length <= index) {
		const arrived = Promise.withResolvers<"prompt">();
		frameListener = () => {
			if (prompts().length > index) arrived.resolve("prompt");
		};
		const settled = login.then(
			() => "settled" as const,
			() => "failed" as const,
		);
		try {
			const winner = await Promise.race([arrived.promise, settled]);
			if (winner !== "prompt") throw new Error(`login ${winner} before prompt ${index} arrived`);
		} finally {
			frameListener = undefined;
		}
	}
	return prompts()[index]!;
}

/** Answer `prompt` as the session's `login_code` command does. */
function answer(prompt: LoginPrompt, code: string): void {
	const pending = pendingCodeInputs.get(prompt.requestId);
	if (!pending) throw new Error(`login prompt ${prompt.requestId} is not pending`);
	pendingCodeInputs.delete(prompt.requestId);
	pending.resolve(code);
}

describe("namespaced OAuth login through production browser-socket dialogs", () => {
	test("URL/code flow stores real credentials before refresh and reports effective auth for aliases", async () => {
		provider(async (callbacks) => {
			callbacks.onAuth({
				url: "https://example.invalid/auth",
				launchUrl: "http://localhost/auth",
				instructions: "Paste code",
			});
			const code = await callbacks.onPrompt({ message: "Authorization code", placeholder: "code" });
			if (code !== "valid-code") throw new Error("invalid authorization code");
			return {
				access: "offline-access",
				refresh: "offline-refresh",
				expires: Date.now() + 60_000,
				email: "test@example.invalid",
			};
		});
		const refreshed: string[] = [];
		const result = loginWithCallbacks(entry, PROVIDER, auth, async (id) => {
			expect(auth.credentials.hasOAuth(id)).toBe(true);
			refreshed.push(id);
		});
		const request = received.find((frame) => frame.type === "login_code_request");
		expect(request?.type).toBe("login_code_request");
		if (request?.type !== "login_code_request") throw new Error("missing code request");
		expect(received[0]).toMatchObject({
			type: "login_url",
			url: "https://example.invalid/auth",
			launchUrl: "http://localhost/auth",
			instructions: "Paste code",
		});
		const pending = pendingCodeInputs.get(request.requestId)!;
		pendingCodeInputs.delete(request.requestId);
		pending.resolve("valid-code");
		expect(await result).toEqual({ providerId: PROVIDER });
		expect(refreshed).toEqual([CREDENTIAL_PROVIDER]);
		expect(pendingCodeInputs.size).toBe(0);
		const reopenedStore = await SqliteAuthCredentialStore.open(dbPath);
		try {
			const reopened = new AuthStorage(reopenedStore);
			await reopened.credentials.reload();
			expect(reopened.credentials.getOAuth(CREDENTIAL_PROVIDER)?.email).toBe(
				"test@example.invalid",
			);
		} finally {
			reopenedStore.close();
		}
		const methods = createWebMethods({
			sessionLocks: { change: (_target, run) => run() },
			settings: {} as never,
			authStorage: auth,
			collab: {} as never,
			broker: {} as never,
			materializeSession: async () => ({ alreadyPresent: true }),
			sessionsDir: "",
			cwd: "/tmp/fleet-test-cwd",
			hasCallbackPair: () => false,
		}).methods;
		const providers = (await methods.getLoginProviders!(entry, [])) as Array<{
			id: string;
			authenticated: boolean;
		}>;
		expect(providers.find((item) => item.id === PROVIDER)?.authenticated).toBe(true);
	});

	test("one disconnect leaves shared code prompt alive; the last owner cancels without storing auth", async () => {
		provider(async (callbacks) => {
			callbacks.onAuth({ url: "https://example.invalid/auth" });
			await callbacks.onPrompt({ message: "Code" });
			return {
				access: "must-not-be-stored",
				refresh: "must-not-be-stored",
				expires: Date.now() + 60_000,
			};
		});
		const second = { ...consumer, id: 9877 };
		streams.add(second);
		let refreshes = 0;
		const result = loginWithCallbacks(entry, PROVIDER, auth, async () => {
			refreshes++;
		});
		// Bun's rejection matchers wait synchronously; disconnect before asserting.
		const rejected = result.catch((error: unknown) => error);
		expect(pendingCodeInputs.size).toBe(1);
		detachConsumer(consumer, "first owner closed");
		expect(pendingCodeInputs.size).toBe(1);
		detachConsumer(second, "last owner closed");
		const error = await rejected;
		expect(error).toBeInstanceOf(Error);
		expect(error).toMatchObject({ message: "last owner closed" });
		expect(pendingCodeInputs.size).toBe(0);
		expect(auth.credentials.has(CREDENTIAL_PROVIDER)).toBe(false);
		expect(refreshes).toBe(0);
	});

	test("a callback-pair browser keeps the code prompt open; only the owning session's close rejects it", async () => {
		// Production browsers ride the callback pair: no local /ws socket is attached.
		setCallbackBrowserStreamCount(() => 1);
		streams.delete(consumer);
		provider(async (callbacks) => {
			callbacks.onAuth({ url: "https://example.invalid/auth" });
			await callbacks.onPrompt({ message: "Code" });
			return {
				access: "must-not-be-stored",
				refresh: "must-not-be-stored",
				expires: Date.now() + 60_000,
			};
		});
		const result = loginWithCallbacks(entry, PROVIDER, auth, async () => {
			throw new Error("must not refresh");
		});
		const rejected = result.catch((error: unknown) => error);
		expect(pendingCodeInputs.size).toBe(1);
		rejectOwnedCodeInputs("other-session", "other session closed");
		expect(pendingCodeInputs.size).toBe(1);
		rejectOwnedCodeInputs(entry.handle, "session closed");
		expect(await rejected).toMatchObject({ message: "session closed" });
		expect(pendingCodeInputs.size).toBe(0);
		expect(auth.credentials.has(CREDENTIAL_PROVIDER)).toBe(false);
	});

	test("prompts before the sign-in URL reach the browser with their kind, and each answer drives the login", async () => {
		const KEY = "sk-offline-4f1c9e";
		provider(async (callbacks) => {
			const method = await callbacks.onPrompt({
				message: "Select login method\n1. Browser\n2. API key",
				placeholder: "1",
			});
			if (method !== "2") throw new Error(`unexpected method ${method}`);
			const workspace = await callbacks.onPrompt({
				message: "Workspace (blank for default)",
				allowEmpty: true,
			});
			if (workspace !== "") throw new Error(`unexpected workspace ${workspace}`);
			return callbacks.onPrompt({
				message: "Paste your API key",
				placeholder: "key_…",
				secret: true,
			});
		});
		const refreshed: string[] = [];
		const result = loginWithCallbacks(entry, PROVIDER, auth, async (id) => {
			refreshed.push(id);
		});
		// The menu keeps its line breaks and carries no masked or risk flag.
		const menu = await promptAt(0, result);
		expect(menu).toEqual({
			type: "login_code_request",
			requestId: expect.any(String),
			title: "Select login method\n1. Browser\n2. API key",
			placeholder: "1",
		});
		answer(menu, "2");
		const workspace = await promptAt(1, result);
		expect(workspace).toEqual({
			type: "login_code_request",
			requestId: expect.any(String),
			title: "Workspace (blank for default)",
			allowEmpty: true,
		});
		answer(workspace, "");
		const key = await promptAt(2, result);
		expect(key).toEqual({
			type: "login_code_request",
			requestId: expect.any(String),
			title: "Paste your API key",
			placeholder: "key_…",
			secret: true,
		});
		answer(key, KEY);
		expect(await result).toEqual({ providerId: PROVIDER });
		expect(refreshed).toEqual([CREDENTIAL_PROVIDER]);
		expect(auth.credentials.get(CREDENTIAL_PROVIDER)).toMatchObject({ type: "api_key", key: KEY });
		expect(received.map((frame) => frame.type)).toEqual([
			"login_code_request",
			"login_code_request",
			"login_code_request",
		]);
		// The masked answer reaches the SDK only: no frame to any browser repeats it.
		expect(JSON.stringify(received)).not.toContain(KEY);
		expect(pendingCodeInputs.size).toBe(0);
	});

	test("Kiro's login-method menu reaches the browser whole, and its Start URL field follows the answer", async () => {
		const result = loginWithCallbacks(entry, "kiro", auth, async () => {
			throw new Error("must not refresh");
		});
		const rejected = result.catch((error: unknown) => error);
		const menu = await promptAt(0, result);
		// One multi-line message: the heading and every option on its own line.
		expect(menu.title.split("\n")).toEqual(
			expect.arrayContaining(["Select Kiro login method", expect.stringMatching(/^3\. API key/)]),
		);
		expect(menu.placeholder).toBe("1");
		expect(menu.secret).toBeUndefined();
		expect(menu.riskAcknowledgement).toBeUndefined();
		answer(menu, "1");
		const startUrl = await promptAt(1, result);
		expect(startUrl.title).toBe("Enter Start URL");
		expect(startUrl.secret).toBeUndefined();
		answer(startUrl, "http://portal.example.invalid/start");
		expect(await rejected).toMatchObject({
			message: expect.stringContaining("Invalid AWS access portal URL"),
		});
		expect(received.map((frame) => frame.type)).toEqual([
			"login_code_request",
			"login_code_request",
		]);
		expect(pendingCodeInputs.size).toBe(0);
	});

	test("Kiro's API key prompt reaches the browser masked; the key goes to the SDK and is never echoed", async () => {
		const KEY = "not-a-kiro-key-7b2d";
		const result = loginWithCallbacks(entry, "kiro", auth, async () => {
			throw new Error("must not refresh");
		});
		const rejected = result.catch((error: unknown) => error);
		answer(await promptAt(0, result), "3");
		const key = await promptAt(1, result);
		expect(key).toMatchObject({
			title: "Paste your Kiro API key",
			placeholder: "ksk_...",
			secret: true,
		});
		answer(key, KEY);
		// The SDK judged the answer (it is not a `ksk_` key), so the key reached it.
		const error = await rejected;
		expect(error).toBeInstanceOf(Error);
		const { message } = error as Error;
		expect(message).toContain("ksk_");
		expect(message).not.toContain(KEY);
		expect(JSON.stringify(received)).not.toContain(KEY);
		expect(pendingCodeInputs.size).toBe(0);
	});

	test("with no browser attached a prompt fails the login instead of waiting for an answer", async () => {
		streams.delete(consumer);
		provider(async (callbacks) => {
			await callbacks.onPrompt({ message: "Select login method", placeholder: "1" });
			return "must-not-be-stored";
		});
		await expect(
			loginWithCallbacks(entry, PROVIDER, auth, async () => {
				throw new Error("must not refresh");
			}),
		).rejects.toThrow("login streams closed");
		expect(received).toEqual([]);
		expect(pendingCodeInputs.size).toBe(0);
		expect(auth.credentials.has(CREDENTIAL_PROVIDER)).toBe(false);
	});

	test.each(["no", "y"])(
		"a login-warning provider warns before any sign-in URL; answering %p cancels without credentials",
		async (reply) => {
			const RISKY = "antigravity-cli";
			const warning = loginRiskWarning(RISKY);
			expect(warning).toBeDefined();
			const result = loginWithCallbacks(entry, RISKY, auth, async () => {
				throw new Error("must not refresh");
			});
			const rejected = result.catch((error: unknown) => error);
			const request = await promptAt(0, result);
			expect(received.map((frame) => frame.type)).toEqual(["login_code_request"]);
			expect(request.title).toContain(warning!);
			expect(request.placeholder).toBe("yes");
			// Flagged so the browser offers Accept / Decline; never masked.
			expect(request.riskAcknowledgement).toBe(true);
			expect(request.secret).toBeUndefined();
			answer(request, reply);
			expect(await rejected).toMatchObject({
				name: "LoginCancelledError",
				message: "Login cancelled",
			});
			expect(received.some((frame) => frame.type === "login_url")).toBe(false);
			expect(pendingCodeInputs.size).toBe(0);
			expect(auth.credentials.has(RISKY)).toBe(false);
		},
	);

	test("empty login result is not fake success and cannot refresh discovery", async () => {
		provider(async () => "");
		await expect(
			loginWithCallbacks(entry, PROVIDER, auth, async () => {
				throw new Error("must not refresh");
			}),
		).rejects.toThrow("did not store credentials");
		expect(auth.credentials.has(CREDENTIAL_PROVIDER)).toBe(false);
	});
});

test("login-provider auth availability includes runtime keys without claiming stored credentials", async () => {
	provider(async () => "");
	auth.keys.setRuntime(CREDENTIAL_PROVIDER, "runtime-key");
	expect(auth.credentials.has(CREDENTIAL_PROVIDER)).toBe(false);
	const methods = createWebMethods({
		sessionLocks: { change: (_target, run) => run() },
		settings: {} as never,
		authStorage: auth,
		collab: {} as never,
		broker: {} as never,
		materializeSession: async () => ({ alreadyPresent: true }),
		sessionsDir: "",
		cwd: "/tmp/fleet-test-cwd",
		hasCallbackPair: () => false,
	}).methods;
	const providers = (await methods.getLoginProviders!(entry, [])) as Array<{
		id: string;
		authenticated: boolean;
	}>;
	expect(providers.find((item) => item.id === PROVIDER)?.authenticated).toBe(true);
});

/** The METHODS table over the test store; only a dead broker/collab is ever touched here. */
function webMethods() {
	return createWebMethods({
		sessionLocks: { change: (_target, run) => run() },
		settings: {} as never,
		authStorage: auth,
		collab: {} as never,
		broker: {} as never,
		materializeSession: async () => ({ alreadyPresent: true }),
		sessionsDir: "",
		cwd: "/tmp/fleet-test-cwd",
		hasCallbackPair: () => false,
	}).methods;
}

test("login rows carry the vendor group, borrowed logo, connected label and stored count", async () => {
	// An alias login (`openai-codex-device` ⇒ `openai-codex`) counts the credential it shares.
	await auth.credentials.set("openai-codex", {
		type: "oauth",
		access: "alias-access",
		refresh: "alias-refresh",
		expires: Date.now() + 60_000,
	});
	const rows = listLoginProviders(auth);
	const ultra = rows.find((row) => row.id === "google-ai-ultra");
	expect(ultra).toMatchObject({
		loginGroup: { title: "Google", order: 1 },
		logo: "google",
		connectedName: "Google AI Ultra plan",
		accountCount: 0,
		signOut: { revokes: true, label: "Disconnect Google Account" },
	});
	const alias = rows.find((row) => row.id === "openai-codex-device");
	expect(alias).toMatchObject({ authenticated: true, accountCount: 1 });
});

test("signOutLogins reloads and removes every stored row through the SDK's OAuthApi.signOut", async () => {
	provider(async () => "");
	const calls: Array<[string, number]> = [];
	const fake = {
		credentials: {
			reload: async () => {},
			list: (provider: string) => [
				{ id: 7, provider, credential: { type: "oauth" }, disabledCause: null },
				{ id: 9, provider, credential: { type: "api_key", key: "k" }, disabledCause: null },
			],
		},
		oauth: {
			signOut: async (provider: string, credentialId: number) => {
				calls.push([provider, credentialId]);
				return credentialId === 7
					? { removed: true, signOutError: "revocation timed out" }
					: { removed: true };
			},
		},
	} as unknown as Parameters<typeof signOutLogins>[0];
	const result = await signOutLogins(fake, PROVIDER);
	expect(result).toEqual({
		provider: CREDENTIAL_PROVIDER,
		removed: 2,
		signOutError: "revocation timed out",
	});
	expect(calls).toEqual([
		[CREDENTIAL_PROVIDER, 7],
		[CREDENTIAL_PROVIDER, 9],
	]);
});

test("signOutProvider removes the stored login and refreshes the provider's models", async () => {
	provider(async () => "");
	await auth.credentials.set(CREDENTIAL_PROVIDER, {
		type: "oauth",
		access: "offline-access",
		refresh: "offline-refresh",
		expires: Date.now() + 60_000,
	});
	const refreshed: string[] = [];
	let scopedRefreshes = 0;
	const signOutEntry = {
		handle: "s1",
		session: {
			modelRegistry: {
				refreshProvider: async (provider: string) => {
					refreshed.push(provider);
				},
			},
			refreshScopedModels: async () => {
				scopedRefreshes++;
			},
		},
	} as unknown as SessionEntry;
	const methods = webMethods();
	const before = (await methods.getLoginProviders!(signOutEntry, [])) as Array<{
		id: string;
		authenticated: boolean;
		accountCount: number;
	}>;
	expect(before.find((row) => row.id === PROVIDER)).toMatchObject({
		authenticated: true,
		accountCount: 1,
	});
	expect(await methods.signOutProvider!(signOutEntry, [PROVIDER])).toEqual({ removed: 1 });
	expect(auth.credentials.list(CREDENTIAL_PROVIDER)).toEqual([]);
	expect(refreshed).toEqual([CREDENTIAL_PROVIDER]);
	expect(scopedRefreshes).toBe(1);
	const after = (await methods.getLoginProviders!(signOutEntry, [])) as Array<{
		id: string;
		authenticated: boolean;
		accountCount: number;
	}>;
	expect(after.find((row) => row.id === PROVIDER)).toMatchObject({
		authenticated: false,
		accountCount: 0,
	});
	await expect(methods.signOutProvider!(signOutEntry, [])).rejects.toThrow("provider id");
});
