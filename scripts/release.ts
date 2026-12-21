/**
 * omp-web release orchestrator (docs/release.md, "Release orchestrator").
 *
 * One command: `bun scripts/release.ts [<x.y.z>] [--dry-run] [--yes]`.
 *
 * The deterministic core (commit classification, version bumping, changelog
 * section, manifest generation, tarball validation) is exported for unit
 * tests; `main` wires it to git/gh/bun. The changelog is commits only: one
 * line per commit, grouped by class.
 */
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import * as readline from "node:readline/promises";
import { compareVersions, sha256Of } from "../apps/cli/update";

export const GITHUB_REPO = "nibblebot/omp-web";
export const GITHUB_RELEASES_BASE = "https://github.com/nibblebot/omp-web/releases/latest/download";
export const COMMIT_URL = "https://github.com/nibblebot/omp-web/commit/";
export const MANIFEST_NAME = "release-manifest.json";
export const ARTIFACT_DIR = "dist-release/";

/**
 * Release gate: the exact argv lists run in order after the version is
 * picked and before anything is generated. The frozen-lockfile install comes
 * first so every later command runs against the pinned dependencies (a stale
 * `node_modules` after an SDK pin bump fails the suite against the wrong SDK),
 * and it fails when `bun.lock` disagrees with `package.json`.
 * `e2e/onboarding.ts` is the offline end-to-end walk (pack, pinned install,
 * update round-trip). The dry-run plan derives its gate lines from this list,
 * so the plan, the loop and the docs scan can never disagree.
 */
export const GATE_COMMANDS: readonly (readonly string[])[] = [
	["bun", "install", "--frozen-lockfile"],
	["bun", "run", "check:types"],
	["bun", "run", "format:check"],
	["bun", "run", "build:web"],
	["bun", "run", "test"],
	["bun", "e2e/onboarding.ts"],
];

/** Dry-run line for the packed-artifact smoke (see smokePackedTarball). */
function smokeLine(version: string): string {
	return `bun scripts/install-omp-web.ts ${ARTIFACT_DIR}omp-web-${version}.tgz --prefix <sandbox>/datahome --bin-dir <sandbox>/bin, then <sandbox>/bin/omp-web --version`;
}

/**
 * The command plan a dry run prints: the gate (GATE_COMMANDS), then build,
 * pack, the packed-artifact smoke, and the publish steps.
 */
export function releasePlan(tag: string, version: string): string[] {
	return [
		...GATE_COMMANDS.map((cmd) => cmd.join(" ")),
		"bun run build",
		"bun pm pack",
		smokeLine(version),
		"git add package.json CHANGELOG.md",
		`git commit -m "release: ${tag}"`,
		`git tag ${tag}`,
		"git push origin main --follow-tags",
		`gh release create ${tag} ${ARTIFACT_DIR}omp-web-${version}.tgz ${ARTIFACT_DIR}${MANIFEST_NAME} --repo ${GITHUB_REPO} --title "${tag}" --notes-file ${ARTIFACT_DIR}notes.md`,
	];
}

/** The gate seam: argv → process result (the real `run` below, fakes in tests). */
export type GateRunner = (args: string[]) => Promise<RunResult>;

/**
 * Release gate loop: run GATE_COMMANDS in order and stop at the first
 * non-zero exit (throwing, so `main` aborts before anything is generated).
 * `--dry-run` only announces the skip; the plan preview is its real output.
 * The runner is injected so tests can pin ordering/abort without spawning.
 */
export async function runGate(dryRun: boolean, runner: GateRunner = run): Promise<void> {
	if (dryRun) {
		console.log("release: skipping gate (--dry-run)");
		return;
	}
	for (const cmd of GATE_COMMANDS) {
		const line = cmd.join(" ");
		console.log(`release: running ${line}`);
		const res = await runner([...cmd]);
		if (res.status !== 0) fail(`gate failed: ${line} (exit ${res.status})${tail(res.stderr)}`);
		console.log(`release: ok gate ${line}`);
	}
}

export type CommitClass = "breaking" | "feat" | "fix" | "perf" | "docs" | "chore";

export interface CommitInfo {
	hash: string;
	subject: string;
	body: string;
}

export interface Group {
	cls: CommitClass;
	heading: string;
	commits: CommitInfo[];
}

const HEADINGS: Record<CommitClass, string> = {
	breaking: "Breaking changes",
	feat: "Features",
	fix: "Fixes",
	perf: "Performance",
	docs: "Docs",
	chore: "Chores",
};

const GROUP_ORDER: CommitClass[] = ["breaking", "feat", "fix", "perf", "docs", "chore"];

const USAGE =
	"usage: bun scripts/release.ts [<x.y.z>] [--dry-run] [--yes] [--notes-file <path>] [--stage | --go]";

/** Parsed CLI surface for the release orchestrator. */
export interface ReleaseArgs {
	/** Explicit version (positional); else computed from the commit classes. */
	version?: string;
	dryRun: boolean;
	yes: boolean;
	/** Manual release notes for gh (markdown file); else the changelog section. */
	notesFile?: string;
	/** Generate + validate everything, then stop before publishing (review mode). */
	stage: boolean;
	/** Publish a previously staged release (no generation). */
	go: boolean;
}

/** Pure argv parsing: flags, one optional positional version. */
export function parseReleaseArgs(
	argv: string[],
): { ok: true; args: ReleaseArgs } | { ok: false; error: string } {
	const args: ReleaseArgs = { dryRun: false, yes: false, stage: false, go: false };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--dry-run") {
			args.dryRun = true;
			continue;
		}
		if (arg === "--yes") {
			args.yes = true;
			continue;
		}
		if (arg === "--notes-file") {
			const value = argv[++i];
			if (value === undefined) return { ok: false, error: "--notes-file requires a path argument" };
			args.notesFile = value;
			continue;
		}
		if (arg === "--stage") {
			args.stage = true;
			continue;
		}
		if (arg === "--go") {
			args.go = true;
			continue;
		}
		if (arg.startsWith("-") || args.version !== undefined) {
			return { ok: false, error: `unknown flag: ${arg}` };
		}
		args.version = arg;
	}
	if (args.stage && args.go) return { ok: false, error: "--stage and --go are mutually exclusive" };
	if (args.go) {
		if (args.version !== undefined)
			return { ok: false, error: "--go publishes the staged release; pass no version" };
		if (args.notesFile !== undefined)
			return {
				ok: false,
				error: "--go publishes the staged release; edit dist-release/notes.md to change the notes",
			};
	}
	return { ok: true, args };
}

