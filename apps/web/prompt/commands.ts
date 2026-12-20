import type { AudioArg, ImageArg } from "#lib/wire/protocol";
import { slashBusyPolicy, type SlashCommandSource } from "#lib/wire/slash-busy";
import { requestDangerConfirm } from "./danger-confirm";
import { goalRouteArgs } from "./goal-dispatch";
import { preciseToggle } from "./precise";
import { scheduleDispatch, secretsDispatch } from "./schedule-secrets-dispatch";
import {
	activateFeatures,
	featureCommand,
	featureCommandDetails,
	isFeatureEnabled,
} from "../features/registry";
import { featurePreferences, preferredFeatureIds } from "../features/preferences";
import { featureForCommand } from "../features/manifest";
import {
	buildCommandRegistry,
	disabledFeatureNotice,
	findCommand,
	isSdkHandled,
	refusalNotice,
	suggestCommand,
	unknownCommandNotice,
	type CommandEntry,
} from "./command-registry";
import { SDK_BUILTINS } from "./sdk-builtins";
import {
	addBashItem,
	call,
	pushNotice,
	resolveBashItem,
	setState,
	startNewSession,
	state,
	type BashResultLike,
	type ModalName,
} from "../state";
import { settingValue } from "../store/settings";
import { asideSteeringApplies, steerViaAside } from "../store/aside";
import {
	openModelDialog,
	runModelPresetCommand,
	switchSessionModel,
	type ModelPresetAction,
} from "../store/models";
import { queueManualCompact, runHandoff, runManualCompact } from "../store/compaction";
import { openDock } from "../store/dock";
import { forgetLearnedSkill, openIntegrations, openLearnedSkills } from "../store/integrations";
import { askBtw, btwDispatch } from "../store/btw";
import { downloadArchive, downloadHtml, downloadRequest, downloadText } from "../store/downloads";
import { cancelScheduledFromCommand, removeSecretFromCommand } from "../store/schedule-secrets";

export type InputMode = "enter" | "followup";

export type ParsedInput =
	| { kind: "bash"; command: string; dimmed: boolean }
	| { kind: "python"; code: string; dimmed: boolean }
	| { kind: "btw"; question: string }
	| { kind: "slash"; name: string; args: string }
	| { kind: "queue"; steering: boolean; text: string }
	| { kind: "text" };

/**
 * Prefix semantics: `!!` dimmed bang-shell, `!` bang-shell, `$$` excluded
 * python, `$` python, `?question` the `/btw` side-question shortcut (an
 * empty question is bare `/btw`), `/name args` slash, `-> msg` steer-queue
 * shorthand, `=> msg` follow-up-queue shorthand, else plain text.
 */
export function parseInput(text: string): ParsedInput {
	if (text.startsWith("!!")) return { kind: "bash", command: text.slice(2).trim(), dimmed: true };
	if (text.startsWith("!")) return { kind: "bash", command: text.slice(1).trim(), dimmed: false };
	if (text.startsWith("$$")) return { kind: "python", code: text.slice(2).trim(), dimmed: true };
	if (text.startsWith("$")) return { kind: "python", code: text.slice(1).trim(), dimmed: false };
	if (text.startsWith("?")) return { kind: "btw", question: text.slice(1).trim() };
	if (text.startsWith("-> ")) return { kind: "queue", steering: true, text: text.slice(3) };
	if (text.startsWith("=> ")) return { kind: "queue", steering: false, text: text.slice(3) };
	if (text.startsWith("/")) {
		const m = /^\/(\S+)(?:\s+(.*))?$/s.exec(text);
		if (m) return { kind: "slash", name: m[1].toLowerCase(), args: m[2] ?? "" };
	}
	return { kind: "text" };
}

function showError(err: unknown): void {
	// The SDK's error class name is noise in a toast (CMD-08).
	setState("error", String(err).replace(/^\w+Error: /, ""));
}

/** The SDK's `input.continueShortcuts` default (modes/settings.ts: CONTINUE_SHORTCUTS). */
const DEFAULT_CONTINUE_SHORTCUTS: readonly string[] = [".", "c"];

