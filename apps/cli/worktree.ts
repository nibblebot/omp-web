/**
 * `omp-web worktree create --project <path> --branch <name> [--base <ref>] [--json]`:
 * create a worktree for a registered project through the running fleet and
 * start its session, or, when the branch already has a worktree row, reuse that
 * row (starting it when asleep), so a rerun exits 0 with the same workspace.
 *
 * Resolves the project by path (`GET /ctl/projects`), then
 * `POST /ctl/projects/:id/worktrees {name, baseRef?, start: true}`. SDK-free.
 */

import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
	FLEET_FLAGS,
	CliError,
	FleetHttpError,
	fleetClientFromFlags,
	flagString,
	parseArgs,
	timeoutMs,
	type FleetClient,
} from "./fleet-client";
import type { RegisteredProject, RosterEntry } from "#lib/wire/protocol";
import { slugifyWorktreeName, worktreeBranchName } from "#lib/wire/worktree-name";

export const WORKTREE_USAGE = `usage: omp-web worktree create --project <path> --branch <name> [--base <ref>] [--json]

  create                       create a worktree for a registered project and start
                               its session; an existing worktree for the branch is
                               reused (and started when asleep), so reruns are safe
  --project <path>             the project's registered path (its main checkout)
  --branch <name>              branch to create, e.g. maint/sdk-1.2.3 (normalized like
                               the web's New workspace name)
  --base <ref>                 base ref for a new branch (default: the project's
                               default branch)
  --json                       print {"entry": <roster entry>} instead of text
  --fleet <url>                fleet to use (env OMP_FLEET_URL; default loopback)
  --port <n>                   loopback fleet port (default 4722, env OMP_FLEET_PORT)
  --token <t>                  operator access token off loopback (env
                               OMP_FLEET_BROWSER_TOKEN)
  --timeout <s>                give up after this long (default 120)`;

const FLAGS = {
	values: ["project", "branch", "base", ...FLEET_FLAGS.values],
	booleans: FLEET_FLAGS.booleans,
};

/** Seconds a request may take before the command gives up (a started session can take a while). */
const DEFAULT_TIMEOUT_SECONDS = 120;
/** How long a rerun waits for the fleet's project sync to register a worktree that exists on disk. */
const ROW_WAIT_MS = 10_000;
const ROW_POLL_MS = 400;

function isRosterEntry(value: unknown): value is RosterEntry {
	if (typeof value !== "object" || value === null) return false;
	return (
		"workspaceId" in value &&
		typeof value.workspaceId === "string" &&
		"name" in value &&
		typeof value.name === "string" &&
		"status" in value &&
		typeof value.status === "string"
	);
}

function isProject(value: unknown): value is RegisteredProject {
	if (typeof value !== "object" || value === null) return false;
	return (
		"projectId" in value &&
		typeof value.projectId === "string" &&
		"path" in value &&
		typeof value.path === "string"
	);
}

