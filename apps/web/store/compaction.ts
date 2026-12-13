import { state, setState } from "../state";
import { pushNotice } from "./chat";
import { humanizeCompactionError, isCompactionCancel, isCompactionNoOp } from "./compaction-view";
import { call, isSessionSwitchSupersession, MAINTENANCE_CALL_TIMEOUT_MS } from "./transport";

export type CompactionModeName =
	| "soft"
	| "remote"
	| "snapcompact"
	| "handoff"
	| "spotlight"
	| "shake"
	| "smolscan";
export type ShakeModeName = "elide" | "images" | "thinking";
export type CompactionPhase = "idle" | "running" | "done" | "error" | "cancelled";
export interface CompactionEligibility {
	eligible: boolean;
	reason?: string;
	interruptsTurn?: boolean;
}
export interface ContextEstimate {
	usedTokens: number;
	contextWindow: number;
}
export interface HandoffAnchor {
	sessionId: string;
	leafId: string | null;
	historyMessages: number | null;
	handoffActive: boolean;
	activeTurnPolicy: "snapshot-without-aborting-turn";
	eligible: boolean;
	reason?: string;
	keepRecentTokens: number;
}
export interface CompactionResultView {
	/** Absent for a configured-order run; `appliedMethod` names what ran. */
	mode?: CompactionModeName;
	appliedMethod?: string;
	summary: string;
	/** Absent for a handoff, whose answer carries only the summary document. */
	firstKeptEntryId?: string;
	tokensBefore?: number;
	tokensAfterEstimate?: number;
	historyRetained: true;
}
export interface MaintenanceView {
	phase: CompactionPhase;
	summary?: string;
	tokensFreed?: number;
	removed?: number;
	error?: string;
}
/** Why the session queued a cold-resume/model-switch pass for the next user turn. */
export type PendingColdCompactionReason =
	| "expired"
	| "refresh-missed"
	| "idle-timeout"
	| "model-switch";
/** The deferred pass the session runs before its next prompt (SDK 19.6.0). */
export interface PendingColdCompactionView {
	method: string;
	methods: readonly string[];
	reason: PendingColdCompactionReason;
	targetTokens?: number;
	contextTokens: number;
	thresholdTokens: number;
}
export interface CompactionSnapshot {
	/** A session process older than the web UI may not list every mode (handoff arrived with SDK 19.0.0). */
	eligibility: Partial<Record<CompactionModeName, CompactionEligibility>>;
	context: ContextEstimate | null;
	autoCompactionEnabled: boolean;
	active: boolean;
	handoff: HandoffAnchor;
	remotePolicy: "remote-then-soft";
	/** Absent from a session process older than SDK 19.6.0: no pending pass. */
	pendingColdCompaction?: PendingColdCompactionView | null;
}
export interface CompactionState {
	selectedMode: CompactionModeName;
	focusText: string;
	eligibility: CompactionEligibility;
	modeEligibility: Record<CompactionModeName, CompactionEligibility>;
	progress: { phase: CompactionPhase; startedAt?: number; cancelRequested?: boolean };
	result: CompactionResultView | null;
	error: string | null;
	preEstimate: ContextEstimate | null;
	postEstimate: ContextEstimate | null;
	anchor: HandoffAnchor | null;
	shake: MaintenanceView;
	dropImages: MaintenanceView;
	autoPending: boolean;
	snapshotPending: boolean;
	active: boolean;
	pendingColdCompaction: PendingColdCompactionView | null;
	pendingColdCancel: boolean;
}
/**
 * The dialog's methods: SDK compact modes (`COMPACT_MODES`), with the same `rejectsFocus` and
 * `background`. `leavesMarker` is false for modes that rewrite the branch in place without a
 * compaction summary (spotlight, shake), so the dialog never promises a transcript marker they
 * do not write.
 */