/**
 * Whether a submit is a continue shortcut rather than a message, the TUI's
 * `isContinueShortcut` rule (modes/settings.ts:1432): exactly one configured
 * value. A guided-goal interview asks its questions in chat, so a letter or
 * digit is a plausible reply then and only punctuation shortcuts continue;
 * `state.guidedGoalInterview` (added with the guided-goal capability) marks
 * the interview. Unset reads as the default.
 */
export function isContinueShortcut(text: string, answering: boolean): boolean {
	const configured = settingValue<unknown>("input.continueShortcuts");
	const shortcuts = Array.isArray(configured)
		? configured.filter((value): value is string => typeof value === "string")
		: DEFAULT_CONTINUE_SHORTCUTS;
	if (answering && /[\p{L}\p{N}]/u.test(text)) return false;
	return shortcuts.includes(text);
}

const USAGE_KEY = "omp-web:command-usage";

/** Per-browser run counts, the popup's frequency ranking (CMD-06). */
export function commandUsage(): Map<string, number> {
	try {
		const raw = localStorage.getItem(USAGE_KEY);
		return new Map(Object.entries(raw ? (JSON.parse(raw) as Record<string, number>) : {}));
	} catch {
		return new Map();
	}
}

function recordCommandUse(name: string): void {
	const usage = commandUsage();
	usage.set(name, (usage.get(name) ?? 0) + 1);
	try {
		localStorage.setItem(USAGE_KEY, JSON.stringify(Object.fromEntries(usage)));
	} catch {
		// Storage full or disabled: ranking falls back to the pinned order.
	}
}

/** Every name the composer can run now: local handlers, feature routes, and the session's advertised list. */
export function currentCommandRegistry(): CommandEntry[] {
	return buildCommandRegistry({
		localNames: Object.keys(LOCAL_COMMANDS),
		remote: state.availableCommands,
		featureOf: (name) => {
			const f = featureForCommand(name);
			return f
				? { id: f.id, label: f.label, status: f.status, enabled: isFeatureEnabled(f.id) }
				: undefined;
		},
		featureDetails: new Map(featureCommandDetails()),
	});
}

/**
 * Sends a session-run command after echoing it. While a turn streams, the busy
 * policy decides (jx0b, CMD-08): read-only builtins run now, `/session delete`
 * is refused with a notice, and everything else queues as a command chip.
 */
function forwardSlash(
	text: string,
	name: string,
	source: SlashCommandSource | undefined,
	args: string,
	images?: ImageArg[],
	audios?: AudioArg[],
): void {
	recordCommandUse(name);
	const policy = state.streaming ? slashBusyPolicy({ source, name, args }) : "now";
	if (policy === "refuse") {
		pushNotice(
			"info",
			`/${name} ${args.trim()} is refused while a turn runs. Stop the turn first, then run it again.`,
		);
		return;
	}
	if (policy === "queue") {
		void call("queueCommand", commandArgs(text, images, audios)).catch(showError);
		return;
	}
	pushNotice("echo", text);
	void call("prompt", commandArgs(text, images, audios)).catch(showError);
}

/** Call args for a forwarded command: images and audio ride along only when attached (audio is the third argument). */
function commandArgs(
	text: string,
	images: ImageArg[] | undefined,
	audios?: AudioArg[],
): [string] | [string, ImageArg[]] | [string, ImageArg[] | undefined, AudioArg[]] {
	if (audios && audios.length > 0)
		return [text, images && images.length > 0 ? images : undefined, audios];
	return images && images.length > 0 ? [text, images] : [text];
}

/**
 * `/export [--themes]`. The flag passes useUserThemes to exportToHtml so the
 * exported HTML carries the active theme instead of the default look.
 */
export function exportDispatch(args: string): { useThemes: boolean } {
	// Hyphens are non-word chars, so \b won't anchor around "--themes".
	return { useThemes: /(^|\s)--themes($|\s)/.test(args) };
}

/**
 * `/rename <title>` renames instantly via setSessionName; bare `/rename` keeps
 * the prompt passthrough so the agent auto-titles (server-side builtin).
 */
export function renameDispatch(
	args: string,
): { method: "setSessionName"; title: string } | { method: "prompt"; text: string } {
	const title = args.trim();
	return title ? { method: "setSessionName", title } : { method: "prompt", text: "/rename" };
}

