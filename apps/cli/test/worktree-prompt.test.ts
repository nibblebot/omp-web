/**
 * `omp-web worktree create` and `omp-web prompt` against an in-process fleet
 * (a real git repo, a real control plane and browser edge, and a fake session
 * process on the callback pair: no SDK, no model), plus stub fleets for the
 * failures a real one does not produce on demand (typed closes, a nack, a
 * silent socket).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nackMessage, browserCloseFor } from "#lib/wire/browser-socket";
import type { BrowserCloseKind } from "#lib/wire/browser-socket";
import type { RosterEntry } from "#lib/wire/protocol";
import { cleanupTempDirs } from "#lib/testkit/temp-dir.testkit";
import type { FleetServer } from "../../fleet/server";
import {
	fleetPaths,
	gitInit,
	pinSettingsInMemory,
	postJson,
	startTestFleet,
	waitFor,
} from "../../fleet/test/server.testkit";
import { FleetClient } from "../fleet-client";
import { isFanout, main as promptMain } from "../prompt";
import { main as worktreeMain } from "../worktree";

afterAll(cleanupTempDirs);
await pinSettingsInMemory();

// An operator's exported fleet address or token must not steer these runs.
const ISOLATED_ENV = ["OMP_FLEET_URL", "OMP_FLEET_BROWSER_TOKEN", "OMP_FLEET_PORT"] as const;
const savedEnv: Record<string, string | undefined> = {};
beforeAll(() => {
	for (const key of ISOLATED_ENV) {
		savedEnv[key] = process.env[key];
		delete process.env[key];
	}
});
afterAll(() => {
	for (const key of ISOLATED_ENV) {
		if (savedEnv[key] === undefined) delete process.env[key];
		else process.env[key] = savedEnv[key];
	}
});

interface Run {
	code: number;
	out: string[];
	err: string[];
}

/** Run a CLI main with console output captured. */
async function run(fn: () => Promise<number>): Promise<Run> {
	const out: string[] = [];
	const err: string[] = [];
	const { log, error } = console;
	console.log = (msg?: unknown) => {
		out.push(String(msg));
	};
	console.error = (msg?: unknown) => {
		err.push(String(msg));
	};
	try {
		return { code: await fn(), out, err };
	} finally {
		console.log = log;
		console.error = error;
	}
}

const noLegacy = async () => {
	throw new Error("fan-out path must not run");
};

