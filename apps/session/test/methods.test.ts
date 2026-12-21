/**
 * Unit tests for the web methods table (apps/session/methods.ts): model-role
 * registry scope and cancellation, default-role mutations that drive the live
 * thinking level, and setThinkingLevel validation.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Settings } from "@oh-my-pi/pi-coding-agent";
import { cfgModelRoleStorage, cfgModelTags } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import {
	defaultSessionModelPreset,
	findActiveModelPreset,
} from "@oh-my-pi/pi-coding-agent/config/model-presets";
import { conversationRows } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/conversation-rows";
import { setCompactionPresentation } from "@oh-my-pi/pi-coding-agent/session/compaction/presentation";
import { sessionConversationTree } from "@oh-my-pi/pi-coding-agent/session/conversation-tree";
import { ENVELOPE_MAX_BYTES } from "#lib/wire/callback-protocol";
import { TOOL_BRIEF_DESCRIPTION_CHARS } from "#lib/wire/protocol";
import type { DownloadManifestResult } from "../download-manifest";
import { createWebMethods } from "../methods";
import type { SessionEntry } from "../session-entry";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";

afterAll(cleanupTempDirs);

function webMethods() {
	return createWebMethods({
		sessionLocks: { change: (_target, run) => run() },
		settings: {} as never,
		authStorage: {} as never,
		collab: {} as never,
		broker: {} as never,
		// Clone-workspace deps (wake): unused by these rows, so inert doubles.
		materializeSession: async () => ({ alreadyPresent: true as const }),
		sessionsDir: "/tmp/fleet-test-sessions",
		cwd: "/tmp/fleet-test-cwd",
		hasCallbackPair: () => false,
	});
}

function methodsTable() {
	return webMethods().methods;
}

describe("model-role registry settings preserve scope and cancellation", () => {
	test("a cancelled default-model switch never overwrites a project assignment", async () => {
		const settings = Settings.isolated();
		cfgModelRoleStorage.override(settings, "project");
		settings.setProjectModelRole("default", "openai/previous:low");
		const selected = { provider: "openai", id: "selected" };
		const switches: unknown[] = [];
		const entry = {
			session: {
				settings,
				getAvailableModels: () => [selected],
				setModel: async (_model: unknown, _role: string, options: unknown) => {
					switches.push(options);
					return { switched: false };
				},
			},
		} as unknown as SessionEntry;
		await methodsTable().setModelRole!(entry, ["default", "openai", "selected", "inherit"]);
		expect(switches).toEqual([{ thinkingLevel: undefined, persist: false }]);
		expect(settings.getProjectModelRole("default")).toBe("openai/previous:low");
	});

	test("inherit omits baked thinking and writes a non-active role only in project scope", async () => {
		const settings = Settings.isolated();
		cfgModelRoleStorage.override(settings, "project");
		settings.setModelRole("smol", "openai/global:high");
		const selected = { provider: "openai", id: "selected" };
		const entry = {
			session: {
				settings,
				getAvailableModels: () => [selected],
				getRoleModelCycle: () => undefined,
			},
		} as unknown as SessionEntry;
		await methodsTable().setModelRole!(entry, ["smol", "openai", "selected", "inherit"]);
		expect(settings.getProjectModelRole("smol")).toBe("openai/selected");
		expect(settings.getModelRoleSource("smol")).toBe("project");
		settings.clearProjectModelRole("smol");
		expect(settings.getModelRole("smol")).toBe("openai/global:high");
	});

	test("clearing an active project role reveals and applies inherited global thinking", async () => {
		const settings = Settings.isolated();
		cfgModelRoleStorage.override(settings, "project");
		settings.setModelRole("smol", "openai/global:high");
		settings.setProjectModelRole("smol", "openai/project:low");
		const global = { provider: "openai", id: "global" };
		const project = { provider: "openai", id: "project" };
		const applied: unknown[] = [];
		const entry = {
			session: {
				settings,
				model: project,
				getAvailableModels: () => [global, project],
				getRoleModelCycle: () => ({ models: [{ role: "smol", model: project }], currentIndex: 0 }),
				applyRoleModel: async (value: unknown) => {
					applied.push(value);
				},
			},
		} as unknown as SessionEntry;
		await methodsTable().clearModelRole!(entry, ["smol"]);
		expect(settings.getProjectModelRole("smol")).toBeUndefined();
		expect(settings.getModelRole("smol")).toBe("openai/global:high");
		expect(applied).toEqual([
			{ role: "smol", model: global, thinkingLevel: "high", explicitThinkingLevel: true },
		]);
	});

	test("hiding a role keeps other registry tags and its assignment intact", async () => {
		const settings = Settings.isolated();
		settings.setModelRole("writer", "openai/selected");
		cfgModelTags.set(settings, { writer: { name: "Writer" }, smol: { name: "Fast" } });
		const entry = { session: { settings } } as unknown as SessionEntry;
		await methodsTable().setModelRoleHidden!(entry, ["writer", true]);
		expect(cfgModelTags.get(settings)).toEqual({
			writer: { name: "Writer", hidden: true },
			smol: { name: "Fast" },
		});
		expect(settings.getModelRole("writer")).toBe("openai/selected");
	});
});

interface StubModel {
	provider: string;
	id: string;
}

interface LiveEffortSession {
	settings: Settings;
	model: StubModel;
	thinkingLevel: string | undefined;
}

/**
 * Session double holding the SDK's live-effort contract: setModel switches the
 * model (persisting the role when asked) but keeps the current effort; only
 * setThinkingLevel and applyRoleModel's explicit selector change it.
 */
function liveEffortEntry(
	settings: Settings,
	models: StubModel[],
	live: { model: StubModel; thinkingLevel: string },
): { entry: SessionEntry; session: LiveEffortSession } {
	const session = {
		settings,
		model: live.model,
		thinkingLevel: live.thinkingLevel as string | undefined,
		getAvailableModels: () => models,
		getRoleModelCycle: () => ({
			models: [{ role: "default", model: session.model }],
			currentIndex: 0,
		}),
		setModel: async (model: StubModel) => {
			session.model = model;
			return { switched: true };
		},
		setThinkingLevel: (level: string | undefined) => {
			session.thinkingLevel = level;
		},
		applyRoleModel: async (resolved: {
			model: StubModel;
			thinkingLevel?: string;
			explicitThinkingLevel: boolean;
		}) => {
			session.model = resolved.model;
			if (resolved.explicitThinkingLevel && resolved.thinkingLevel !== undefined) {
				session.thinkingLevel = resolved.thinkingLevel;
			}
		},
	};
	return { entry: { session } as unknown as SessionEntry, session };
}