/**
 * `/handoff [--local | focus...]`: `--local` asks the session for the SDK's model-free
 * continuation brief (its headless handler saves it as an artifact and changes nothing);
 * anything else is free-text focus for the in-place handoff compaction.
 */
export function handoffDispatch(
	args: string,
): { kind: "local-brief" } | { kind: "compact"; instructions?: string } {
	const focus = args.trim();
	if (focus === "--local") return { kind: "local-brief" };
	return focus ? { kind: "compact", instructions: focus } : { kind: "compact" };
}

/**
 * P0.2: argument-aware routes for every colliding local command. Each route
 * returns a precise result — a call, a modal, or an actionable usage notice —
 * never a silently ignored argument, never accidental agent input.
 */

/** `/resume [session-id]`: bare opens the picker; an id arg switches directly. */
export function resumeDispatch(
	args: string,
): { kind: "picker" } | { kind: "switch"; target: string } {
	const target = args.trim();
	return target ? { kind: "switch", target } : { kind: "picker" };
}

function resumeRoute(args: string): void {
	const d = resumeDispatch(args);
	if (d.kind === "picker") {
		setState("modal", "sessions");
		return;
	}
	void call("switchSession", [d.target]).catch(showError);
}

/**
 * `/model [selector]`: bare opens the Models dialog on Roles; a selector
 * switches the session model (session-only, roles unchanged). The selector
 * grammar, fuzzy matching and `:level` suffix resolve server-side. Never
 * forwards to the agent as text.
 */
export function modelDispatch(
	args: string,
): { kind: "dialog" } | { kind: "select"; selector: string } {
	const selector = args.trim();
	return selector ? { kind: "select", selector } : { kind: "dialog" };
}

function modelRoute(args: string): void {
	const d = modelDispatch(args);
	if (d.kind === "dialog") openModelDialog("roles");
	else void switchSessionModel(d.selector);
}

const MODEL_PRESET_ACTIONS: readonly string[] = ["list", "save", "apply", "clear", "delete"];

/** `/modelpreset [list|save|switch|clear|delete] [name]` (`apply` also accepted); bare lists presets. */
function modelPresetRoute(args: string): void {
	const words = args.trim() ? args.trim().split(/\s+/) : [];
	const word = words[0] ?? "list";
	const action = word === "switch" ? "apply" : word;
	if (!MODEL_PRESET_ACTIONS.includes(action)) {
		pushNotice("error", "Usage: /modelpreset [list|save|switch|clear|delete] [name]");
		return;
	}
	void runModelPresetCommand(action as ModelPresetAction, words.slice(1).join(" ") || undefined);
}

/** `/compact` modes in the SDK's order: the mirrored registry row is drift-tested against the SDK. */
const COMPACT_MODES: readonly string[] =
	SDK_BUILTINS.find((builtin) => builtin.name === "compact")?.subcommands ?? [];

/** Modes the SDK marks `rejectsFocus` (session/compaction/registry.ts), with the reason. */
const FOCUSLESS_COMPACT_MODES: Readonly<Record<string, string>> = {
	snapcompact: "it archives history without an LLM summary",
	shake: "it elides heavy content in place without an LLM call",
};

/**
 * `/compact [mode] [focus]`: mirrors the SDK's own parseCompactArgs verdicts
 * (session/compaction/registry.ts) client-side: empty means the configured
 * order, an unknown first token is focus text, a focus-less mode (snapcompact,
 * shake) plus focus is a usage error, so invalid input reports precisely
 * instead of firing a compaction that means something else. A mode the
 * session cannot run (spotlight without Stencil access, smolscan without a
 * smol role) is refused by the session with its reason.
 */
export function compactDispatch(
	args: string,
): { kind: "run"; mode?: string; instructions?: string } | { kind: "usage"; message: string } {
	const trimmed = args.trim();
	if (!trimmed) return { kind: "run" };
	const spaceIndex = trimmed.search(/\s/);
	const first = (spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex)).toLowerCase();
	const rest = (spaceIndex === -1 ? "" : trimmed.slice(spaceIndex + 1)).trim();
	if (!COMPACT_MODES.includes(first)) return { kind: "run", instructions: trimmed };
	const focusless = FOCUSLESS_COMPACT_MODES[first];
	if (focusless && rest) {
		return {
			kind: "usage",
			message: `Usage: /compact [${COMPACT_MODES.join("|")}] [focus]. /compact ${first} takes no focus instructions (${focusless}).`,
		};
	}
	return { kind: "run", mode: first, instructions: rest || undefined };
}