describe("against an in-process fleet", () => {
	let server: FleetServer;
	let repoDir: string;
	let logPath: string;
	let port: string;

	const create = (branch: string, ...extra: string[]) =>
		run(() =>
			worktreeMain([
				"create",
				"--project",
				repoDir,
				"--branch",
				branch,
				"--port",
				port,
				"--json",
				...extra,
			]),
		);
	const prompt = (argv: string[], deps = { legacy: noLegacy }) =>
		run(() => promptMain([...argv, "--port", port], deps));

	/** Prompts the fake session processes received, oldest first. */
	function prompts(): string[] {
		if (!existsSync(logPath)) return [];
		return readFileSync(logPath, "utf8")
			.split("\n")
			.filter((line) => line.includes('"prompt"'))
			.map((line) => (JSON.parse(line) as { prompt: string }).prompt);
	}

	function boots(): number {
		if (!existsSync(logPath)) return 0;
		return readFileSync(logPath, "utf8")
			.split("\n")
			.filter((line) => line.includes('"boot"')).length;
	}

	async function entryOf(workspaceId: string): Promise<RosterEntry | undefined> {
		const res = await fetch(`http://127.0.0.1:${server.port}/ctl/sessions`);
		return ((await res.json()) as RosterEntry[]).find((e) => e.workspaceId === workspaceId);
	}

	beforeAll(async () => {
		const { tmp, statePath, configPath } = fleetPaths("omp-cli-worktree-prompt-");
		repoDir = join(tmp, "repo");
		mkdirSync(repoDir, { recursive: true });
		logPath = join(tmp, "fake-session.log");
		await gitInit(repoDir, "-b", "main");
		const git = async (...args: string[]) => {
			const proc = Bun.spawn(["git", "-C", repoDir, ...args], { stdout: "pipe", stderr: "pipe" });
			expect(await proc.exited).toBe(0);
		};
		await git("config", "user.email", "test@example.com");
		await git("config", "user.name", "Test");
		writeFileSync(join(repoDir, "readme.md"), "hello\n");
		await git("add", ".");
		await git("commit", "-q", "-m", "init");
		const child = join(import.meta.dir, "fake-session.testkit.ts");
		server = await startTestFleet(
			{ statePath, configPath },
			{
				templates: {
					local: { command: `${process.execPath} ${child} --log ${logPath} {fleet} {resume}` },
				},
				defaultTemplate: "local",
			},
			{ workspaceDir: join(tmp, "workspaces") },
		);
		server.registry.addProject(repoDir);
		port = String(server.port);
	});

	afterAll(async () => {
		if (server !== undefined) {
			for (const entry of server.registry.list()) {
				await postJson(server.port, "/ctl/stop", { selector: entry.workspaceId });
			}
			await server.close();
		}
	});

	test("create then prompt: the session receives the prompt, both exit 0", async () => {
		const created = await create("maint/sdk-1.2.3");
		expect(created.err).toEqual([]);
		expect(created.code).toBe(0);
		const { entry } = JSON.parse(created.out[0]!) as { entry: RosterEntry };
		expect(entry.workspaceId).toMatch(/\S/);
		expect(entry.cwd).toContain(join("workspaces"));

		const sent = await prompt([entry.workspaceId, "first", "prompt", "words"]);
		expect(sent.err).toEqual([]);
		expect(sent.code).toBe(0);
		expect(sent.out).toEqual([`prompt accepted by ${entry.workspaceId} (${entry.name})`]);
		await waitFor(() => prompts().length === 1, 5000, "the session to log the prompt");
		expect(prompts()).toEqual(["first prompt words"]);
	});

	test("rerunning create returns the same workspace and starts nothing new", async () => {
		const first = JSON.parse((await create("maint/sdk-1.2.3")).out[0]!) as { entry: RosterEntry };
		const bootsBefore = boots();
		const again = await create("maint/sdk-1.2.3");
		expect(again.code).toBe(0);
		expect(again.err).toEqual([]);
		const second = JSON.parse(again.out[0]!) as { entry: RosterEntry };
		expect(second.entry.workspaceId).toBe(first.entry.workspaceId);
		expect(second.entry.cwd).toBe(first.entry.cwd);
		expect(boots()).toBe(bootsBefore);
	});

	test("--cwd, --file and stdin name the session and the prompt", async () => {
		const { entry } = JSON.parse((await create("maint/sdk-1.2.3")).out[0]!) as {
			entry: RosterEntry;
		};
		const byCwd = await prompt(["--cwd", entry.cwd, "by cwd", "--json"]);
		expect(byCwd.err).toEqual([]);
		expect(JSON.parse(byCwd.out[0]!)).toEqual({
			ok: true,
			workspaceId: entry.workspaceId,
			cwd: entry.cwd,
		});
		const file = join(fleetPaths("omp-cli-prompt-file-").tmp, "prompt.md");
		writeFileSync(file, "from a file\nsecond line\n");
		expect((await prompt([entry.workspaceId, "--file", file])).code).toBe(0);
		const viaStdin = await run(() =>
			promptMain([entry.workspaceId, "-", "--port", port], {
				legacy: noLegacy,
				readStdin: async () => "from stdin",
			}),
		);
		expect(viaStdin.code).toBe(0);
		await waitFor(() => prompts().length >= 4, 5000, "three more prompts");
		expect(prompts().slice(-3)).toEqual(["by cwd", "from a file\nsecond line\n", "from stdin"]);
	});

	test("a prompt answered not_ready is sent again until accepted", async () => {
		const { entry } = JSON.parse((await create("maint/sdk-1.2.3")).out[0]!) as {
			entry: RosterEntry;
		};
		writeFileSync(`${logPath}.not-ready`, "");
		const sent = await prompt([entry.workspaceId, "after not ready"]);
		expect(sent.code).toBe(0);
		await waitFor(() => prompts().includes("after not ready"), 5000, "the retried prompt");
		expect(existsSync(`${logPath}.not-ready`)).toBe(false);
	});

	test("an asleep session is woken by prompt, and create reuses and starts an asleep row", async () => {
		const { entry } = JSON.parse((await create("maint/sdk-1.2.3")).out[0]!) as {
			entry: RosterEntry;
		};
		await postJson(server.port, "/ctl/stop", { selector: entry.workspaceId });
		await waitFor(
			() => server.registry.get(entry.workspaceId)?.status === "asleep",
			10_000,
			"the session to sleep",
		);
		const woken = await prompt([entry.workspaceId, "wake me"]);
		expect(woken.err).toEqual([]);
		expect(woken.code).toBe(0);
		await waitFor(() => prompts().includes("wake me"), 10_000, "the woken session's log");

		await postJson(server.port, "/ctl/stop", { selector: entry.workspaceId });
		await waitFor(
			() => server.registry.get(entry.workspaceId)?.status === "asleep",
			10_000,
			"the session to sleep again",
		);
		const reused = await create("maint/sdk-1.2.3");
		expect(reused.code).toBe(0);
		const row = JSON.parse(reused.out[0]!) as { entry: RosterEntry };
		expect(row.entry.workspaceId).toBe(entry.workspaceId);
		expect((await entryOf(entry.workspaceId))?.status).not.toBe("asleep");
	});

	test("human output names the worktree", async () => {
		const result = await run(() =>
			worktreeMain(["create", "--project", repoDir, "--branch", "maint/sdk-1.2.3", "--port", port]),
		);
		expect(result.code).toBe(0);
		expect(result.out).toHaveLength(1);
		expect(result.out[0]).toMatch(/^reusing worktree \S+ \(maint\/sdk-1\.2\.3\) at /);
	});

	test("unknown workspace and unknown cwd exit 1 with one line", async () => {
		const unknown = await prompt(["d9999", "hello"]);
		expect(unknown.code).toBe(1);
		expect(unknown.err).toEqual(["unknown workspace: d9999"]);
		const cwd = await prompt(["--cwd", "/nowhere/at/all", "hello"]);
		expect(cwd.code).toBe(1);
		expect(cwd.err).toEqual(["no workspace has cwd /nowhere/at/all"]);
	});

	test("an unregistered project exits 1 naming add-project", async () => {
		const result = await run(() =>
			worktreeMain(["create", "--project", "/not/registered", "--branch", "x", "--port", port]),
		);
		expect(result.code).toBe(1);
		expect(result.err).toHaveLength(1);
		expect(result.err[0]).toContain("no registered project at /not/registered");
	});

	test("a new branch from --base is created on that base", async () => {
		const result = await create("maint/from-base", "--base", "main");
		expect(result.code).toBe(0);
		const { entry } = JSON.parse(result.out[0]!) as { entry: RosterEntry };
		expect(existsSync(entry.cwd)).toBe(true);
	});
});