/**
 * Classify a commit subject/body (conventional-commits prefixes). A breaking
 * match wins over everything; feat/fix/perf/docs need the exact `type:` or
 * `type(scope):` prefix; everything else (chore, refactor, test, style,
 * build, ci, untyped subjects, compound prefixes like `fleet+ui:`) is "chore".
 */
export function classifyCommit(subject: string, body: string): CommitClass {
	// A `BREAKING CHANGE:` / `BREAKING-CHANGE:` footer (uppercase, at a line
	// start, per Conventional Commits) wins over everything; prose such as
	// "upstream breaking changes" in a body is not a footer.
	if (/^BREAKING[ -]CHANGE:/m.test(body)) return "breaking";
	// type!: and compound type+scope!: (e.g. "feat!:", "fleet+ui!:").
	if (/^[a-z]+(?:[a-z+]*)?!:/.test(subject)) return "breaking";
	// type(scope)!: (e.g. "feat(ui)!:").
	if (/^[a-z]+(?:[a-z+]*)?\([^)]*\)!:/.test(subject)) return "breaking";
	if (/^feat(\([^)]*\))?:/.test(subject)) return "feat";
	if (/^fix(\([^)]*\))?:/.test(subject)) return "fix";
	if (/^perf(\([^)]*\))?:/.test(subject)) return "perf";
	if (/^docs(\([^)]*\))?:/.test(subject)) return "docs";
	return "chore";
}

/**
 * Group commits by class, fixed order breaking/feat/fix/perf/docs/chore;
 * empty groups omitted. `release:` subjects (the release commits themselves)
 * are excluded.
 */
export function groupCommits(commits: CommitInfo[]): Group[] {
	const byClass: Record<CommitClass, CommitInfo[]> = {
		breaking: [],
		feat: [],
		fix: [],
		perf: [],
		docs: [],
		chore: [],
	};
	for (const commit of commits) {
		if (commit.subject.startsWith("release:")) continue;
		byClass[classifyCommit(commit.subject, commit.body)].push(commit);
	}
	return GROUP_ORDER.filter((cls) => byClass[cls].length > 0).map((cls) => ({
		cls,
		heading: HEADINGS[cls],
		commits: byClass[cls],
	}));
}

/** Semver bump from classified groups: breaking -> major, feat -> minor, else patch. */
export function computeBump(groups: Group[]): "major" | "minor" | "patch" {
	if (groups.some((g) => g.cls === "breaking")) return "major";
	if (groups.some((g) => g.cls === "feat")) return "minor";
	return "patch";
}

/**
 * Policy: while the project is at 0.x.y, breaking changes bump minor, never
 * major (semver pre-1.0 convention: 0.x stays 0.x until 1.0 is a deliberate
 * decision, taken only via an explicit version arg). Returns the bump
 * unchanged once the major is ≥ 1.
 */
export function appliedBump(
	current: string,
	bump: "major" | "minor" | "patch",
): "major" | "minor" | "patch" {
	if (bump === "major" && isValidSemver(current) && Number(current.split(".")[0]) === 0) {
		return "minor";
	}
	return bump;
}

/** Strict plain x.y.z semver (no prerelease/build segments). */
export function isValidSemver(v: string): boolean {
	return /^\d+\.\d+\.\d+$/.test(v);
}

/** Numeric increment; throws unless `current` is a plain x.y.z. */
export function nextVersion(current: string, bump: "major" | "minor" | "patch"): string {
	if (!isValidSemver(current)) throw new Error(`not a plain x.y.z version: ${current}`);
	const [major, minor, patch] = current.split(".").map(Number);
	switch (bump) {
		case "major":
			return `${major + 1}.0.0`;
		case "minor":
			return `${major}.${minor + 1}.0`;
		case "patch":
			return `${major}.${minor}.${patch + 1}`;
	}
}

/** `v` newer than `current` (compareVersions: negative = a < b). */
export function isNewerVersion(v: string, current: string): boolean {
	return compareVersions(v, current) > 0;
}

/**
 * Parse `git log --format=%H%x1f%s%x1f%b%x1e` output (entries \x1e, fields
 * \x1f). Git appends `\n` after every `\x1e` record separator, so each entry
 * after the first leads with a newline. Strip it, or it lands inside the
 * hash and splits the commit link in changelog bullets.
 */
export function parseGitLog(raw: string): CommitInfo[] {
	return raw
		.split("\x1e")
		.map((entry) => entry.replace(/^\n+/, ""))
		.filter((entry) => entry.length > 0)
		.map((entry) => {
			const [hash, subject, body = ""] = entry.split("\x1f");
			return { hash, subject: subject ?? "", body };
		});
}

/** Abbreviated commit hash shown in changelog bullets (the link target uses the same prefix). */
const SHORT_HASH = 8;

/** Deterministic changelog bullets: `- <subject> ([<short hash>](<COMMIT_URL><short hash>))`. */
export function fallbackBullets(commits: { hash: string; subject: string }[]): string[] {
	return commits.map((c) => {
		const short = c.hash.slice(0, SHORT_HASH);
		return `- ${c.subject} ([${short}](${COMMIT_URL}${short}))`;
	});
}

/** GitHub caps a release body at 125,000 characters; `gh release create` fails above it. */
export const RELEASE_NOTES_MAX_CHARS = 125_000;

/** Why `notes` cannot be a GitHub release body, or null when it fits. */
export function notesProblem(notes: string): string | null {
	return notes.length > RELEASE_NOTES_MAX_CHARS
		? `release notes are ${notes.length} chars, over GitHub's ${RELEASE_NOTES_MAX_CHARS} limit`
		: null;
}

/** Discord refuses a message over 2,000 characters. */
export const DISCORD_MESSAGE_MAX_CHARS = 2000;
/** Most lines the New features list shows (most important first); the rest is `…and N more`. */
export const DISCORD_LIST_MAX_LINES = 8;
/** The installer one-liner README.md gives new users, repeated in the Discord draft. */
export const INSTALL_COMMAND = `curl -fsSL https://raw.githubusercontent.com/${GITHUB_REPO}/main/scripts/install.sh | sh`;
/** The Discord announcement draft, next to the other release artifacts. */
export const DISCORD_DRAFT_NAME = "discord.md";
/** The SDK package whose pin names the SDK version (the seven `@oh-my-pi/*` pins move together). */
const SDK_PIN = "@oh-my-pi/pi-coding-agent";

/** The SDK version a `package.json` text pins, or null when it pins none (or does not parse). */
export function sdkPin(packageJson: string): string | null {
	try {
		const pkg = JSON.parse(packageJson) as { dependencies?: Record<string, unknown> };
		const pin = pkg.dependencies?.[SDK_PIN];
		return typeof pin === "string" ? pin : null;
	} catch {
		return null;
	}
}

