import { logoBrand, type UsageBrand } from "../../usage/usage";

/** One OAuth provider as the relay lists it for the login dialog. */
export interface LoginProvider {
	id: string;
	name: string;
	available: boolean;
	authenticated: boolean;
	/** Vendor group the provider's login methods share (SDK `loginGroup`). */
	loginGroup?: { title: string; label: string; order: number };
	/** Brand logo id the provider borrows (SDK `providerLogo`); absent on older sessions. */
	logo?: string;
	/** How a linked account is labelled (SDK `connected-name`); absent on older sessions. */
	connectedName?: string;
	/** Stored logins a sign-out removes; absent on older sessions (no sign-out offered). */
	accountCount?: number;
	/** The provider's own sign-out wording, when its policy declares a revoking hook. */
	signOut?: { label?: string; revokes: boolean };
}

/** One vendor group (its `loginGroup`), or a standalone provider. */
export interface LoginProviderGroup {
	/** Stable render key: `loginGroup:<title>` or `provider:<id>`. */
	id: string;
	/** Vendor title for a group; absent for a standalone provider. */
	title?: string;
	/** Vendor subtitle (the login methods it offers); absent for a standalone provider. */
	label?: string;
	/** Members in `loginGroup.order` order; one row for a standalone provider. */
	providers: LoginProvider[];
}

/** Providers after filtering, split into the signed-in section and everything else. */
export interface ProviderGroups {
	signedIn: LoginProviderGroup[];
	available: LoginProviderGroup[];
}

/** The row label: a signed-in account's `connected-name`, else the login method's name. */
export function loginProviderLabel(provider: LoginProvider): string {
	return provider.authenticated && provider.connectedName !== undefined
		? provider.connectedName
		: provider.name;
}

/** Web brand mark for a provider: its borrowed logo id, else its own id, mapped to a shipped mark. */
export function loginProviderBrand(provider: LoginProvider): UsageBrand | undefined {
	return logoBrand(provider.logo ?? provider.id);
}

/**
 * Filter providers by a case-insensitive substring of name, id, signed-in
 * label or vendor group, then split the signed-in providers (listed first)
 * from the rest. Inside each section, vendors with a `loginGroup` share one
 * heading in `order` order; a provider without one is its own row. Sections
 * and groups sort by title/display name so the list reads in a stable order.
 */
export function groupProviders(providers: readonly LoginProvider[], query: string): ProviderGroups {
	const q = query.trim().toLowerCase();
	const matched = providers.filter(
		(p) =>
			q === "" ||
			[p.name, p.id, loginProviderLabel(p), p.loginGroup?.title, p.loginGroup?.label]
				.filter((text): text is string => text !== undefined)
				.some((text) => text.toLowerCase().includes(q)),
	);
	return {
		signedIn: groupSection(matched.filter((p) => p.authenticated)),
		available: groupSection(matched.filter((p) => !p.authenticated)),
	};
}

function groupSection(providers: readonly LoginProvider[]): LoginProviderGroup[] {
	const groups = new Map<string, LoginProviderGroup>();
	for (const provider of providers) {
		const group = provider.loginGroup;
		const id = group === undefined ? `provider:${provider.id}` : `loginGroup:${group.title}`;
		const existing = groups.get(id);
		if (existing !== undefined) {
			existing.providers.push(provider);
			continue;
		}
		groups.set(id, {
			id,
			...(group === undefined ? {} : { title: group.title, label: group.label }),
			providers: [provider],
		});
	}
	for (const group of groups.values()) {
		group.providers.sort(
			(a, b) =>
				(a.loginGroup?.order ?? 0) - (b.loginGroup?.order ?? 0) ||
				loginProviderLabel(a).localeCompare(loginProviderLabel(b)) ||
				a.id.localeCompare(b.id),
		);
	}
	return [...groups.values()]
		.map((group) => ({ group, name: group.title ?? loginProviderLabel(group.providers[0]!) }))
		.sort((a, b) => a.name.localeCompare(b.name) || a.group.id.localeCompare(b.group.id))
		.map(({ group }) => group);
}

/** Copy for the confirm-gated provider sign-out, naming the logins it removes. */
export function signOutConfirmation(provider: LoginProvider): {
	title: string;
	body: string;
	confirmLabel: string;
} {
	const label = loginProviderLabel(provider);
	const count = provider.accountCount ?? 0;
	return {
		title: `Sign out of ${label}`,
		body:
			`Removes ${count === 1 ? "the stored login" : `all ${count} stored logins`} for ${label}` +
			`${provider.signOut?.revokes ? ", revoking the grant at the provider" : ""}. Re-login keeps the account.`,
		confirmLabel: provider.signOut?.label ?? "Sign out",
	};
}

/**
 * An account-risk prompt without its closing typing instruction: the SDK words it
 * for a text field (`Type "yes" to accept the risk and continue`), and the dialog
 * answers it with Accept / Decline buttons instead.
 */
export function riskWarningText(title: string): string {
	return title.replace(/\n+Type "yes"[^\n]*\s*$/, "");
}