/**
 * `/compact` runs now by default, interrupting a running turn. Sent with the follow-up key
 * (Ctrl+Enter) while a turn streams it queues instead and runs when the turn yields, as the
 * terminal UI's queued compaction does; plain Enter keeps interrupting, as it does there.
 */
export function compactDelivery(mode: InputMode, streaming: boolean): "now" | "at-yield" {
	return mode === "followup" && streaming ? "at-yield" : "now";
}

function compactRoute(args: string, delivery: "now" | "at-yield" = "now"): void {
	const d = compactDispatch(args);
	if (d.kind === "usage") {
		pushNotice("error", d.message);
		return;
	}
	// The marker comes with the transcript resync that compaction triggers (HISTORY_RELOAD).
	// Handoff runs in the background without holding the turn, so it never waits for the yield (as in the terminal UI).
	if (d.mode === "handoff") return handoffRoute(d.instructions);
	const input = { mode: d.mode, instructions: d.instructions };
	void (delivery === "at-yield" ? queueManualCompact(input) : runManualCompact(input));
}

/** `/handoff` and `/compact handoff`: `runHandoff` reports the outcome; a failure surfaces as the session error. */
function handoffRoute(instructions: string | undefined): void {
	void runHandoff(instructions).then((outcome) => {
		if (outcome.kind === "failed") setState("error", outcome.error);
	});
}

/** `/export [--themes] [path]`: `--themes` carries the web theme; a path is parsed so exportRoute can refuse it. */
export function exportRouteArgs(args: string): { useThemes: boolean; path?: string } {
	const { useThemes } = exportDispatch(args);
	const rest = args
		.split(/\s+/)
		.map((t) => t.trim())
		.filter((t) => t && t !== "--themes");
	return rest.length > 0 ? { useThemes, path: rest.join(" ") } : { useThemes };
}

function exportRoute(args: string): void {
	const { useThemes, path } = exportRouteArgs(args);
	if (path !== undefined) {
		pushNotice(
			"error",
			"/export saves through your browser, so a server path is not accepted. Use /export [--themes].",
		);
		return;
	}
	downloadHtml({ themed: useThemes });
}

/**
 * `/dump [all|request]`: bare downloads the transcript; `all` downloads the
 * session archive; `request` downloads the LLM-request JSON. Anything else is
 * a usage error, never a silent bare dump.
 */
export function dumpDispatch(
	args: string,
): { kind: "single" } | { kind: "all" } | { kind: "request" } | { kind: "usage"; message: string } {
	const verb = args.trim().toLowerCase();
	if (!verb) return { kind: "single" };
	if (verb === "all") return { kind: "all" };
	if (verb === "request") return { kind: "request" };
	return {
		kind: "usage",
		message:
			"Usage: /dump [all|request]. Bare /dump downloads the transcript; /dump all downloads the session archive; /dump request downloads the LLM request JSON.",
	};
}

function dumpRoute(args: string): void {
	const d = dumpDispatch(args);
	if (d.kind === "usage") {
		pushNotice("error", d.message);
		return;
	}
	if (d.kind === "all") downloadArchive();
	else if (d.kind === "request") downloadRequest();
	else downloadText();
}

/**
 * P0.4: cwd-mutating workspace commands are refused explicitly while the
 * session/fleet assumes an immutable checkout. `/move` and `/wt` would
 * desynchronize the roster, session files, and artifact roots; refusing with
 * a named alternative beats a silent desync. The ACP handlers stay reachable
 * via agent-side dispatch for non-attached contexts.
 */
function refuseWorkspaceRoot(op: "move" | "wt"): void {
	pushNotice(
		"error",
		op === "move"
			? "/move is unavailable for attached fleet sessions: the session's checkout is immutable while attached. Use the fleet sidebar to manage workspaces."
			: "/wt is unavailable for attached fleet sessions: worktree creation belongs to the fleet project flow. Use the Add-workspace modal to create a worktree.",
	);
}

/** `/fresh`: reset provider state, keep the transcript. While a turn is
 *  streaming the reset goes through the danger confirm, since resetting provider
 *  state mid-turn can fail the running turn. */