describe("default-role mutations drive the live thinking level", () => {
	const opus = { provider: "anthropic", id: "claude-opus-5-5" };

	test("assigning the default role applies its picked level to a session at another level", async () => {
		const { entry, session } = liveEffortEntry(Settings.isolated(), [opus], {
			model: opus,
			thinkingLevel: "max",
		});
		await methodsTable().setModelRole!(entry, ["default", "anthropic", "claude-opus-5-5", "high"]);
		expect(session.thinkingLevel).toBe("high");
	});

	test("assigning the default role with inherit keeps the live level", async () => {
		const { entry, session } = liveEffortEntry(Settings.isolated(), [opus], {
			model: opus,
			thinkingLevel: "max",
		});
		await methodsTable().setModelRole!(entry, [
			"default",
			"anthropic",
			"claude-opus-5-5",
			"inherit",
		]);
		expect(session.thinkingLevel).toBe("max");
	});

	test("clearing the active project default applies the revealed global level", async () => {
		const settings = Settings.isolated();
		cfgModelRoleStorage.override(settings, "project");
		settings.setModelRole("default", "openai/global:high");
		settings.setProjectModelRole("default", "openai/project:low");
		const global = { provider: "openai", id: "global" };
		const project = { provider: "openai", id: "project" };
		const { entry, session } = liveEffortEntry(settings, [global, project], {
			model: project,
			thinkingLevel: "low",
		});
		await methodsTable().clearModelRole!(entry, ["default"]);
		expect(session.model).toEqual(global);
		expect(session.thinkingLevel).toBe("high");
	});
});

describe("setThinkingLevel", () => {
	test("rejects a level the active model does not offer", async () => {
		const entry = {
			session: {
				model: { provider: "anthropic", id: "haiku" },
				getAvailableEffortSelectors: () => ["off", "low"],
				setThinkingLevel: () => {
					throw new Error("must not apply");
				},
			},
		} as unknown as SessionEntry;
		await expect(methodsTable().setThinkingLevel!(entry, ["high"])).rejects.toThrow(
			'Thinking "high" is not supported by anthropic/haiku. Supported: off, low.',
		);
	});
});

describe("getModelBrowser", () => {
	test("marks models without credentials as locked and leaves usable ones open", async () => {
		const usable = { provider: "anthropic", id: "opus", contextWindow: 1, reasoning: true };
		const locked = { provider: "openai", id: "gpt", contextWindow: 1, reasoning: false };
		const entry = {
			session: {
				settings: Settings.isolated(),
				scopedModels: [],
				modelRegistry: {
					awaitBackgroundRefresh: async () => {},
					getAll: () => [usable, locked],
					getAvailable: () => [usable],
				},
			},
		} as unknown as SessionEntry;
		const rows = (await methodsTable().getModelBrowser!(entry, [])) as Array<
			Record<string, unknown>
		>;
		expect(rows[0]).not.toHaveProperty("locked");
		expect(rows[1]!.locked).toBe("credentials");
	});

	test("carries each row's price: a card, a plan-included list price, a declared state", async () => {
		const cost = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
		const base = { contextWindow: 1, reasoning: false };
		const models = [
			{ provider: "a", id: "card", ...base, cost },
			{ provider: "a", id: "pass", ...base, cost, pricingStatus: "included" },
			{ provider: "a", id: "varies", ...base, pricingStatus: "variable" },
		];
		const entry = {
			session: {
				settings: Settings.isolated(),
				scopedModels: [],
				modelRegistry: {
					awaitBackgroundRefresh: async () => {},
					getAll: () => models,
					getAvailable: () => models,
				},
			},
		} as unknown as SessionEntry;
		const rows = (await methodsTable().getModelBrowser!(entry, [])) as Array<
			Record<string, unknown>
		>;
		expect(rows.map((row) => row.price)).toEqual([
			{ in: "3", out: "15" },
			{ in: "3", out: "15", included: true },
			{ status: "variable" },
		]);
	});

	test("marks only in-scope rows when the session has a model scope", async () => {
		const inScope = { provider: "anthropic", id: "opus", contextWindow: 1, reasoning: true };
		const outOfScope = { provider: "openai", id: "gpt", contextWindow: 1, reasoning: false };
		const registry = {
			awaitBackgroundRefresh: async () => {},
			getAll: () => [inScope, outOfScope],
			getAvailable: () => [inScope, outOfScope],
		};
		const entryWith = (scopedModels: unknown[]) =>
			({
				session: { settings: Settings.isolated(), scopedModels, modelRegistry: registry },
			}) as unknown as SessionEntry;

		const scoped = (await methodsTable().getModelBrowser!(
			entryWith([{ model: inScope }]),
			[],
		)) as Array<Record<string, unknown>>;
		expect(scoped[0]!.scoped).toBe(true);
		expect(scoped[1]).not.toHaveProperty("scoped");

		const unscoped = (await methodsTable().getModelBrowser!(entryWith([]), [])) as Array<
			Record<string, unknown>
		>;
		expect(unscoped[0]).not.toHaveProperty("scoped");
		expect(unscoped[1]).not.toHaveProperty("scoped");
	});

	test("carries each row's kind and marks a keyed non-chat model usable", async () => {
		const chat = { provider: "anthropic", id: "opus", contextWindow: 1, reasoning: true };
		const search = {
			provider: "web",
			id: "exa",
			kind: "search",
			contextWindow: 0,
			reasoning: false,
		};
		const asked: unknown[] = [];
		const entry = {
			session: {
				settings: Settings.isolated(),
				scopedModels: [],
				modelRegistry: {
					awaitBackgroundRefresh: async () => {},
					getAll: () => [chat, search],
					// Mirrors the registry: the chat-only default hides keyed non-chat models.
					getAvailable: (kind: unknown = "chat") => {
						asked.push(kind);
						return kind === "all" ? [chat, search] : [chat];
					},
				},
			},
		} as unknown as SessionEntry;
		const rows = (await methodsTable().getModelBrowser!(entry, [])) as Array<
			Record<string, unknown>
		>;
		expect(asked).toEqual(["all"]);
		expect(rows[0]!.kind).toBe("chat");
		expect(rows[1]!.kind).toBe("search");
		expect(rows[1]).not.toHaveProperty("locked");
	});

	test("pages a registry larger than one callback envelope, each page inside one", async () => {
		// A registry of discovered catalogs (6000+ models) runs past the 1 MiB cap even
		// as slim rows; the browser reads it in pages that each fit one envelope.
		const registry = Array.from({ length: 12_000 }, (_, i) => ({
			provider: `provider-${i % 40}`,
			id: `model-with-a-long-identifier-${i}`,
			contextWindow: 200_000,
			reasoning: true,
			thinking: { mode: "effort", efforts: ["low", "high"] },
			compat: { notes: "x".repeat(2_000) },
		}));
		const entry = {
			session: {
				settings: Settings.isolated(),
				scopedModels: [],
				modelRegistry: {
					awaitBackgroundRefresh: async () => {},
					getAll: () => registry,
					getAvailable: () => [],
				},
			},
		} as unknown as SessionEntry;
		const all = (await methodsTable().getModelBrowser!(entry, [])) as unknown[];
		expect(JSON.stringify(all).length).toBeGreaterThan(ENVELOPE_MAX_BYTES);
		const paged: unknown[] = [];
		let pages = 0;
		for (let from: number | undefined = 0; from !== undefined; pages++) {
			const page = (await methodsTable().getModelBrowser!(entry, [{ from }])) as {
				entries: unknown[];
				next?: number;
			};
			const answer = { type: "call_result", id: "x".repeat(36), ok: true, data: page };
			expect(Buffer.byteLength(JSON.stringify(answer), "utf8")).toBeLessThan(ENVELOPE_MAX_BYTES);
			paged.push(...page.entries);
			from = page.next;
		}
		expect(pages).toBeGreaterThan(1);
		expect(paged).toEqual(all);
	});

	test("rejects a page request without a non-negative integer start", async () => {
		const entry = {
			session: {
				settings: Settings.isolated(),
				scopedModels: [],
				modelRegistry: {
					awaitBackgroundRefresh: async () => {},
					getAll: () => [],
					getAvailable: () => [],
				},
			},
		} as unknown as SessionEntry;
		await expect(methodsTable().getModelBrowser!(entry, [{ from: -1 }])).rejects.toThrow("from");
		await expect(methodsTable().getModelBrowser!(entry, [{}])).rejects.toThrow("from");
	});
});