export const COMPACTION_MODE_META = [
	{
		name: "soft",
		description: "Recommended. Summarizes older messages with the model you are using now.",
		rejectsFocus: false,
		background: false,
		leavesMarker: true,
	},
	{
		name: "remote",
		description:
			"Asks the provider to compact the conversation on its side. Only some providers support this; others fall back to a local summary.",
		rejectsFocus: false,
		background: false,
		leavesMarker: true,
	},
	{
		name: "snapcompact",
		description:
			"Saves older messages as images the model can read back. No summary is written, and focus text is not used.",
		rejectsFocus: true,
		background: false,
		leavesMarker: true,
	},
	{
		name: "handoff",
		description:
			"Writes a handoff summary in the background, then compacts in place. A streaming reply is not stopped.",
		rejectsFocus: false,
		background: true,
		leavesMarker: true,
	},
	{
		name: "spotlight",
		description:
			"Ranks the conversation against the focus text with Spotlight and trims context to the target budget. Trims in place; writes no summary.",
		rejectsFocus: false,
		background: false,
		leavesMarker: false,
	},
	{
		name: "shake",
		description:
			"Drops old tool output, images or thinking blocks in place without an LLM call. Trims in place; writes no summary, and focus text is not used.",
		rejectsFocus: true,
		background: false,
		leavesMarker: false,
	},
	{
		name: "smolscan",
		description:
			"Has the @smol model mark key turns tailored to the focus text and deliver a grounded digest.",
		rejectsFocus: false,
		background: false,
		leavesMarker: true,
	},
] as const;

/** One eligibility per dialog method. */
function everyMode(
	of: (mode: CompactionModeName) => CompactionEligibility,
): Record<CompactionModeName, CompactionEligibility> {
	return Object.fromEntries(COMPACTION_MODE_META.map(({ name }) => [name, of(name)])) as Record<
		CompactionModeName,
		CompactionEligibility
	>;
}

/** A mode the session's snapshot does not list: its process predates the mode. */
const UNLISTED_MODE: CompactionEligibility = {
	eligible: false,
	reason: "This session's process predates this method. Restart the session to use it.",
};
export const SHAKE_MODE_META = [
	{ name: "elide", description: "Drop old tool results and large fenced/XML blocks" },
	{ name: "images", description: "Remove image blocks; originals retained in a session artifact" },
	{ name: "thinking", description: "Drop thinking blocks" },
] as const;
export const ESTIMATE_NOTE =
	"Token figures are estimates from context samplers, not exact accounting.";

/** Initial slice for the application's single Solid store; no module-local mirrors. */
export function createCompactionState(): CompactionState {
	const unavailable = {
		eligible: false,
		reason: "Loading authoritative model and route eligibility…",
	};
	return {
		selectedMode: "soft",
		focusText: "",
		eligibility: { ...unavailable },
		modeEligibility: everyMode(() => ({ ...unavailable })),
		progress: { phase: "idle" },
		result: null,
		error: null,
		preEstimate: null,
		postEstimate: null,
		anchor: null,
		shake: { phase: "idle" },
		dropImages: { phase: "idle" },
		autoPending: false,
		snapshotPending: false,
		active: false,
		pendingColdCompaction: null,
		pendingColdCancel: false,
	};
}

// Stable view contracts for presentation-only controls.
export const selectedMode = () => state.compaction.selectedMode;
export const focusText = () => state.compaction.focusText;
export const eligibility = () => state.compaction.eligibility;
export const progress = () => state.compaction.progress;
export const result = () => state.compaction.result;
export const compactionError = () => state.compaction.error;
export const preEstimate = () => state.compaction.preEstimate;
export const postEstimate = () => state.compaction.postEstimate;
export const anchor = () => state.compaction.anchor;
export const shakeState = () => state.compaction.shake;
export const dropImagesState = () => state.compaction.dropImages;
export const autoPending = () => state.compaction.autoPending;
export const pendingColdCompaction = () => state.compaction.pendingColdCompaction;
export const pendingColdCancel = () => state.compaction.pendingColdCancel;
export const modeEligibility = (mode: CompactionModeName) => state.compaction.modeEligibility[mode];
export const maintenanceBusy = () =>
	state.compaction.active ||
	progress().phase === "running" ||
	shakeState().phase === "running" ||
	dropImagesState().phase === "running";