function freshSession(): void {
	void call("freshSession")
		.then(() => pushNotice("info", "Fresh session; provider state reset, transcript kept."))
		.catch(showError);
}

/** Bare `/name` opens its dialog. Arguments reach the agent only for SDK builtins with a headless handler (`/mcp list`); TUI-only ones such as `/skills installed` get a notice (INT-06). */
function openOrForward(modal: ModalName, name: string): (args: string) => void {
	return (args) => {
		const text = args.trim();
		if (!text) {
			setState("modal", modal);
			return;
		}
		if (isSdkHandled(name)) forwardSlash(`/${name} ${text}`, name, "builtin", text);
		else
			pushNotice(
				"info",
				`/${name} arguments are terminal-only; type /${name} alone to open it in the browser.`,
			);
	};
}

const forwardMcp = openOrForward("integrations", "mcp");

/** Bare `/name` opens its dialog. Arguments (e.g. the SDK's `/git [revision]`)
 *  belong to the terminal UI, whose output never reaches the browser. */
function openModal(modal: ModalName): (args: string) => void {
	return (args) => {
		if (args.trim())
			pushNotice(
				"error",
				`/${modal} arguments are terminal-only; type /${modal} alone to open it in the browser.`,
			);
		else setState("modal", modal);
	};
}

/**
 * `/btw [question]` and the `?question` draft: a question starts a saved side turn, answered
 * in a note in the transcript where it was asked (the sheet stays shut); no question opens the
 * sheet on its history. Neither reaches the transcript as a message.
 */
function btwRoute(args: string): void {
	const d = btwDispatch(args);
	if (d.kind === "ask") askBtw(d.question);
	else setState("modal", "btw");
}

/**
 * `/schedule [list]` opens the pending-prompt dialog; `/schedule cancel <id>|all`
 * cancels now, as the terminal does. Scheduling a new prompt stays terminal-only:
 * the SDK's `/schedule <when> <prompt>` handler is TUI-only, so the web never
 * forwards it to the model.
 */
function scheduleRoute(args: string): void {
	const d = scheduleDispatch(args);
	if (d.kind === "cancel") {
		cancelScheduledFromCommand(d.target);
		return;
	}
	if (d.kind === "usage") {
		pushNotice("error", d.message);
		return;
	}
	if (d.kind === "unsupported") {
		pushNotice(
			"info",
			"Scheduling a new prompt is terminal-only. /schedule lists and cancels prompts scheduled with /schedule <2h30m|14:05|reset> <prompt> in the omp terminal UI.",
		);
		return;
	}
	setState("modal", "schedule");
}

/**
 * `/secrets [list]` opens the dialog; `add [name]` opens it with the name
 * prefilled; `rm <name>|#<n>` removes now, as the terminal does. Secret values
 * are only ever typed in the dialog's hidden field.
 */
function secretsRoute(args: string): void {
	const d = secretsDispatch(args);
	if (d.kind === "remove") {
		removeSecretFromCommand(d.ref);
		return;
	}
	if (d.kind === "usage") {
		pushNotice("error", d.message);
		return;
	}
	setState("secretsName", d.kind === "add" ? (d.name ?? "") : "");
	setState("modal", "secrets");
}

