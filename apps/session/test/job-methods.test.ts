/**
 * The Activities jobs surfaces' session methods against a real AgentSession and its real
 * AsyncJobManager: the tree the SDK builds, the inspection a row opens, and the
 * cancel that only reaches the session's own jobs.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createAgentSession, Settings } from "@oh-my-pi/pi-coding-agent";
import { AsyncJobManager } from "@oh-my-pi/pi-coding-agent/async";
import { JobWidgets } from "@oh-my-pi/pi-coding-agent/job-widgets/registry";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { getAgentDir, setAgentDir } from "@oh-my-pi/pi-utils";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import type {
	JobCancelResultDto,
	JobDetailDto,
	JobDto,
	JobTreeDto,
	JobTreeRowDto,
} from "#lib/wire/protocol";
import { createJobMethods, JOB_OUTPUT_TAIL_CHARS } from "../job-methods";
import type { SessionEntry } from "../session-entry";

afterAll(cleanupTempDirs);

// A real session reads the agent dir (auth storage, model catalog); keep it off the real one.
const previousEnv = process.env.PI_CODING_AGENT_DIR;
const previousDir = getAgentDir();
beforeAll(() => setAgentDir(tempDir("omp-jobs-agent-")));
afterAll(() => {
	setAgentDir(previousDir);
	if (previousEnv === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previousEnv;
});

type RegisterOptions = NonNullable<Parameters<AsyncJobManager["register"]>[3]>;

let session: AgentSession;
let jobs: AsyncJobManager;
let entry: SessionEntry;
const methods = createJobMethods();

beforeEach(async () => {
	const cwd = tempDir("omp-jobs-");
	const result = await createAgentSession({
		cwd,
		settings: Settings.isolated(),
		sessionManager: SessionManager.inMemory(cwd),
		agentRegistry: new AgentRegistry(),
		disableExtensionDiscovery: true,
		enableLsp: false,
	});
	session = result.session;
	// A root session owns the concrete manager; the tests below swap its widget registry.
	const manager = session.asyncJobManager;
	if (!(manager instanceof AsyncJobManager)) throw new Error("expected the root's AsyncJobManager");
	jobs = manager;
	entry = { session } as unknown as SessionEntry;
});

afterEach(async () => {
	await session.dispose();
});

/** A job that runs until it is released or cancelled; `output` is what it has reported so far. */
function hold(
	type: "bash" | "task",
	label: string,
	options: RegisterOptions = {},
	output?: string,
) {
	const release = Promise.withResolvers<string>();
	const id = jobs.register(
		type,
		label,
		({ signal, reportProgress }) => {
			if (output !== undefined) void reportProgress(output);
			signal.addEventListener("abort", () => release.resolve("aborted"));
			return release.promise;
		},
		{ ownerId: "Main", ...options },
	);
	const settled = () => jobs.getJob(id)!.promise;
	return {
		id,
		settled,
		finish: async (text = "done") => {
			release.resolve(text);
			await settled();
		},
	};
}

const tree = async () => (await methods.getJobTree(entry, [])) as JobTreeDto;
const jobRow = (rows: JobTreeRowDto[], id: string): JobDto | undefined => {
	const row = rows.find((r) => r.kind === "job" && r.job.id === id);
	return row?.kind === "job" ? row.job : undefined;
};
const labels = (rows: JobTreeRowDto[]) =>
	rows.map((row) => (row.kind === "job" ? row.job.label : `agent:${row.agent.id}`));
const detail = async (id: string) =>
	(await methods.getJobDetail(entry, [id])) as JobDetailDto | null;
const cancel = (id: string) => methods.cancelJob(entry, [id]) as Promise<JobCancelResultDto>;