describe("getModelBrowser thinkingEfforts", () => {
	test("lists the model's own efforts in SDK order for reasoning models only", async () => {
		const reasoning = {
			provider: "anthropic",
			id: "opus",
			contextWindow: 1,
			reasoning: true,
			thinking: { mode: "effort", efforts: ["low", "medium", "high", "xhigh"] },
		};
		const plain = { provider: "openai", id: "gpt", contextWindow: 1, reasoning: false };
		// A non-reasoning model never offers efforts, even if stale metadata lists some.
		const stale = {
			provider: "openai",
			id: "old",
			contextWindow: 1,
			reasoning: false,
			thinking: { mode: "effort", efforts: ["low"] },
		};
		const entry = {
			session: {
				settings: Settings.isolated(),
				scopedModels: [],
				modelRegistry: {
					awaitBackgroundRefresh: async () => {},
					getAll: () => [reasoning, plain, stale],
					getAvailable: () => [reasoning, plain, stale],
				},
			},
		} as unknown as SessionEntry;
		const rows = (await methodsTable().getModelBrowser!(entry, [])) as Array<
			Record<string, unknown>
		>;
		expect(rows[0]!.thinkingEfforts).toEqual(["low", "medium", "high", "xhigh"]);
		expect(rows[1]).not.toHaveProperty("thinkingEfforts");
		expect(rows[2]).not.toHaveProperty("thinkingEfforts");
	});

	test("every emitted effort is a level setModelRole accepts", async () => {
		const efforts = ["minimal", "low", "medium", "high", "xhigh", "max"];
		const model = {
			provider: "a",
			id: "m",
			contextWindow: 1,
			reasoning: true,
			thinking: { mode: "effort", efforts },
		};
		const settings = Settings.isolated();
		const entry = {
			session: {
				settings,
				scopedModels: [],
				getAvailableModels: () => [model],
				setModel: async () => ({ switched: true }),
				setThinkingLevel: () => {},
				getRoleModelCycle: () => undefined,
				modelRegistry: {
					awaitBackgroundRefresh: async () => {},
					getAll: () => [model],
					getAvailable: () => [model],
				},
			},
		} as unknown as SessionEntry;
		const rows = (await methodsTable().getModelBrowser!(entry, [])) as Array<{
			thinkingEfforts?: string[];
		}>;
		expect(rows[0]!.thinkingEfforts).toEqual(efforts);
		for (const level of rows[0]!.thinkingEfforts!) {
			await methodsTable().setModelRole!(entry, ["smol", "a", "m", level]);
			expect(settings.getModelRole("smol")).toBe(`a/m:${level}`);
		}
	});
});

describe("getModelBrowser speeds", () => {
	test("lists the service-tier speeds each model realizes, and omits the field otherwise", async () => {
		// Families the SDK realizes service tiers for, and a provider without one.
		const openai = { provider: "openai", id: "gpt", contextWindow: 1, reasoning: false };
		const google = { provider: "google", id: "gemini", contextWindow: 1, reasoning: true };
		const anthropic = {
			provider: "anthropic",
			id: "opus",
			contextWindow: 1,
			reasoning: true,
			api: "anthropic-messages",
		};
		const plain = { provider: "local", id: "llama", contextWindow: 1, reasoning: false };
		const registry = [openai, google, anthropic, plain];
		const entry = {
			session: {
				settings: Settings.isolated(),
				scopedModels: [],
				modelRegistry: {
					awaitBackgroundRefresh: async () => {},
					getAll: () => registry,
					getAvailable: () => registry,
				},
			},
		} as unknown as SessionEntry;
		const rows = (await methodsTable().getModelBrowser!(entry, [])) as Array<{
			speeds?: string[];
		}>;
		// SDK order, abbreviations resolved by the server's own service-tier classifier.
		expect(rows[0]!.speeds).toEqual(["fast", "ultrafast", "slow", "std"]);
		expect(rows[1]!.speeds).toEqual(["fast", "slow", "std"]);
		expect(rows[2]!.speeds).toEqual(["fast", "std"]);
		expect(rows[3]).not.toHaveProperty("speeds");
	});
});

describe("switchModel with a thinking level", () => {
	const reasoning = {
		provider: "anthropic",
		id: "opus",
		name: "opus",
		contextWindow: 1,
		reasoning: true,
		thinking: { mode: "effort", efforts: ["low", "medium", "high"], defaultLevel: "medium" },
	};
	const plain = { provider: "openai", id: "gpt", name: "gpt", contextWindow: 1, reasoning: false };

	/** `current` is the session's level before the switch; a named level replaces it, none keeps it. */
	function switchEntry(current?: string) {
		const calls: Array<{ model: unknown; level: unknown }> = [];
		let configured = current;
		const entry = {
			session: {
				settings: Settings.isolated(),
				scopedModels: [],
				setModelTemporary: async (model: unknown, level: string | undefined) => {
					calls.push({ model, level });
					if (level !== undefined) configured = level;
					return true;
				},
				configuredThinkingLevel: () => configured,
				modelRegistry: {
					awaitBackgroundRefresh: async () => {},
					getAll: () => [reasoning, plain],
					getAvailable: () => [reasoning, plain],
				},
			},
		} as unknown as SessionEntry;
		return { entry, calls };
	}

	test("applies the model and the picked level in one session call", async () => {
		const { entry, calls } = switchEntry();
		const result = await methodsTable().switchModel!(entry, ["anthropic/opus", "high"]);
		expect(calls).toEqual([{ model: reasoning, level: "high" }]);
		expect(result).toEqual({ provider: "anthropic", id: "opus", thinkingLevel: "high" });
	});

	test("accepts auto and off, which every reasoning model offers", async () => {
		for (const level of ["auto", "off"]) {
			const { entry, calls } = switchEntry();
			await methodsTable().switchModel!(entry, ["anthropic/opus", level]);
			expect(calls[0]!.level).toBe(level);
		}
	});

	test("rejects a level the model lacks without switching", async () => {
		const { entry, calls } = switchEntry();
		await expect(methodsTable().switchModel!(entry, ["anthropic/opus", "max"])).rejects.toThrow(
			'Thinking "max" is not supported by anthropic/opus. Supported: auto, off, low, medium, high.',
		);
		// A model that does not reason offers no level, auto and off included.
		for (const level of ["low", "auto", "off"]) {
			await expect(methodsTable().switchModel!(entry, ["openai/gpt", level])).rejects.toThrow(
				"Supported: none.",
			);
		}
		expect(calls).toEqual([]);
	});

	test("without a level passes none, so the session keeps its own, and reports it", async () => {
		const { entry, calls } = switchEntry("high");
		const result = await methodsTable().switchModel!(entry, ["anthropic/opus"]);
		expect(calls).toEqual([{ model: reasoning, level: undefined }]);
		expect(result).toEqual({ provider: "anthropic", id: "opus", thinkingLevel: "high" });
	});

	test("a selector suffix names the level when the picker does not", async () => {
		const { entry, calls } = switchEntry("high");
		await methodsTable().switchModel!(entry, ["anthropic/opus:low"]);
		expect(calls[0]!.level).toBe("low");
	});
});

