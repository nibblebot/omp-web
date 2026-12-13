import { describe, expect, test } from "bun:test";
import {
	type LoginProvider,
	groupProviders,
	loginProviderBrand,
	loginProviderLabel,
	signOutConfirmation,
} from "../../components/models/provider-login";

const GOOGLE = {
	title: "Google",
	label: "Google (Google AI Ultra plan or Gemini API key)",
	order: 0,
};
const ANTHROPIC = { title: "Anthropic", label: "Anthropic (Claude Pro/Max)", order: 0 };

const providers: LoginProvider[] = [
	{
		id: "google-ai-ultra",
		name: "Sign in with Google (AI Ultra)",
		available: true,
		authenticated: true,
		loginGroup: { ...GOOGLE, order: 1 },
		logo: "google",
		connectedName: "Google AI Ultra plan",
		accountCount: 1,
		signOut: { label: "Disconnect Google Account", revokes: true },
	},
	{
		id: "google",
		name: "Gemini API key",
		available: true,
		authenticated: false,
		loginGroup: { ...GOOGLE, order: 2 },
		accountCount: 1,
	},
	{
		id: "anthropic",
		name: "Anthropic (Claude Pro/Max)",
		available: true,
		authenticated: true,
		loginGroup: { ...ANTHROPIC, order: 1 },
		accountCount: 1,
	},
	{
		id: "anthropic-long-lived",
		name: "Anthropic (Claude Pro/Max, 1-year token)",
		available: true,
		authenticated: false,
		loginGroup: { ...ANTHROPIC, order: 2 },
		logo: "anthropic",
		accountCount: 0,
	},
	{ id: "deepseek", name: "DeepSeek", available: true, authenticated: true, accountCount: 0 },
	{ id: "kiro", name: "Kiro", available: true, authenticated: false },
	{ id: "alpha", name: "Alpha Labs", available: true, authenticated: false },
];

const ids = (groups: Array<{ providers: LoginProvider[] }>): string[][] =>
	groups.map((group) => group.providers.map((p) => p.id));

describe("groupProviders", () => {
	test("lists signed-in providers first, each section grouped by vendor in title order", () => {
		const groups = groupProviders(providers, "");
		expect(groups.signedIn.map((g) => g.title ?? g.providers[0]!.name)).toEqual([
			"Anthropic",
			"DeepSeek",
			"Google",
		]);
		expect(ids(groups.signedIn)).toEqual([["anthropic"], ["deepseek"], ["google-ai-ultra"]]);
		expect(groups.available.map((g) => g.title ?? g.providers[0]!.name)).toEqual([
			"Alpha Labs",
			"Anthropic",
			"Google",
			"Kiro",
		]);
		expect(ids(groups.available)).toEqual([
			["alpha"],
			["anthropic-long-lived"],
			["google"],
			["kiro"],
		]);
		expect(groups.signedIn.find((g) => g.title === "Google")?.label).toBe(GOOGLE.label);
	});

	test("filters by name, id, vendor group and signed-in label, keeping the group split", () => {
		expect(ids(groupProviders(providers, "deepseek").signedIn)).toEqual([["deepseek"]]);
		expect(ids(groupProviders(providers, "gemini").available)).toEqual([["google"]]);
		expect(ids(groupProviders(providers, "google").signedIn)).toEqual([["google-ai-ultra"]]);
		expect(ids(groupProviders(providers, "google").available)).toEqual([["google"]]);
		// The signed-in label is searchable, not only the raw provider name.
		expect(ids(groupProviders(providers, "ultra plan").signedIn)).toEqual([["google-ai-ultra"]]);
		expect(ids(groupProviders(providers, "claude").available)).toEqual([["anthropic-long-lived"]]);
		expect(groupProviders(providers, "no-such-provider")).toEqual({ signedIn: [], available: [] });
	});

	test("orders the members of one vendor group by loginGroup.order", () => {
		const zai: LoginProvider[] = [
			{
				id: "zhipu",
				name: "Zhipu",
				available: true,
				authenticated: false,
				loginGroup: { title: "Z.AI", label: "Z.AI / Zhipu", order: 3 },
			},
			{
				id: "zai",
				name: "Z.AI key",
				available: true,
				authenticated: false,
				loginGroup: { title: "Z.AI", label: "Z.AI / Zhipu", order: 1 },
			},
			{
				id: "zai-signin",
				name: "Z.AI sign in",
				available: true,
				authenticated: false,
				loginGroup: { title: "Z.AI", label: "Z.AI / Zhipu", order: 2 },
			},
		];
		expect(ids(groupProviders(zai, "").available)).toEqual([["zai", "zai-signin", "zhipu"]]);
	});

	test("does not mutate the input order", () => {
		const before = providers.map((p) => p.id);
		groupProviders(providers, "");
		expect(providers.map((p) => p.id)).toEqual(before);
	});
});

describe("loginProviderLabel", () => {
	test("a signed-in provider shows its connected-name, every other row its login method name", () => {
		expect(loginProviderLabel(providers[0]!)).toBe("Google AI Ultra plan");
		expect(loginProviderLabel(providers[1]!)).toBe("Gemini API key");
		// A connected-name on a provider that is not signed in here never labels the row.
		expect(loginProviderLabel({ ...providers[1]!, connectedName: "Stale account" })).toBe(
			"Gemini API key",
		);
	});
});

describe("loginProviderBrand", () => {
	test("uses the borrowed logo id before the provider id, and no mark for unknown vendors", () => {
		expect(loginProviderBrand(providers[0]!)).toBeUndefined();
		expect(loginProviderBrand(providers[3]!)).toBe("anthropic");
		expect(loginProviderBrand({ ...providers[1]!, logo: "openai-codex" })).toBe("openai");
		expect(loginProviderBrand({ ...providers[1]!, logo: "kimi-code" })).toBeUndefined();
		expect(loginProviderBrand({ ...providers[1]!, logo: undefined, id: "opencode-go" })).toBe(
			"opencode",
		);
	});
});

describe("signOutConfirmation", () => {
	test("names the stored logins and whether the provider grant is revoked", () => {
		expect(signOutConfirmation(providers[0]!)).toEqual({
			title: "Sign out of Google AI Ultra plan",
			body:
				"Removes the stored login for Google AI Ultra plan, revoking the grant at the provider. " +
				"Re-login keeps the account.",
			confirmLabel: "Disconnect Google Account",
		});
		expect(signOutConfirmation({ ...providers[1]!, accountCount: 2 })).toEqual({
			title: "Sign out of Gemini API key",
			body: "Removes all 2 stored logins for Gemini API key. Re-login keeps the account.",
			confirmLabel: "Sign out",
		});
	});
});