describe("getJobTree", () => {
	test("nests a subagent's jobs under its task job, busiest branch first, and marks only the session's own jobs", async () => {
		const leaf = hold("bash", "tail -f log");
		const task = hold("task", "explore the repo", { agentId: "Explorer" });
		const child = hold("bash", "npm test", { ownerId: "Explorer" });
		const { rootId, rows } = await tree();
		expect(rootId).toBe("Main");
		expect(labels(rows)).toEqual(["explore the repo", "npm test", "tail -f log"]);
		expect(rows.map((row) => [row.depth, row.parent, row.last])).toEqual([
			[0, true, false],
			[1, false, true],
			[0, false, true],
		]);
		expect([task.id, child.id, leaf.id].map((id) => jobRow(rows, id)?.own)).toEqual([
			true,
			false,
			true,
		]);
		const head = rows[0]!;
		expect(head.kind === "job" && head.agent?.id).toBe("Explorer");
		for (const job of [leaf, task, child]) await job.finish();
	});

	test("lists a settled job with its end time", async () => {
		const job = hold("bash", "make build");
		await job.finish("built");
		const row = jobRow((await tree()).rows, job.id);
		expect(row).toMatchObject({ status: "completed", label: "make build", own: true });
		expect(row?.endTime).toBeGreaterThanOrEqual(row!.startTime);
	});

	test("leaves jobs owned outside the session's tree out", async () => {
		const stranger = hold("bash", "someone else's", { ownerId: "Stranger" });
		expect((await tree()).rows).toEqual([]);
		await stranger.finish();
	});

	test("keeps the full command line out of the rows", async () => {
		const job = hold("bash", "echo hi", {
			process: { command: "echo hi && sleep 1", cwd: "/work", pids: () => [] },
		});
		expect(jobRow((await tree()).rows, job.id)).not.toHaveProperty("command");
		await job.finish();
	});

	test("honors a recent limit", async () => {
		for (let i = 0; i < 3; i++) await hold("bash", `quick-${i}`).finish();
		const limited = (await methods.getJobTree(entry, [{ recentLimit: 1 }])) as JobTreeDto;
		expect(limited.rows).toHaveLength(1);
	});
});

describe("getJobDetail", () => {
	test("answers the command, directory, pids and live output of a running job", async () => {
		const job = hold(
			"bash",
			"sleep 60",
			{ process: { command: "sleep 60 && echo done", cwd: "/work", pids: () => [4242] } },
			"waiting\n",
		);
		expect(await detail(job.id)).toEqual({
			command: "sleep 60 && echo done",
			cwd: "/work",
			pids: [4242],
			output: "waiting\n",
		});
		await job.finish();
	});

	test("answers the exit status and final output of a settled command", async () => {
		const job = hold("bash", "make", {
			process: { command: "make", cwd: "/work", pids: () => [4242] },
		});
		await job.finish("built");
		expect(await detail(job.id)).toEqual({
			command: "make",
			cwd: "/work",
			pids: [],
			exitCode: 0,
			output: "built",
		});
	});

	test("cuts a long output to its tail and says so", async () => {
		const output = `${"x".repeat(JOB_OUTPUT_TAIL_CHARS)}tail`;
		const job = hold("bash", "chatty", {}, output);
		const answer = await detail(job.id);
		expect(answer?.output).toBe(output.slice(-JOB_OUTPUT_TAIL_CHARS));
		expect(answer?.output?.endsWith("tail")).toBe(true);
		expect(answer?.outputTruncated).toBe(true);
		await job.finish();
	});

	test("reports when the command last wrote its own output", async () => {
		const job = hold("bash", "make", {
			process: {
				command: "make",
				cwd: "/work",
				pids: () => [],
				outputModified: () => 1_700_000_000_000,
			},
		});
		expect((await detail(job.id))?.outputModified).toBe(1_700_000_000_000);
		await job.finish();
	});

	test("lists redirected files and pipes with their newest text, oldest first", async () => {
		const text = "cc -o build/app src/main.c\nbuilt ok\n";
		// A native PipeStreams stand-in: one redirected file and one binary pipe. The detail
		// reads each through the SDK's own `nativeShellStreams` projection.
		const streams = {
			list: () => [
				{
					id: 1,
					kind: "file",
					producer: "make build > build.log",
					consumer: "/work/build.log",
					total: text.length,
					open: true,
					modified: 2_000,
					lines: 2,
					partial: false,
					firstKeptLine: 1,
					binary: false,
				},
				{
					id: 2,
					kind: "pipe",
					producer: "cargo build",
					consumer: "tail -3",
					total: 4,
					open: true,
					modified: 1_000,
					lines: 0,
					partial: false,
					firstKeptLine: 1,
					binary: true,
				},
			],
			read: (id: number) =>
				id === 1
					? { start: 0, end: text.length, data: Buffer.from(text), open: true }
					: { start: 0, end: 4, data: Buffer.from([0, 1, 2, 3]), open: true },
		} as never;
		const job = hold("bash", "build", {
			process: { command: "make build > build.log", cwd: "/work", pids: () => [], streams },
		});
		const answer = await detail(job.id);
		expect(answer?.streams).toEqual([
			{
				id: "file:1",
				kind: "file",
				producer: "make build > build.log",
				consumer: "/work/build.log",
				bytes: text.length,
				open: true,
				modified: 2_000,
				tail: text,
			},
			{
				id: "pipe:2",
				kind: "pipe",
				producer: "cargo build",
				consumer: "tail -3",
				bytes: 4,
				open: true,
				modified: 1_000,
				binary: true,
			},
		]);
		await job.finish();
	});

	test("carries the shell trace's rendering (SDK `AsyncJobInspection.trace`)", async () => {
		const job = hold("bash", "echo hi", {
			process: {
				command: "echo hi",
				cwd: "/work",
				pids: () => [],
				trace: () =>
					({
						script: "echo hi",
						units: [],
						t_ns: 0,
						status: 0,
						history: [],
					}) as never,
			},
		});
		const trace = (await detail(job.id))?.trace;
		expect(trace).toMatchObject({ available: true, running: false, status: 0 });
		expect(trace?.available && trace.raw[0]?.segments[0]?.text).toBe("echo hi");
		await job.finish();
	});

	test("omits a trace and streams a job does not have", async () => {
		const job = hold("task", "explore", { agentId: "Explorer" });
		const answer = await detail(job.id);
		expect(answer).not.toHaveProperty("trace");
		expect(answer).not.toHaveProperty("streams");
		await job.finish();
	});

	test("answers null for an unknown job and for one owned outside the tree", async () => {
		const stranger = hold("bash", "someone else's", { ownerId: "Stranger" });
		expect(await detail("nope")).toBeNull();
		expect(await detail(stranger.id)).toBeNull();
		await stranger.finish();
	});
});