describe("getModelBrowser switch defaults", () => {
	test("carries the model default effort and effort map, and no role level", async () => {
		const reasoning = {
			provider: "anthropic",
			id: "opus",
			name: "opus",
			contextWindow: 1,
			reasoning: true,
			thinking: {
				mode: "effort",
				efforts: ["low", "medium", "high"],
				defaultLevel: "medium",
				effortMap: { xhigh: "high" },
			},
		};
		const other = {
			provider: "anthropic",
			id: "sonnet",
			name: "sonnet",
			contextWindow: 1,
			reasoning: true,
			thinking: { mode: "effort", efforts: ["low", "high"] },
		};
		const settings = Settings.isolated();
		settings.setModelRole("smol", "anthropic/opus:high");
		const entry = {
			session: {
				settings,
				scopedModels: [],
				modelRegistry: {
					awaitBackgroundRefresh: async () => {},
					getAll: () => [reasoning, other],
					getAvailable: () => [reasoning, other],
				},
			},
		} as unknown as SessionEntry;
		const rows = (await methodsTable().getModelBrowser!(entry, [])) as Array<
			Record<string, unknown>
		>;
		expect(rows[0]).toMatchObject({
			thinkingDefault: "medium",
			thinkingEffortMap: { xhigh: "high" },
		});
		// A bare switch keeps the session's level: the role's level is not offered as a default.
		expect(rows[0]).not.toHaveProperty("roleThinking");
		expect(rows[1]).not.toHaveProperty("thinkingEffortMap");
		expect(rows[1]).not.toHaveProperty("thinkingDefault");
	});
});

describe("getModelPresets", () => {
	test("lists contents with the owning layer and the SDK reason for a malformed preset", async () => {
		const agentDir = tempDir("omp-presets-agent-");
		const cwd = tempDir("omp-presets-cwd-");
		writeFileSync(
			join(agentDir, "config.yml"),
			`modelRoles:
  default: a/one
defaultThinkingLevel: high
modelPresets:
  base:
    modelRoles:
      default: a/one
      smol: a/small:low
    defaultThinkingLevel: high
  broken:
    modelRoles: nope
  shadowed:
    modelRoles:
      default: g/global
`,
		);
		mkdirSync(join(cwd, ".omp"), { recursive: true });
		writeFileSync(
			join(cwd, ".omp", "config.yml"),
			`modelPresets:
  team:
    modelRoles:
      default: p/proj
  shadowed:
    modelRoles:
      default: p/project
`,
		);
		const settings = await Settings.loadIsolated({ agentDir, cwd });
		const entry = { session: { settings } } as unknown as SessionEntry;
		const answer = (await methodsTable().getModelPresets!(entry, [])) as {
			names: string[];
			active?: string;
			presets: Array<Record<string, unknown>>;
		};
		expect(answer.names).toEqual(["base", "broken", "shadowed", "team"]);
		expect(answer.presets.map((p) => p.name)).toEqual(answer.names);
		const byName = Object.fromEntries(answer.presets.map((p) => [p.name as string, p]));
		expect(byName.base).toEqual({
			name: "base",
			source: "global",
			modelRoles: { default: "a/one", smol: "a/small:low" },
			defaultThinkingLevel: "high",
		});
		expect(byName.team).toEqual({
			name: "team",
			source: "project",
			modelRoles: { default: "p/proj" },
		});
		expect(byName.shadowed).toMatchObject({
			source: "project",
			modelRoles: { default: "p/project" },
		});
		expect(byName.broken).toEqual({
			name: "broken",
			source: "global",
			modelRoles: {},
			invalid: "`modelRoles` is missing or not a mapping",
		});
	});

	test("reports a runtime-layer preset as runtime", async () => {
		const settings = Settings.isolated({
			modelPresets: { live: { modelRoles: { default: "r/one" } } },
		});
		const entry = { session: { settings } } as unknown as SessionEntry;
		const answer = (await methodsTable().getModelPresets!(entry, [])) as {
			presets: Array<Record<string, unknown>>;
		};
		expect(answer.presets).toEqual([
			{ name: "live", source: "runtime", modelRoles: { default: "r/one" } },
		]);
	});
});

const PRESET_CONFIG = `defaultThinkingLevel: high
modelRoles:
  default: a/one
  smol: a/small
  slow: a/slow
modelPresets:
  fast:
    modelRoles:
      default: b/two
      smol: b/small
    defaultThinkingLevel: low
`;
const CONFIG_ROLES = { default: "a/one", smol: "a/small", slow: "a/slow" };
const PRESET_MODELS = ["a/one", "a/small", "a/slow", "b/two", "b/small"].map((selector) => {
	const [provider, id] = selector.split("/");
	return { provider, id, name: id };
});

/** Two session processes sharing one config.yml. */
async function presetProcesses() {
	const dir = tempDir("omp-presets-live-");
	writeFileSync(join(dir, "config.yml"), PRESET_CONFIG);
	const load = () => Settings.loadIsolated({ agentDir: dir, cwd: dir });
	return { settings: await load(), other: await load(), load };
}

/** A session on `settings` holding the preset switch and role-edit contracts it is driven through. */
function presetEntry(settings: Settings) {
	const live: { model?: StubModel; thinking?: string; persisted: unknown[] } = { persisted: [] };
	const session = {
		settings,
		get model() {
			return live.model;
		},
		scopedModels: [],
		scopedModelsFromSettings: false,
		getAvailableModels: () => PRESET_MODELS,
		getRoleModelCycle: () => undefined,
		modelRegistry: { hasConfiguredAuth: () => true, hasConcreteAuth: () => true },
		setModelPreset: (preset: Settings["sessionModelPreset"]) =>
			settings.setSessionModelPreset(preset),
		setModel: async (model: StubModel, _role: string, options?: { persist?: boolean }) => {
			live.model = model;
			live.persisted.push(options?.persist);
			return { switched: true };
		},
		setThinkingLevel: (level: string) => {
			live.thinking = level;
		},
	};
	return { entry: { session } as unknown as SessionEntry, live };
}

