import { expect, test } from "bun:test";
import { providerEnvKeys, providerEnvScrubPrefix } from "../provider-env.testkit";

test("scrubs SDK provider credentials whatever their name, keeps ordinary env", () => {
	const keys = providerEnvKeys({
		HF_TOKEN: "x",
		CORAL_SUBSCRIPTION_KEY: "x",
		ANTHROPIC_OAUTH_TOKEN: "x",
		NEW_PROVIDER_API_KEY: "x",
		PATH: "/usr/bin",
		HOME: "/home/u",
		PI_CODING_AGENT_DIR: "/tmp/a",
	});
	expect(keys.sort()).toEqual([
		"ANTHROPIC_OAUTH_TOKEN",
		"CORAL_SUBSCRIPTION_KEY",
		"HF_TOKEN",
		"NEW_PROVIDER_API_KEY",
	]);
});

test("scrub prefix is empty without keys, else one -u per key", () => {
	expect(providerEnvScrubPrefix([])).toBe("");
	expect(providerEnvScrubPrefix(["A", "B"])).toBe("env -u A -u B ");
});