export const LOCAL_COMMANDS: Record<string, (args: string) => void> = {
	new: (args) => {
		if (args.trim()) return pushNotice("error", "Usage: /new takes no arguments.");
		void startNewSession().catch(showError);
	},
	clear: (args) => {
		if (args.trim()) return pushNotice("error", "Usage: /clear takes no arguments.");
		void call("clearSession").catch(showError);
	},
	resume: resumeRoute,
	tree: () => openDock("tree"),
	branch: () => openDock("tree"),
	export: exportRoute,
	retry: (args) => {
		if (args.trim()) {
			pushNotice("error", "Usage: /retry takes no arguments — it reruns the last failed turn.");
			return;
		}
		void call("retry")
			.then((ok) => {
				if (ok === false)
					pushNotice("error", "Nothing to retry; no failed turn or the session is busy.");
			})
			.catch(showError);
	},
	fork: (args) => {
		if (args.trim()) {
			pushNotice(
				"error",
				"Usage: /fork takes no arguments — it copies the whole session into a new file.",
			);
			return;
		}
		void call("fork")
			.then((answer) => {
				// HISTORY_RELOAD resync replaces the transcript; this is just the outcome.
				const outcome = answer as { cancelled?: boolean } | undefined;
				if (outcome?.cancelled) pushNotice("info", "Fork cancelled.");
				else pushNotice("info", "Forked into a new session; the previous session stays on disk.");
			})
			.catch(showError);
	},
	fresh: (args) => {
		if (args.trim()) {
			pushNotice(
				"error",
				"Usage: /fresh takes no arguments — it resets provider state and keeps the transcript.",
			);
			return;
		}
		if (state.streaming) {
			requestDangerConfirm({
				title: "Reset provider state",
				body: "A turn is in flight; the transcript is kept, but resetting provider state mid-turn can fail the running turn.",
				confirmLabel: "Reset state",
				onConfirm: freshSession,
			});
			return;
		}
		freshSession();
	},
	// Handoff compacts IN PLACE (the SDK's `/compact handoff` commits a
	// compaction entry; no new session file, same identity) in the background,
	// while the live turn keeps going (see runHandoff). `--local` is the SDK's
	// model-free brief, which the session's headless handler writes.
	handoff: (args) => {
		const d = handoffDispatch(args);
		if (d.kind === "local-brief") forwardSlash("/handoff --local", "handoff", "builtin", "--local");
		else handoffRoute(d.instructions);
	},
	delete: (args) => {
		if (args.trim()) return pushNotice("error", "Usage: /delete takes no arguments.");
		if (state.streaming)
			return pushNotice(
				"info",
				"/delete is refused while a turn runs. Stop the turn first, then delete the session.",
			);
		requestDangerConfirm({
			title: "Delete this session?",
			body: "The attached session's transcript and its artifacts are deleted permanently, and the session process starts a new empty session in its place. This cannot be undone.",
			confirmLabel: "Delete session",
			onConfirm: () => {
				void call("deleteSession").catch(showError);
			},
		});
	},
	dump: dumpRoute,
	rename: (args) => {
		const d = renameDispatch(args);
		void (
			d.method === "setSessionName" ? call("setSessionName", [d.title]) : call("prompt", [d.text])
		).catch(showError);
	},
	// Modal openers: bare names open the dialog (see openOrForward/openModal).
	compaction: openModal("compaction"),
	queue: (args) => {
		const msg = args.trim();
		if (!msg) return pushNotice("error", "Usage: /queue <message>");
		void call("followUp", [msg]).catch(showError);
	},
	compact: compactRoute,
	model: modelRoute,
	modelpreset: modelPresetRoute,
	live: () =>
		pushNotice("error", "/live is terminal-only: realtime voice runs in the omp terminal UI."),
	move: () => refuseWorkspaceRoot("move"),
	wt: () => refuseWorkspaceRoot("wt"),
	worktree: () => refuseWorkspaceRoot("wt"),
	usage: () => setState("modal", "stats"),
	context: () => setState("modal", "stats"),
	tools: () => setState("modal", "stats"),
	settings: (args) => {
		setState("settingsQuery", args.trim());
		setState("modal", "settings");
	},
	help: () => setState("modal", "help"),
	hotkeys: () => setState("modal", "hotkeys"),
	exit: () => pushNotice("info", "Close this browser tab; the session persists."),
	quit: () => pushNotice("info", "Close this browser tab; the session persists."),
	btw: btwRoute,
	schedule: scheduleRoute,
	secrets: secretsRoute,
	goal: goalRouteArgs,
	// `/guided-goal [rough objective]`: the session starts the SDK's hidden interview
	// turn; the agent asks its questions in the transcript and ends with goal mode.
	"guided-goal": (args) => {
		void call("guidedGoal", [args])
			.then(() => setState("guidedGoalInterview", true))
			.catch(showError);
	},
	precise: preciseToggle,
	// Bare `/mcp` opens the Extensions dialog on the MCP tab; arguments follow the SDK's /mcp grammar and go to the agent.
	mcp: (args) => (args.trim() ? forwardMcp(args) : openIntegrations("mcp")),
	// Bare `/plugins` (alias `/plugin`) opens the Extensions dialog on the Plugins tab while the
	// plugins feature is on. Arguments, and a bare `/plugins` with the feature off, go to the agent,
	// which runs /plugins headlessly.
	plugins: (args) => {
		const text = args.trim();
		if (!text && isFeatureEnabled("plugins")) openIntegrations("plugins");
		else forwardSlash(text ? `/plugins ${text}` : "/plugins", "plugins", "builtin", text);
	},
	// Registry skill install, update, and search are terminal commands (`omp skill ...`). Learned
	// skills are reviewed and forgotten in the Extensions dialog's Skills tab, where the learned
	// listing lives; the rest of /skills still points at the terminal.
	skills: (args) => {
		const sub = args.trim();
		const verb = sub.split(/\s/, 1)[0]!.toLowerCase();
		if (sub === "" || sub === "installed") openIntegrations("skills");
		else if (verb === "learned") openLearnedSkills();
		else if (verb === "forget") {
			const name = sub.slice(verb.length).trim().toLowerCase();
			if (!name || /\s/.test(name)) pushNotice("error", "Usage: /skills forget <name>");
			else {
				openLearnedSkills(name);
				forgetLearnedSkill(name);
			}
		} else
			pushNotice(
				"error",
				`/skills ${sub} is terminal-only. Install or update skills with "omp skill ${sub}" in a terminal; turn skills on or off in the Extensions dialog.`,
			);
	},
};