describe("model presets on a running session", () => {
	test("applying a preset switches this session and new sessions, never another running one", async () => {
		const { settings, other } = await presetProcesses();
		const { entry, live } = presetEntry(settings);

		expect(await methodsTable().applyModelPreset!(entry, ["fast"])).toEqual({
			applied: "fast",
			warnings: [],
		});
		expect(live.model?.id).toBe("two");
		expect(live.thinking).toBe("low");
		expect(settings.getModelRoles()).toEqual({
			...CONFIG_ROLES,
			default: "b/two",
			smol: "b/small",
		});
		expect(findActiveModelPreset(settings)).toBe("fast");

		await settings.flush();
		await other.reloadFromDisk();
		expect(other.getModelRoles()).toEqual(CONFIG_ROLES);
		expect(findActiveModelPreset(other)).toBeUndefined();
		expect(defaultSessionModelPreset(other)).toEqual({ preset: "fast" });
	});

	test("role edits on a preset stay in this session until it is saved", async () => {
		const { settings, load } = await presetProcesses();
		const { entry, live } = presetEntry(settings);
		await methodsTable().applyModelPreset!(entry, ["fast"]);

		await methodsTable().setModelRole!(entry, ["default", "a", "one", "high"]);
		await methodsTable().setModelRole!(entry, ["smol", "a", "small", "inherit"]);
		await methodsTable().clearModelRole!(entry, ["slow"]);

		expect(live.model?.id).toBe("one");
		expect(live.persisted).toEqual([false, false]);
		expect(settings.getModelRoles()).toEqual({ default: "a/one:high", smol: "a/small" });
		expect(findActiveModelPreset(settings)).toBeUndefined();
		await settings.flush();
		expect((await load()).getModelRoles()).toEqual(CONFIG_ROLES);

		await methodsTable().saveModelPreset!(entry, ["fast"]);
		expect(findActiveModelPreset(settings)).toBe("fast");
		await settings.flush();
		const fresh = await load();
		fresh.setSessionModelPreset({ preset: "fast" });
		expect(fresh.getModelRoles()).toEqual({ default: "a/one:high", smol: "a/small" });
	});

	test("clearing leaves the preset for the configured roles, and new sessions start on none", async () => {
		const { settings, other } = await presetProcesses();
		const { entry, live } = presetEntry(settings);
		await methodsTable().applyModelPreset!(entry, ["fast"]);

		const answer = (await methodsTable().clearModelPreset!(entry, [])) as {
			cleared: true;
			message: string;
			warning?: true;
		};
		expect(answer.cleared).toBe(true);
		expect(answer.warning).toBeUndefined();
		expect(answer.message).toStartWith("Left model preset; on config roles (a/one");
		expect(live.model?.id).toBe("one");
		expect(live.persisted).toEqual([false, false]);
		expect(settings.sessionModelPreset).toBeUndefined();
		expect(settings.getModelRoles()).toEqual(CONFIG_ROLES);

		await settings.flush();
		await other.reloadFromDisk();
		expect(defaultSessionModelPreset(other)).toBeUndefined();
	});

	test("the presets answer tells where the session stands: current, unsaved edits and the startup preset", async () => {
		const dir = tempDir("omp-presets-standing-");
		// `lean` unsets the slow role for sessions on it.
		writeFileSync(
			join(dir, "config.yml"),
			`${PRESET_CONFIG}  lean:\n    modelRoles:\n      default: a/one\n      slow: null\n`,
		);
		const settings = await Settings.loadIsolated({ agentDir: dir, cwd: dir });
		const { entry } = presetEntry(settings);
		const standing = async () => {
			const { presets, ...rest } = (await methodsTable().getModelPresets!(entry, [])) as Record<
				string,
				unknown
			> & { presets: unknown[] };
			return { presets, rest };
		};

		const before = await standing();
		expect(before.rest).toEqual({ names: ["fast", "lean"] });
		expect(before.presets[1]).toEqual({
			name: "lean",
			source: "global",
			modelRoles: { default: "a/one" },
			unsetRoles: ["slow"],
		});

		await methodsTable().applyModelPreset!(entry, ["fast"]);
		expect((await standing()).rest).toEqual({
			names: ["fast", "lean"],
			active: "fast",
			current: "fast",
			startup: "fast",
		});

		await methodsTable().setModelRole!(entry, ["smol", "a", "small", "inherit"]);
		await methodsTable().clearModelRole!(entry, ["slow"]);
		expect((await standing()).rest).toEqual({
			names: ["fast", "lean"],
			current: "fast",
			edited: true,
			startup: "fast",
			edits: { roles: { smol: "a/small", slow: null } },
		});
	});
});

/** Message-only transcript stub for the graph rows, oldest first on disk. */
function graphEntry() {
	const entries = [
		{
			type: "message",
			id: "u1",
			parentId: null,
			timestamp: "2026-01-01T00:00:00.000Z",
			message: { role: "user", content: "first question" },
		},
		{
			type: "message",
			id: "a1",
			parentId: "u1",
			timestamp: "2026-01-01T00:00:01.000Z",
			message: { role: "assistant", content: [{ type: "text", text: "first answer" }] },
		},
		{
			type: "message",
			id: "u2",
			parentId: "a1",
			timestamp: "2026-01-01T00:00:02.000Z",
			message: { role: "user", content: "second question" },
		},
	];
	const sessionManager = {
		getEntries: () => entries,
		getEntry: (id: string) => entries.find((entry) => entry.id === id),
		getLeafId: () => "u2",
		getLabel: () => undefined,
		getHeader: () => undefined,
	};
	const session = { sessionId: "sess-graph", sessionManager };
	return { entry: { handle: "s1", session } as unknown as SessionEntry };
}

describe("session graph rows", () => {
	test("getSessionGraph pages the transcript newest first and filters by kind", async () => {
		const { entry } = graphEntry();
		const methods = methodsTable();
		const page = (await methods.getSessionGraph!(entry, [{ limit: 2 }])) as {
			nodes: Array<{ id: string; type: string }>;
			hasMore: boolean;
			nextCursor: string | null;
		};
		expect(page.nodes.map((node) => node.id)).toEqual(["u2", "a1"]);
		expect(page.hasMore).toBe(true);
		expect(page.nextCursor).toEqual(expect.any(String));
		const users = (await methods.getSessionGraph!(entry, [{ filter: "user" }])) as {
			nodes: Array<{ id: string; type: string }>;
		};
		expect(users.nodes.map((node) => node.type)).toEqual(["user", "user"]);
	});

	test("getSessionGraph refuses a cursor that belongs to another filter", async () => {
		const { entry } = graphEntry();
		const methods = methodsTable();
		const page = (await methods.getSessionGraph!(entry, [{ limit: 1 }])) as {
			nextCursor: string;
		};
		await expect(
			methods.getSessionGraph!(entry, [{ limit: 1, filter: "user", cursor: page.nextCursor }]),
		).rejects.toThrow("stale or belongs to another query");
	});

	test("navigateTree refuses a selection whose revision is not the current one", async () => {
		const { entry } = graphEntry();
		const methods = methodsTable();
		await expect(
			methods.navigateTree!(entry, ["u1", { revision: "not-the-current-revision" }]),
		).rejects.toThrow("Graph selection is stale; reload and re-pick");
	});

	test("reanswerAsk is a mutating transcript reload, like navigateTree", () => {
		const web = webMethods();
		expect(web.methods.reanswerAsk).toBeFunction();
		expect(web.readOnly.reanswerAsk).toBeUndefined();
		expect(web.historyReload.reanswerAsk).toBe(true);
		expect(web.notReadyGated.reanswerAsk).toBeUndefined();
	});
});

/**
 * A session that forked at a1: one split and two branch ends, with `leafId` attached and `labels`
 * set on entries. `secondRoot` adds a conversation started over from before the first entry
 * (`SessionManager.resetLeaf`), so the branches part before any entry.
 */
