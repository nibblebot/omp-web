---
name: sdk-reconcile
description: Reconcile omp-web with the latest upstream @oh-my-pi SDK release. Runs in an omp-web session whose cwd is the maint/sdk-<TARGET> worktree (run from any other checkout it creates that worktree and its session, starts the run in that session, then stops). Bumps the seven pinned @oh-my-pi/* packages together, triages every upstream changelog entry plus a snapshot diff of the SDK surface omp-web mirrors, commits the compatibility tier in the worktree, asks the user once about scope and implementation choices, then adds every missing capability as its own kata child issue on its own task branch and worktree, collapses the branches back into maint/sdk-<TARGET>, runs the release gate plus a real-session smoke, updates docs, and posts a final report. Use for "reconcile SDK", "bump SDK pins", "upgrade @oh-my-pi", or periodic SDK maintenance runs.
---

# SDK reconcile

Brings the `@oh-my-pi/*` pins up to the upstream npm latest, accounts for every upstream change, and leaves a green, reviewable branch: one compatibility commit, then every missing web capability merged in from its own task branch. Calling it twice for the same target version is a no-op the second time.

## Rules

- **Where it runs.** The work happens in an omp-web session whose cwd is the `maint/sdk-$TARGET` worktree, never in `omp -p` and never in the user's main checkout. That session's transcript is the record: the run ends with the final report as its last message, or is waiting on an Ask. Invoked from any other checkout, the skill only creates the worktree and its session, sends that session the invocation, then stops (step 2).
- **Ask when it matters, not otherwise.** The `ask` tool is allowed. The default is to add every missing capability and to apply the rules in this file without asking. Ask only where a scope or implementation choice clearly needs the user, and only at the two moments below. Never ask what tools can answer: read the code, the changelog, and the SDK source first, and put that evidence in the option descriptions. Give each option a short label and its tradeoff in `description`, and set `recommended` to the option the rules pick.
  - **One batched Ask after triage**, before any surface work (step 8).
  - **Later Asks only for blockers**: a major-version crossing, an upstream regression, a user-visible removal with no replacement, an existing unmerged branch, or a scope or implementation choice a child hits during fan-out that the rules, the code and the batched answers cannot settle.

  New settings rows never need an Ask: the placement rules in step 8 decide.
- **The main checkout is never touched.** No edits, commits, checkouts or merges there. Never push, never open a PR, never merge `maint/sdk-$TARGET` into its base: the branch waits in its worktree for the user. Do not ask the user what to do with it at the end.
- **Git identity comes only from the user's `.gitconfig`.** If a commit fails on identity, stop. Never set or override an identity (AGENTS.md).
- **One set.** All seven pins move to the same exact version, with no `^`, no `patchedDependencies`, no `patches/`, and no hand-edits to `node_modules`.
- **Two tiers of scope.**
  - _Compatibility_ (always, committed directly in `maint/sdk-$TARGET`): keep current behavior working on the new SDK, keep the checked-in SDK mirrors truthful (settings layout, builtin mirror, version-anchored comments), migrate off removed and deprecated APIs, drop local workarounds that an upstream fix made dead, and place every new settings row.
  - _Surface_ (every missing capability): new web capabilities, commands, tool cards, or settings controls. Each is one kata child issue on its own task branch, merged back into `maint/sdk-$TARGET`.
- **Wire stays additive.** `OMP_PROTO` and `OMP_CALLBACK_PROTO` never change in this skill. A capability that needs a version bump or a non-additive wire change is not built: it becomes a follow-up issue with the reason.
- **AGENTS.md applies in full** inside every worktree: conventions, delegation, test log files, `tempDir()`, stories for component changes, no em dashes in prose.
- **Kata refs stay out of repo content.** Refs belong in kata commands, the transcript and the report only: never in code, docs, file or directory names, branch names, or commit and merge messages. Record commit SHAs and doc paths on the issue instead.

### The reconcile issue: never claim it, never close it

The run is tracked on one kata **reconcile issue** (step 3). The omp-kata contract in your system prompt says to claim an issue before working on it and to close it once verified. Neither applies to this one:

- **Do NOT `kata claim` it.** Claiming starts omp-kata attention tracking, and omp-kata flags every claimed-but-unclosed issue when the session ends. It is a tracking issue the user owns.
- **Do NOT `kata close` it.** It closes when `maint/sdk-$TARGET` merges, not when this run finishes. Leave it open even after the final report.
- Do not set `work.attention` on it and never set `OMP_KATA_ATTENTION`: attention stays on for the session, so a child whose subagent ends without closing still gets flagged.

You may `kata comment` on it, read it, and link children to it. Children are different: each child issue is claimed and closed by its own subagent (step 9).

Inputs (optional, from the invocation text): an explicit target version (default: upstream latest, or the version in the `maint/sdk-<T>` branch name when run inside that worktree), `--base <ref>` (default: `HEAD` of the invoking checkout; only used when this run creates the worktree), and a reconcile issue ref. Uncommitted changes in the invoking checkout are never included. Say so in the report if `git status --porcelain` there is non-empty.

## 1. Detect

Run from the current checkout (read-only in any checkout; in a fresh worktree run `bun install --frozen-lockfile` first):

```sh
bun scripts/preflight.ts --json
```

Read the `sdk-pins` finding:

- **No `sdk-pins` finding**: pins are current. Report `current at <pin>` and stop (inside a `maint/sdk-<T>` worktree whose pins already equal `<T>`, this is a resume: go to step 2).
- **`upstream npm lookup failed`**: report it and stop. Do not guess a version.
- **`pins disagree` (error)**: reconcile anyway. The target below realigns them.
- **`pinned at X, upstream latest is Y`**: `FROM = X`, `TARGET = Y` unless an explicit target was given.

Inside a `maint/sdk-<T>` worktree, `TARGET` is `<T>` from the branch name (an explicit target in the invocation must match it, else stop), and `FROM` is the pin at the branch's base (`BASE` in step 2).

Derive the package list from `package.json` dependencies starting with `@oh-my-pi/`, not from this file. If it differs from the seven in AGENTS.md, use the `package.json` list and note the drift in the report. Confirm `TARGET` is published for every package:

```sh
for p in <each @oh-my-pi package>; do npm view "$p@$TARGET" version; done
```

If any is missing, the candidate is the highest version all of them share above `FROM`; stop if there is none.

Two situations are blockers that need an **Ask** (anything else proceeds silently):

- `TARGET` crosses a major version from `FROM`: options `latest major` / `highest version within FROM's major` / `stop`. Recommended: latest major.
- `TARGET` is not the npm latest because a package lags: options `shared version <V>` / `stop and wait`. Recommended: shared version.

## 2. Placement and isolation

```sh
BRANCH=maint/sdk-$TARGET
MAIN=$(git worktree list --porcelain | awk 'NR==1{print $2}')   # the user's main checkout
```

**Am I in the maint worktree?** True when `git branch --show-current` is `$BRANCH` and `git rev-parse --git-dir` differs from `git rev-parse --git-common-dir`. Then set `WT=$(git rev-parse --show-toplevel)` and continue with step 3.

**Otherwise, create the worktree, hand the run to its session, and stop.** From any other checkout, `TARGET` is known by now, but no reconcile work happens here.

- `refs/heads/$BRANCH` exists and is an ancestor of the base (`git merge-base --is-ancestor $BRANCH <base>`): report `already reconciled to $TARGET` and stop.
- `refs/heads/$BRANCH` exists, unmerged: **Ask** (a blocker) with options `resume in the existing worktree` (name its path from `git worktree list` and its session; on this pick, hand off to that session as below, with `omp-web prompt --cwd <its path>` in place of the workspace id) / `stop`. Recreating it means deleting the user's branch: offer `delete and recreate` only with that stated in its description, and run it only on an explicit pick. Recommended: resume.
- A worktree directory for the branch exists but the branch does not: report it and stop.
- Otherwise create the worktree and its session through the fleet. Run from the invoking checkout:

```sh
omp-web worktree create --project "$MAIN" --branch "$BRANCH" --base <base> --json
```

It prints `{"entry": <roster entry>}`; `entry.cwd` is the new worktree and `entry.workspaceId` names its session. A failed command is a blocker: report its output and stop.

Then hand the run to that session, which wakes it if needed and returns once it accepted the prompt (the turn keeps running there):

```sh
omp-web prompt <entry.workspaceId> "/skill:sdk-reconcile $TARGET" --json
```

A failed `omp-web prompt` is not a blocker for the worktree: report its one-line reason and tell the user to run `/skill:sdk-reconcile $TARGET` in that session by hand.

Then **stop**. The final message names the session the run is in (`entry.workspaceId`, worktree `entry.cwd`, branch `$BRANCH`) and says the run started there (or that it must be started by hand, per above). No commit, install, bump or kata issue happens in the invoking checkout.

## 3. Setup in the worktree

Every command from here runs with `cwd = $WT` unless it names another worktree.

```sh
SKILL_DIR="$WT/.omp/skills/sdk-reconcile"   # helper scripts
OUT=/tmp/omp-sdk-$TARGET                    # scratch: snapshots, delta, ledger, logs, report (never committed)
BASE=$(git reflog show --format=%H "$BRANCH" | tail -n1)   # the commit the branch was created from
mkdir -p "$OUT"
exclude=$(git rev-parse --git-path info/exclude) && mkdir -p "$(dirname "$exclude")" \
  && { grep -qxF '/.kata-worktrees/' "$exclude" 2>/dev/null || echo '/.kata-worktrees/' >> "$exclude"; }
```

If the reflog is empty, take `BASE` from `$OUT/run.env`, or from the commit before the first `chore(sdk): upgrade` commit. Write `FROM`, `TARGET`, `BASE` to `$OUT/run.env`.

**Resume.** This worktree may already hold earlier work. Read `git log --oneline $BASE..HEAD`, `git worktree list`, `$OUT`, and the reconcile issue's children (below), then pick up at the first step whose output is missing. Do not redo a committed tier or a merged capability.

**Reconcile issue.** Find it, in order: `KATA_REF`, a ref in the invocation text, `kata search "SDK reconcile" --agent` (match on the `sdk.target` meta). If none exists:

```sh
kata create "SDK reconcile → $TARGET" --label sdk-reconcile --meta sdk.target=$TARGET \
  --idempotency-key sdk-reconcile-$TARGET --agent
```

Call its ref `RECON`. Do not claim it (see Rules).

## 4. Snapshot and bump

Snapshot the surface on the old SDK before bumping:

```sh
bun install --frozen-lockfile
bun "$SKILL_DIR/surface-snapshot.ts" --root "$WT" > "$OUT/surface-before.json"
```

On resume after the bump, regenerate `surface-before.json` from a throwaway checkout of the base: `git worktree add --detach "$OUT/base" $BASE`, `bun install --frozen-lockfile` there, and `--root "$OUT/base"`. That worktree is also the reference for attributing pre-existing failures in step 6 and is removed at the end (step 11).

Bump:

```sh
bun add --exact <every @oh-my-pi package>@$TARGET   # one command
bun "$SKILL_DIR/surface-snapshot.ts" --root "$WT" > "$OUT/surface-after.json"
bun "$SKILL_DIR/surface-snapshot.ts" --diff "$OUT/surface-before.json" "$OUT/surface-after.json" > "$OUT/surface-delta.md"
```

Verify before moving on:

- `package.json`: every `@oh-my-pi/*` dependency is exactly `$TARGET`. No other dependency changed.
- `bun.lock`: every `@oh-my-pi/*@<version>` entry, transitive ones included (`pi-natives*`, `omptype`, `snapcompact`, `omp-stats`, `pi-mnemopi`), resolves to `$TARGET`. Any other version means the set split: report it and stop.
- No `patchedDependencies` key appeared in `package.json`.

## 5. Triage the upstream delta

```sh
bun "$SKILL_DIR/changelog-delta.ts" --from $FROM > "$OUT/delta.md"
bun "$SKILL_DIR/changelog-delta.ts" --from $FROM --json > "$OUT/delta.json"
```

`delta.md` opens with the breaking sections and per-category counts; `delta.json` lists every entry as `{ package, version, category, heading, text }`. `surface-delta.md` lists added, removed, and changed settings, tabs, builtins, and tools, with where each new setting lands under the current layout, stale layout or `RENDERERS` entries, and `sdkHandled` flips. Its tool list is the SDK's static built-in names (`tools/builtin-names`); tools a session registers at runtime (MCP, extensions) come only from the changelog.

Read every entry, not just the breaking ones. Write `$OUT/ledger.md`: one row per entry (and per `surface-delta` line the changelog missed), with `category`, `omp-web touchpoint` (file or `none`), `verdict`, and the evidence (a grep hit, an SDK source location, or why it does not apply). Entries the same change repeats across packages share a row. Verdicts:

| Verdict       | When                                                                                                                    | Goes to                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `compat`      | The repo imports, calls, mirrors, or tests the changed thing, or runtime behavior on a repo code path changes           | Step 7                                                     |
| `removal`     | An API, setting, command, or tool the repo uses or exposes is gone                                                      | Step 7 (repo-internal) or Ask (user-visible, no replacement) |
| `deprecation` | The repo uses a deprecated API                                                                                          | Step 7 when the replacement is a mechanical swap; otherwise a follow-up |
| `fix-cleanup` | An upstream fix makes a local workaround, special case, or pinned-bug test dead                                         | Step 7                                                     |
| `surface`     | A new or extended capability, setting, command, tool, event, or mode the web could expose                               | Step 8                                                     |
| `n/a`         | Terminal-only rendering, keybindings, CLI startup/update, or an SDK area omp-web never reaches                          | Ledger only, with the reason                               |

How to find touchpoints:

- **Imports.** grep `from "@oh-my-pi/` across `apps lib scripts e2e`. Only symbols imported here break the build, but behavior changes reach any code path that calls into the SDK at runtime: sessions, settings, auth, stats, compaction, resume, session listing, subagents, collab.
- **Version-anchored comments.** grep for the literal `$FROM` (and older pins) in `apps lib scripts`. Comments such as `apps/session/resume-adapter.ts` ("revalidate on bump") and `apps/session/compaction-adapter.ts` describe specific SDK behavior. Re-check each claim against `node_modules/@oh-my-pi/*/src`, fix the code if the behavior moved, then update the literal.
- **Workarounds.** For each `Fixed` entry, grep the area it names plus `workaround|upstream|SDK bug|until the SDK` in `apps lib`. A workaround is dead only when the new SDK source proves the fix covers the case it handles; otherwise keep it and note why.
- **Surface map.** Where each SDK area meets omp-web:

| SDK area                                                                                           | omp-web touchpoint                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings registry and UI metadata (`config/registry`, `config/settings-ui`, pi-tui `settings-defs`) | `lib/sdk-settings/settings-layout.ts` (`HIDDEN_SETTING_PATHS`, `ADVANCED_SETTING_PATHS`, `TAB_SECTION_ORDER`, `WEB_TRUE_CONDITIONS`); `settings-model.ts` (coercion special cases, `NEXT_SESSION_PATHS`); `apps/session/transcript-history.ts` (`settingWriteReloadsHistory`); custom controls in `apps/web/components/settings/controls/` |
| Builtin slash commands (`slash-commands/builtin-registry`)                                         | `apps/web/prompt/sdk-builtins.ts` mirror (`sdk-builtins.test.ts` fails on drift); `command-registry.ts` kinds `local`/`forwarded`/`tui-only`; `prompt/commands.ts` `LOCAL_COMMANDS`; feature-owned commands in `apps/web/features/manifest.ts`                    |
| Built-in tools                                                                                     | `apps/web/components/chat/tools/renderers.ts` (`RENDERERS`, else `GenericToolCard`) and its design-system story                                                                                                                                                |
| `AgentSession` methods                                                                             | `apps/session/methods.ts` (`READ_ONLY_METHODS` in `lib/wire/protocol.ts`, `HISTORY_RELOAD`, readiness gating); additive `lib/wire/protocol.ts` shapes                                                                                                          |
| Agent session events                                                                               | `toWireEvent` in `apps/session/client-delivery.ts` (the only slimming point), web store consumers                                                                                                                                                              |
| Extension UI, dialogs, ask/approval flows                                                          | `apps/session/browser-ui.ts`, `apps/web/components/requests/`                                                                                                                                                                                                  |
| Auth, providers, models, stats, compaction, resume                                                 | their `apps/session/*-adapter.ts` and settings/auth code; `docs/src/content/docs/`                                                                                                                                                                             |

The previous bump, `ae56d3b chore(sdk): upgrade to 18.6.1 ...`, shows the typical compatibility blast radius: settings model, auth/login, stats config and sync, session lifecycle, and their tests.

## 6. Gate, cheapest first

```sh
bun run check:types
bun run lint
bun run format:check
bun run build:web
bun run test > "$OUT/test.log" 2>&1   # read failures back from the log; never pipe to tail/head
bun e2e/onboarding.ts
bun "$SKILL_DIR/smoke-session.ts" --root "$WT"
```

This is the release gate (`GATE_COMMANDS` in `scripts/release.ts`; re-read it in case it changed) plus lint and a real-session smoke. `smoke-session.ts` boots `apps/session/index.ts` against the operator's real agent dir and auth (the suites are hermetic and never do), reads the `/ws` browser-socket priming through `ready`, and prints JSON with `ok`, `frames`, and `sdkModel`. `sdkModel: null` means no default model resolved under the new SDK. Treat that as a regression if the same smoke on the base returns a model (`--root "$OUT/base"`).

Attribute every failure before fixing it. A failure the base commit also has is pre-existing: list it in the report and leave it alone. To check a failing test file against the base, use the throwaway base worktree from step 4 (`git worktree add --detach "$OUT/base" $BASE` and `bun install --frozen-lockfile` there if it is not there yet), then `bun scripts/test.ts <failing files>` with `cwd = $OUT/base`.

## 7. Adapt: compatibility tier, committed in the maint worktree

Work through every `compat`, `removal`, `deprecation`, and `fix-cleanup` row plus every gate failure caused by the bump, following the AGENTS.md editing workflows, all in `$WT` on `$BRANCH`. Delegate independent areas to subagents per AGENTS.md; each gets its ledger rows and the evidence, and edits `$WT` directly (compat work is one commit, not a fan-out).

- Prefer the SDK's new API over re-implementing removed behavior locally.
- **Settings mirror.** Removed rows come out of every manifest in `settings-layout.ts` (`settings-layout.test.ts` fails on stale entries). Changed type or default: re-check `coerceSettingValue` special cases and any custom control bound to the path. Every new row gets placed by the step 8 rules now, without an Ask, because an unplaced row shows on the web by default.
- **Builtin mirror.** Bring `sdk-builtins.ts` to the new registry. A new builtin with a headless handler is `forwarded`; a terminal-only one is `tui-only` and gets a `notice` naming the web alternative when one exists. An `sdkHandled` flip changes routing: check `command-registry.ts` and `LOCAL_COMMANDS` for a local handler that now duplicates or contradicts the SDK.
- **Removals.** Repo-internal use: migrate to the replacement. When a removal takes away something web users see or use (a settings row, a command, a tool card, a dialog, a documented behavior): if the changelog names a replacement, drop it from omp-web and migrate to the replacement (a rule-based choice, listed under Decisions). With no replacement it is a blocker, so **Ask**: `drop it from omp-web` / `keep it with a local implementation` (state the cost and that it diverges from the TUI) / `stop the reconcile`.
- **Fixes.** Delete dead workarounds and the tests that pinned the old bug; keep tests that pin consumer-visible behavior, and make sure one still covers the fixed path.
- Update or delete tests that pinned old SDK incidentals.
- **Upstream regression** (the SDK is wrong, not the repo): never work around it silently. This is a blocker, so **Ask** with options `stop, leave the worktree uncommitted` / `retarget to the highest earlier version without the regression` (name it, after checking its changelog) / `local workaround` (tagged comment naming the upstream version and evidence, plus a follow-up issue). Recommended: stop. Report the failing command, the SDK source location, and the changelog entry either way.
- **Docs ride in this commit.** `AGENTS.md`: the "SDK pins" bullet's version, plus any statement the new SDK made false. Re-run `bun scripts/preflight.ts --json`; for each `docs-sdk-literals` finding, update literals that describe the current pin and leave historical ones alone (for example `docs/src/content/docs/operations/updates.md` and `reference/files.md` cite `18.2.6` as the legacy patch target of releases up to 0.2.0, which is history, not drift). Update docs under `docs/src/content/docs/` whose described behavior changed (settings, auth, stats, environment, commands).
- The release changelog is generated from commit subjects, so there is no changelog file to edit. Use conventional types: `chore(sdk): ...` for the pin bump, `feat(...)` / `fix(...)` for consumer-visible adaptations (a dropped command or setting, a behavior change).

Re-run the full gate after the last fix, not just the files you touched. When green (apart from attributed pre-existing failures), commit directly in `$BRANCH`:

```sh
git add -A
git commit -m "chore(sdk): upgrade to $TARGET" -m "<one line per adaptation; upstream breaking changes, removals, and fixes handled>"
```

This commit must land before any capability branch exists: every one of them needs the new pin. Do not move on with a red suite.

## 8. Surface triage and the batched Ask

Classify every `surface` row and every new setting, builtin, and tool from `surface-delta.md`.

### Settings placement

A new SDK row with UI metadata shows on the web in its SDK tab unless the layout says otherwise. Step 7 already placed each one by these rules, in order; apply them with no Ask, and put every placement in the report:

1. Configures terminal rendering, terminal probes, keybindings, the status line, speech or voice, CLI startup or update, or another TUI-only behavior: `HIDDEN_SETTING_PATHS`.
2. Configures something the web has no counterpart for yet: `HIDDEN_SETTING_PATHS`, and the capability becomes a candidate below; the row moves out of hidden in that capability's branch.
3. Expert tuning (timeouts, thresholds, limits, retry and concurrency knobs, internal or experimental flags) that most users never change: `ADVANCED_SETTING_PATHS`.
4. Otherwise visible in its SDK tab. If its group is new, add it to that tab in `TAB_SECTION_ORDER` where it reads naturally.

A row the rules leave in doubt goes to `advanced`. Then, for every row that stays on the web:

- Gated by a terminal capability condition the web always satisfies: add it to `WEB_TRUE_CONDITIONS` (verify with an empty-environment probe, as the existing entries were).
- Only read when a session starts: add it to `NEXT_SESSION_PATHS` with a source citation, like the existing entries.
- Changes what the transcript shows: extend `settingWriteReloadsHistory`.
- A record, list, or compound type the generic controls render poorly: its custom control in `components/settings/controls/` (with a story) is part of a capability branch below.

### Capabilities

For each new capability (session method, event, mode, tool, command, extension UI hook, auth flow, provider feature), write one line: what a web user gets, the touchpoints from the surface map, the size (existing pattern and additive fields only / new wire frame or method / new UI area), and the risk. The default is **add**: every capability gets a child branch in step 9, with these refinements:

- **Add in this branch**: the normal case. Examples: a `forwarded` builtin that needs only its mirror row, a tool whose output deserves a dedicated card the way `bash`, `read`, and `edit` have one, a new read-only session method behind an existing panel.
- **New optional feature**: a whole new UI area. It enters `apps/web/features/manifest.ts` as `in-development` (off, cannot be enabled), so it can land incrementally without user exposure.
- **Not built**: terminal-only (ledger `n/a`), duplicates existing web behavior, or needs a wire version bump. Say why in the report; a capability that is real but cannot be added now gets a follow-up issue, not a branch.

A new tool falls back to `GenericToolCard`, which is acceptable; add a dedicated card only when its result is structured (diffs, tables, images, trees) and the generic card would bury it.

### The batched Ask

Ask only when a scope or implementation choice clearly needs the user: a capability that could reasonably ship as a minimal mirror row or as a full UI area, two materially different designs, product direction the rules cannot settle, or an ambiguous classification. A capability with one sensible implementation is added without asking. Batch every such question into one `ask` call (several calls only if the list is long; group related items into one question). Per question, options such as `minimal` / `full` / `new in-development feature` / `follow-up issue only` / `skip`, the value, size and touchpoints in each description, and the rules' pick as `recommended`. Do it once, after triage and before step 9.

If nothing needs the user, skip the Ask and write `no Ask needed: <why>` under Decisions. Record each answer and each rule-based choice for the report.

## 9. Fan out: one child issue, branch and worktree per capability

Run in `$WT` (the integration branch `maint/sdk-$TARGET`). This is the kata delegation layout, with `maint/sdk-$TARGET` in the role of the integration branch.

For each capability to add, with `<slug>` a short kebab-case name for the change (never a kata ref):

```sh
kata create "<capability> (SDK $TARGET)" --parent RECON \
  --meta work.branch=kata-task/sdk-$TARGET/<slug> --idempotency-key sdk-$TARGET-<slug> \
  --body "<value, size, touchpoints, SDK version, changelog entry, decision, ledger row>" --json
git worktree add --no-track -b kata-task/sdk-$TARGET/<slug> \
  "$WT/.kata-worktrees/sdk-$TARGET/<slug>" "$BRANCH"
```

The child ref is `.issue.short_id` in the JSON; re-running `kata create` with the same key is safe. A capability that is real but not built (wire bump, deferred by an Ask answer) gets a follow-up issue instead, `kata create ... --related RECON --idempotency-key sdk-$TARGET-followup-<slug>`, and no branch.

Spawn one `task` subagent per child, all in one batch when they are independent. Each assignment contains: the child ref, the task branch name, the absolute worktree path, the full context (this skill's repo invariants below, the ledger row, the decision, the touchpoints; the child does not see this conversation), and the ids of every sibling. Tell it to:

- `kata claim <child ref> --agent` first, keep `work.attention` and `work.attention_msg` current, and run `bun install` in its worktree before any check (a fresh worktree has no `node_modules`);
- edit, build, test, and commit only in its worktree on its task branch, and never switch branches, merge, rebase, push, or touch another branch or worktree;
- run the checks that cover its change (types, lint, format, the affected tests, its story), not the full suite: the full suite runs after the collapse;
- carry its own docs (docs pages and AGENTS.md lines the capability changes) in its commit, move its settings row out of hidden when it adopts that capability, and use `feat(sdk): <capability> (SDK $TARGET)` as the commit subject;
- close the child with `kata close <child ref> --done --message "<what changed, how verified>" --commit <sha> --agent` when done. A child never Asks the user itself: when blocked on a decision it sets `work.attention` to `needs-human` with one concrete question in `work.attention_msg` and a comment, which only signals you (the orchestrator), and keeps going on whatever it can;
- never cite the child ref in code, docs, file or directory names, branch names, or commit messages.

Each slice follows the repo invariants: wire additions with producers, consumers, dispatch classification, and behavior tests together; overlays through `ModalHost`; component changes with their design-system story; optional features through the feature registry.

Parallel siblings coordinate file edits over IRC (`write agent://<id>`), whether or not their files look disjoint. Before editing a file a sibling tells the others what it will change there; siblings in the same file agree on who adds a shared helper or interface, its name and signature, and where each change goes. A sibling never duplicates, reverts, or works against another's change. A sibling that needs another's change reports the dependency to you; that work starts from `$BRANCH` after the other's branch is collapsed in.

Wait without blocking your own work, as an async bash job:

```sh
kata wait <child refs> --until attention --any --timeout 10m
```

It returns when any child sets a non-`ok` attention or closes (exit 8 is a timeout, not a child failure). On a blocked child, read it (`kata show <ref> --agent`), then answer through its inbox with `kata notify <ref> --to <actor>/<AgentId> --message "<guidance>"` (`<AgentId>` from the `task` result), or take the work over. If the question needs the user (a blocker under the Rules), **Ask** it from this session, batching questions from children blocked at the same time, then pass the answer to the child. A child whose subagent ended without closing keeps its branch out of the collapse until you have inspected it. Read the child's state, never write its `work.*` metadata. For non-trivial changes spawn `reviewer` on `git diff maint/sdk-$TARGET...kata-task/sdk-$TARGET/<slug>` before collapsing it. A slice that cannot go green is not merged: report it as blocked with evidence, and leave its branch.

## 10. Collapse into `maint/sdk-$TARGET`

When a batch of task branches is finished (children closed), merge recursively in groups until one branch is left. Never rebase, squash, or amend: the child commit SHAs recorded on the issues must stay reachable from `$BRANCH`.

1. **Group** branches likely to interact (same files per `git diff --name-only $BRANCH...<branch>`, same subsystem), 2 to 4 per group; disjoint branches can go in larger groups. A branch with no partner goes up a level unchanged.
2. **Merge each group** into a temporary branch made from the current `$BRANCH`:

   ```sh
   git worktree add --no-track -b kata-merge/sdk-$TARGET/<group-slug> \
     "$WT/.kata-worktrees/sdk-$TARGET/<group-slug>" "$BRANCH"
   ```

   In that worktree, `bun install`, then `git merge --no-ff -m "<what this branch adds>" <branch>` for each member, one at a time, and run the checks covering the group. Fix breakage with a new commit on the merge branch. Independent groups can go to parallel `task` subagents.
3. **Repeat** on the resulting branches until one is left.
4. **Collapse.** In `$WT` (on `$BRANCH`): `git merge --no-ff -m "<what this batch adds>" <last-branch>`. A batch of one task branch merges directly. Resolve conflicts keeping both sides' intent; never take one side wholesale (`-X ours`, `-X theirs`, `git checkout --ours/--theirs`) unless the other side is fully contained in it. If you cannot tell how two changes combine, give the conflict to a `task` subagent with both child issues and both diffs.
5. **Gate.** Re-run the full step 6 gate, smoke included, on `$BRANCH`. Fix failures with a new commit on `$BRANCH`.
6. **Clean up.** For every merged task and merge branch: `git worktree remove <path>`, then `git branch -d <branch>` (never `-D`: `-d` refuses an unmerged branch, which tells you something was not collapsed). Also `git worktree remove --force "$OUT/base"` if it exists.

Do not ask the user what to do with `$BRANCH` when done. It waits in `$WT` for the user to merge.

## 11. Report

Write the report to `$OUT/report.md`, post it on the reconcile issue, and make it your last message:

```sh
kata comment RECON --body-file "$OUT/report.md" --agent
```

Do not claim or close the reconcile issue; it is still open after this comment and closes when `maint/sdk-$TARGET` merges.

The last message is the same report as rendered Markdown (headings, bullets, tables, inline code), never inside a fenced code block, and nothing after it. Keep every section, in this order; write `none` for an empty one. Use one bullet per item rather than packing a section into one line, and tables where rows compare (gate commands, settings placement, commits).

- `# SDK reconcile: <current | reconciled | blocked | already reconciled | skipped>`, then one line: `<FROM>` → `<TARGET>`.
- `## Branch`: `<BRANCH>` at `<WT>`; a table of commits on it since the base (SHA, subject, including the compatibility commit and the `--no-ff` merges), or `uncommitted`; other unmerged `maint/sdk-*` branches (list or none).
- `## Upstream`: entry counts per category; each breaking section on its own bullet, marked relevant or not relevant with the reason.
- `## Ledger`: the `$OUT/ledger.md` path; counts of compat/removal/deprecation/fix-cleanup rows handled and of n/a rows, with the one-word reasons grouped.
- `## Changes`: one bullet per area adapted and why.
- `## Settings`: a table of new rows (path, placement visible/advanced/hidden, live or next-session); removed rows; other manifest edits; changed defaults.
- `## Surface`: a table of capabilities: child issue, task branch, closing commit SHA, merged yes/no; new in-development features; new wire methods or fields (additive, no protocol bump); follow-up issues for what was not built, with the reason.
- `## Decisions`: each Ask question → the user's answer, or `no Ask needed: <why>`; every rule-based choice (settings placement, drops with a named replacement, a skipped capability, an additive-wire deferral) as `rule: <choice> (<rule applied>)`; judgment calls made inside a slice.
- `## Gate`: a table of each command → pass/fail with counts; pre-existing failures named; the profile comparison when transport files changed.
- `## Smoke`: smoke-session `ok`, `sdkModel`, frames; any live exercise of new surface.
- `## Docs`: AGENTS.md and docs pages touched, and in which commit.
- `## Follow-ups`: deferred capabilities with value and size; untested paths; blockers with evidence; process incidents (writes outside the worktree, recovered how).
- `## Next`: merge from the main checkout with `git -C <main checkout> merge maint/sdk-<TARGET>`, then remove the worktree (`git worktree remove <WT> && git branch -d maint/sdk-<TARGET>`) and close the reconcile issue with the merge commit as evidence; or discard with `git worktree remove <WT> && git branch -D maint/sdk-<TARGET>`.