/**
 * Queue-shorthand method selection: `->` steer-queues while streaming but
 * falls back to prompt when idle (steer errors on an idle session);
 * `=>` follow-up queues regardless of streaming state.
 */
export function queueMethod(
	steering: boolean,
	streaming: boolean,
): "prompt" | "steer" | "followUp" {
	return steering ? (streaming ? "steer" : "prompt") : "followUp";
}

export function dispatchInput(
	text: string,
	images: ImageArg[] | undefined,
	mode: InputMode,
	audios?: AudioArg[],
): void {
	const trimmed = text.trim();
	// `input.continueShortcuts`: a lone `.`/`c` continues the agent without a message and
	// interrupts a running turn, as the TUI does; it is never sent as a prompt. Images keep
	// the text a normal message (a shortcut is the whole submission).
	// The ask form's draft is a message that skips the form (`ask-skip.ts`), so a lone `.`
	// must stay a message there; the guided-goal interview is the only "answering" gate.
	const askFormWaiting = state.uiRequest?.method === "formDialog";
	// The field lands with the guided-goal capability; until then the guard is inert.
	const interviewing = "guidedGoalInterview" in state && state.guidedGoalInterview === true;
	if (
		!askFormWaiting &&
		trimmed &&
		(!images || images.length === 0) &&
		(!audios || audios.length === 0) &&
		isContinueShortcut(trimmed, interviewing)
	) {
		void call("resumeAgent", [trimmed]).catch(showError);
		return;
	}
	const parsed = parseInput(trimmed);
	switch (parsed.kind) {
		case "bash": {
			if (!parsed.command) return;
			const id = addBashItem(parsed.command, parsed.dimmed);
			// streamId routes bash_chunk frames to this item; dimmed = excluded
			// from the agent's context (server-side option).
			// No timeout (0): bash_chunk frames provide liveness while the
			// server-side command runs; abortBash is the cancellation path.
			call("bash", [parsed.command, parsed.dimmed], 0, id)
				.then((result) => resolveBashItem(id, result as BashResultLike))
				.catch((err) => resolveBashItem(id, { error: String(err) }));
			return;
		}
		case "python": {
			if (!parsed.code) return;
			const id = addBashItem(parsed.code, parsed.dimmed, "python");
			// No timeout (0): python_chunk frames provide liveness while the
			// server-side command runs; abortEval is the cancellation path.
			call("python", [parsed.code, parsed.dimmed], 0, id)
				.then((result) => resolveBashItem(id, result as BashResultLike))
				.catch((err) => resolveBashItem(id, { error: String(err) }));
			return;
		}
		case "btw": {
			// `?question` stands for `/btw question`, as in the terminal: a side turn, never a prompt.
			recordCommandUse("btw");
			btwRoute(parsed.question);
			return;
		}
		case "slash": {
			const handler = LOCAL_COMMANDS[parsed.name];
			if (handler) {
				recordCommandUse(parsed.name);
				if (parsed.name === "compact")
					compactRoute(parsed.args, compactDelivery(mode, state.streaming));
				else handler(parsed.args);
				return;
			}
			const owned = featureCommand(parsed.name);
			if (owned) {
				recordCommandUse(parsed.name);
				owned.command.run(parsed.args);
				return;
			}
			const off = featureForCommand(parsed.name);
			if (off) {
				// Preferred on but its chunk has not landed (activation never gates first
				// render): wait for it, then run the command, so a feature that is on never
				// gets the "disabled" notice. A feature that fails to load stays off and
				// has already toasted why; it gets the notice like any disabled one.
				if (featurePreferences()[off.id] && !isFeatureEnabled(off.id)) {
					void activateFeatures(preferredFeatureIds()).then(() => {
						if (isFeatureEnabled(off.id)) dispatchInput(text, images, mode, audios);
						else pushNotice("info", disabledFeatureNotice(parsed.name, off));
					});
					return;
				}
				pushNotice("info", disabledFeatureNotice(parsed.name, off));
				return;
			}
			// Names the browser cannot run never reach the model: unknown ones get a
			// suggestion, terminal-only ones a notice (CMD-07, COL-09).
			const registry = currentCommandRegistry();
			const entry = findCommand(registry, parsed.name);
			if (!entry) {
				pushNotice(
					"info",
					unknownCommandNotice(parsed.name, suggestCommand(registry, parsed.name, commandUsage())),
				);
				return;
			}
			const refused = refusalNotice(entry);
			if (refused) {
				pushNotice("info", refused);
				return;
			}
			if (entry.kind === "local") {
				const run = LOCAL_COMMANDS[entry.name];
				if (run) {
					recordCommandUse(entry.name);
					run(parsed.args);
				} else pushNotice("info", `/${entry.name} is not available in the browser.`);
				return;
			}
			// Agent-side builtin/skill/extension/file command. Its command_output frames
			// don't arrive over the browser socket transport (documented tradeoff).
			forwardSlash(trimmed, entry.name, entry.source, parsed.args, images, audios);
			return;
		}
		case "queue": {
			const body = parsed.text.trim();
			if (!body && (!images || images.length === 0) && (!audios || audios.length === 0)) return;
			// `->` forces steer-queue: steer errors on an idle session, so it
			// falls back to prompt. `=>` forces follow-up queue in both states.
			const method = queueMethod(parsed.steering, state.streaming);
			void call(method, messageArgs(body, images, audios)).catch(showError);
			return;
		}
		case "text": {
			if (!trimmed && (!images || images.length === 0) && (!audios || audios.length === 0)) return;
			// steer on an idle session errors server-side; Enter falls back to prompt.
			const method = mode === "followup" ? "followUp" : state.streaming ? "steer" : "prompt";
			const payload = images && images.length > 0 ? images : undefined;
			// `steeringTarget: aside`: a plain message sent while the agent works is answered by the
			// session's aside (a /btw side turn) instead of steering it; it steers as usual when no side
			// turn takes the message, when the message carries audio, or when queued annotations ride the prompt.
			if (
				method === "steer" &&
				state.review.queuedAnnotationIds.length === 0 &&
				asideSteeringApplies(state.streaming, (audios?.length ?? 0) > 0)
			) {
				void steerViaAside(trimmed, payload).catch(showError);
				return;
			}
			// Annotations queue only while the Git Review feature is on; its store loads with the first queued send.
			if (state.review.queuedAnnotationIds.length)
				void import("../store/review")
					.then(({ withQueuedAnnotations }) => withQueuedAnnotations(trimmed))
					.then((prompt) => call(method, messageArgs(prompt, images, audios)))
					.catch(showError);
			else void call(method, messageArgs(trimmed, images, audios)).catch(showError);
		}
	}
}

/** Args of prompt/steer/followUp: `[text, images?, audios?]`; a missing images slot is undefined, and audio is sent only when attached. */
function messageArgs(
	text: string,
	images: ImageArg[] | undefined,
	audios: AudioArg[] | undefined,
): [string, ImageArg[] | undefined] | [string, ImageArg[] | undefined, AudioArg[]] {
	const attached = images && images.length > 0 ? images : undefined;
	return audios && audios.length > 0 ? [text, attached, audios] : [text, attached];
}