function realpathOr(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

async function roster(client: FleetClient): Promise<RosterEntry[]> {
	const body = await client.request("/ctl/sessions");
	if (!Array.isArray(body)) throw new CliError("unexpected sessions response");
	return body.filter(isRosterEntry);
}

async function findProject(client: FleetClient, path: string): Promise<RegisteredProject> {
	const body = await client.request("/ctl/projects");
	const projects: unknown =
		typeof body === "object" && body !== null && "projects" in body ? body.projects : undefined;
	if (!Array.isArray(projects)) throw new CliError("unexpected projects response");
	const real = realpathOr(path);
	const match = projects.filter(isProject).find((p) => p.path === path || p.path === real);
	if (match === undefined) {
		throw new CliError(
			`no registered project at ${path}. Register it: omp-web add-project ${path}`,
		);
	}
	return match;
}

/** The project's worktree row for `branch`: a linked worktree (never the main checkout) on that branch. */
function findWorktreeRow(
	rows: RosterEntry[],
	project: RegisteredProject,
	branch: string,
): RosterEntry | undefined {
	const slug = slugifyWorktreeName(branch);
	return rows.find((row) => {
		if (row.projectId !== project.projectId || row.worktreeOf === undefined) return false;
		if (row.branch !== undefined) return row.branch === branch;
		// Branch not probed yet: the managed folder is the branch's slug.
		return row.cwd !== undefined && basename(row.cwd) === slug;
	});
}

/** Poll the roster until the branch's row shows up, or `waitMs` passes. */
async function awaitRow(
	client: FleetClient,
	project: RegisteredProject,
	branch: string,
	waitMs: number,
): Promise<RosterEntry | undefined> {
	const deadline = Date.now() + Math.min(waitMs, client.remainingMs());
	for (;;) {
		const row = findWorktreeRow(await roster(client), project, branch);
		if (row !== undefined || Date.now() >= deadline) return row;
		await Bun.sleep(ROW_POLL_MS);
	}
}

function needsStart(entry: RosterEntry): boolean {
	return entry.status === "asleep" || entry.status === "error";
}

/** Whether git refused because the branch or its folder is already there (the rerun cases). */
function isAlreadyThere(err: unknown): err is FleetHttpError {
	return (
		err instanceof FleetHttpError && (err.status === 409 || /already exists/i.test(err.message))
	);
}

export async function main(argv: string[]): Promise<number> {
	try {
		const { positionals, flags } = parseArgs(argv, FLAGS);
		if (flags.get("help") === true) {
			console.log(WORKTREE_USAGE);
			return 0;
		}
		const [verb, ...extra] = positionals;
		if (verb !== "create" || extra.length > 0) {
			throw new CliError(
				`${WORKTREE_USAGE}${verb === undefined || verb === "create" ? "" : `\nomp-web: unknown worktree command: ${verb}`}`,
			);
		}
		const projectPath = flagString(flags, "project");
		const branchInput = flagString(flags, "branch");
		if (projectPath === undefined || branchInput === undefined || branchInput.trim() === "") {
			throw new CliError(WORKTREE_USAGE);
		}
		const baseRef = flagString(flags, "base");
		const client = fleetClientFromFlags(flags, timeoutMs(flags, DEFAULT_TIMEOUT_SECONDS));
		const project = await findProject(client, projectPath);
		const branch = worktreeBranchName(branchInput);

		let entry = findWorktreeRow(await roster(client), project, branch);
		let created = false;
		if (entry === undefined) {
			const create = (extraBody: object) =>
				client.request(`/ctl/projects/${encodeURIComponent(project.projectId)}/worktrees`, {
					method: "POST",
					body: { name: branchInput, baseRef, start: true, ...extraBody },
				});
			let body: unknown;
			try {
				try {
					body = await create({});
					created = true;
				} catch (err) {
					// The branch exists without a worktree (an earlier worktree was removed and
					// its branch kept): attach it instead of failing.
					if (!(err instanceof FleetHttpError) || !/already exists/i.test(err.message)) throw err;
					body = await create({ name: branchInput, baseRef: undefined, existingBranch: branch });
					created = true;
				}
			} catch (err) {
				// The worktree is already on disk: a rerun that lost its row to a crash.
				if (!isAlreadyThere(err)) throw err;
				const existing = await awaitRow(client, project, branch, ROW_WAIT_MS);
				if (existing === undefined) throw err;
				body = { entry: existing };
			}
			const row =
				typeof body === "object" && body !== null && "entry" in body ? body.entry : undefined;
			if (!isRosterEntry(row)) throw new CliError("unexpected worktree response");
			entry = row;
		}
		if (!created && needsStart(entry)) {
			const workspaceId = entry.workspaceId;
			await client.request("/ctl/start", { method: "POST", body: { workspaceId } });
			entry = (await roster(client)).find((row) => row.workspaceId === workspaceId) ?? entry;
		}

		if (flags.get("json") === true) {
			console.log(JSON.stringify({ entry }));
		} else {
			const verbPast = created ? "created" : "reusing";
			console.log(
				`${verbPast} worktree ${entry.workspaceId} (${entry.branch ?? branch}) at ${entry.cwd}, status ${entry.status}`,
			);
		}
		return 0;
	} catch (err) {
		if (err instanceof CliError) {
			console.error(err.message);
			return 1;
		}
		throw err;
	}
}