function branchedGraphEntry(
	leafId = "a2",
	labels: Readonly<Record<string, string>> = {},
	secondRoot = false,
) {
	const entries = [
		{
			type: "message",
			id: "u1",
			parentId: null,
			timestamp: "2026-01-01T00:00:00.000Z",
			message: { role: "user", content: "first question" },
		},
		{
			type: "message",
			id: "a1",
			parentId: "u1",
			timestamp: "2026-01-01T00:00:01.000Z",
			message: { role: "assistant", content: [{ type: "text", text: "first answer" }] },
		},
		{
			type: "message",
			id: "u2",
			parentId: "a1",
			timestamp: "2026-01-01T00:00:02.000Z",
			message: { role: "user", content: "second question" },
		},
		{
			type: "message",
			id: "a2",
			parentId: "u2",
			timestamp: "2026-01-01T00:00:03.000Z",
			message: { role: "assistant", content: [{ type: "text", text: "second answer" }] },
		},
		{
			type: "message",
			id: "u3",
			parentId: "a1",
			timestamp: "2026-01-01T00:00:04.000Z",
			message: { role: "user", content: "another question" },
		},
		{
			type: "message",
			id: "a3",
			parentId: "u3",
			timestamp: "2026-01-01T00:00:05.000Z",
			message: { role: "assistant", content: [{ type: "text", text: "another answer" }] },
		},
		...(secondRoot
			? [
					{
						type: "message",
						id: "u4",
						parentId: null,
						timestamp: "2026-01-01T00:00:06.000Z",
						message: { role: "user", content: "fresh start" },
					},
					{
						type: "message",
						id: "a4",
						parentId: "u4",
						timestamp: "2026-01-01T00:00:07.000Z",
						message: { role: "assistant", content: [{ type: "text", text: "fresh answer" }] },
					},
				]
			: []),
	];
	interface StubTreeNode {
		entry: (typeof entries)[number];
		children: StubTreeNode[];
	}
	const treeOf = (entry: (typeof entries)[number]): StubTreeNode => ({
		entry,
		children: entries.filter((child) => child.parentId === entry.id).map(treeOf),
	});
	const roots = entries.filter((entry) => entry.parentId === null).map(treeOf);
	const sessionManager = {
		getEntries: () => entries,
		getTree: () => roots,
		getEntry: (id: string) => entries.find((entry) => entry.id === id),
		getLeafId: () => leafId,
		getLabel: (id: string) => labels[id],
		getHeader: () => undefined,
	};
	const session = { sessionId: "sess-branches", sessionManager };
	return { entry: { handle: "s1", session } as unknown as SessionEntry, roots };
}

interface BranchRowView {
	kind: string;
	at?: string;
	keys: string[];
	entryLabel?: string;
}

/** Every row stands on a defined entry, each entry once. */
function expectRowsOnUniqueEntries(rows: BranchRowView[]): void {
	const ats = rows.map((row) => row.at);
	expect(ats.every((at) => typeof at === "string")).toBe(true);
	expect(new Set(ats).size).toBe(ats.length);
}

describe("session branch rows", () => {
	test("getSessionBranches lays out the split and both branch ends, marking the current path", async () => {
		const { entry } = branchedGraphEntry();
		const page = (await methodsTable().getSessionBranches!(entry, [])) as {
			leafId: string;
			rows: Array<{
				kind: string;
				label: string;
				current: boolean;
				shape: { cells: string[] };
			}>;
		};
		expect(page.leafId).toBe("a2");
		expect(page.rows.map(({ kind, label, current }) => ({ kind, label, current }))).toEqual([
			{ kind: "split", label: "after “first question”", current: true },
			{ kind: "leaf", label: "another question", current: false },
			{ kind: "leaf", label: "second question", current: true },
		]);
		expect(page.rows[0]?.shape.cells).toEqual(["node", "corner"]);
	});

	test("a leaf folded into its split is that split's branch end", async () => {
		const { entry } = branchedGraphEntry("a1");
		const page = (await methodsTable().getSessionBranches!(entry, [])) as {
			rows: Array<{ kind: string; keys: string[]; current: boolean }>;
		};
		expect(page.rows[0]).toMatchObject({ kind: "split", keys: ["a1"], current: true });
		expectRowsOnUniqueEntries(page.rows as BranchRowView[]);
		const web = webMethods();
		expect(web.readOnly.getSessionBranches).toBe(true);
		expect(web.historyReload.getSessionBranches).toBeUndefined();
	});

	test("a row carries the label set on its entry, and only then", async () => {
		const { entry } = branchedGraphEntry("a2", { a3: "checkpoint" });
		const page = (await methodsTable().getSessionBranches!(entry, [])) as {
			rows: BranchRowView[];
		};
		expectRowsOnUniqueEntries(page.rows);
		expect(page.rows.map(({ kind, at, entryLabel }) => ({ kind, at, entryLabel }))).toEqual([
			{ kind: "split", at: "a1", entryLabel: undefined },
			{ kind: "leaf", at: "a3", entryLabel: "checkpoint" },
			{ kind: "leaf", at: "a2", entryLabel: undefined },
		]);
		expect(page.rows.filter((row) => Object.hasOwn(row, "entryLabel"))).toHaveLength(1);
	});

	test("a split before any entry (several roots) is dropped: it has nothing to switch to", async () => {
		const { entry, roots } = branchedGraphEntry("a2", {}, true);
		const tree = sessionConversationTree(roots, "a2");
		// The SDK's rows hold the split where the roots part, standing on no entry.
		expect(tree ? conversationRows(tree, true).some((row) => row.at === undefined) : false).toBe(
			true,
		);
		const page = (await methodsTable().getSessionBranches!(entry, [])) as {
			rows: BranchRowView[];
		};
		expectRowsOnUniqueEntries(page.rows);
		expect(page.rows.map((row) => row.at).toSorted()).toEqual(["a1", "a2", "a3", "a4"]);
	});
});