/**
 * A commit that brings an SDK capability into omp-web (the sdk-reconcile work): an `sdk` scope
 * (`feat(sdk):`, `feat(web,sdk):`) or a subject ending in `(SDK x.y.z)`.
 */
export function isSdkCommit(subject: string): boolean {
	return /^[a-z+]+\([^)]*\bsdk\b[^)]*\)!?:/.test(subject) || /\(SDK [^)]*\)\s*$/.test(subject);
}

/**
 * A commit subject as announcement prose: no `type(scope):` prefix, no `(SDK x.y.z)` tag,
 * capitalized, and every `@` followed by a zero-width space so Discord never reads `@everyone`,
 * `@here` or a name as a mention.
 */
export function announcementLine(subject: string): string {
	const text = subject
		.replace(/^[a-z+]+(\([^)]*\))?!?:\s*/, "")
		.replace(/\s*\(SDK [^)]*\)\s*$/, "")
		.trim()
		.replaceAll("@", "@\u200b");
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Scopes of work users never see (the demo and stories, dev tooling, this script): left out of the announcement, kept in the changelog. */
const INTERNAL_SCOPES: Record<string, true> = { "design-system": true, dev: true, release: true };

/** A commit whose every scope is internal (`feat(dev):`, `feat(design-system,dev):`). */
export function isInternalCommit(subject: string): boolean {
	const scopes = /^[a-z+]+\(([^)]*)\)!?:/.exec(subject)?.[1];
	return (
		scopes !== undefined &&
		scopes.split(",").every((scope) => Object.hasOwn(INTERNAL_SCOPES, scope.trim()))
	);
}

/** Paths that do not count toward a commit's weight: tests, docs, the demo and stories, the lockfile. */
const UNWEIGHTED_PATH =
	/(^|\/)test\/|\.test\.tsx?$|\.testkit\.ts$|^docs\/|^apps\/design-system\/|^e2e\/|\.md$|^bun\.lock$/;

/**
 * Commit weights from `git log --numstat --format=%x1e%H` output: lines added plus removed in
 * product files (`UNWEIGHTED_PATH` and binary files left out), keyed by full hash. The Discord
 * draft ranks features by it: the more product code a feature moved, the more it matters.
 */
export function parseCommitWeights(raw: string): Map<string, number> {
	const weights = new Map<string, number>();
	for (const entry of raw.split("\x1e")) {
		const [hash, ...rows] = entry.trim().split("\n");
		if (hash === undefined || hash === "") continue;
		let weight = 0;
		for (const row of rows) {
			const [added, removed, path] = row.split("\t");
			if (path === undefined || added === "-" || UNWEIGHTED_PATH.test(path)) continue;
			weight += Number(added) + Number(removed);
		}
		weights.set(hash, weight);
	}
	return weights;
}

export interface DiscordDraftInput {
	version: string;
	/** The SDK pin at the previous release (null on the first release) and now. */
	sdk: { from: string | null; to: string | null };
	groups: Group[];
	/** Commit weights by full hash (`parseCommitWeights`); a commit without one weighs 0. */
	weights: ReadonlyMap<string, number>;
	/** The release page the message links to. */
	releaseUrl: string;
}

/**
 * Announcement lines, most important first: commits that read the same (a change landed in
 * parts) become one line whose weight is their sum; ties keep the newest first.
 */
function rankedLines(commits: CommitInfo[], weights: ReadonlyMap<string, number>): string[] {
	const byLine = new Map<string, number>();
	for (const c of commits) {
		const line = announcementLine(c.subject);
		byLine.set(line, (byLine.get(line) ?? 0) + (weights.get(c.hash) ?? 0));
	}
	return [...byLine].sort((a, b) => b[1] - a[1]).map(([line]) => line);
}

/**
 * The Discord announcement for a release: the SDK version (with the upgrade when the pin moved),
 * breaking changes, omp-web's own new features, and the features that match SDK capabilities
 * (`isSdkCommit`) as separate lists (internal work, `isInternalCommit`, left out), then a count
 * of fixes and the release link. Every list runs most important first (`rankedLines`: the product
 * code a feature moved). Each feature list shows its top `DISCORD_LIST_MAX_LINES`, and
 * lists are cut further (largest first) if the message would pass Discord's limit; a cut list ends
 * in `…and N more`.
 */
export function discordDraft(input: DiscordDraftInput): string {
	const commitsOf = (cls: CommitClass) => input.groups.find((g) => g.cls === cls)?.commits ?? [];
	const features = commitsOf("feat").filter((c) => !isInternalCommit(c.subject));
	const sections = [
		{ heading: "Breaking changes", commits: commitsOf("breaking"), max: Infinity },
		{
			heading: "New features",
			commits: features.filter((c) => !isSdkCommit(c.subject)),
			max: DISCORD_LIST_MAX_LINES,
		},
	]
		.map((s) => ({ heading: s.heading, max: s.max, lines: rankedLines(s.commits, input.weights) }))
		.filter((s) => s.lines.length > 0);

	const { from, to } = input.sdk;
	const sdkLine =
		to === null
			? null
			: from === null || from === to
				? `**oh-my-pi SDK:** ${to}${from === to ? " (unchanged)" : ""}`
				: `**oh-my-pi SDK:** upgraded ${from} → ${to}`;
	const fixes = commitsOf("fix").length;
	const perf = commitsOf("perf").length;
	const extras = [
		fixes > 0 ? `${fixes} fix${fixes === 1 ? "" : "es"}` : null,
		perf > 0 ? `${perf} performance improvement${perf === 1 ? "" : "s"}` : null,
	].filter((part) => part !== null);

	const render = (caps: number[]): string => {
		const parts = [`**omp-web v${input.version}** is out.`];
		if (sdkLine !== null) parts.push(sdkLine);
		sections.forEach((section, i) => {
			const shown = section.lines.slice(0, caps[i]);
			const rest = section.lines.length - shown.length;
			parts.push(
				[
					`**${section.heading}**`,
					...shown.map((line) => `- ${line}`),
					...(rest > 0 ? [`- …and ${rest} more`] : []),
				].join("\n"),
			);
		});
		if (extras.length > 0) parts.push(`Plus ${extras.join(" and ")}.`);
		parts.push(
			[
				`New to omp-web? Install it: \`${INSTALL_COMMAND}\``,
				"Already on it? Update with `omp-web update`.",
				`Full notes: ${input.releaseUrl}`,
				`GitHub: https://github.com/${GITHUB_REPO}`,
			].join("\n"),
		);
		return `${parts.join("\n\n")}\n`;
	};

	const caps = sections.map((s) => Math.min(s.lines.length, s.max));
	let message = render(caps);
	while (message.length > DISCORD_MESSAGE_MAX_CHARS) {
		const largest = caps.indexOf(Math.max(...caps));
		if (caps[largest] === 0) {
			throw new Error(`Discord draft is ${message.length} chars even with every list cut`);
		}
		caps[largest]--;
		message = render(caps);
	}
	return message;
}

