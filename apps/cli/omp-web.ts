#!/usr/bin/env bun
/**
 * omp-web: the single installed entrypoint (Phase 2 packaging).
 *
 * Installed from the release tarball into a pinned project dir
 * (`scripts/install-omp-web.ts`, default `~/.omp-web/install/`) with an
 * `omp-web` symlink in the bun bin dir; the bundle is `dist-bundle/cli.js`.
 * Routes:
 *
 *   omp-web [options] | omp-web control|ui|sessions|projects|profiles|spawn|
 *           add-project|add-clone|start|stop|remove|rm-project|
 *           add-worktree|rm-worktree|preflight
 *                                     → fleet control-plane CLI (apps/fleet/cli.ts;
 *                                       bare = control plane + UI)
 *   omp-web worktree create ...       → create a worktree + session through a running
 *                                       fleet (apps/cli/worktree.ts)
 *   omp-web prompt <workspace> <text> → send one prompt over the browser socket
 *                                       (apps/cli/prompt.ts; fan-out selectors and
 *                                       --wait stay in the fleet CLI)
 *   omp-web session [options]         → the omp-session process (apps/session/index.ts;
 *                                       the dynamic import IS the session process; wire
 *                                       API only, no web UI)
 *   omp-web relay --port <n>          → standalone collab relay (apps/cli/relay.ts)
 *   omp-web update [options]          → self-update from the release channel
 *                                       (apps/cli/update.ts)
 *   omp-web theme check <file>        → validate a theme file (apps/cli/theme.ts)
 *   omp-web <unknown>                 → usage on stderr, exit 1
 *
 * stdout contract: nothing is printed to stdout before delegating. Bare
 * `omp-web`, `control`, and `ui` print their banner as the first stdout line
 * (`omp-web listening on ...`, `omp-web control listening on ...`,
 * `omp-web ui listening on ...`); the session's `OMP_SESSION|` line stays
 * parseable by spawners.
 */

import { resolveVersion } from "./version";

/** Fleet control-plane verbs, kept in sync with apps/fleet/cli.ts's USAGE. */
const FLEET_SUBCOMMANDS: Record<string, true> = {
	control: true,
	ui: true,
	sessions: true,
	projects: true,
	profiles: true,
	spawn: true,
	"add-project": true,
	"add-clone": true,
	start: true,
	stop: true,
	remove: true,
	"rm-project": true,
	"add-worktree": true,
	"rm-worktree": true,
	preflight: true,
};

/** Where argv routes the process. */
export type DispatchTarget =
	| "fleet"
	| "session"
	| "relay"
	| "log-relay"
	| "update"
	| "theme"
	| "worktree"
	| "prompt"
	| "version"
	| "help"
	| "usage";

/** Pure argv classification: argv here is process.argv.slice(2). A bare
 *  invocation, or one that starts with a flag (`omp-web --no-open`), routes to
 *  the fleet CLI, whose bare form runs control plane + UI. */
export function classifyCommand(argv: string[]): DispatchTarget {
	const cmd = argv[0];
	if (cmd === "--version" || cmd === "version") return "version";
	if (cmd === "--help" || cmd === "-h" || cmd === "help") return "help";
	if (cmd === "session") return "session";
	if (cmd === "relay") return "relay";
	if (cmd === "log-relay") return "log-relay";
	if (cmd === "update") return "update";
	if (cmd === "theme") return "theme";
	if (cmd === "worktree") return "worktree";
	if (cmd === "prompt") return "prompt";
	if (cmd === undefined || cmd === "" || cmd.startsWith("-") || FLEET_SUBCOMMANDS[cmd])
		return "fleet";
	return "usage";
}

