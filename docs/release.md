# omp-web: releases & distribution

Durable documentation for the distribution and update channel and the release orchestrator (`scripts/release.ts`), extracted from the former `release-plan.md` (removed). The release channel contract, the update-channel contract, and the release-script spec below are load-bearing: the release script and `omp-web update` implement them, and manual releases must not violate them.

## Release channel: GitHub Releases

GitHub Releases is the distribution and update channel, period:

- `omp-web update` is built for it (manifest + tarball assets, `releases/latest/download/…`, sha256 verify, pinned-dir re-install).
- Install from GitHub needs no registry: `bun add https://github.com/nibblebot/omp-web/releases/download/v<x>/omp-web-<x>.tgz` (or the install script pointed at the tarball). `private: true` stays.

## Update-channel contract (load-bearing, implemented)

- Manifest asset at the stable URL `https://github.com/nibblebot/omp-web/releases/latest/download/release-manifest.json`:
  ```json
  { "version": "0.2.0", "tarball": "omp-web-0.2.0.tgz", "sha256": "…" }
  ```
- `tarball` resolves against the same `…/releases/latest/download/` base; `--version x.y.z` swaps the base to `…/releases/download/v<x.y.z>/` → **every** release must attach `omp-web-<version>.tgz` + `release-manifest.json` with exactly these names.
- sha256 verification against the manifest happens before `bun add` (tarball installs carry no registry integrity metadata; it's our job).
- `releases/latest/download/<asset>` always redirects to the newest release: **never attach the manifest to drafts or prereleases**, or `update` will offer them.
- `apps/cli/update.ts` defaults the channel to `GITHUB_RELEASES_BASE` (`https://github.com/nibblebot/omp-web/releases/latest/download`); `OMP_WEB_UPDATE_URL` overrides it (the local E2E and tests use the override).

## Release orchestrator: `scripts/release.ts`

One command: `bun scripts/release.ts [<x.y.z>] [--dry-run] [--yes] [--notes-file <path>] [--stage | --go]`. No version arg → **compute the bump** from commit classification. `<x.y.z>` → explicit version (overrides the computed bump). `--dry-run` → skip the gate, run the preconditions, commit review and changelog, print the plan, touch nothing. `--notes-file <path>` → use a hand-written markdown file as the GitHub release notes instead of the changelog section (the changelog is still generated, committed to `CHANGELOG.md`, and used everywhere else; the flag only replaces what `gh release create --notes-file` gets). `--go` publishes the staged release: it takes no version argument and no `--notes-file` (edit `dist-release/notes.md` instead).

**Two release modes**: `--yes` (or interactive confirm) = fully automatic: generate, validate, publish in one run. `--stage` = generate + validate everything (version write, `CHANGELOG.md`, tarball, manifest, notes, packaged-release checks) and **stop before publishing**; review `CHANGELOG.md` + `dist-release/*` (edit `dist-release/notes.md` to change the GitHub notes), then `bun scripts/release.ts --go [--yes]` publishes the staged artifacts (re-validates the staged state: tree changes limited to `package.json` (optional) and `CHANGELOG.md` (required), manifest version/sha256 consistency, tarball integrity, changelog section present, plus branch, `gh` auth, `origin` and tag absence; refuses anything else). A re-run of `--stage` on a staged tree fails the clean-tree precondition with a `--go` hint. Steps, failing fast in order:

1. **Preconditions**: clean working tree; on the default branch (`main`); `gh` CLI present and authed; an `origin` remote exists (the tag check, the push and the `gh` repo pinning all assume it). The tag-absence check for `v<x.y.z>` (local and origin) and the version checks run once the target version is known, after step 3.
2. **Review commits since previous release** (deterministic): `git log --no-merges <prev-tag>..HEAD` (the prev tag comes from `git describe --tags --abbrev=0 --match "v*"`; no prev tag → all commits). Merge commits and subjects starting `release:` (the release commits themselves) are excluded. Classify each remaining commit into exactly one of six classes, first match wins: a body line starting `BREAKING CHANGE:` or `BREAKING-CHANGE:` (the uppercase Conventional Commits footer; prose mentioning breaking changes does not count), or a `type!:`/`type(scope)!:` subject (compound types like `fleet+ui!:` included) → breaking; `feat:`/`feat(scope):` → feat; `fix:`/`fix(scope):` → fix; `perf:`/`perf(scope):` → perf; `docs:`/`docs(scope):` → docs; everything else (`chore:`, `refactor:`, `test:`, `style:`, `build:`, `ci:`, compound `fleet+ui:` or `test+fix:`, untyped subjects such as `feature x`) → chore. Print each classified commit with its hash plus a counts line.
3. **Bump**: breaking → major; any feat → minor; else patch, with a computed major clamped to minor while the current version is `0.x.y` (pass the version explicitly to reach `1.0.0`). No version arg: apply to the current `package.json` version (first release: no `v*` tag → keep that current version). Explicit arg wins, and a target that is not newer than the current version fails. Show the computed target (the tag itself prints in the dry-run and confirm summaries).
4. **Gate**: the exported `GATE_COMMANDS` list, in this exact order: `bun install --frozen-lockfile`, `bun run check:types`, `bun run format:check`, `bun run build:web`, `bun run test`, `bun e2e/onboarding.ts`. The script stops at the first failure. (The install runs first so every later command sees the pinned dependencies: a `node_modules` left over from before an SDK pin bump would otherwise test the old SDK. `--frozen-lockfile` writes nothing to the tree and fails when `bun.lock` disagrees with `package.json`. Lint is warnings-tolerant per repo convention; skip it as a gate. `build:web` runs before `test` as a fast sanity gate that the UI bundle still compiles without warnings, since any Vite or Rolldown warning fails it; the test suite itself needs no built `dist/`, which is gitignored and absent on fresh worktrees. The last command is the offline distribution/onboarding E2E: pack, sandboxed pinned install, first-run config, bare `omp-web` start, spawn, and update round trip.)
5. **Changelog** (deterministic, commits only): the section is generated from the commit subjects classified in step 2. No prose, no model, no hand-curated input.
   - Section format: `## v<x.y.z>, YYYY-MM-DD`, then for each non-empty group a blank line, a `### <heading>` line and the bullets, with a trailing newline. There is no overview paragraph, and empty groups are omitted (no heading).
   - Groups, in this order:

     |Class|Heading|Rule|
     |---|---|---|
     |breaking|Breaking changes|a body line starting `BREAKING CHANGE:` / `BREAKING-CHANGE:`, or `type!:` / `type(scope)!:` (including compound types like `fleet+ui!:`)|
     |feat|Features|`^feat(\([^)]*\))?:`|
     |fix|Fixes|`^fix(\([^)]*\))?:`|
     |perf|Performance|`^perf(\([^)]*\))?:`|
     |docs|Docs|`^docs(\([^)]*\))?:`|
     |chore|Chores|everything else: chore, refactor, test, style, build, ci, untyped subjects, compound `fleet+ui:` / `test+fix:`|

     Breaking wins over every other class. Every commit lands in exactly one group.
   - Bullets: one per commit, `- <full subject verbatim> ([<8-char hash>](<commit URL of that hash>))` (`fallbackBullets`).
   - Prepend the section to committed `CHANGELOG.md` (created on first release). The section is also the GitHub release notes, unless `--notes-file` replaces them.
   - Size limit: GitHub refuses a release body over 125,000 characters (`RELEASE_NOTES_MAX_CHARS`), and `gh release create` runs only after the tag is on origin, so the notes (manual or generated) are checked right after the changelog step, before the dry-run summary and before anything is written or pushed (`notesProblem`); `--go` checks the staged `dist-release/notes.md` again (`stagedProblems`). Over the limit, shorten the notes or pass `--notes-file`.
6. **Confirm** (unless `--yes`; skipped in `--stage` mode, which stops after validation): print the tag, repo and commit count, then prompt `y/N`. The version and bump rationale print during step 3; the changelog preview prints only under `--dry-run`.
7. **Version + build + pack**: write `<x.y.z>` into `package.json`; `bun run build` → `bun pm pack` → `omp-web-<x.y.z>.tgz`.
8. **Manifest + validate**: sha256 the tarball → `release-manifest.json` (schema above). Validate the packaged release: tarball name matches convention; contains `package/dist-bundle/cli.js`; first line is the `#!/usr/bin/env bun` shebang; the version stamp appears in the bundle; manifest sha256 matches the computed one. Then the **packed-tarball smoke** (`smokePackedTarball(tgzPath, version)`): install the packed tarball for real with `bun scripts/install-omp-web.ts <abs tgz> --prefix <sandbox>/datahome --bin-dir <sandbox>/bin` inside a tracked `mkdtemp` sandbox under the system temp dir, with `HOME=<sandbox>/home` and `BUN_INSTALL=<sandbox>/bun` pointed inside that sandbox so the installer's global-removal path can never touch the operator's real global install, then run `<sandbox>/bin/omp-web --version` and require stdout, trimmed, to equal the release version exactly. The sandbox is always removed, success or failure. A smoke failure throws and stops the run: the tarball is the thing being published, so it must install and report its own version. Artifacts move to `dist-release/` (gitignored).
9. **Stage stop**: in `--stage` mode this is the last step. Write `dist-release/notes.md`, print the review summary + the `--go` command, exit 0 with nothing published. Automatic mode continues.
10. **Commit + tag + push**: `git add package.json CHANGELOG.md` then `git commit -m "release: v<x.y.z>"`, `git tag v<x.y.z>`, `git push origin main --follow-tags`.
11. **Release**: `gh release create v<x.y.z> dist-release/omp-web-<x.y.z>.tgz dist-release/release-manifest.json --repo nibblebot/omp-web --title "v<x.y.z>" --notes-file dist-release/notes.md`. Always a full, published (non-draft, non-prerelease) release.
12. **Verify**: retry `curl -fsSL …/releases/latest/download/release-manifest.json` until it reports the just-uploaded version (latest-resolution can lag; up to 12 attempts, five seconds apart); cross-check the downloaded tarball's sha256 against the manifest it just served; confirm the tarball downloads.

`--go` replays steps 10-12 from the staged state after re-validating it (stagedProblems: manifest version/sha256 consistency, tarball integrity, notes artifact presence, `CHANGELOG.md` section; tree changes limited to `package.json` (optional) and `CHANGELOG.md` (required)), plus branch, `gh` auth, `origin` and tag absence. In `publishStaged`, the packed-tarball smoke runs again once the staged checks pass (after the optional confirmation prompt) and before the commit, tag and push, so the artifacts that are actually published are the ones that just installed cleanly.

**Discord announcement draft** (`discordDraft`, nothing is posted): after the changelog step the script builds a Discord message for the release. `--dry-run` prints it; a real run writes it to `dist-release/discord.md` once the packed-tarball smoke passes (so `--stage` leaves it for review next to `notes.md`), and the end of a publishing run (automatic or `--go`) prints it, ready to paste. It holds, in order:

- `**omp-web v<x.y.z>** is out.`
- The SDK version: the `@oh-my-pi/pi-coding-agent` pin in `package.json` against the one at the previous tag, `**oh-my-pi SDK:** upgraded <from> → <to>` when the pin moved, `<to> (unchanged)` when it did not (just `<to>` on a first release).
- **Breaking changes**, then **New features** (feat commits that are omp-web's own; commits whose every scope is internal, `design-system`, `dev` or `release`, stay in the changelog but out of the draft, `isInternalCommit`), and features that only bring an SDK capability in (an `sdk` scope such as `feat(sdk):`, or a subject ending in `(SDK x.y.z)`; `isSdkCommit`) stay out: the SDK line stands for them. Each line is the commit subject without its `type(scope):` prefix or `(SDK …)` tag, with a zero-width space after every `@` so nothing becomes a mention; identical lines appear once. Empty lists are left out.
- `Plus N fixes and M performance improvements.` when there are any, then the README's install one-liner for new users (`INSTALL_COMMAND`), the `omp-web update` hint for existing ones, the release page link and the GitHub repository link.

Every list runs most important first. A commit's weight is the lines it added and removed in product files (`git log --numstat`, `parseCommitWeights`; tests, docs, `apps/design-system/`, `e2e/`, Markdown, `bun.lock` and binary files do not count); commits that read the same line add up, and equal weights keep the newest first. New features shows its top 8 lines (`DISCORD_LIST_MAX_LINES`); breaking changes are never capped. Discord caps a message at 2,000 characters (`DISCORD_MESSAGE_MAX_CHARS`): past that, the longest list loses its last line, repeatedly, until the draft fits. Every cut list ends in `- …and N more`.

Tests: `scripts/test/release.test.ts`: pure deterministic core only (classification, bump computation, changelog section formatting, Discord draft, manifest generation, validation, precondition checks, argument parsing, staged-artifact and staged-tree validation). The script is idempotent-safe only up to the tag step. Once the tag is pushed, re-running must refuse at the tag check (the tag exists locally and on origin).

## Preflight: `scripts/preflight.ts` (advisory, standalone)

`bun scripts/preflight.ts [--strict] [--json] [--offline]` reports release drift. Run it before cutting a release. It is standalone by decision: `scripts/release.ts` does not call it, so a finding never blocks a release run by itself.

Exit codes: 0 when the report is clean; 1 when any finding has severity `error`; and 1 when `--strict` is passed and the report contains warnings. Every finding is `error` or `warn`.

Errors (the checkout is internally inconsistent):

- the seven `@oh-my-pi/*` pins in `package.json` disagree with each other (they are one set and move together);

Warnings (drift that is not a broken release by itself):

- the pinned `@oh-my-pi/*` versions are behind the upstream npm latest;
- commits are unpushed relative to `origin/main` (the release pushes to `origin/main`);
- `gh` is not authenticated;
- an unchecked Markdown task box in `docs/*.md` or `docs/src/content/docs/**/*.md` (line-anchored task items; prose that quotes the box syntax is not a finding);
- a relative link in the docs resolves to no file;
- a documented gate list disagrees with `GATE_COMMANDS` in `scripts/release.ts`;
- a stale SDK version literal in a docs page.

`--offline` never invokes npm: the two npm-backed checks (pins behind upstream latest, stale SDK version literals) report as skipped, and every other check still runs. `--json` prints the whole report as one JSON object on stdout instead of the text report; usage errors go to stderr in either mode. (This is the repository script; `omp-web preflight --profile <id>` is the unrelated provider-profile check in the CLI.)

## Risks & constraints (release-relevant)

- Asset naming convention is a hard contract: `--version x.y.z` constructs `omp-web-<x.y.z>.tgz` URLs blindly. The release script enforces it; manual releases must not.
- Manifest on a prerelease/draft poisons the `latest` channel for `update`. The release script must always create a full, published (non-draft, non-prerelease) release.
- sha256 is computed over the exact bytes uploaded; generate the manifest after packing, never before a rebuild.
- Private repo + `update` = asset downloads need a token; don't go private unless update gains auth. Public repo is the default assumption.
- `package.json` version is the single source of truth; `apps/cli/version.ts` reads it (define stamp in the bundle). The release script is the only thing that bumps it.
- Commit classification is prefix-based and imperfect (compound prefixes like `fleet+ui:` classify as `chore` → patch). The classified commits and their counts are printed and the target version is confirmed before tagging; explicit version arg overrides.
- Git identity comes from the operator's Git configuration; the script never sets or overrides one. Repo is MIT-licensed (`LICENSE`).
- The packed-tarball smoke is the only proof that the asset being published installs and reports its own version. It is deliberately sandboxed (`mkdtemp`, `HOME` and `BUN_INSTALL` inside the sandbox), so it can never touch the operator's real global install; do not "simplify" it into an install against a real prefix or a shared store.
- Preflight is advisory: the orchestrator never calls it, so a release can run with error and warning findings present. Read the report and judge; do not treat a green preflight as a substitute for the gate, or a red one as a release blocker by itself.

## Release history and CI

The repository is public. `v0.1.0` and `v0.1.1` shipped on 2026-08-20, `v0.2.0` on 2026-09-21 and `v0.2.1` on 2026-09-25; the stable latest-download manifest serves `0.2.1`. The release workflow is documented in this file and implemented by `scripts/release.ts`.

The live channel is verified by the release script only as far as the manifest poll in step 12. A full live-channel walk (install from the real release URL, then `omp-web update` against the real channel) has no recorded result: `bun e2e/onboarding.ts` exercises install and update against local fixtures, and the packed-tarball smoke installs the local artifact. Treat that path as unproven until someone records it.

There is no product CI. The only workflow is `.github/workflows/pages.yml`, which builds the Starlight site from `docs/` and the static App demo (`bun run build:demo`) and deploys both to GitHub Pages (docs at https://nibblebot.github.io/omp-web/docs/, demo at https://nibblebot.github.io/omp-web/demo/, the root redirecting to the docs) on every push to `main` or when dispatched manually. It builds and deploys only; nothing checks, tests, or runs on pull request. The release script's local gate plus its validation and smoke steps are the quality bar for a release.