function computeEligibility(): CompactionEligibility {
	let gate = modeEligibility(selectedMode());
	const meta = COMPACTION_MODE_META.find((mode) => mode.name === selectedMode());
	if (meta?.rejectsFocus && focusText().trim()) {
		gate = {
			eligible: false,
			reason: `/compact ${meta.name} does not take focus instructions. Clear the focus text to run it.`,
		};
	} else if (maintenanceBusy()) {
		gate = { eligible: false, reason: "Context maintenance is already in progress." };
	}
	setState("compaction", "eligibility", gate);
	return gate;
}

export function selectCompactionMode(mode: CompactionModeName): void {
	setState("compaction", "selectedMode", mode);
	computeEligibility();
}
export function setCompactionFocus(text: string): void {
	setState("compaction", "focusText", text);
	computeEligibility();
}

/** A scope switch replaces the slice, invalidating every in-flight continuation. */
export async function refreshCompactionEligibility(post = false): Promise<void> {
	const owner = state.compaction;
	setState("compaction", "snapshotPending", true);
	try {
		const snapshot = (await call("compactionSnapshot")) as CompactionSnapshot;
		if (state.compaction !== owner) return;
		setState(
			"compaction",
			"modeEligibility",
			everyMode((mode) => snapshot.eligibility[mode] ?? UNLISTED_MODE),
		);
		setState("compaction", "active", snapshot.active);
		setState("compaction", "anchor", snapshot.handoff);
		setState("compaction", "pendingColdCompaction", snapshot.pendingColdCompaction ?? null);
		setState("compaction", post ? "postEstimate" : "preEstimate", snapshot.context);
		setState("autoCompactionEnabled", snapshot.autoCompactionEnabled);
		computeEligibility();
	} catch (error) {
		if (state.compaction !== owner || isSessionSwitchSupersession(error)) return;
		const reason = humanizeCompactionError(error);
		const refusal = { eligible: false, reason };
		setState("compaction", {
			error: reason,
			eligibility: refusal,
			modeEligibility: everyMode(() => refusal),
		});
	} finally {
		if (state.compaction === owner) setState("compaction", "snapshotPending", false);
	}
}
export function refreshHandoffAnchor(): void {
	void refreshCompactionEligibility();
}

interface Outcome<T> {
	ok: boolean;
	data?: T;
	error?: string;
	failureKind?: "cancelled" | "unavailable" | "invalid_request" | "retryable";
}

export async function startCompaction(): Promise<void> {
	if (maintenanceBusy()) return;
	const owner = state.compaction;
	await refreshCompactionEligibility();
	if (state.compaction !== owner) return;
	const gate = computeEligibility();
	if (!gate.eligible) {
		setState("compaction", {
			error: gate.reason ?? "Compaction is unavailable.",
			progress: { phase: "error" },
		});
		return;
	}
	const mode = selectedMode();
	const instructions = focusText().trim() || undefined;
	setState("compaction", {
		result: null,
		error: null,
		postEstimate: null,
		progress: { phase: "running", startedAt: Date.now() },
	});
	try {
		if (mode === "handoff") {
			settleDialogHandoff(owner, await runHandoff(instructions));
			return;
		}
		const outcome = (await call(
			"compactEx",
			[{ mode, instructions }],
			MAINTENANCE_CALL_TIMEOUT_MS,
		)) as Outcome<CompactionResultView>;
		if (state.compaction !== owner) return;
		if (!outcome.ok || !outcome.data) {
			setState("compaction", {
				error: humanizeCompactionError(outcome.error ?? "Compaction returned no result."),
				progress: { phase: outcome.failureKind === "cancelled" ? "cancelled" : "error" },
			});
		} else {
			setState("compaction", { result: outcome.data, progress: { phase: "done" } });
		}
	} catch (error) {
		if (state.compaction !== owner || isSessionSwitchSupersession(error)) return;
		setState("compaction", {
			error: humanizeCompactionError(error),
			progress: { phase: "error" },
		});
	} finally {
		if (state.compaction === owner) await refreshCompactionEligibility(true);
	}
}

