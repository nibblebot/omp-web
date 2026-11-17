/**
 * `omp-web prompt <workspace-id | --cwd <path>> (<text> | --file <path> | -) [--json] [--timeout <s>]`:
 * send one prompt to a session through the running fleet and exit once the
 * session has accepted it, without waiting for the turn to finish.
 *
 * The delivery is the browser socket (`GET /ws`, OMP_PROTO 6) the web page
 * uses: dial, `attach` (the edge wakes an asleep session and answers once its
 * pair is up), then one `prompt` call. The command is acked by the fleet and
 * answered by the session's `call_result`; a session that is still resolving
 * its model answers `not_ready`, which is retried until the timeout. Wire
 * shapes, close codes and OMP_PROTO come from lib/wire; no protocol copy.
 * SDK-free.
 *
 * `prompt` keeps its fan-out form: `--wait <ms>`, a selector that is `all`,
 * `project:name` or a glob, or a word that is a session name but no workspace
 * id, goes to the fleet CLI's `/ctl/prompt` route as before (the `legacy`
 * hook). That route is loopback only, so a call carrying `--fleet`, `--token`,
 * `--json` or OMP_FLEET_URL is refused rather than silently sent there.
 */

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import {
	browserCloseFromCode,
	browserSocketUrl,
	commandMessage,
	commandMessageBytes,
	parseServerMessage,
} from "#lib/wire/browser-socket";
import { MAX_COMMAND_BYTES } from "#lib/wire/command-limits";
import { OMP_PROTO, type RosterEntry } from "#lib/wire/protocol";
import { FLEET_URL_ENV } from "#lib/runtime/fleet-endpoint";
import {
	CliError,
	FLEET_FLAGS,
	fleetClientFromFlags,
	flagString,
	parseArgs,
	SIGN_IN_HINT,
	timeoutMs,
	unreachableMessage,
	type FleetClient,
} from "./fleet-client";

export const PROMPT_USAGE = `usage: omp-web prompt <workspace-id | --cwd <path>> (<text> | --file <path> | -) [--json] [--timeout <s>]

  <workspace-id>               the session's id (omp-web sessions); an asleep session
                               is woken first
  --cwd <path>                 name the session by its working directory instead
  <text>                       the prompt (several words are joined by spaces)
  --file <path>                read the prompt from a file
  -                            read the prompt from stdin
  --json                       print {"ok":true,"workspaceId":...} on success
  --timeout <s>                give up after this long (default 120)
  --fleet <url> | --port <n> | --token <t>
                               which fleet, as for omp-web worktree

Exits 0 once the session has accepted the prompt; the turn keeps running. Exits 1
with a one-line reason when the fleet is unreachable, the workspace is unknown,
the session cannot be woken, the prompt is refused, or the timeout passes.

Fan-out: with --wait <ms>, or a selector that is "all", "project:name", a name
glob or a session name, the prompt goes to every match through the loopback
control plane instead (no --fleet, --token or --json):
  omp-web prompt <selector> <text> [--wait <ms>]`;

const FLAGS = {
	values: ["cwd", "file", ...FLEET_FLAGS.values],
	booleans: FLEET_FLAGS.booleans,
};

const DEFAULT_TIMEOUT_SECONDS = 120;
/** Pause before re-sending a prompt the session answered `not_ready` (still resolving its model). */
const NOT_READY_RETRY_MS = 250;

/** Hooks of {@link main}; `legacy` is required, the rest default to the real thing. */
export interface PromptDeps {
	/** Run the fan-out `prompt` of the fleet CLI with these args (after the verb). */
	legacy: (args: string[]) => Promise<number>;
	readStdin?: () => Promise<string>;
}

/** True for the fan-out form: `--wait`, or a selector that is not one workspace id. */
export function isFanout(argv: string[]): boolean {
	if (argv.some((arg) => arg === "--wait" || arg.startsWith("--wait="))) return true;
	if (argv.some((arg) => arg === "--cwd" || arg.startsWith("--cwd="))) return false;
	const selector = argv.find((arg, i) => !arg.startsWith("--") && !isFlagValue(argv, i));
	return selector !== undefined && (selector === "all" || /[:*?]/.test(selector));
}

/** Whether argv[i] is the value of a preceding value-taking flag. */
function isFlagValue(argv: string[], i: number): boolean {
	const prev = argv[i - 1];
	return prev !== undefined && prev.startsWith("--") && FLAGS.values.includes(prev.slice(2));
}