describe("transcript-rewriting rows", () => {
	// One table set for both rows: the rewrite classification and the compaction gate.
	// The broker records the compacting flag each state broadcast publishes (daemon-broker:
	// a blocking or a background compaction).
	const broadcasts: boolean[] = [];
	const tables = createWebMethods({
		sessionLocks: { change: (_target, run) => run() },
		settings: {} as never,
		authStorage: {} as never,
		collab: {} as never,
		broker: {
			broadcastState: async (entry: SessionEntry) => {
				broadcasts.push(
					entry.session.isCompacting || entry.session.isBackgroundCompacting === true,
				);
			},
		} as never,
		materializeSession: async () => ({ alreadyPresent: true as const }),
		sessionsDir: "/tmp/fleet-test-sessions",
		cwd: "/tmp/fleet-test-cwd",
		hasCallbackPair: () => false,
	});

	test("every row that rewrites the transcript resyncs history (HISTORY_RELOAD)", () => {
		// The browser only follows a rewrite through the history resync, so each
		// rewriting row must be in the table: shake and dropImages were not.
		for (const name of ["compactEx", "shake", "dropImages", "handoff", "clearSession"] as const) {
			expect(tables.historyReload[name]).toBe(true);
		}
	});

	test("compact is not a second compaction path; compactEx refuses while no model is selected", async () => {
		// The raw `compact` row bypassed the eligibility gate that compactEx and
		// the Compact… dialog enforce. Only the gated compactEx remains.
		const compacts: unknown[] = [];
		const session = {
			settings: Settings.isolated(),
			model: undefined,
			isStreaming: false,
			hasPostPromptWork: false,
			isCompacting: false,
			compact: async (...args: unknown[]) => {
				compacts.push(args);
				return {};
			},
		};
		const entry = { session } as unknown as SessionEntry;
		expect(Object.hasOwn(tables.methods, "compact")).toBe(false);
		const outcome = (await tables.methods.compactEx!(entry, [{ mode: "soft" }])) as {
			ok: boolean;
			failureKind?: string;
		};
		expect(outcome.ok).toBe(false);
		expect(outcome.failureKind).toBe("unavailable");
		expect(compacts).toEqual([]);
	});

	test("compactEx without a mode leaves method choice to the configured order; an explicit mode is kept", async () => {
		// Bare /compact used to be forced to soft, skipping a remote-first
		// compaction.methodOrder that the SDK's own /compact honours.
		const compacts: Array<[unknown, unknown]> = [];
		const session = {
			settings: Settings.isolated(),
			model: { api: "openai-completions", provider: "openai", input: ["text"], compat: {} },
			isStreaming: false,
			hasPostPromptWork: false,
			isCompacting: false,
			compact: async (instructions: unknown, options: unknown) => {
				compacts.push([instructions, options]);
				// The SDK names the method that ran on its result; a Spotlight or shake pass commits no
				// compaction entry to read it from.
				const result = { summary: "s", firstKeptEntryId: "e1" };
				setCompactionPresentation(result, { method: "spotlight" });
				return result;
			},
			getContextUsage: () => undefined,
			getContextBreakdown: () => undefined,
		};
		const entry = { session } as unknown as SessionEntry;
		const bare = (await tables.methods.compactEx!(entry, [{ instructions: "focus" }])) as {
			ok: boolean;
			data?: { mode?: string; appliedMethod?: string };
		};
		expect(bare.ok).toBe(true);
		expect(bare.data?.mode).toBeUndefined();
		expect(bare.data?.appliedMethod).toBe("spotlight");
		await tables.methods.compactEx!(entry, [{ mode: "soft" }]);
		const unknown = (await tables.methods.compactEx!(entry, [{ mode: "bogus" }])) as {
			ok: boolean;
			failureKind?: string;
		};
		expect(compacts).toEqual([
			["focus", {}],
			[undefined, { mode: "soft" }],
		]);
		expect(unknown).toMatchObject({ ok: false, failureKind: "invalid_request" });
	});

	test("compactEx publishes the compacting state while the run is still in flight", async () => {
		// The post-call state broadcast only lands after the run settles, so
		// without a start broadcast browsers never saw compaction in progress.
		const settle = Promise.withResolvers<void>();
		const session = {
			settings: Settings.isolated(),
			model: { api: "openai-completions", provider: "openai", input: ["text"], compat: {} },
			isStreaming: false,
			hasPostPromptWork: false,
			isCompacting: false,
			isBackgroundCompacting: false,
			compact: async () => {
				session.isCompacting = true;
				await settle.promise;
				session.isCompacting = false;
				return { summary: "s", firstKeptEntryId: "e1" };
			},
			getContextUsage: () => undefined,
			getContextBreakdown: () => undefined,
			sessionManager: { getBranch: () => [] },
		};
		const entry = { session } as unknown as SessionEntry;
		broadcasts.length = 0;
		const compacting = tables.methods.compactEx!(entry, [{}]);
		await Promise.resolve();
		expect(broadcasts).toEqual([true]);
		settle.resolve();
		await compacting;
	});

	test("handoff runs the SDK's background `/compact handoff` and publishes it while in flight", async () => {
		// SDK 19 replaced session.handoff(focus) with compact(focus, { mode: "handoff" }), which
		// raises isBackgroundCompacting (not isCompacting) before its first await.
		const settle = Promise.withResolvers<void>();
		const calls: unknown[][] = [];
		const session = {
			isCompacting: false,
			isBackgroundCompacting: false,
			compact: async (...args: unknown[]) => {
				calls.push(args);
				session.isBackgroundCompacting = true;
				await settle.promise;
				session.isBackgroundCompacting = false;
				return { summary: "## Goal\nship it", firstKeptEntryId: "e1", tokensBefore: 10 };
			},
		};
		const entry = { session } as unknown as SessionEntry;
		broadcasts.length = 0;
		const handingOff = tables.methods.handoff!(entry, ["focus on the api"]);
		expect(calls).toEqual([["focus on the api", { mode: "handoff" }]]);
		expect(broadcasts).toEqual([true]);
		settle.resolve();
		// The answer keeps the `{ document }` shape browsers read for the success notice.
		expect(await handingOff).toEqual({ document: "## Goal\nship it" });
	});

	test("a failed handoff republishes the cleared compacting state", async () => {
		// A thrown call skips the post-mutation resync; without this the browser
		// kept "Compaction in progress…" up after the failure.
		const session = {
			isCompacting: false,
			isBackgroundCompacting: false,
			compact: async () => {
				session.isBackgroundCompacting = true;
				await Promise.resolve();
				session.isBackgroundCompacting = false;
				throw new Error("Handoff generation produced no content");
			},
		};
		const entry = { session } as unknown as SessionEntry;
		broadcasts.length = 0;
		await expect(tables.methods.handoff!(entry, [undefined])).rejects.toThrow(
			"Handoff generation produced no content",
		);
		expect(broadcasts).toEqual([true, false]);
	});
});

function btwEntry(artifactsDir: string | null): SessionEntry {
	const sessionManager = { getArtifactsDir: () => artifactsDir };
	const session = { sessionId: "sess-btw", sessionManager };
	return { handle: "s1", session } as unknown as SessionEntry;
}

describe("download manifest BTW history", () => {
	test("BTW records under the session's artifacts dir are listed and marked included", async () => {
		const artifactsDir = tempDir("omp-methods-btw-artifacts-");
		const scopeDir = join(artifactsDir, "btw-history", "sessions", "sess-btw");
		mkdirSync(scopeDir, { recursive: true });
		writeFileSync(join(scopeDir, "rec.json"), "{}");
		const manifest = (await methodsTable().downloadManifest!(btwEntry(artifactsDir), [
			{ includeAdvisor: false, includeBtw: true, includeWorkers: false },
		])) as DownloadManifestResult;
		expect(manifest).toMatchObject({ btwIncluded: true });
		expect(manifest.files).toContainEqual(
			expect.objectContaining({ name: "btw-history/rec.json", kind: "btw" }),
		);
		expect(manifest.warnings).not.toContain(
			"BTW history location is unavailable; no BTW history can be included.",
		);
	});

	test("a session with no artifacts dir omits BTW with a warning instead of failing", async () => {
		const manifest = (await methodsTable().downloadManifest!(btwEntry(null), [
			{ includeAdvisor: false, includeBtw: true, includeWorkers: false },
		])) as DownloadManifestResult;
		expect(manifest).toMatchObject({ btwIncluded: false });
		expect(manifest.warnings).toContain(
			"BTW history location is unavailable; no BTW history can be included.",
		);
	});

	test("an artifacts dir with no BTW scope directory lists nothing and does not throw", async () => {
		const artifactsDir = tempDir("omp-methods-btw-empty-");
		const manifest = (await methodsTable().downloadManifest!(btwEntry(artifactsDir), [
			{ includeAdvisor: false, includeBtw: true, includeWorkers: false },
		])) as DownloadManifestResult;
		expect(manifest).toMatchObject({ btwIncluded: false });
		expect(manifest.files.filter((file) => file.kind === "btw")).toEqual([]);
	});
});

