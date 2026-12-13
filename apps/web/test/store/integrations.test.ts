import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type {
	ManagedSkillSummary,
	ManagedSkillsState,
	McpReplacedServer,
	McpServerSummary,
	SkillSummary,
} from "#lib/wire/protocol";
import {
	cancelDangerConfirm,
	confirmDangerConfirm,
	dangerConfirm,
} from "../../prompt/danger-confirm";
import * as transport from "../../store/transport";

// The transport is mocked; the store module is imported after the mock so it binds to it.
let handler: (method: string, args: unknown) => Promise<unknown> = async () => undefined;
const originalTransport = { ...transport };
mock.module("../../store/transport", () => ({
	...originalTransport,
	call: (method: string, args: unknown) => handler(method, args),
}));

afterAll(() => {
	// mock.restore() leaves module mocks installed; reinstall the real exports for later files.
	mock.module("../../store/transport", () => originalTransport);
});

const integrations = await import("../../store/integrations");
const { createIntegrationState } = await import("../../store/slices/integrations");
const { setState, state } = await import("../../state");
const { restoreBrowserGlobals, setBrowserGlobal } = await import("../web.testkit");

const skill = (name: string, enabled: boolean): SkillSummary => ({
	name,
	description: `${name} skill`,
	source: "OMP (project)",
	path: `/repo/.omp/skills/${name}/SKILL.md`,
	enabled,
	hidden: false,
});

const learned = (name: string): ManagedSkillSummary => ({
	name,
	description: `${name} learned skill`,
	path: `/home/u/.omp/agent/managed-skills/${name}/SKILL.md`,
	provenance: {
		generator: "learn",
		created: "2026-12-01T00:00:00.000Z",
		updated: "2026-12-02T00:00:00.000Z",
		sessions: ["sess_1"],
		projects: ["/repo/one"],
	},
});

const managedState = (skills: ManagedSkillSummary[]): ManagedSkillsState => ({
	root: "/home/u/.omp/agent/managed-skills",
	skills,
});

const server = (name: string, enabled: boolean): McpServerSummary => ({
	name,
	transport: "stdio",
	status: enabled ? "connected" : "disabled",
	enabled,
	scope: "project",
	writable: true,
	command: "npx",
	auth: "none",
});

const mcpState = (servers: McpServerSummary[]) => ({
	servers,
	paths: { user: "/u/mcp.json", project: "/p/mcp.json" },
	projectConfigEnabled: true,
});

beforeEach(() => {
	setState("integrations", createIntegrationState());
	setState("integrations", {
		skills: [skill("pdf", true), skill("changelog", false)],
		mcpServers: [server("filesystem", true), server("postgres", false)],
	});
});

afterEach(() => {
	setState("integrations", createIntegrationState());
});

describe("skill switch", () => {
	test("flips at once and keeps the authoritative reply", async () => {
		let release!: () => void;
		handler = (method) => {
			expect(method).toBe("setSkillEnabled");
			return new Promise((resolve) => {
				release = () =>
					resolve({ skills: [skill("pdf", false), skill("changelog", false)], warnings: [] });
			});
		};
		integrations.setSkillEnabled("pdf", false);
		expect(state.integrations.skills[0].enabled).toBe(false);
		expect(integrations.extensionBusy("skill", "pdf")).toBe(true);
		release();
		await Bun.sleep(0);
		expect(state.integrations.skills.map((s) => s.enabled)).toEqual([false, false]);
		expect(integrations.extensionBusy("skill", "pdf")).toBe(false);
	});

	test("a failed write reverts the switch and shows the error", async () => {
		handler = async () => {
			throw new Error("settings file is read-only");
		};
		integrations.setSkillEnabled("changelog", true);
		expect(state.integrations.skills[1].enabled).toBe(true);
		await Bun.sleep(0);
		expect(state.integrations.skills[1].enabled).toBe(false);
		expect(integrations.skillsError()).toBe("settings file is read-only");
		expect(integrations.extensionBusy("skill", "changelog")).toBe(false);
	});
});

