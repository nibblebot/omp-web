---
title: CLI reference
description: "Fleet and session commands: sessions, projects, worktrees, scripted worktree sessions and prompts, stop and remove selectors, and the collab relay."
---

```sh
omp-web session [options]            # run a single-session agent process
omp-web sessions                    # roster
omp-web projects                    # registered projects
omp-web spawn <path>                 # start a session on a directory
omp-web add-project <path> [--start]    # register a project: any directory, git or not (deduped on realpath)
omp-web add-worktree <project> <name> [--no-start]      # create a worktree
omp-web stop <selector>
omp-web remove <selector>
omp-web rm-project <project>
omp-web rm-worktree <workspace-id> [--delete-branch <name>]
omp-web worktree create --project <path> --branch <name> [--base <ref>] [--json]   # create a worktree and start its session; reruns reuse it
omp-web prompt <workspace-id | --cwd <path>> (<text> | --file <path> | -) [--json] [--timeout <s>]   # send one prompt, exit when accepted
omp-web prompt <selector> <text> [--wait <ms>]   # fan-out form: all, project:name or a glob
omp-web relay --port <n> [--hostname h] [--max-guests n] [--max-rooms n]   # run the standalone collab relay
```

`stop`, `remove`, and `prompt` selectors accept `all`, an exact workspace ID, `project:name`, or name globs with `*` and `?`; quote globs to prevent shell expansion. Project arguments accept a registered project ID, path/realpath, or basename. The other control commands connect to loopback; `--port` or `OMP_FLEET_PORT` selects the fleet port (default 4722). `prompt` to an asleep session wakes it first.

The fan-out form of `prompt` submits without waiting unless `--wait <ms>` supplies a result timeout. A call takes this form when it has `--wait`, when its selector is `all` or contains `:`, `*` or `?`, or when its selector is no workspace ID but is a session name. Every other call, and every call with `--cwd`, takes the single-session form below. The fan-out form talks to the loopback fleet only and refuses `--fleet`, `--token`, `--json` and `OMP_FLEET_URL` with an error.

## Scripting a session: `worktree create` and `prompt`

Two commands let a script start a worktree session and give it work without writing its own browser-socket client. Both talk to a running control plane (`omp-web` or `omp-web control`).

`omp-web worktree create --project <path> --branch <name> [--base <ref>] [--json]` finds the registered project at `<path>` (register it first with `add-project`), creates the worktree and starts its session. `--branch` is normalized the way the web's New workspace name is (`maint/sdk-1.2.3` stays `maint/sdk-1.2.3`), and `--base` names the ref a new branch starts from (default: the project's default branch). When the branch already has a worktree, `create` reuses it instead of failing and starts it if it is asleep, so a rerun exits 0 with the same workspace. A branch that exists without a worktree is attached. `--json` prints `{"entry": <roster entry>}`; the entry carries the `workspaceId` and `cwd` to use next. Without it, one line says whether the worktree was created or reused.

`omp-web prompt <workspace-id | --cwd <path>> (<text> | --file <path> | -)` sends one prompt to that session and exits 0 once the session has accepted it; the turn keeps running and the command does not wait for it. `--cwd` names the session by its working directory instead of its id. The text is the remaining words, a file (`--file`), or stdin (`-`). An asleep session is woken first. The prompt travels over the same browser socket the web page uses (`GET /ws`, `OMP_PROTO` 6), so it shows up as a user message in the session's transcript in omp-web. A session still resolving its model answers `not_ready` and the prompt is sent again until the timeout. `--json` prints `{"ok":true,"workspaceId":...,"cwd":...}`.

Both exit 1 with a one-line reason on stderr when the fleet is unreachable, the project, workspace or `--cwd` is unknown, a wake or attach fails, the fleet refuses the prompt (the status and error are printed), the socket closes with a typed refusal (4401 sign-in required, 4403 forbidden, 4426 protocol mismatch), or `--timeout <s>` (default 120) passes.

Where the fleet is: by default on loopback, port `--port`, else `OMP_FLEET_PORT`, else 4722, with no credential. `--fleet <url>` (or `OMP_FLEET_URL`) names a fleet elsewhere, such as `https://omp.example.com`. Off loopback with browser auth on, give the operator access token as `--token` or `OMP_FLEET_BROWSER_TOKEN` (the plaintext, not the digest stored in the config file); the commands sign in with it and send the session cookie and the fleet's public origin, which must match the fleet's `browserOrigin`. Run both commands with the same address.

```sh
entry=$(omp-web worktree create --project ~/Repos/app --branch maint/sdk-1.2.3 --json)
id=$(printf '%s' "$entry" | jq -r .entry.workspaceId)
omp-web prompt "$id" --file task.md
```

`spawn` always starts a new session, even on a directory that already has one: several sessions can run in one workspace (a project's main checkout or a linked worktree), each on its own session file. `rm-worktree` stops and removes every session on that worktree, then removes it (it must be a clean linked worktree; transcripts are kept).

`relay` serves collab rooms on its own port (`ws://<host>:<port>`). A session hosts a room through it when `collab.relayUrl` names that URL; `--port` has no default.
