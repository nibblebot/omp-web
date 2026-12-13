import {
	createEffect,
	createMemo,
	createSignal,
	createUniqueId,
	For,
	onCleanup,
	onMount,
	Show,
	type Component,
} from "solid-js";
import type { SignOutProviderResult } from "#lib/wire/protocol";
import { isImeKey } from "../../prompt/key-input";
import { requestDangerConfirm } from "../../prompt/danger-confirm";
import { call, sendLoginCode, setState, state } from "../../state";
import { BRAND_LOGOS } from "../ui/brand-logos";
import { Modal } from "../ui/Modal";
import {
	groupProviders,
	loginProviderBrand,
	loginProviderLabel,
	riskWarningText,
	signOutConfirmation,
	type LoginProvider,
	type LoginProviderGroup,
} from "./provider-login";

/**
 * Login surface: lists OAuth providers grouped by the SDK's `loginGroup`
 * (one heading per vendor, a borrowed `providerLogo` and the signed-in
 * `connected-name`), hands a synchronously opened blank tab the login URL
 * when the relay unicast it (popup-blocker safe), and answers the provider's
 * prompts before or after it: a field for a menu choice, a value or the
 * pasted code (masked when the provider asks for secret input, its multi-line
 * message shown whole), and Accept / Decline for an account-risk warning.
 * Signed-in providers are listed first and re-run the flow as "Re-login";
 * each stored login offers a confirm-gated sign-out that revokes the grant
 * through the provider's `sign-out` hook. The filter matches name, id,
 * signed-in label or vendor.
 */