const USAGE = `usage: omp-web [options] | omp-web <command> [options]

  (bare)                       control plane + UI on one port (default 4722);
                               first run with no config on a TTY offers setup
  control                      control plane only, no UI (default port 4722)
  ui                           UI server: static UI + proxy to the control plane
                               (default port 4723)
  sessions | projects          list sessions / registered projects
  profiles                     list provider profiles
  spawn | add-project | add-clone | start | stop | remove
  rm-project | add-worktree | rm-worktree | preflight
                               fleet control plane (missing arguments print
                               the command's usage)
  worktree create --project <path> --branch <name> [--base <ref>] [--json]
                               create a worktree + session through a running fleet;
                               an existing worktree for the branch is reused
  prompt <workspace-id | --cwd <path>> (<text> | --file <path> | -) [--json] [--timeout <s>]
                               send one prompt to a session (woken if asleep) and
                               exit once it is accepted. Fan-out: prompt <selector>
                               <text> [--wait <ms>] with all, project:name or a glob
  session [options]            run one agent session process (no web UI)
  relay --port <n> [options]   run the collab relay that sessions publish rooms to
  update [--check] [--force] [--version x.y.z]
                               self-update from the release channel
  theme check <file>           validate a theme file: schema errors, contrast
                               warnings, resolved tokens (exit 1 on errors)
  --version | version          print version

options (bare, control, ui):
  --port <n>                   listen port
  --control-port <n>           ui only: control plane to proxy to (default 4722)
  --no-open                    bare, ui: do not open the UI in a browser; it
                               opens only from an interactive local terminal
  --verbose                    bare, control: state/config paths and every
                               lifecycle event

options (worktree, prompt):
  --fleet <url>                fleet to talk to (env OMP_FLEET_URL; default loopback)
  --port <n>                   loopback fleet port (default 4722, env OMP_FLEET_PORT)
  --token <t>                  operator access token off loopback (env
                               OMP_FLEET_BROWSER_TOKEN)
  --timeout <s>                give up after this long (default 120)
`;

/** Version resolution lives in apps/cli/version.ts (shared with omp-web update). */

if (import.meta.main) {
	const argv = process.argv.slice(2);
	switch (classifyCommand(argv)) {
		case "version":
			console.log(await resolveVersion());
			process.exit(0);
			break;
		case "update": {
			// Kept out of the load path of --version/session like fleet: the
			// update graph only runs when selected.
			const { main } = await import("./update");
			process.exit(await main(argv.slice(1)));
			break;
		}
		case "theme": {
			// Dynamic like update: the theme parser graph loads only when selected.
			const { main } = await import("./theme");
			process.exit(await main(argv.slice(1)));
			break;
		}
		case "worktree": {
			// Dynamic like update: the fleet client graph loads only when selected.
			const { main } = await import("./worktree");
			process.exit(await main(argv.slice(1)));
			break;
		}
		case "prompt": {
			const { main } = await import("./prompt");
			process.exit(
				await main(argv.slice(1), {
					// The fan-out form (`--wait`, `all`, `project:name`, globs) is the fleet CLI's.
					legacy: async (args) => (await import("../fleet/cli")).main(["prompt", ...args]),
				}),
			);
			break;
		}
		case "fleet": {
			// Dynamic import by design: keeps the fleet graph (and its transitive
			// @oh-my-pi deps) out of the load path of `--version`, and out of
			// `session` processes entirely. A bare `omp-web` (or one starting
			// with a flag) has no verb, which the fleet CLI runs as control
			// plane + UI.
			const { main } = await import("../fleet/cli");
			process.exit(await main(argv));
			break;
		}
		case "relay": {
			// Dynamic like fleet/update: the relay graph loads only when selected.
			const { main } = await import("./relay");
			process.exit(await main(argv.slice(1)));
			break;
		}
		case "log-relay": {
			// Internal: the capped log relay the fleet's host clone runtime launches beside
			// the installed bundle (apps/fleet/log-relay.ts). Not in the usage text.
			const { runLogRelay } = await import("../fleet/log-relay");
			await runLogRelay(argv[1] ?? "");
			process.exit(0);
			break;
		}
		case "session": {
			// Drop the `session` token so the session config's parseConfig sees
			// exactly what `bun apps/session/index.ts` would see, then hand the
			// process over. Static import is impossible here: apps/session/index.ts
			// is top-level-executed (boots the session at module evaluation), so
			// loading it must stay deferred until the subcommand selects it.
			process.argv = [...process.argv.slice(0, 2), ...argv.slice(1)];
			await import("../session/index");
			break;
		}
		case "help":
			console.log(USAGE);
			process.exit(0);
			break;
		case "usage":
			console.error(USAGE);
			process.exit(1);
	}
}