/**
 * Exact changelog section format (asserted verbatim in tests):
 * `## v<version>, <date>`, then per group a blank line, `### <heading>` and
 * the bullets, trailing newline. No overview paragraph.
 *
 * Every bullet is normalized to a markdown list item: a stray leading
 * `-`/`*`/`+` marker is stripped, empty lines are dropped, and the `- ` prefix
 * is applied so each commit renders as its own bullet.
 */
export function changelogSection(
	version: string,
	date: string,
	groups: { heading: string; bullets: string[] }[],
): string {
	const parts: string[] = [`## v${version}, ${date}`];
	for (const group of groups) {
		parts.push("", `### ${group.heading}`, ...bulletLines(group.bullets));
	}
	return parts.join("\n") + "\n";
}

/** Markdown list items: stray leading markers stripped, empty bullets dropped. */
function bulletLines(bullets: string[]): string[] {
	const lines: string[] = [];
	for (const bullet of bullets) {
		const line = bullet.trim().replace(/^[-*+]\s+/, "");
		if (line.length > 0) lines.push(`- ${line}`);
	}
	return lines;
}

/** Prepend `section` above `existing`, trimming stray blank lines; empty existing -> section. */
export function prependChangelog(existing: string, section: string): string {
	const trimmed = existing.trim();
	if (trimmed.length === 0) return section;
	return `${section.trimEnd()}\n\n${trimmed}\n`;
}

/** Tab-indented release manifest (same shape the update channel parses). */
export function makeManifest(version: string, tarball: string, sha256: string): string {
	return JSON.stringify({ version, tarball, sha256 }, null, "\t") + "\n";
}

/** One finished command: exit status and captured output (see `run`). */
export interface RunResult {
	status: number;
	stdout: Buffer;
	stderr: Buffer;
}

/** Run a command, capturing stdout/stderr (read concurrently to avoid pipe deadlock).
 *  `env` overrides layer over the inherited environment (HOME, BUN_INSTALL). */
async function run(args: string[], env: Record<string, string> = {}): Promise<RunResult> {
	const proc = Bun.spawn(args, {
		stdout: "pipe",
		stderr: "pipe",
		env: { ...process.env, ...env },
	});
	const [stdout, stderr] = await Promise.all([
		new Response(proc.stdout).arrayBuffer(),
		new Response(proc.stderr).arrayBuffer(),
	]);
	const status = await proc.exited;
	return { status, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) };
}

function tail(buf: Buffer, max = 1500): string {
	const s = buf.toString().trim();
	return s.length === 0 ? "" : `\n${s.slice(-max)}`;
}

async function sha256File(path: string): Promise<string> {
	return sha256Of(new Uint8Array(await Bun.file(path).arrayBuffer()));
}

/** Problems with a packed tarball (empty = valid). */
export async function validateTarball(
	tgzPath: string,
	version: string,
	sha256: string,
): Promise<string[]> {
	const problems: string[] = [];
	if (!existsSync(tgzPath)) {
		problems.push(`tarball missing: ${tgzPath}`);
		return problems;
	}
	const expectedName = `omp-web-${version}.tgz`;
	if (basename(tgzPath) !== expectedName) {
		problems.push(`tarball name ${basename(tgzPath)} does not match ${expectedName}`);
	}
	const listing = await run(["tar", "-tzf", tgzPath]);
	if (listing.status !== 0) {
		problems.push(`tar -tzf failed: ${listing.stderr.toString().trim()}`);
	} else {
		const members = listing.stdout.toString().split("\n");
		if (!members.includes("package/dist-bundle/cli.js")) {
			problems.push("tarball missing package/dist-bundle/cli.js");
		}
		const member = await run(["tar", "-xzOf", tgzPath, "package/dist-bundle/cli.js"]);
		if (member.status !== 0) {
			problems.push(
				`cannot extract package/dist-bundle/cli.js: ${member.stderr.toString().trim()}`,
			);
		} else {
			const content = member.stdout.toString();
			const firstLine = content.split("\n", 1)[0] ?? "";
			if (firstLine !== "#!/usr/bin/env bun") {
				problems.push(
					`cli.js shebang is ${JSON.stringify(firstLine)}, expected #!/usr/bin/env bun`,
				);
			}
			if (!content.includes(version)) {
				problems.push(`cli.js bundle does not contain version ${version}`);
			}
		}
	}
	const computed = await sha256File(tgzPath);
	if (computed !== sha256) {
		problems.push(`sha256 mismatch: computed ${computed}, manifest ${sha256}`);
	}
	return problems;
}

/**
 * Pure sandbox plan for the packed-artifact smoke: installer argv, the env
 * overrides that keep the install inside the sandbox, and the version probe.
 * `env` holds only the overrides; `run` layers them over process.env.
 */
export interface SmokePlan {
	installArgs: string[];
	env: Record<string, string>;
	bin: string;
	versionArgs: string[];
}

/** Command assembly for smokePackedTarball, pure so tests can pin it without spawning. */
export function smokePackedTarballPlan(tgzPath: string, sandbox: string): SmokePlan {
	const bin = join(sandbox, "bin", "omp-web");
	return {
		installArgs: [
			"bun",
			"scripts/install-omp-web.ts",
			resolve(tgzPath),
			"--prefix",
			join(sandbox, "datahome"),
			"--bin-dir",
			join(sandbox, "bin"),
		],
		env: { HOME: join(sandbox, "home"), BUN_INSTALL: join(sandbox, "bun") },
		bin,
		versionArgs: [bin, "--version"],
	};
}

/**
 * Smoke the packed artifact on a machine that has never seen omp-web: install
 * it with its own installer into a throwaway sandbox and assert the linked
 * `omp-web --version` prints `version`. HOME + BUN_INSTALL point into the
 * sandbox so the installer's pinning and its `bun remove -g` sweep cannot
 * touch the operator's real global install. Throws on failure (the child's
 * stderr tail rides along); the sandbox is removed on every path.
 */