describe("learned skills", () => {
	let savedToasts: typeof state.toasts = [];
	beforeEach(() => {
		savedToasts = [...state.toasts];
		setBrowserGlobal("window", { setTimeout: () => 0 } as unknown as Window & typeof globalThis);
	});
	afterEach(() => {
		cancelDangerConfirm();
		setState("toasts", savedToasts);
		restoreBrowserGlobals();
	});

	test("refresh lists the managed skills and their root", async () => {
		handler = async (method) => {
			expect(method).toBe("getManagedSkills");
			return managedState([learned("pdf-helper")]);
		};
		integrations.refreshManagedSkills();
		expect(integrations.managedSkillsLoading()).toBe(true);
		await Bun.sleep(0);
		expect(integrations.managedSkills().map((skill) => skill.name)).toEqual(["pdf-helper"]);
		expect(integrations.managedSkillsRoot()).toBe("/home/u/.omp/agent/managed-skills");
		expect(integrations.managedSkillsLoading()).toBe(false);
		expect(integrations.managedSkillsError()).toBeNull();
	});

	test("a failed refresh shows why and leaves the listing alone", async () => {
		setState("integrations", "managedSkills", [learned("pdf-helper")]);
		handler = async () => {
			throw new Error("managed skills are unreadable");
		};
		integrations.refreshManagedSkills();
		await Bun.sleep(0);
		expect(integrations.managedSkillsError()).toBe("managed skills are unreadable");
		expect(integrations.managedSkills().map((skill) => skill.name)).toEqual(["pdf-helper"]);
		expect(integrations.managedSkillsLoading()).toBe(false);
	});

	test("forget confirms, deletes the skill, and applies the new learned and skill lists", async () => {
		let managed = [learned("drop-me"), learned("keep-me")];
		let discovered = [skill("drop-me", true), skill("keep-me", true)];
		handler = async (method, args) => {
			if (method === "deleteManagedSkill") {
				expect(args).toEqual(["drop-me"]);
				managed = managed.filter((entry) => entry.name !== "drop-me");
				discovered = [skill("keep-me", true)];
				return managedState(managed);
			}
			if (method === "getSkillsState") return { skills: discovered, warnings: [] };
			throw new Error(`unexpected ${method}`);
		};
		setState("integrations", {
			managedSkills: managed,
			managedSkillsRoot: "/home/u/.omp/agent/managed-skills",
			skills: discovered,
		});
		integrations.forgetLearnedSkill("drop-me");
		expect(dangerConfirm()).toMatchObject({
			title: 'Forget learned skill "drop-me"?',
			confirmLabel: "Forget skill",
		});
		confirmDangerConfirm();
		await Bun.sleep(0);
		expect(integrations.managedSkills().map((entry) => entry.name)).toEqual(["keep-me"]);
		expect(integrations.skills().map((entry) => entry.name)).toEqual(["keep-me"]);
		expect(integrations.extensionBusy("skill", "drop-me")).toBe(false);
		expect(integrations.managedSkillsError()).toBeNull();
	});

	test("a refused forget keeps the skill and shows the error", async () => {
		const managed = [learned("drop-me")];
		handler = async () => {
			throw new Error('Managed skill "drop-me" does not exist.');
		};
		setState("integrations", { managedSkills: managed });
		integrations.forgetLearnedSkill("drop-me");
		confirmDangerConfirm();
		await Bun.sleep(0);
		expect(integrations.managedSkills()).toEqual(managed);
		expect(integrations.managedSkillsError()).toBe('Managed skill "drop-me" does not exist.');
		expect(integrations.extensionBusy("skill", "drop-me")).toBe(false);
	});
});

describe("MCP switch", () => {
	test("a refused result reverts the switch and shows the error", async () => {
		handler = async (method) => {
			if (method === "getMcpState")
				return mcpState([server("filesystem", true), server("postgres", false)]);
			return { ok: false, detail: "mcp.json is not writable" };
		};
		integrations.setMcpServerEnabled("postgres", true);
		expect(state.integrations.mcpServers[1].enabled).toBe(true);
		await Bun.sleep(0);
		expect(state.integrations.mcpServers[1].enabled).toBe(false);
		expect(integrations.mcpError()).toBe("mcp.json is not writable");
	});

	test("a thrown error reverts the switch", async () => {
		handler = async (method) => {
			if (method === "getMcpState")
				return mcpState([server("filesystem", true), server("postgres", false)]);
			throw new Error("session unreachable");
		};
		integrations.setMcpServerEnabled("filesystem", false);
		expect(state.integrations.mcpServers[0].enabled).toBe(false);
		await Bun.sleep(0);
		expect(state.integrations.mcpServers[0].enabled).toBe(true);
		expect(integrations.mcpError()).toBe("session unreachable");
	});
});

describe("servers a built-in replaces", () => {
	const kernel: McpReplacedServer = {
		name: "kernel",
		reason: "eval already runs JavaScript in a persistent kernel",
		path: "/home/u/.codex/config.toml",
		provider: "OpenAI Codex",
	};
	// A successful action toasts, and toasts dismiss through window.setTimeout. The toast lands in
	// the shared store, so each test hands back the toasts it found.
	let savedToasts: typeof state.toasts = [];
	beforeEach(() => {
		savedToasts = [...state.toasts];
		setBrowserGlobal("window", { setTimeout: () => 0 } as unknown as Window & typeof globalThis);
	});
	afterEach(() => {
		setState("toasts", savedToasts);
		restoreBrowserGlobals();
	});

	test("Connect anyway enables a server only the replaced list holds, then lists it connected", async () => {
		const calls: Array<[string, unknown]> = [];
		let replaced = [kernel];
		let servers = [server("filesystem", true)];
		handler = async (method, args) => {
			calls.push([method, args]);
			if (method === "getMcpState") return { ...mcpState(servers), replaced };
			if (method === "mcpEnable") {
				replaced = [];
				servers = [...servers, { ...server("kernel", true), scope: "discovered", writable: false }];
				return { ok: true, detail: "MCP servers reloaded" };
			}
			throw new Error(`unexpected ${method}`);
		};
		integrations.refreshMcp();
		await Bun.sleep(0);
		expect(integrations.mcpReplaced()).toEqual([kernel]);

		integrations.connectReplacedMcpServer("kernel");
		expect(integrations.extensionBusy("mcp", "kernel")).toBe(true);
		await Bun.sleep(0);
		expect(calls).toContainEqual(["mcpEnable", ["kernel"]]);
		expect(integrations.extensionBusy("mcp", "kernel")).toBe(false);
		expect(integrations.mcpReplaced()).toEqual([]);
		expect(integrations.mcpServers().find((s) => s.name === "kernel")?.status).toBe("connected");
		expect(integrations.mcpError()).toBeNull();
	});

	test("a refused connect keeps the server replaced and shows why", async () => {
		handler = async (method) => {
			if (method === "getMcpState") return { ...mcpState([]), replaced: [kernel] };
			return { ok: false, detail: "MCP servers reloaded, 1 failed to connect" };
		};
		integrations.refreshMcp();
		await Bun.sleep(0);
		integrations.connectReplacedMcpServer("kernel");
		await Bun.sleep(0);
		expect(integrations.mcpError()).toBe("MCP servers reloaded, 1 failed to connect");
		expect(integrations.mcpReplaced()).toEqual([kernel]);
		expect(integrations.extensionBusy("mcp", "kernel")).toBe(false);
	});
});