function settleDialogHandoff(owner: CompactionState, outcome: HandoffOutcome): void {
	if (state.compaction !== owner) return;
	switch (outcome.kind) {
		case "done":
			setState("compaction", {
				result: { mode: "handoff", summary: outcome.document, historyRetained: true },
				progress: { phase: "done" },
			});
			return;
		case "cancelled":
			setState("compaction", { progress: { phase: "cancelled" } });
			return;
		case "background":
			// Still compacting: the snapshot's `active` keeps the dialog busy until it applies.
			setState("compaction", { progress: { phase: "idle" } });
			return;
		case "failed":
			setState("compaction", { error: outcome.error, progress: { phase: "error" } });
			return;
		case "superseded":
			return;
	}
}

/** What a handoff came to; `background` is a call deadline that passed while the session still compacts. */
export type HandoffOutcome =
	| { kind: "done"; document: string }
	| { kind: "cancelled" }
	| { kind: "background" }
	| { kind: "failed"; error: string }
	| { kind: "superseded" };

const HANDOFF_TIMED_OUT = 'call "handoff" timed out';

/**
 * A handoff (`/handoff`, `/compact handoff`, the Compact dialog's handoff method) through the
 * session's `handoff` call: the SDK's `/compact handoff`, a background compaction that leaves the
 * live turn running and commits the summary in place at the turn's next boundary. The session
 * reports it as compacting from the start (the activity bar's "Compacting context…") and answers
 * only once it commits, so the call gets the maintenance deadline. Success, cancellation, and a
 * deadline that passes while the session still compacts (a turn longer than the deadline) are
 * reported here as notices, so every entry point reads the same; a failure is returned for the
 * caller to show where its user is looking.
 */
export async function runHandoff(instructions?: string): Promise<HandoffOutcome> {
	try {
		const answer = (await call("handoff", [instructions], MAINTENANCE_CALL_TIMEOUT_MS)) as
			| { document?: string }
			| null
			| undefined;
		if (!answer?.document) {
			pushNotice("info", "Handoff cancelled.");
			return { kind: "cancelled" };
		}
		pushNotice("info", "Handoff complete. Context compacted in place.");
		return { kind: "done", document: answer.document };
	} catch (error) {
		if (isSessionSwitchSupersession(error)) return { kind: "superseded" };
		if (isCompactionCancel(error)) {
			pushNotice("info", "Handoff cancelled.");
			return { kind: "cancelled" };
		}
		if (error instanceof Error && error.message === HANDOFF_TIMED_OUT && state.compacting) {
			pushNotice(
				"info",
				"The handoff is still running in the background. It applies when the current turn ends.",
			);
			return { kind: "background" };
		}
		return { kind: "failed", error: humanizeCompactionError(error) };
	}
}

/**
 * One-shot manual compaction (`/compact`, Stats dialog "Compact now"): run it
 * through the gated `compactEx`, surfacing a refusal or failure as the
 * session error. A no-op (nothing to compact) is a warning notice, as the
 * terminal UI shows it. The transcript resync the session broadcasts on
 * success is the success signal, so nothing is reported then.
 */
export async function runManualCompact(input: {
	mode?: string;
	instructions?: string;
}): Promise<void> {
	const fail = (raw: unknown) => {
		const text = humanizeCompactionError(raw);
		if (isCompactionNoOp(raw)) pushNotice("warning", text);
		else setState("error", text);
	};
	try {
		const outcome = (await call(
			"compactEx",
			[{ mode: input.mode, instructions: input.instructions }],
			MAINTENANCE_CALL_TIMEOUT_MS,
		)) as Outcome<unknown>;
		if (!outcome.ok) fail(outcome.error ?? "Compaction returned no result.");
	} catch (error) {
		if (isSessionSwitchSupersession(error)) return;
		fail(error);
	}
}