export async function smokePackedTarball(tgzPath: string, version: string): Promise<void> {
	const sandbox = mkdtempSync(join(tmpdir(), "omp-web-smoke-"));
	try {
		const plan = smokePackedTarballPlan(tgzPath, sandbox);
		const install = await run(plan.installArgs, plan.env);
		if (install.status !== 0) {
			fail(`packed artifact smoke: install failed (exit ${install.status})${tail(install.stderr)}`);
		}
		const probe = await run(plan.versionArgs, plan.env);
		const printed = probe.stdout.toString().trim();
		if (probe.status !== 0 || printed !== version) {
			fail(
				`packed artifact smoke: omp-web --version printed ${JSON.stringify(printed)} (exit ${probe.status}), expected ${version}${tail(probe.stderr)}`,
			);
		}
	} finally {
		rmSync(sandbox, { recursive: true, force: true });
	}
}

function todayLocal(): string {
	const d = new Date();
	const mm = String(d.getMonth() + 1).padStart(2, "0");
	const dd = String(d.getDate()).padStart(2, "0");
	return `${d.getFullYear()}-${mm}-${dd}`;
}

function fail(msg: string): never {
	throw new Error(msg);
}

/**
 * The porcelain entries a staged release may legitimately leave: package.json
 * and CHANGELOG.md, each either modified (` M`/`M `) or, on the first release
 * (when both files are created/rewritten rather than edited), an added file
 * (`A ` staged / `A?` unstaged). Everything else is an unexpected change.
 */
const RELEASE_TOUCHED: Record<string, true> = {
	" M package.json": true,
	"M  package.json": true,
	" M CHANGELOG.md": true,
	"M  CHANGELOG.md": true,
	"A  CHANGELOG.md": true,
	"A? CHANGELOG.md": true,
};

/**
 * Validate the working-tree state a staged release leaves behind: exactly
 * package.json (optional; the first release may not bump it) and
 * CHANGELOG.md present, no other changes. Returns a failure message or null
 * when the tree is a valid staged release. Pure: porcelain input, no git.
 */
export function releaseTreeProblem(porcelain: string): string | null {
	const lines = porcelain.split("\n").filter(Boolean);
	const bad = lines.filter((l) => !(l in RELEASE_TOUCHED));
	if (bad.length > 0) {
		return `unexpected working-tree changes (a staged release only touches package.json + CHANGELOG.md):\n${bad.join("\n")}`;
	}
	if (!lines.some((l) => l.endsWith("CHANGELOG.md"))) {
		return "no staged CHANGELOG.md; run `bun scripts/release.ts <version> --stage` first";
	}
	return null;
}

/** Clean tree, with a hint when a staged release is present. */
async function checkCleanTree(): Promise<void> {
	const porcelain = await run(["git", "status", "--porcelain"]);
	const dirty = porcelain.stdout.toString().trim();
	if (dirty === "") {
		console.log("release: ok clean working tree");
		return;
	}
	const lines = dirty.split("\n").filter(Boolean);
	const stagedOnly = lines.every((l) => l in RELEASE_TOUCHED);
	const hint = stagedOnly
		? "\n(staged release present; run `bun scripts/release.ts --go` to publish, or `git restore package.json CHANGELOG.md` to discard)"
		: "";
	fail(`working tree not clean:\n${dirty}${hint}`);
}

async function checkBranchMain(): Promise<void> {
	const branch = (await run(["git", "branch", "--show-current"])).stdout.toString().trim();
	if (branch !== "main") fail(`not on branch main (on ${branch})`);
	console.log("release: ok on branch main");
}

async function checkGhAuth(): Promise<void> {
	const auth = await run(["gh", "auth", "status"]);
	if (auth.status !== 0) fail(`gh auth status failed (exit ${auth.status})${tail(auth.stderr)}`);
	console.log("release: ok gh authenticated");
}

async function checkOrigin(): Promise<void> {
	const remotes = (await run(["git", "remote"])).stdout
		.toString()
		.split("\n")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
	if (!remotes.includes("origin")) fail(`no origin remote (have: ${remotes.join(", ") || "none"})`);
	console.log("release: ok origin remote present");
}

/** Tag absent locally and on origin (ls-remote failure = remote unreachable). */
async function checkTagAbsent(tag: string): Promise<void> {
	const localTag = await run(["git", "tag", "-l", tag]);
	if (localTag.stdout.toString().trim() === tag) fail(`tag ${tag} already exists locally`);
	console.log(`release: ok tag ${tag} absent locally`);
	const remoteTag = await run(["git", "ls-remote", "origin", `refs/tags/${tag}`]);
	if (remoteTag.status !== 0) {
		fail(
			`git ls-remote origin failed (remote must exist and be reachable)${tail(remoteTag.stderr)}`,
		);
	}
	if (remoteTag.stdout.toString().trim() !== "") fail(`tag ${tag} already exists on origin`);
	console.log(`release: ok tag ${tag} absent on origin`);
}

/**
 * Problems with a staged release dir (empty = valid): the manifest must exist
 * and match the version, the notes artifact must exist, the tarball must pass
 * validateTarball against the manifest sha256, and CHANGELOG.md must carry the
 * version's section. Pure FS checks; no git/gh/network.
 */
export async function stagedProblems(
	dir: string,
	version: string,
	changelog: string,
): Promise<string[]> {
	const problems: string[] = [];
	const manifestPath = join(dir, MANIFEST_NAME);
	const tarballPath = join(dir, `omp-web-${version}.tgz`);
	const notesPath = join(dir, "notes.md");
	if (!existsSync(manifestPath)) problems.push(`staged manifest missing: ${manifestPath}`);
	if (!existsSync(notesPath)) problems.push(`staged notes missing: ${notesPath}`);
	else {
		const notesTooLong = notesProblem(readFileSync(notesPath, "utf8"));
		if (notesTooLong !== null) problems.push(`${notesPath}: ${notesTooLong}`);
	}
	if (existsSync(manifestPath)) {
		let manifest: { version?: unknown; tarball?: unknown; sha256?: unknown };
		try {
			manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as typeof manifest;
		} catch {
			problems.push(`staged manifest not parseable: ${manifestPath}`);
			return problems;
		}
		if (manifest.version !== version) {
			problems.push(`manifest version ${String(manifest.version)} != package.json ${version}`);
		}
		if (manifest.tarball !== `omp-web-${version}.tgz`) {
			problems.push(`manifest tarball ${String(manifest.tarball)} != omp-web-${version}.tgz`);
		}
		if (typeof manifest.sha256 !== "string") {
			problems.push("manifest has no sha256");
		} else {
			problems.push(...(await validateTarball(tarballPath, version, manifest.sha256)));
		}
	}
	if (!changelog.includes(`## v${version},`)) {
		problems.push(`CHANGELOG.md lacks the v${version} section`);
	}
	return problems;
}

