/**
 * Test runner wrapper: `bun test` with the worker count pinned to the
 * machine's PHYSICAL core count.
 *
 * bun's default `--parallel` uses the logical CPU count (nproc), which on
 * hyperthreaded / hybrid machines oversubscribes the physical cores. This
 * suite's session-spawning files thrash at 32 logical workers (~69s on an
 * 8P+16E machine) but run flat at 8-26 (~26s). One worker per physical core
 * sits in that flat zone on any machine; detect it from /proc/cpuinfo
 * (unique package/core pairs) and fall back to the logical count where
 * /proc/cpuinfo is unavailable (non-Linux).
 *
 * `--isolated` drops `--parallel` so every file runs in ONE process (the
 * release hermeticity gate, `bun run test:isolated`).
 *
 * Inherited `OMP_SESSION_*` variables are stripped: a shell inside an
 * omp-web session carries that session's callback pair
 * (`OMP_SESSION_CALLBACK_*`), and every session a test spawns with
 * `...process.env` would otherwise dial the live fleet as that session.
 * Tests set the session variables they need explicitly.
 *
 * `OMP_DAEMON_DIR` points at a fresh directory for the run, removed after it:
 * sessions join the per-user agent mesh by default (`task.crossInstance`),
 * and the SDK's mesh, provider slots and session ownership all go through the
 * per-user daemon, so a test session would otherwise register in the mesh the
 * user's real omp sessions share. A test that needs its own daemon still sets
 * the variable itself.
 *
 * Extra CLI args are forwarded to `bun test` (`bun scripts/test.ts --bail 1`).
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";

/** Unique (physical id, core id) pairs = physical core count on Linux. */
function physicalCores(): number {
	try {
		const lines = readFileSync("/proc/cpuinfo", "utf8").split("\n");
		const cores = new Set<string>();
		let pkg: string | null = null;
		for (const line of lines) {
			const idx = line.indexOf(":");
			if (idx === -1) continue;
			const key = line.slice(0, idx).trim();
			const value = line.slice(idx + 1).trim();
			if (key === "physical id") pkg = value;
			else if (key === "core id" && pkg !== null) cores.add(`${pkg}/${value}`);
		}
		if (cores.size > 0) return cores.size;
	} catch {
		// No /proc/cpuinfo: fall through to the logical count.
	}
	return availableParallelism();
}

const args = process.argv.slice(2);
const isolated = args.includes("--isolated");
const forwarded = args.filter((arg) => arg !== "--isolated");
const env: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) {
	if (value !== undefined && !key.startsWith("OMP_SESSION_")) env[key] = value;
}
const daemonDir = mkdtempSync(join(tmpdir(), "omp-test-daemon-"));
env.OMP_DAEMON_DIR = daemonDir;
const child = Bun.spawn(
	[
		"bun",
		"test",
		...(isolated ? [] : [`--parallel=${Math.max(1, physicalCores())}`]),
		"--timeout",
		"15000",
		"--retry",
		"0",
		...forwarded,
	],
	{
		env,
		stdio: ["inherit", "inherit", "inherit"],
	},
);
const code = (await child.exited) ?? 1;
rmSync(daemonDir, { recursive: true, force: true });
process.exit(code);