describe("selection", () => {
	test("opening on a tab selects its first item once its list loads", async () => {
		handler = async (method) => {
			if (method === "getMcpState")
				return mcpState([server("filesystem", true), server("postgres", false)]);
			if (method === "getSkillsState")
				return { skills: [skill("pdf", true), skill("changelog", false)], warnings: [] };
			if (method === "mcpInspect") return { tools: [], resources: [], prompts: [] };
			if (method === "getSkillDetail") return { ...skill("pdf", true), body: "", globs: [] };
			throw new Error(`unexpected ${method}`);
		};
		setState("integrations", "mcpServers", []);
		integrations.openIntegrations("mcp");
		expect(state.modal).toBe("integrations");
		expect(state.integrations.tab).toBe("mcp");
		expect(state.integrations.extensionsSelected).toBeNull();
		// The other tab's list arriving selects nothing.
		integrations.refreshSkills();
		await Bun.sleep(0);
		expect(state.integrations.extensionsSelected).toBeNull();
		integrations.refreshMcp();
		await Bun.sleep(0);
		expect(state.integrations.extensionsSelected).toEqual({ kind: "mcp", name: "filesystem" });
		// The narrow layout stays on the list: opening never drills in by itself.
		expect(state.integrations.extensionsDrill).toBe(false);

		integrations.openIntegrations("skills");
		expect(state.integrations.tab).toBe("skills");
		expect(state.integrations.extensionsSelected).toBeNull();
		integrations.refreshSkills();
		await Bun.sleep(0);
		expect(state.integrations.extensionsSelected).toEqual({ kind: "skill", name: "pdf" });
		setState("modal", null);
	});

	test("opening on Plugins selects nothing", async () => {
		handler = async () => mcpState([server("filesystem", true), server("postgres", false)]);
		integrations.openIntegrations("plugins");
		expect(state.integrations.tab).toBe("plugins");
		integrations.refreshMcp();
		await Bun.sleep(0);
		expect(state.integrations.extensionsSelected).toBeNull();
		setState("modal", null);
	});

	test("switching tabs clears the search, the selection, and the narrow drill", () => {
		handler = async () => undefined;
		integrations.selectExtension({ kind: "skill", name: "pdf" });
		integrations.setExtensionsQuery("pdf");
		expect(state.integrations.extensionsDrill).toBe(true);
		integrations.selectIntegrationsTab("mcp");
		expect(state.integrations.tab).toBe("mcp");
		expect(state.integrations.extensionsQuery).toBe("");
		expect(state.integrations.extensionsSelected).toBeNull();
		expect(state.integrations.extensionsDrill).toBe(false);
		expect(integrations.selectedSkill()).toBeUndefined();
	});

	test("picking a skill drills in and loads its detail", async () => {
		const detail = { ...skill("pdf", true), body: "# Steps", alwaysApply: false, globs: ["*.pdf"] };
		handler = async (method, args) => {
			expect(method).toBe("getSkillDetail");
			expect(args).toEqual(["pdf"]);
			return detail;
		};
		integrations.selectExtension({ kind: "skill", name: "pdf" });
		expect(state.integrations.extensionsDrill).toBe(true);
		expect(state.integrations.skillDetail?.loading).toBe(true);
		await Bun.sleep(0);
		expect(state.integrations.skillDetail).toEqual({
			name: "pdf",
			detail,
			loading: false,
			error: null,
		});
	});

	test("the search filters each tab's list by name, description, and source", () => {
		integrations.setExtensionsQuery("changelog");
		expect(integrations.visibleSkills().map((s) => s.name)).toEqual(["changelog"]);
		expect(integrations.visibleMcpServers()).toEqual([]);
		integrations.setExtensionsQuery("project config");
		expect(integrations.visibleMcpServers()).toHaveLength(2);
	});
});