/** git add package.json + CHANGELOG.md, commit "release: <tag>", tag, push. */
async function commitTagPush(tag: string): Promise<void> {
	const addRes = await run(["git", "add", "package.json", "CHANGELOG.md"]);
	if (addRes.status !== 0) fail(`git add failed (exit ${addRes.status})${tail(addRes.stderr)}`);
	const commitRes = await run(["git", "commit", "-m", `release: ${tag}`]);
	if (commitRes.status !== 0)
		fail(`git commit failed (exit ${commitRes.status})${tail(commitRes.stderr)}`);
	console.log("release: ok committed");
	const tagRes = await run(["git", "tag", tag]);
	if (tagRes.status !== 0) fail(`git tag failed (exit ${tagRes.status})${tail(tagRes.stderr)}`);
	console.log(`release: ok tagged ${tag}`);
	const pushRes = await run(["git", "push", "origin", "main", "--follow-tags"]);
	if (pushRes.status !== 0) fail(`git push failed (exit ${pushRes.status})${tail(pushRes.stderr)}`);
	console.log("release: ok pushed to origin main");
}

/** gh release create: full, published, non-draft/non-prerelease, both assets. */
async function createRelease(tag: string, version: string, notesContent?: string): Promise<void> {
	// With notesContent the changelog/manual notes are written fresh; without
	// (--go) the staged notes.md artifact is used as-is.
	if (notesContent !== undefined) writeFileSync(`${ARTIFACT_DIR}notes.md`, notesContent);
	console.log("release: running gh release create");
	const relRes = await run([
		"gh",
		"release",
		"create",
		tag,
		`${ARTIFACT_DIR}omp-web-${version}.tgz`,
		`${ARTIFACT_DIR}${MANIFEST_NAME}`,
		"--repo",
		GITHUB_REPO,
		"--title",
		tag,
		"--notes-file",
		`${ARTIFACT_DIR}notes.md`,
	]);
	if (relRes.status !== 0)
		fail(`gh release create failed (exit ${relRes.status})${tail(relRes.stderr)}`);
	console.log("release: ok release created");
}

/**
 * Verify the stable latest-download channel reports the new version, then
 * cross-check the downloadable tarball's sha256 (bounded: 12 x 5s).
 */
async function verifyChannel(version: string): Promise<void> {
	let verified = false;
	let lastErr = "unknown error";
	for (let attempt = 1; attempt <= 12 && !verified; attempt++) {
		const manifestRes = await run(["curl", "-fsSL", `${GITHUB_RELEASES_BASE}/${MANIFEST_NAME}`]);
		if (manifestRes.status === 0) {
			try {
				const remoteManifest = JSON.parse(manifestRes.stdout.toString()) as {
					version?: string;
					tarball?: string;
					sha256?: string;
				};
				if (remoteManifest.version === version) {
					const tarballRes = await run([
						"curl",
						"-fsSL",
						`${GITHUB_RELEASES_BASE}/${remoteManifest.tarball ?? `omp-web-${version}.tgz`}`,
					]);
					if (tarballRes.status === 0) {
						const downloadedSha = sha256Of(tarballRes.stdout);
						if (downloadedSha === remoteManifest.sha256) {
							console.log(
								`release: ok verified manifest + tarball on releases/latest (sha256 ${downloadedSha})`,
							);
							verified = true;
						} else {
							lastErr = `downloaded tarball sha256 ${downloadedSha} != manifest ${remoteManifest.sha256}`;
						}
					} else {
						lastErr = `tarball download failed (exit ${tarballRes.status}): ${tarballRes.stderr.toString().trim()}`;
					}
				} else {
					lastErr = `manifest reports ${remoteManifest.version}, waiting for ${version}`;
				}
			} catch {
				lastErr = `manifest not parseable: ${manifestRes.stdout.toString().slice(0, 200)}`;
			}
		} else {
			lastErr = `curl manifest failed (exit ${manifestRes.status}): ${manifestRes.stderr.toString().trim()}`;
		}
		if (!verified && attempt < 12) {
			console.log(`release: verify attempt ${attempt} failed (${lastErr}); retrying in 5s`);
			await Bun.sleep(5000);
		}
	}
	if (!verified) fail(`release verification failed after 12 attempts: ${lastErr}`);
}

/**
 * Publish a staged release (--go): verify the staged state (package.json
 * version, CHANGELOG.md section, dist-release artifacts), then commit/tag/
 * push and create the GitHub release from the staged artifacts. No
 * generation, no gates; the staged artifacts are re-validated and re-smoked
 * before anything is committed.
 */