describe("job completion estimate", () => {
	test("a running task job's row carries the subagent's latest completion percent", async () => {
		const release = Promise.withResolvers<string>();
		const id = jobs.register(
			"task",
			"explore the auth module",
			async ({ signal, reportProgress }) => {
				await reportProgress("", {
					progress: [{ id: "Explorer", completionPercent: 42 }],
				} as never);
				signal.addEventListener("abort", () => release.resolve("aborted"));
				return release.promise;
			},
			{ ownerId: "Main", agentId: "Explorer" },
		);
		expect(jobRow((await tree()).rows, id)?.completionPercent).toBe(42);
		release.resolve("done");
		await jobs.getJob(id)!.promise;
	});
});

describe("cancelJob", () => {
	test("stops a running job the session owns", async () => {
		const job = hold("bash", "watch");
		expect(await cancel(job.id)).toEqual({ cancelled: true });
		await job.settled();
		expect(jobRow((await tree()).rows, job.id)?.status).toBe("cancelled");
	});

	test("refuses a subagent's job and leaves it running", async () => {
		const task = hold("task", "explore", { agentId: "Explorer" });
		const child = hold("bash", "npm test", { ownerId: "Explorer" });
		await expect(cancel(child.id)).rejects.toMatchObject({ code: "not_eligible" });
		expect(jobRow((await tree()).rows, child.id)?.status).toBe("running");
		await task.finish();
		await child.finish();
	});

	test("refuses a job outside the session's tree and an unknown id", async () => {
		const stranger = hold("bash", "someone else's", { ownerId: "Stranger" });
		await expect(cancel(stranger.id)).rejects.toMatchObject({ code: "not_eligible" });
		await expect(cancel("nope")).rejects.toMatchObject({ code: "not_eligible" });
		expect(jobs.getJob(stranger.id)?.status).toBe("running");
		await stranger.finish();
	});

	test("reports false for a job that already settled", async () => {
		const job = hold("bash", "quick");
		await job.finish();
		expect(await cancel(job.id)).toEqual({ cancelled: false });
	});

	test("needs a job id", async () => {
		await expect(methods.cancelJob(entry, [])).rejects.toThrow("job id required");
	});
});