describe("failure exits", () => {
	/** A stand-in fleet: one roster row, and a browser socket that behaves as `onCommand` says. */
	function stubFleet(
		onOpen: (ws: Bun.ServerWebSocket<unknown>) => void,
		onCommand?: (ws: Bun.ServerWebSocket<unknown>, cmd: { type: string; id: string }) => void,
		/** Delay before the roster answers. */
		rosterDelayMs = 0,
	) {
		const server = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			async fetch(req, srv) {
				const path = new URL(req.url).pathname;
				if (path === "/ws") {
					return srv.upgrade(req, { data: {} }) ? undefined : new Response("no", { status: 400 });
				}
				if (path === "/ctl/sessions") {
					if (rosterDelayMs > 0) await Bun.sleep(rosterDelayMs);
					return Response.json([
						{ workspaceId: "d1", name: "stub", status: "ready", cwd: "/stub", project: "p" },
					]);
				}
				return new Response("{}", { status: 404 });
			},
			websocket: {
				open: onOpen,
				message(ws, message) {
					const parsed = JSON.parse(String(message)) as { cmd: { type: string; id: string } };
					onCommand?.(ws, parsed.cmd);
				},
			},
		});
		return server;
	}

	const promptStub = (server: { port?: number }, ...extra: string[]) =>
		run(() =>
			promptMain(["d1", "hello", "--fleet", `http://127.0.0.1:${server.port}`, ...extra], {
				legacy: noLegacy,
			}),
		);

	test("an unreachable fleet exits 1 with one line", async () => {
		const dead = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("x") });
		const deadPort = dead.port;
		await dead.stop(true);
		const result = await run(() =>
			promptMain(["d1", "hello", "--port", String(deadPort)], { legacy: noLegacy }),
		);
		expect(result.code).toBe(1);
		expect(result.err).toEqual([
			`omp-web not running on http://127.0.0.1:${deadPort}. Start it: omp-web`,
		]);
		const created = await run(() =>
			worktreeMain(["create", "--project", "/p", "--branch", "b", "--port", String(deadPort)]),
		);
		expect(created.code).toBe(1);
		expect(created.err).toHaveLength(1);
	});

	test.each([
		["unauthorized", 4401, "fleet requires sign-in (4401)"],
		["forbidden", 4403, "fleet refused the connection (4403): origin not allowed"],
		["proto_mismatch", 4426, "protocol mismatch (4426)"],
		["slow_consumer", 4503, "fleet closed the connection (4503)"],
	] as Array<[BrowserCloseKind, number, string]>)(
		"a typed %s close exits 1 with its reason",
		async (kind, code, expected) => {
			const server = stubFleet((ws) => {
				const { code: closeCode, reason } = browserCloseFor(kind, "origin not allowed");
				expect(closeCode).toBe(code);
				ws.close(closeCode, reason);
			});
			try {
				const result = await promptStub(server);
				expect(result.code).toBe(1);
				expect(result.err).toHaveLength(1);
				expect(result.err[0]).toContain(expected);
			} finally {
				await server.stop(true);
			}
		},
	);

	test("a nack exits 1 with its status and error", async () => {
		const server = stubFleet(
			() => {},
			(ws, cmd) => ws.send(nackMessage(cmd.id, 503, "session is busy")),
		);
		try {
			const result = await promptStub(server);
			expect(result.code).toBe(1);
			expect(result.err).toEqual(["the fleet refused the attach (503): session is busy"]);
		} finally {
			await server.stop(true);
		}
	});

	test("a failed attach exits 1 with the fleet's reason", async () => {
		const server = stubFleet(
			() => {},
			(ws, cmd) =>
				ws.send(
					JSON.stringify({
						frame: { type: "attach_result", id: cmd.id, ok: false, error: "wake failed: exit 78" },
					}),
				),
		);
		try {
			const result = await promptStub(server);
			expect(result.code).toBe(1);
			expect(result.err).toEqual(["attach failed: wake failed: exit 78"]);
		} finally {
			await server.stop(true);
		}
	});

	test("a failed prompt call exits 1 with the session's error", async () => {
		const server = stubFleet(
			() => {},
			(ws, cmd) => {
				if (cmd.type === "attach") {
					ws.send(
						JSON.stringify({
							frame: { type: "attach_result", id: cmd.id, ok: true, workspaceId: "d1" },
						}),
					);
				} else {
					ws.send(JSON.stringify({ ack: cmd.id }));
					ws.send(
						JSON.stringify({
							frame: {
								type: "call_result",
								id: cmd.id,
								ok: false,
								error: "Stale session attachment",
							},
						}),
					);
				}
			},
		);
		try {
			const result = await promptStub(server);
			expect(result.code).toBe(1);
			expect(result.err).toEqual(["prompt failed: Stale session attachment"]);
		} finally {
			await server.stop(true);
		}
	});

	test("a silent fleet exits 1 at the timeout", async () => {
		const server = stubFleet(() => {});
		try {
			const result = await promptStub(server, "--timeout", "0.4");
			expect(result.code).toBe(1);
			expect(result.err).toEqual(["timed out after 0.4s waiting for the session to wake"]);
		} finally {
			await server.stop(true);
		}
	});

	test("--timeout is one budget for the whole command, not per request", async () => {
		const server = stubFleet(() => {}, undefined, 300);
		try {
			const started = Date.now();
			const result = await promptStub(server, "--timeout", "0.5");
			const elapsed = Date.now() - started;
			expect(result.code).toBe(1);
			expect(result.err).toEqual(["timed out after 0.5s waiting for the session to wake"]);
			// 300ms of roster plus the remaining 200ms, not 300ms plus a fresh 500ms.
			expect(elapsed).toBeLessThan(750);
		} finally {
			await server.stop(true);
		}
	});

	test("usage errors exit 1 without touching the fleet", async () => {
		expect((await run(() => promptMain([], { legacy: noLegacy }))).code).toBe(1);
		const noText = await run(() => promptMain(["d1"], { legacy: noLegacy }));
		expect(noText.err).toEqual(["give the prompt as <text>, --file <path>, or - (stdin), once"]);
		const both = await run(() => promptMain(["d1", "text", "--file", "/x"], { legacy: noLegacy }));
		expect(both.code).toBe(1);
		const badTimeout = await run(() =>
			promptMain(["d1", "t", "--timeout", "-3"], { legacy: noLegacy }),
		);
		expect(badTimeout.err).toEqual(["invalid --timeout: -3"]);
		const noBranch = await run(() => worktreeMain(["create", "--project", "/p"]));
		expect(noBranch.code).toBe(1);
		const unknownVerb = await run(() => worktreeMain(["delete"]));
		expect(unknownVerb.code).toBe(1);
		expect(unknownVerb.err[0]).toContain("unknown worktree command: delete");
	});
});