async function publishStaged(opts: { yes: boolean; dryRun: boolean }): Promise<void> {
	await checkBranchMain();
	await checkGhAuth();
	await checkOrigin();

	const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
	const version = pkg.version;
	if (!isValidSemver(version)) fail(`staged package.json version ${version} is not plain x.y.z`);
	const tag = `v${version}`;

	// The tree must carry exactly the staged changes (package.json may be
	// unmodified on the first release when the version is unchanged, and
	// CHANGELOG.md is created on the first release, so porcelain shows it as
	// a staged add `A ` rather than ` M`).
	const porcelain = await run(["git", "status", "--porcelain"]);
	const treeProblem = releaseTreeProblem(porcelain.stdout.toString());
	if (treeProblem !== null) fail(treeProblem);
	console.log("release: ok staged tree (package.json + CHANGELOG.md)");

	const problems = await stagedProblems(
		ARTIFACT_DIR,
		version,
		readFileSync("CHANGELOG.md", "utf8"),
	);
	if (problems.length > 0) {
		fail(`staged release invalid:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
	}
	console.log("release: ok staged artifacts validated");

	await checkTagAbsent(tag);

	if (opts.dryRun) {
		console.log("release: ---- dry run (nothing will be written or pushed) ----");
		console.log(`release: repo: ${GITHUB_REPO}`);
		console.log(`release: tag: ${tag} (staged)`);
		console.log(
			`release: artifacts: ${ARTIFACT_DIR}omp-web-${version}.tgz, ${ARTIFACT_DIR}${MANIFEST_NAME}, ${ARTIFACT_DIR}notes.md`,
		);
		console.log("release: commands that would run:");
		for (const cmd of [
			smokeLine(version),
			"git add package.json CHANGELOG.md",
			`git commit -m "release: ${tag}"`,
			`git tag ${tag}`,
			"git push origin main --follow-tags",
			`gh release create ${tag} ${ARTIFACT_DIR}omp-web-${version}.tgz ${ARTIFACT_DIR}${MANIFEST_NAME} --repo ${GITHUB_REPO} --title "${tag}" --notes-file ${ARTIFACT_DIR}notes.md`,
		]) {
			console.log(`release:   ${cmd}`);
		}
		console.log("release: dry run complete; nothing changed");
		return;
	}

	if (!opts.yes) {
		if (!process.stdin.isTTY) fail("refusing to release without a TTY; pass --yes");
		const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
		const answer = await rl.question(`release: publish staged ${tag} on ${GITHUB_REPO}? [y/N] `);
		rl.close();
		if (!/^y(?:es)?$/i.test(answer.trim())) {
			console.log("release: aborted");
			process.exitCode = 1;
			return;
		}
	}

	// Re-smoke the staged tarball before anything is committed: cheap state
	// checks and the confirm run first, the artifact must still install and
	// report its version on a clean machine.
	await smokePackedTarball(join(ARTIFACT_DIR, `omp-web-${version}.tgz`), version);
	console.log(`release: ok packed artifact smoke (${version})`);

	await commitTagPush(tag);
	await createRelease(tag, version);
	await verifyChannel(version);
	console.log("release: done");
	console.log(`release: tag ${tag}`);
	console.log(`release: release https://github.com/${GITHUB_REPO}/releases/tag/${tag}`);
	printDiscordDraft(`${ARTIFACT_DIR}${DISCORD_DRAFT_NAME}`);
}

/**
 * Release orchestrator: preconditions -> commit review -> version -> gate ->
 * changelog -> (dry-run | confirm | stage) -> version write -> build/pack ->
 * manifest -> validate -> smoke -> (stage stop | commit/tag/push) -> gh
 * release -> verify. Never returns a failing state silently: every failure
 * path sets process.exitCode = 1.
 */
async function release(argv: string[]): Promise<void> {
	const parsed = parseReleaseArgs(argv);
	if (!parsed.ok) {
		console.error(`${USAGE}\nrelease: ${parsed.error}`);
		process.exitCode = 1;
		return;
	}
	const { version: versionArg, dryRun, yes, notesFile, stage, go } = parsed.args;
	if (go) {
		await publishStaged({ yes, dryRun });
		return;
	}
	// Manual notes must exist and be readable before anything else runs.
	let manualNotes: string | null = null;
	if (notesFile !== undefined) {
		if (!existsSync(notesFile)) fail(`notes file not found: ${notesFile}`);
		manualNotes = readFileSync(notesFile, "utf8");
		console.log(`release: ok manual release notes loaded (${manualNotes.length} chars)`);
	}

	// 1. Preconditions.
	await checkCleanTree();
	await checkBranchMain();
	await checkGhAuth();
	await checkOrigin();

	const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
	const current = pkg.version;
	if (versionArg !== undefined && !isValidSemver(versionArg)) {
		fail(`invalid version ${versionArg} (expected plain x.y.z)`);
	}

	// 2. Review commits since the previous release.
	const describe = await run(["git", "describe", "--tags", "--abbrev=0", "--match", "v*"]);
	const prevTag = describe.status === 0 ? describe.stdout.toString().trim() : null;
	const firstRelease = prevTag === null;
	const range = firstRelease ? "HEAD" : `${prevTag}..HEAD`;
	const logRaw = (
		await run(["git", "log", "--no-merges", "--format=%H%x1f%s%x1f%b%x1e", range])
	).stdout.toString();
	const groups = groupCommits(parseGitLog(logRaw));
	const commits = groups.flatMap((g) => g.commits);
	const countParts = groups.map((g) => `${g.commits.length} ${g.cls}`);
	console.log(
		`release: ${commits.length} commits since ${prevTag ?? "the beginning"}${firstRelease ? " (first release)" : ""}`,
	);
	for (const c of commits) console.log(`release:   ${c.hash.slice(0, 8)} ${c.subject}`);
	console.log(`release: classification: ${countParts.join(", ") || "none"}`);

	// 3. Version: explicit arg wins; else first release keeps current; else bump
	// (major clamps to minor while at 0.x; see appliedBump).
	let version: string;
	let bump: "major" | "minor" | "patch";
	if (versionArg !== undefined) {
		version = versionArg;
		bump = computeBump(groups);
		if (firstRelease) {
			if (!isNewerVersion(version, current) && version !== current) {
				fail(`version ${version} is older than current ${current}`);
			}
		} else if (!isNewerVersion(version, current)) {
			fail(`version ${version} is not newer than current ${current}`);
		}
		console.log(`release: explicit version v${version}`);
	} else if (firstRelease) {
		version = current;
		bump = computeBump(groups);
		console.log(`release: first release, keeping v${current}`);
	} else {
		bump = appliedBump(current, computeBump(groups));
		version = nextVersion(current, bump);
		console.log(`release: computed v${current} -> v${version} (${bump}: ${countParts.join(", ")})`);
	}

	// Tag absence (local + remote; ls-remote failure = remote unreachable -> fail).
	const tag = `v${version}`;
	await checkTagAbsent(tag);

	// 4. Gate (skipped in --dry-run; dry-run only previews the plan).
	// build:web runs before test as a fast sanity gate that the UI bundle
	// still compiles; the suite itself needs no built dist/. e2e/onboarding.ts
	// runs last: the offline end-to-end walk of pack + pinned install.
	await runGate(dryRun);

	// 5. Changelog: commits only, one line per commit, grouped by class.
	const date = todayLocal();
	const changelogPath = "CHANGELOG.md";
	const existingChangelog = existsSync(changelogPath) ? readFileSync(changelogPath, "utf8") : "";
	const section = changelogSection(
		version,
		date,
		groups.map((g) => ({ heading: g.heading, bullets: fallbackBullets(g.commits) })),
	);

	// GitHub release body: the changelog section; --notes-file wins. Checked
	// before anything is written or pushed: an oversize body fails
	// `gh release create` only after the tag is already on origin.
	const notes = manualNotes ?? section;
	const notesTooLong = notesProblem(notes);
	if (notesTooLong !== null) fail(`${notesTooLong}; shorten them or pass --notes-file`);

	// Discord announcement draft: the SDK upgrade since the previous release, then omp-web's own
	// features apart from those that match SDK capabilities. Posted by hand from the draft file.
	const prevPackageJson =
		prevTag === null ? null : await run(["git", "show", `${prevTag}:package.json`]);
	const numstat = await run(["git", "log", "--no-merges", "--numstat", "--format=%x1e%H", range]);
	if (numstat.status !== 0) fail(`git log --numstat failed (exit ${numstat.status})`);
	const discord = discordDraft({
		weights: parseCommitWeights(numstat.stdout.toString()),
		version,
		sdk: {
			from:
				prevPackageJson === null || prevPackageJson.status !== 0
					? null
					: sdkPin(prevPackageJson.stdout.toString()),
			to: sdkPin(readFileSync("package.json", "utf8")),
		},
		groups,
		releaseUrl: `https://github.com/${GITHUB_REPO}/releases/tag/${tag}`,
	});
	const discordPath = `${ARTIFACT_DIR}${DISCORD_DRAFT_NAME}`;

	// 6. Dry run: print the full plan, touch nothing.
	if (dryRun) {
		const artifactNames = [
			`${ARTIFACT_DIR}omp-web-${version}.tgz`,
			`${ARTIFACT_DIR}${MANIFEST_NAME}`,
			`${ARTIFACT_DIR}notes.md`,
		];
		console.log("release: ---- dry run (nothing will be written or pushed) ----");
		console.log(`release: repo: ${GITHUB_REPO}`);
		console.log(`release: tag: ${tag}`);
		console.log(
			`release: version: ${version}${versionArg !== undefined ? " (explicit)" : ` (${bump} bump from ${current})`}`,
		);
		console.log(`release: commits: ${commits.length} since ${prevTag ?? "the beginning"}`);
		console.log(`release: classification: ${countParts.join(", ")}`);
		console.log(
			manualNotes !== null
				? `release: release notes: manual (${notesFile}, ${manualNotes.length} chars)`
				: `release: release notes: changelog section (${notes.length} chars)`,
		);
		console.log("release: changelog:");
		console.log(section.replace(/^/gm, "  "));
		console.log(
			`release: Discord draft (${discord.length} chars; a real run writes ${discordPath}):`,
		);
		console.log(discord.replace(/^/gm, "  "));
		console.log(`release: artifacts: ${[...artifactNames, discordPath].join(", ")}`);
		console.log("release: commands that would run:");
		const planned = releasePlan(tag, version);
		for (const cmd of planned) console.log(`release:   ${cmd}`);
		console.log(
			"release: two-phase: append --stage to generate + validate and stop (review), then publish with --go",
		);
		console.log("release: dry run complete; nothing changed");
		return;
	}

	// 7. Confirm (skipped in stage mode; it stops after validation).
	if (stage) {
		console.log("release: staged mode: skipping publish confirm (stops after validation)");
	} else if (!yes) {
		if (!process.stdin.isTTY) fail("refusing to release without a TTY; pass --yes");
		const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
		const answer = await rl.question(
			`release: create ${tag} on ${GITHUB_REPO} from ${commits.length} commits? [y/N] `,
		);
		rl.close();
		if (!/^y(?:es)?$/i.test(answer.trim())) {
			console.log("release: aborted");
			process.exitCode = 1;
			return;
		}
	}

	// 8. Version write: package.json (tab indent + trailing newline) and CHANGELOG.md.
	const pkgPath = "package.json";
	const pkgObj = JSON.parse(readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
	pkgObj.version = version;
	writeFileSync(pkgPath, JSON.stringify(pkgObj, null, "\t") + "\n");
	console.log(`release: wrote version ${version} to package.json`);
	writeFileSync(changelogPath, prependChangelog(existingChangelog, section));
	console.log(`release: wrote ${changelogPath}`);

	// 9. Build + pack, artifacts into dist-release/.
	console.log("release: running bun run build");
	const buildRes = await run(["bun", "run", "build"]);
	if (buildRes.status !== 0)
		fail(`bun run build failed (exit ${buildRes.status})${tail(buildRes.stderr)}`);
	console.log("release: ok build");
	console.log("release: running bun pm pack");
	const packRes = await run(["bun", "pm", "pack"]);
	if (packRes.status !== 0)
		fail(`bun pm pack failed (exit ${packRes.status})${tail(packRes.stderr)}`);
	console.log("release: ok packed");
	const tarballName = `omp-web-${version}.tgz`;
	mkdirSync(ARTIFACT_DIR, { recursive: true });
	renameSync(tarballName, `${ARTIFACT_DIR}${tarballName}`);
	console.log(`release: moved ${tarballName} into ${ARTIFACT_DIR}`);

	// 10. Manifest: sha256 over the exact packed bytes.
	const tarballPath = `${ARTIFACT_DIR}${tarballName}`;
	const sha = await sha256File(tarballPath);
	writeFileSync(`${ARTIFACT_DIR}${MANIFEST_NAME}`, makeManifest(version, tarballName, sha));
	console.log(`release: wrote ${ARTIFACT_DIR}${MANIFEST_NAME} (sha256 ${sha})`);

	// 11. Validate the packaged release.
	const problems = await validateTarball(tarballPath, version, sha);
	if (problems.length > 0) {
		fail(`tarball validation failed:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
	}
	console.log("release: ok tarball validated");

	// 11a. Smoke the exact artifact: install it into a throwaway sandbox and
	// run --version there, so a bad tarball never reaches --stage review.
	await smokePackedTarball(tarballPath, version);
	console.log(`release: ok packed artifact smoke (${version})`);

	writeFileSync(discordPath, discord);
	console.log(`release: wrote ${discordPath} (${discord.length} chars)`);

	// 11b. Stage mode: write the notes artifact and stop before publishing.
	if (stage) {
		writeFileSync(`${ARTIFACT_DIR}notes.md`, notes);
		console.log("release: ---- staged (nothing published) ----");
		console.log(`release: tag ${tag} ready; artifacts in ${ARTIFACT_DIR}`);
		console.log(
			`release: review: CHANGELOG.md, ${ARTIFACT_DIR}omp-web-${version}.tgz, ${ARTIFACT_DIR}${MANIFEST_NAME}, ${ARTIFACT_DIR}notes.md, ${discordPath}`,
		);
		console.log("release: publish with: bun scripts/release.ts --go [--yes]");
		return;
	}

	// 12-14. Commit/tag/push, gh release, verify the live channel.
	await commitTagPush(tag);
	await createRelease(tag, version, notes);
	await verifyChannel(version);

	console.log("release: done");
	console.log(`release: tag ${tag}`);
	console.log(`release: release https://github.com/${GITHUB_REPO}/releases/tag/${tag}`);
	console.log(
		`release: artifacts ${ARTIFACT_DIR}${tarballName}, ${ARTIFACT_DIR}${MANIFEST_NAME}, ${ARTIFACT_DIR}notes.md`,
	);
	printDiscordDraft(discordPath);
}

/** End-of-release hand-off: the Discord draft to post, when one was written. */
function printDiscordDraft(path: string): void {
	if (!existsSync(path)) return;
	console.log(`release: Discord draft (${path}), ready to post:`);
	console.log(readFileSync(path, "utf8").replace(/^/gm, "  "));
}

/** Entry point: errors -> `release: error: <msg>` on stderr, exit code 1. */
export async function main(argv: string[]): Promise<void> {
	try {
		await release(argv);
	} catch (err) {
		console.error(`release: error: ${err instanceof Error ? err.message : String(err)}`);
		process.exitCode = 1;
	}
}

if (import.meta.main) {
	void main(process.argv.slice(2));
}