describe("job widgets", () => {
	let enabled = true;
	beforeEach(() => {
		enabled = true;
		// Without an author the registry derives the model-free view from the job's output: lines and the last line.
		jobs.widgets = new JobWidgets({ enabled: () => enabled });
	});

	/** A job whose output a widget can read. */
	const watched = (label: string, text: string, options: RegisterOptions = {}) =>
		hold("bash", label, {
			widgetInputs: {
				sources: () => [
					{
						id: "out",
						label: "output",
						read: (from) => ({ start: 0, end: text.length, text: text.slice(from), open: true }),
					},
				],
				brief: () => ({ kind: "bash" }),
			},
			...options,
		});
	const rowWidget = async (id: string) => {
		const row = (await tree()).rows.find((r) => r.kind === "job" && r.job.id === id);
		return row?.kind === "job" ? row.widget : undefined;
	};

	test("a running job's row carries its widget cut to a glance, and its detail the whole view", async () => {
		const job = watched("serve", "one\ntwo\nthree\n");
		const glance = await rowWidget(job.id);
		expect(glance).toMatchObject({ title: "serve", stage: "three", state: "fallback" });
		expect(glance?.blocks).toEqual([]);
		const whole = (await detail(job.id))?.widget;
		expect(whole).toMatchObject({ title: "serve", stage: "three", state: "fallback" });
		expect(whole?.blocks[0]).toMatchObject({
			kind: "stat",
			items: [{ label: "lines", text: "3" }, {}],
		});
		await job.finish();
	});

	test("a settled job's row carries none, its detail its last view", async () => {
		const job = watched("build", "compiling\ndone\n");
		await job.finish();
		expect(await rowWidget(job.id)).toBeUndefined();
		expect((await detail(job.id))?.widget).toMatchObject({ title: "build", stage: "done" });
	});

	test("neither carries a widget while async.widgets is off, nor for a job with nothing to watch", async () => {
		const job = watched("serve", "one\n");
		const plain = hold("bash", "sleep 60");
		expect(await rowWidget(plain.id)).toBeUndefined();
		expect((await detail(plain.id))?.widget).toBeUndefined();
		enabled = false;
		expect(await rowWidget(job.id)).toBeUndefined();
		expect(await detail(job.id)).not.toHaveProperty("widget");
		enabled = true;
		expect(await rowWidget(job.id)).toBeDefined();
		await job.finish();
		await plain.finish();
	});
});

describe("job intent and caption", () => {
	let enabled = true;
	let captions = 0;
	beforeEach(() => {
		enabled = true;
		captions = 0;
		jobs.widgets = new JobWidgets({
			enabled: () => enabled,
			authorAfterMs: 0,
			captioner: async () => {
				captions += 1;
				return "Serves the app and logs its output; it ends only when stopped.";
			},
		});
	});

	/** A long bash job the registry may caption, with the intent its call gave (or none). */
	const serving = (options: RegisterOptions = {}) =>
		hold("bash", "bun run dev 2>&1 | tee dev.log", {
			widgetInputs: {
				sources: () => [],
				brief: () => ({ kind: "bash", command: "bun run dev 2>&1 | tee dev.log" }),
			},
			...options,
		});

	test("a row carries the intent of its call, and none for a job without one", async () => {
		const withIntent = hold("bash", "make build", { intent: "Build before the browser check" });
		const plain = hold("bash", "make test");
		const { rows } = await tree();
		expect(jobRow(rows, withIntent.id)).toMatchObject({ intent: "Build before the browser check" });
		expect(jobRow(rows, plain.id)).not.toHaveProperty("intent");
		expect(jobRow(rows, plain.id)).not.toHaveProperty("caption");
		await withIntent.finish();
		await plain.finish();
	});

	test("listing the jobs makes the registry write a caption, which the next listing carries", async () => {
		const job = serving({ intent: "Serve the app for a browser check" });
		expect(jobRow((await tree()).rows, job.id)).not.toHaveProperty("caption");
		await Bun.sleep(0);
		expect(captions).toBe(1);
		expect(jobRow((await tree()).rows, job.id)).toMatchObject({
			intent: "Serve the app for a browser check",
			caption: "Serves the app and logs its output; it ends only when stopped",
		});
		expect(captions).toBe(1);
		await job.finish();
	});

	test("a command that needs no explaining gets no caption", async () => {
		const job = hold("bash", "ls", {
			widgetInputs: { sources: () => [], brief: () => ({ kind: "bash", command: "ls" }) },
		});
		await tree();
		await Bun.sleep(0);
		expect(captions).toBe(0);
		expect(jobRow((await tree()).rows, job.id)).not.toHaveProperty("caption");
		await job.finish();
	});

	test("no caption is asked for or carried while async.widgets is off", async () => {
		const job = serving();
		await tree();
		await Bun.sleep(0);
		expect(captions).toBe(1);
		enabled = false;
		expect(jobRow((await tree()).rows, job.id)).not.toHaveProperty("caption");
		const off = serving();
		await tree();
		await Bun.sleep(0);
		expect(captions).toBe(1);
		expect(jobRow((await tree()).rows, off.id)).not.toHaveProperty("caption");
		await job.finish();
		await off.finish();
	});
});