describe("prompt fan-out routing", () => {
	test.each([
		[["--wait", "100", "d1", "hi"], true],
		[["d1", "hi", "--wait=100"], true],
		[["all", "hi"], true],
		[["proj:wt", "hi"], true],
		[["d*", "hi"], true],
		[["d1", "hi"], false],
		[["d1", "has: a colon in the text"], false],
		[["--cwd", "/a/b:c", "hi"], false],
		[["--cwd=/r", "all", "x"], false],
		[["--port", "4800", "d1", "hi"], false],
		[["--fleet", "http://x:1", "d1", "-"], false],
	] as Array<[string[], boolean]>)("%j fans out: %p", (argv, fanout) => {
		expect(isFanout(argv)).toBe(fanout);
	});

	test("a name selector that is no workspace id fans out", async () => {
		const server = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch: () =>
				Response.json([
					{ workspaceId: "d1", name: "my-wt", status: "ready", cwd: "/r", project: "p" },
				]),
		});
		try {
			const fleet = `http://127.0.0.1:${server.port}`;
			const seen: string[][] = [];
			const legacy = async (args: string[]) => {
				seen.push(args);
				return 7;
			};
			const byName = await run(() => promptMain(["my-wt", "do x", "--fleet", fleet], { legacy }));
			// --fleet is refused for fan-out, so the name route reports it instead of dropping it.
			expect(byName.code).toBe(1);
			expect(byName.err[0]).toContain("the fan-out form talks to the loopback fleet only");
			expect(seen).toEqual([]);
			process.env.OMP_FLEET_URL = "";
			const named = await run(() =>
				promptMain(["my-wt", "do x", "--port", String(server.port)], { legacy }),
			);
			expect(named.code).toBe(7);
			expect(seen).toEqual([["my-wt", "do x", "--port", String(server.port)]]);
			const unknown = await run(() =>
				promptMain(["nope", "do x", "--port", String(server.port)], { legacy }),
			);
			expect(unknown.err).toEqual(["unknown workspace: nope"]);
		} finally {
			delete process.env.OMP_FLEET_URL;
			await server.stop(true);
		}
	});

	test.each([
		[["all", "hi", "--fleet", "http://x:1"], {}],
		[["all", "hi", "--token", "t"], {}],
		[["all", "hi", "--json"], {}],
		[["all", "hi"], { OMP_FLEET_URL: "https://omp.example.com" }],
		[["proj:wt", "hi", "--json=true"], {}],
	] as Array<[string[], Record<string, string>]>)(
		"fan-out %j with %j is refused, not sent to the wrong fleet",
		async (argv, env) => {
			for (const [key, value] of Object.entries(env)) process.env[key] = value;
			try {
				const result = await run(() => promptMain(argv, { legacy: noLegacy }));
				expect(result.code).toBe(1);
				expect(result.err).toHaveLength(1);
				expect(result.err[0]).toContain("the fan-out form talks to the loopback fleet only");
			} finally {
				for (const key of Object.keys(env)) delete process.env[key];
			}
		},
	);

	test("the fan-out form is handed to the legacy hook untouched", async () => {
		const seen: string[][] = [];
		const result = await promptMain(["all", "hi", "--wait", "100"], {
			legacy: async (args) => {
				seen.push(args);
				return 7;
			},
		});
		expect(result).toBe(7);
		expect(seen).toEqual([["all", "hi", "--wait", "100"]]);
	});
});