/**
 * `/compact` sent with the follow-up key while a turn runs: the session queues it as a chip and
 * runs it (same mode and focus as `runManualCompact`) once the turn yields; follow-ups sent after it
 * run after it. Removing the chip cancels it. A refusal surfaces as the session error.
 */
export async function queueManualCompact(input: {
	mode?: string;
	instructions?: string;
}): Promise<void> {
	try {
		await call("queueCompaction", [{ mode: input.mode, instructions: input.instructions }]);
	} catch (error) {
		if (isSessionSwitchSupersession(error)) return;
		setState("error", humanizeCompactionError(error));
	}
}

/** Abort acknowledgement is not completion: only the run's real outcome settles its phase. */
export async function cancelCompaction(): Promise<void> {
	if (progress().phase !== "running" || progress().cancelRequested) return;
	const owner = state.compaction;
	setState("compaction", "progress", "cancelRequested", true);
	try {
		await call("abortCompaction", [{ reason: "Compaction cancelled by operator" }], 5_000);
	} catch (error) {
		if (state.compaction !== owner || isSessionSwitchSupersession(error)) return;
		setState("compaction", "error", humanizeCompactionError(error));
		setState("compaction", "progress", "cancelRequested", false);
	}
}

/**
 * Dismiss the deferred cold-resume/model-switch pass the SDK would run before the
 * next prompt. Cancelling is not a running compaction, so it has its own method;
 * the refreshed snapshot clears (or confirms) the banner.
 */
export async function cancelPendingColdCompaction(): Promise<void> {
	if (pendingColdCancel() || !pendingColdCompaction()) return;
	const owner = state.compaction;
	setState("compaction", "pendingColdCancel", true);
	try {
		await call("cancelPendingColdCompaction", [], 15_000);
		if (state.compaction === owner) await refreshCompactionEligibility();
	} catch (error) {
		if (state.compaction !== owner || isSessionSwitchSupersession(error)) return;
		setState("compaction", "error", humanizeCompactionError(error));
	} finally {
		if (state.compaction === owner) setState("compaction", "pendingColdCancel", false);
	}
}

async function maintain(kind: "shake" | "dropImages", mode?: ShakeModeName): Promise<void> {
	if (maintenanceBusy()) return;
	const owner = state.compaction;
	if (state.streaming) {
		setState("compaction", kind, {
			phase: "error",
			error: "Wait for the active turn before mechanically trimming context.",
		});
		return;
	}
	await refreshCompactionEligibility();
	if (state.compaction !== owner || maintenanceBusy()) return;
	setState("compaction", kind, { phase: "running", error: undefined });
	try {
		const outcome = (await call(kind, mode ? [{ mode }] : [], 120_000)) as Outcome<MaintenanceView>;
		if (state.compaction !== owner) return;
		if (!outcome.ok || !outcome.data) {
			setState("compaction", kind, {
				phase: outcome.failureKind === "cancelled" ? "cancelled" : "error",
				error: humanizeCompactionError(outcome.error ?? "Maintenance returned no result."),
			});
		} else {
			setState("compaction", kind, { ...outcome.data, phase: "done" });
		}
	} catch (error) {
		if (state.compaction !== owner || isSessionSwitchSupersession(error)) return;
		setState("compaction", kind, {
			phase: "error",
			error: humanizeCompactionError(error),
		});
	} finally {
		if (state.compaction === owner) await refreshCompactionEligibility(true);
	}
}
export function runShake(mode: ShakeModeName): void {
	void maintain("shake", mode);
}
export function runDropImages(): void {
	void maintain("dropImages");
}
export async function toggleAutoCompaction(enabled: boolean): Promise<void> {
	if (autoPending()) return;
	const owner = state.compaction;
	setState("compaction", "autoPending", true);
	try {
		await call("setAutoCompaction", [enabled], 15_000);
		if (state.compaction === owner) await refreshCompactionEligibility();
	} catch (error) {
		if (state.compaction === owner && !isSessionSwitchSupersession(error))
			setState("compaction", "error", humanizeCompactionError(error));
	} finally {
		if (state.compaction === owner) setState("compaction", "autoPending", false);
	}
}