export const ProviderLoginDialog: Component<{ onClose: () => void }> = (props) => {
	const [providers, setProviders] = createSignal<LoginProvider[]>([]);
	const [query, setQuery] = createSignal("");
	const [error, setError] = createSignal<string | null>(null);
	const [notice, setNotice] = createSignal<string | null>(null);
	const [inFlight, setInFlight] = createSignal<string | null>(null);
	const [signingOut, setSigningOut] = createSignal<string | null>(null);
	// What the user typed, bound to the prompt it answers: a key typed into a masked prompt
	// never shows in, or gets sent by, a later prompt (even when its login ended before Submit).
	const [draft, setDraft] = createSignal<{ requestId: string; value: string } | null>(null);
	const code = () => {
		const typed = draft();
		return typed !== null && typed.requestId === state.loginCodeRequest?.requestId
			? typed.value
			: "";
	};
	const groups = createMemo(() => groupProviders(providers(), query()));
	const promptId = createUniqueId();
	// Blank tab opened synchronously in the click handler; the loginUrl effect
	// below navigates it once the relay provides the URL.
	let loginTab: Window | null = null;
	// The user declined the account-risk warning: the login's cancellation is their answer, not an error.
	let declined = false;

	const fetchProviders = (): Promise<void> =>
		call("getLoginProviders")
			.then((list) => {
				setProviders(list as LoginProvider[]);
			})
			.catch((err) => {
				setError(String(err));
			});

	onMount(() => {
		void fetchProviders();
	});

	onCleanup(() => {
		// Closing mid-login: shut the blank OAuth tab. The server-side login
		// itself has no cancel path and may continue to completion.
		loginTab?.close();
		setState("loginUrl", null);
		setState("loginCodeRequest", null);
	});

	createEffect(() => {
		const loginUrl = state.loginUrl;
		if (loginUrl && loginTab && !loginTab.closed) {
			try {
				loginTab.location.href = loginUrl.launchUrl ?? loginUrl.url;
			} catch {
				// An installed (standalone) window can hand window.open to a browser
				// surface it cannot script; the "Open login page" link below remains.
			}
		}
	});

	const login = (p: LoginProvider) => {
		if (inFlight() !== null || signingOut() !== null) return; // one OAuth flow at a time; tab ref is shared
		setError(null);
		setNotice(null);
		declined = false;
		// MUST stay synchronous with the click or the popup gets blocked.
		loginTab = window.open("", "_blank");
		if (loginTab) loginTab.opener = null; // OAuth page must not reach back
		setInFlight(p.id);
		void call("login", [p.id], 0)
			.then(() => fetchProviders())
			.catch((err) => {
				if (!declined) setError(String(err));
			})
			.finally(() => {
				// A login that ends without a sign-in URL (an API key entered in the dialog, a
				// declined risk warning, an unknown provider) never navigated the blank tab.
				if (!state.loginUrl) loginTab?.close();
				setState("loginUrl", null);
				setState("loginCodeRequest", null);
				setDraft(null);
				setInFlight(null);
				loginTab = null;
			});
	};

	const signOut = (p: LoginProvider) => {
		const label = loginProviderLabel(p);
		requestDangerConfirm({
			...signOutConfirmation(p),
			onConfirm: () => {
				if (signingOut() !== null) return;
				setError(null);
				setNotice(null);
				setSigningOut(p.id);
				void call("signOutProvider", [p.id], 0)
					.then((result) => {
						const { removed, signOutError } = result as SignOutProviderResult;
						if (removed === 0) {
							setError(`No stored login to remove for ${label}.`);
							return;
						}
						setNotice(
							signOutError === undefined
								? `Signed out of ${label}.`
								: `Signed out of ${label}, but the provider did not confirm the revocation: ${signOutError}`,
						);
					})
					.catch((err) => {
						setError(String(err));
					})
					.finally(() => {
						setSigningOut(null);
						void fetchProviders();
					});
			},
		});
	};

	const submitCode = () => {
		const req = state.loginCodeRequest;
		const value = code().trim();
		if (!req || (value === "" && !req.allowEmpty)) return;
		try {
			sendLoginCode(req.requestId, value);
			setDraft(null);
		} catch (err) {
			setError(String(err));
		}
	};

	// The SDK continues only on "yes"; any other answer cancels the login.
	const answerRisk = (requestId: string, accept: boolean) => {
		declined = !accept;
		sendLoginCode(requestId, accept ? "yes" : "no");
	};

	const row = (p: LoginProvider) => {
		const label = loginProviderLabel(p);
		const brand = loginProviderBrand(p);
		const busy = () => inFlight() !== null || signingOut() !== null;
		return (
			<div class="picker-row login-provider-row">
				<Show
					when={brand}
					keyed
					fallback={
						<span class="login-provider-logo login-provider-logo--initial" aria-hidden="true">
							{label.charAt(0).toUpperCase()}
						</span>
					}
				>
					{(brand) => {
						const Logo = BRAND_LOGOS[brand];
						return <Logo class="login-provider-logo" />;
					}}
				</Show>
				<span class="login-provider-text">
					<span class="picker-label">{label}</span>
					<Show when={p.authenticated}>
						<span class="picker-detail">signed in</span>
					</Show>
				</span>
				<span class="login-provider-actions">
					<button disabled={!p.available || busy()} onClick={() => login(p)}>
						{inFlight() === p.id ? "Logging in…" : p.authenticated ? "Re-login" : "Login"}
					</button>
					<Show when={(p.accountCount ?? 0) > 0}>
						<button disabled={busy()} onClick={() => signOut(p)}>
							{signingOut() === p.id ? "Signing out…" : (p.signOut?.label ?? "Sign out")}
						</button>
					</Show>
				</span>
			</div>
		);
	};

	const group = (g: LoginProviderGroup) => (
		<div class="login-provider-group">
			<Show when={g.title}>
				{(title) => (
					<div class="login-vendor">
						<span class="login-vendor-name">{title()}</span>
						<Show when={g.label !== undefined && g.label !== title()}>
							<span class="picker-detail">{g.label}</span>
						</Show>
					</div>
				)}
			</Show>
			<For each={g.providers}>{row}</For>
		</div>
	);

	return (
		<Modal title="Login" onClose={props.onClose}>
			<Show when={error()}>{(msg) => <div class="msg-notice">{msg()}</div>}</Show>
			<Show when={notice()}>{(msg) => <div class="msg-notice">{msg()}</div>}</Show>
			<input
				class="picker-filter"
				aria-label="Filter providers"
				placeholder="Filter providers"
				value={query()}
				onInput={(e) => setQuery(e.currentTarget.value)}
			/>
			<div class="picker-list">
				<Show when={groups().signedIn.length > 0}>
					<div class="picker-group-name">Signed in</div>
					<For each={groups().signedIn}>{group}</For>
				</Show>
				<Show when={groups().available.length > 0}>
					<div class="picker-group-name">Providers</div>
					<For each={groups().available}>{group}</For>
				</Show>
				<Show when={groups().signedIn.length + groups().available.length === 0}>
					<div class="picker-detail">No providers match “{query().trim()}”.</div>
				</Show>
			</div>
			<Show when={state.loginUrl}>
				{(loginUrl) => (
					<div class="msg-notice">
						<a href={loginUrl().launchUrl ?? loginUrl().url} target="_blank" rel="noreferrer">
							Open login page
						</a>
						{loginUrl().instructions && <div>{loginUrl().instructions}</div>}
					</div>
				)}
			</Show>
			<Show when={inFlight() !== null}>
				<div class="msg-notice">
					Login in progress. Closing this panel will not cancel the server-side flow. If the sign-in
					page opens elsewhere or cannot return here, use "Open login page" and paste the code it
					shows into the field that appears.
				</div>
			</Show>
			<Show when={state.loginCodeRequest}>
				{(req) => (
					<div class="settings-row login-code-request">
						<span class="picker-label" id={promptId}>
							{req().riskAcknowledgement ? riskWarningText(req().title) : req().title}
						</span>
						<Show
							when={req().riskAcknowledgement}
							fallback={
								<>
									<input
										class="picker-filter"
										type={req().secret ? "password" : "text"}
										aria-labelledby={promptId}
										placeholder={req().placeholder ?? ""}
										autocomplete={req().secret ? "new-password" : "off"}
										autocapitalize="off"
										spellcheck={false}
										enterkeyhint="send"
										value={code()}
										onInput={(e) =>
											setDraft({ requestId: req().requestId, value: e.currentTarget.value })
										}
										onKeyDown={(e) => {
											if (e.key === "Enter" && !isImeKey(e)) submitCode();
										}}
									/>
									<button disabled={code().trim() === "" && !req().allowEmpty} onClick={submitCode}>
										Submit
									</button>
								</>
							}
						>
							<div class="ask-actions">
								<button onClick={() => answerRisk(req().requestId, false)}>Decline</button>
								<button
									class="danger-confirm-btn"
									onClick={() => answerRisk(req().requestId, true)}
								>
									Accept the risk
								</button>
							</div>
						</Show>
					</div>
				)}
			</Show>
		</Modal>
	);
};