describe("signing in off loopback", () => {
	test("the client signs in once and sends the cookie, CSRF header and Origin", async () => {
		const seen: Array<{ path: string; method: string; headers: Record<string, string | null> }> =
			[];
		const server = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			async fetch(req) {
				const path = new URL(req.url).pathname;
				seen.push({
					path,
					method: req.method,
					headers: {
						cookie: req.headers.get("cookie"),
						csrf: req.headers.get("x-omp-csrf"),
						origin: req.headers.get("origin"),
					},
				});
				if (path === "/auth/login") {
					const body = (await req.json()) as { accessToken: string };
					if (body.accessToken !== "sekret") {
						return Response.json(
							{ error: { code: "unauthorized", message: "bad token" } },
							{ status: 401 },
						);
					}
					return new Response(JSON.stringify({ csrfToken: "csrf-1" }), {
						headers: {
							"content-type": "application/json",
							"set-cookie": "omp_session=abc; Path=/; HttpOnly",
						},
					});
				}
				return Response.json({ ok: true });
			},
		});
		try {
			const origin = `http://127.0.0.1:${server.port}`;
			const client = new FleetClient(
				{ baseUrl: origin, origin, loopback: false, token: "sekret" },
				5000,
			);
			await client.request("/ctl/sessions");
			await client.request("/ctl/start", { method: "POST", body: { workspaceId: "d1" } });
			expect(await client.socketHeaders()).toEqual({ cookie: "omp_session=abc", origin });
			expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual([
				"POST /auth/login",
				"GET /ctl/sessions",
				"POST /ctl/start",
			]);
			expect(seen[1]!.headers).toEqual({ cookie: "omp_session=abc", csrf: null, origin });
			expect(seen[2]!.headers).toEqual({ cookie: "omp_session=abc", csrf: "csrf-1", origin });

			const wrong = new FleetClient(
				{ baseUrl: origin, origin, loopback: false, token: "wrong" },
				5000,
			);
			await expect(wrong.request("/ctl/sessions")).rejects.toThrow(
				"sign-in to the fleet failed (401): bad token",
			);
		} finally {
			await server.stop(true);
		}
	});

	test("a 401 without a token says how to sign in", async () => {
		const server = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch: () => Response.json({ error: "unauthorized" }, { status: 401 }),
		});
		try {
			const origin = `http://127.0.0.1:${server.port}`;
			const client = new FleetClient({ baseUrl: origin, origin, loopback: false }, 5000);
			await expect(client.request("/ctl/sessions")).rejects.toThrow(
				"fleet requires sign-in (401): set OMP_FLEET_BROWSER_TOKEN or pass --token",
			);
		} finally {
			await server.stop(true);
		}
	});
});