describe("READ_ONLY classification", () => {
	// Methods that change session state, write to disk, or start model work. Every
	// other method must be classified read-only so a call does not trigger a state resync.
	const MUTATING: Record<string, true> = {
		abort: true,
		abortBash: true,
		abortCompaction: true,
		abortEval: true,
		advisorConfigure: true,
		addNamedSecret: true,
		annotationCompose: true,
		annotationCreate: true,
		annotationRemove: true,
		applyModelPreset: true,
		bash: true,
		btwCancel: true,
		btwFollowUp: true,
		btwInject: true,
		btwStart: true,
		cancelJob: true,
		cancelPendingColdCompaction: true,
		cancelScheduledPrompt: true,
		clearModelPreset: true,
		clearModelRole: true,
		clearQueue: true,
		deleteManagedSkill: true,
		deleteModelPreset: true,
		dropImages: true,
		downloadHandoffBrief: true,
		exportDownload: true,
		followUp: true,
		freshSession: true,
		gitCommit: true,
		gitStage: true,
		gitStageHunks: true,
		gitUnstage: true,
		goalBudget: true,
		goalCreate: true,
		goalDrop: true,
		goalPause: true,
		goalReplace: true,
		goalResume: true,
		guidedGoal: true,
		login: true,
		loopCancel: true,
		loopPause: true,
		loopResume: true,
		loopStart: true,
		mcpAdd: true,
		mcpDisable: true,
		mcpEnable: true,
		mcpOAuthRevoke: true,
		mcpReconnect: true,
		mcpRemove: true,
		mcpUpdate: true,
		planDecide: true,
		planGet: true,
		planReopen: true,
		popLastQueuedMessage: true,
		predictNextMessage: true,
		prompt: true,
		python: true,
		queueCommand: true,
		queueCompaction: true,
		reloadIntegrations: true,
		removeNamedSecret: true,
		resumeAgent: true,
		resumeDelete: true,
		resumeQueue: true,
		retry: true,
		runQueuedCommandNow: true,
		runQueuedNow: true,
		saveModelPreset: true,
		savePasteFile: true,
		setAutoCompaction: true,
		setAutoRetry: true,
		setFastMode: true,
		setModelRole: true,
		setModelRoleHidden: true,
		setPlanModeState: true,
		setPreciseModeState: true,
		setSamplingOverride: true,
		setUltrafastMode: true,
		setPluginEnabled: true,
		setPluginFeatures: true,
		setPluginSetting: true,
		setSetting: true,
		setSkillEnabled: true,
		setTaskModel: true,
		setThinkingLevel: true,
		signOutProvider: true,
		shake: true,
		steer: true,
		steerAside: true,
		subagentAbort: true,
		subagentSteer: true,
		switchModel: true,
		takeQueued: true,
		takeQueuedCommand: true,
		terminalAttach: true,
		terminalClose: true,
		terminalInput: true,
		terminalOpen: true,
		terminalResize: true,
		todoApply: true,
		todoImport: true,
		unsetSetting: true,
		vibeKill: true,
		vibeKillAll: true,
		vibeRehydrate: true,
		vibeSend: true,
		vibeSetMode: true,
		vibeSpawn: true,
		vibeWait: true,
		workerList: true,
		workerPark: true,
		workerRevive: true,
	};

	test("every method is classified read-only, name-only, history-reload, or mutating", () => {
		const web = webMethods();
		const unclassified = Object.keys(web.methods).filter(
			(name) =>
				!(name in web.readOnly) &&
				!(name in web.nameOnly) &&
				!(name in web.historyReload) &&
				!(name in MUTATING),
		);
		expect(unclassified).toEqual([]);
	});

	test("READ_ONLY and the mutating list name real methods, never the same one", () => {
		const web = webMethods();
		expect(Object.keys(web.readOnly).filter((name) => !(name in web.methods))).toEqual([]);
		expect(Object.keys(MUTATING).filter((name) => !(name in web.methods))).toEqual([]);
		expect(Object.keys(MUTATING).filter((name) => name in web.readOnly)).toEqual([]);
	});

	test("steerAside answers a message for the main session, so it is a readiness-gated mutation", () => {
		const web = webMethods();
		expect(web.notReadyGated).toHaveProperty("steerAside");
		expect(web.readOnly).not.toHaveProperty("steerAside");
	});

	test("btwInject sends a message to the main session, so it is a readiness-gated mutation", () => {
		const web = webMethods();
		expect(web.notReadyGated).toHaveProperty("btwInject");
		expect(web.readOnly).not.toHaveProperty("btwInject");
	});

	test("cancelPendingColdCompaction answers with the SDK verdict and never broadcasts as read-only", async () => {
		let cancellations = 0;
		const entry = {
			session: {
				cancelPendingColdCompaction: () => {
					cancellations++;
					return true;
				},
			},
		} as unknown as SessionEntry;
		const web = webMethods();
		expect(web.readOnly).not.toHaveProperty("cancelPendingColdCompaction");
		expect(await web.methods.cancelPendingColdCompaction!(entry, [])).toEqual({
			cancelled: true,
		});
		expect(cancellations).toBe(1);
	});

	test("resumeAgent continues the session and is readiness-gated like prompting", async () => {
		let resumes = 0;
		const entry = {
			session: {
				resume: async () => {
					resumes += 1;
				},
			},
		} as unknown as SessionEntry;
		await methodsTable().resumeAgent!(entry, ["."]);
		expect(resumes).toBe(1);
		const web = webMethods();
		expect(web.methods.resumeAgent).toBeFunction();
		expect(web.notReadyGated.resumeAgent).toBe(true);
		expect(web.readOnly.resumeAgent).toBeUndefined();
	});

	test("getToolSchemas answers the live tool list on demand", async () => {
		const tools = [
			{ name: "read", description: "Read a file", parameters: { type: "object", properties: {} } },
		];
		const entry = { session: { agent: { state: { tools } } } } as unknown as SessionEntry;
		const result = (await methodsTable().getToolSchemas!(entry, [])) as Array<{
			name: string;
			description: string;
		}>;
		expect(result.map((t) => [t.name, t.description])).toEqual([["read", "Read a file"]]);
	});

	test("getToolSchemas with brief answers names and cut descriptions, no schemas", async () => {
		const tools = [
			{
				name: "read",
				description: "r".repeat(500),
				parameters: { type: "object", properties: { path: { type: "string" } } },
				examples: [{ title: "x" }],
			},
		];
		const entry = { session: { agent: { state: { tools } } } } as unknown as SessionEntry;
		const result = await methodsTable().getToolSchemas!(entry, [{ brief: true }]);
		expect(result).toEqual([
			{ name: "read", description: "r".repeat(TOOL_BRIEF_DESCRIPTION_CHARS) },
		]);
	});
});