/** Options the fan-out form would silently drop: it talks to the loopback fleet through the control verbs. */
function fanoutRefusal(argv: string[]): string | undefined {
	const unsupported = ["--fleet", "--token", "--json"].some((flag) =>
		argv.some((arg) => arg === flag || arg.startsWith(`${flag}=`)),
	);
	if (unsupported || (process.env[FLEET_URL_ENV] ?? "") !== "") {
		return "the fan-out form talks to the loopback fleet only (no --fleet, --token, --json or OMP_FLEET_URL); name one workspace id, or use --cwd";
	}
	return undefined;
}

/** Hand the call to the fan-out form of the fleet CLI, unless it would drop an option. */
async function runFanout(argv: string[], deps: PromptDeps): Promise<number> {
	const refusal = fanoutRefusal(argv);
	if (refusal !== undefined) throw new CliError(refusal);
	return await deps.legacy(argv);
}

function isRosterEntry(value: unknown): value is RosterEntry {
	return (
		typeof value === "object" &&
		value !== null &&
		"workspaceId" in value &&
		typeof value.workspaceId === "string" &&
		"name" in value &&
		typeof value.name === "string"
	);
}

function realpathOr(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

/**
 * The session row named by a workspace id or a working directory; "selector"
 * when the word is no workspace id but is a session name, which the fan-out
 * form matches (a plain name selector).
 */
async function resolveWorkspace(
	client: FleetClient,
	workspaceId: string | undefined,
	cwd: string | undefined,
): Promise<RosterEntry | "selector"> {
	const body = await client.request("/ctl/sessions");
	if (!Array.isArray(body)) throw new CliError("unexpected sessions response");
	const rows = body.filter(isRosterEntry);
	if (workspaceId !== undefined) {
		const row = rows.find((r) => r.workspaceId === workspaceId);
		if (row !== undefined) return row;
		if (rows.some((r) => r.name === workspaceId)) return "selector";
		throw new CliError(`unknown workspace: ${workspaceId}`);
	}
	const wanted = realpathOr(cwd!);
	const matches = rows.filter((r) => r.cwd === cwd || r.cwd === wanted);
	if (matches.length === 0) throw new CliError(`no workspace has cwd ${cwd}`);
	if (matches.length > 1) {
		throw new CliError(
			`cwd ${cwd} matches several workspaces (${matches.map((r) => r.workspaceId).join(", ")}); use a workspace id`,
		);
	}
	return matches[0]!;
}

/** The prompt text: the words, `--file`, or stdin (`-`); exactly one source. */
async function readPromptText(
	words: string[],
	file: string | undefined,
	readStdin: () => Promise<string>,
): Promise<string> {
	const fromStdin = words.length === 1 && words[0] === "-";
	const sources = (words.length > 0 ? 1 : 0) + (file !== undefined ? 1 : 0);
	if (sources !== 1)
		throw new CliError("give the prompt as <text>, --file <path>, or - (stdin), once");
	let text: string;
	if (file !== undefined) {
		try {
			text = await readFile(file, "utf8");
		} catch (err) {
			throw new CliError(
				`cannot read ${file}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	} else {
		text = fromStdin ? await readStdin() : words.join(" ");
	}
	if (text.trim() === "") throw new CliError("the prompt is empty");
	return text;
}

/** Bun's WebSocket client with its upgrade-header options; the DOM lib types hide them. */
const BunWebSocket = WebSocket as unknown as new (
	url: string,
	options: Bun.WebSocketOptions,
) => Bun.WebSocket;

/** The one-line reason a typed or abnormal close of the socket stands for. */
function closeReason(
	client: FleetClient,
	code: number,
	reason: string,
	connected: boolean,
): string {
	const typed = browserCloseFromCode(code, reason);
	if (typed === null) {
		return connected
			? `connection to the fleet closed before the prompt was accepted (code ${code})`
			: unreachableMessage(client.endpoint);
	}
	switch (typed.kind) {
		case "unauthorized":
			return `fleet requires sign-in (${code}): ${SIGN_IN_HINT}`;
		case "forbidden":
			return `fleet refused the connection (${code}): ${typed.message}`;
		case "proto_mismatch":
			return `protocol mismatch (${code}): this omp-web speaks OMP_PROTO ${OMP_PROTO}; ${typed.message}`;
		default:
			return `fleet closed the connection (${code}): ${typed.message}`;
	}
}

/**
 * Attach to `workspaceId` over the browser socket and send `text` as one
 * `prompt` call; resolves once the fleet acked it and the session answered
 * it ok. Rejects with a {@link CliError} carrying the one-line reason.
 */
export async function deliverPrompt(
	client: FleetClient,
	workspaceId: string,
	text: string,
): Promise<void> {
	const prompt = (id: string) =>
		commandMessage({ type: "call", id, method: "prompt", args: [text] });
	const size = commandMessageBytes(prompt("c00000000-0000-0000-0000-000000000000"));
	if (size > MAX_COMMAND_BYTES) {
		throw new CliError(
			`the prompt is ${size} bytes, over the ${MAX_COMMAND_BYTES} byte message limit`,
		);
	}
	const headers = await client.socketHeaders();
	const url = browserSocketUrl(client.endpoint.baseUrl, {
		clientId: randomUUID(),
		after: null,
		proto: OMP_PROTO,
		token: null,
	});
	const { promise, resolve: done, reject: fail } = Promise.withResolvers<void>();
	const attachId = `a${randomUUID()}`;
	let promptId = "";
	let stage: "connecting" | "attaching" | "prompting" = "connecting";
	let acked = false;
	let answered = false;
	let finished = false;
	let retry: Timer | undefined;
	const socket = new BunWebSocket(url, { headers });
	const finish = (error?: CliError) => {
		if (finished) return;
		finished = true;
		clearTimeout(timer);
		clearTimeout(retry);
		try {
			socket.close(1000, "done");
		} catch {
			// Already closing.
		}
		if (error === undefined) done();
		else fail(error);
	};
	const timer = setTimeout(() => {
		const waiting = {
			connecting: "connecting",
			attaching: "waiting for the session to wake",
			prompting: "waiting for the session to accept the prompt",
		}[stage];
		finish(client.timedOut(waiting));
	}, client.remainingMs());
	const sendPrompt = () => {
		promptId = `c${randomUUID()}`;
		acked = false;
		answered = false;
		socket.send(prompt(promptId));
	};
	socket.addEventListener("open", () => {
		stage = "attaching";
		socket.send(commandMessage({ type: "attach", id: attachId, workspaceId }));
	});
	socket.addEventListener("error", () => {
		if (stage === "connecting") finish(new CliError(unreachableMessage(client.endpoint)));
	});
	socket.addEventListener("close", (event) => {
		finish(new CliError(closeReason(client, event.code, event.reason, stage !== "connecting")));
	});
	socket.addEventListener("message", (event) => {
		const message = parseServerMessage(event.data);
		if (message === null) {
			finish(new CliError("the fleet sent a message this client cannot read (protocol mismatch?)"));
			return;
		}
		if (message.kind === "nack") {
			if (message.id === attachId || message.id === promptId) {
				finish(
					new CliError(
						`the fleet refused the ${message.id === attachId ? "attach" : "prompt"} (${message.status}): ${message.error}`,
					),
				);
			}
			return;
		}
		if (message.kind === "ack") {
			if (message.id === promptId) {
				acked = true;
				if (answered) finish();
			}
			return;
		}
		if (message.kind !== "frame") return;
		const { frame } = message;
		if (frame.type === "attach_result" && frame.id === attachId) {
			if (!frame.ok) {
				finish(new CliError(`attach failed: ${frame.error ?? "unknown error"}`));
				return;
			}
			stage = "prompting";
			sendPrompt();
		} else if (frame.type === "call_result" && frame.id === promptId) {
			if (frame.ok) {
				answered = true;
				if (acked) finish();
			} else if (frame.error?.includes("not_ready")) {
				// The session is still resolving its model; the gate opens within seconds.
				retry = setTimeout(sendPrompt, NOT_READY_RETRY_MS);
			} else {
				finish(new CliError(`prompt failed: ${frame.error ?? "unknown error"}`));
			}
		}
	});
	return promise;
}

export async function main(argv: string[], deps: PromptDeps): Promise<number> {
	try {
		if (isFanout(argv)) return await runFanout(argv, deps);
		const { positionals, flags } = parseArgs(argv, FLAGS);
		if (flags.get("help") === true) {
			console.log(PROMPT_USAGE);
			return 0;
		}
		const cwd = flagString(flags, "cwd");
		const workspaceId = cwd === undefined ? positionals[0] : undefined;
		if (cwd === undefined && workspaceId === undefined) throw new CliError(PROMPT_USAGE);
		const words = cwd === undefined ? positionals.slice(1) : positionals;
		const text = await readPromptText(
			words,
			flagString(flags, "file"),
			deps.readStdin ?? (() => Bun.stdin.text()),
		);
		const client = fleetClientFromFlags(flags, timeoutMs(flags, DEFAULT_TIMEOUT_SECONDS));
		const row = await resolveWorkspace(client, workspaceId, cwd);
		if (row === "selector") return await runFanout(argv, deps);
		await deliverPrompt(client, row.workspaceId, text);
		if (flags.get("json") === true) {
			console.log(JSON.stringify({ ok: true, workspaceId: row.workspaceId, cwd: row.cwd }));
		} else {
			console.log(`prompt accepted by ${row.workspaceId} (${row.name})`);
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
