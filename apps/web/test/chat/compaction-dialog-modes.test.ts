/**
 * SDK 19.4.x-19.6.0 `/compact` modes: the Compact dialog lists all seven, keeps
 * focus text only for modes whose grammar accepts it (spotlight and smolscan
 * use it as a query; snapcompact and shake reject it), and says that spotlight
 * and shake trim in place without writing a compaction marker. The session's
 * snapshot drives real availability (Spotlight access, the @smol role), and a
 * deferred cold-resume/model-switch pass is shown with its own Cancel action.
 *
 * The dialog renders through Solid's SSR runtime (no DOM); `call` is stubbed
 * per method, so every assertion is about what the dialog sends and shows.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { findCompactMode } from "@oh-my-pi/pi-coding-agent/session/compaction/registry";
import { createComponent } from "solid-js";
import * as solidWeb from "solid-js/web";
import { CompactionDialog } from "../../components/chat/controls/CompactionDialog";
import { Modal } from "../../components/ui/Modal";
import { setState, state } from "../../state";
import {
	COMPACTION_MODE_META,
	cancelPendingColdCompaction,
	createCompactionState,
	refreshCompactionEligibility,
	selectCompactionMode,
	setCompactionFocus,
	startCompaction,
	type CompactionSnapshot,
} from "../../store/compaction";
import * as transport from "../../store/transport";
import { installJsxShim, restoreJsxShim } from "../web.testkit";

type Call = { method: string; args: unknown[]; timeoutMs: number | undefined };
let calls: Call[] = [];
let answers: Record<string, () => unknown> = {};
let restoreCall: () => void = () => {};
const before = {
	autoCompactionEnabled: state.autoCompactionEnabled,
	error: state.error,
	items: state.items,
};

beforeEach(() => {
	installJsxShim({
		onElement: (type, props) => (type === Modal ? { value: props.children } : undefined),
	});
	calls = [];
	answers = {};
	const spy = spyOn(transport, "call").mockImplementation(async (method, args = [], timeoutMs) => {
		calls.push({ method, args, timeoutMs });
		const answer = answers[method];
		if (!answer) throw new Error(`unexpected call ${method}`);
		return answer();
	});
	restoreCall = () => spy.mockRestore();
	setState({ compaction: createCompactionState(), items: [], error: null });
});

afterEach(() => {
	restoreCall();
	setState({ streaming: false, compacting: false });
});

afterAll(() => {
	restoreJsxShim();
	setState({ compaction: createCompactionState(), ...before });
});

const ELIGIBLE = { eligible: true, interruptsTurn: false };

const ALL_ELIGIBLE = {
	soft: ELIGIBLE,
	remote: ELIGIBLE,
	snapcompact: ELIGIBLE,
	handoff: ELIGIBLE,
	spotlight: ELIGIBLE,
	shake: ELIGIBLE,
	smolscan: ELIGIBLE,
} satisfies CompactionSnapshot["eligibility"];

function snapshot(overrides: Partial<CompactionSnapshot> = {}): CompactionSnapshot {
	return {
		eligibility: ALL_ELIGIBLE,
		context: { usedTokens: 142_000, contextWindow: 200_000 },
		autoCompactionEnabled: true,
		active: false,
		handoff: {
			sessionId: "s1",
			leafId: "n7",
			historyMessages: 48,
			handoffActive: false,
			activeTurnPolicy: "snapshot-without-aborting-turn",
			eligible: true,
			keepRecentTokens: 20_000,
		},
		remotePolicy: "remote-then-soft",
		pendingColdCompaction: null,
		...overrides,
	};
}

/** Loads `snap` as the session's compaction snapshot, as the open dialog does. */
async function load(snap: CompactionSnapshot): Promise<void> {
	answers.compactionSnapshot = () => snap;
	await refreshCompactionEligibility();
}

function dialogHtml(): string {
	return solidWeb.renderToString(() => createComponent(CompactionDialog, { onClose: () => {} }));
}

/** One method's row under Advanced. */
function modeRow(name: string): string {
	const row = dialogHtml()
		.split(/<label class="compaction-mode\s*"\s*>/)
		.find((part) => part.includes(`value="${name}"`));
	if (row === undefined) throw new Error(`the dialog lists no ${name} method`);
	return row.split("</label>")[0]!;
}

const radioDisabled = (row: string) => /<input[^>]*\bdisabled\b/.test(row);

describe("Compact dialog new modes", () => {
	test("lists every SDK compact mode with the SDK's focus and background rules", () => {
		const page = dialogHtml();
		for (const { name, rejectsFocus, background } of COMPACTION_MODE_META) {
			expect(page).toContain(`value="${name}"`);
			const sdk = findCompactMode(name);
			expect(sdk?.name).toBe(name);
			expect(rejectsFocus).toBe(sdk?.rejectsFocus === true);
			expect(background).toBe(sdk?.background === true);
		}
	});

	test("accepts focus where the SDK does, and refuses it only for snapcompact and shake", async () => {
		await load(snapshot());
		for (const meta of COMPACTION_MODE_META) {
			selectCompactionMode(meta.name);
			setCompactionFocus("keep the API decisions");
			if (meta.rejectsFocus) {
				expect(state.compaction.eligibility.eligible).toBe(false);
				expect(state.compaction.eligibility.reason).toContain(
					`/compact ${meta.name} does not take focus instructions`,
				);
				expect(dialogHtml()).toContain("This method takes no focus text.");
			} else {
				expect(state.compaction.eligibility.eligible).toBe(true);
				expect(dialogHtml()).not.toContain('id="compaction-focus-hint"');
			}
		}
	});

	test("spotlight runs through compactEx with the focus text and reports an in-place trim", async () => {
		await load(snapshot());
		selectCompactionMode("spotlight");
		setCompactionFocus("  keep the API decisions  ");
		answers.compactEx = () => ({
			ok: true,
			data: {
				mode: "spotlight",
				appliedMethod: "spotlight",
				summary: "Trimmed 14 tool results",
				tokensBefore: 142_000,
				historyRetained: true,
			},
		});
		await startCompaction();

		const sent = calls.filter((c) => c.method !== "compactionSnapshot");
		expect(sent).toEqual([
			{
				method: "compactEx",
				args: [{ mode: "spotlight", instructions: "keep the API decisions" }],
				timeoutMs: transport.MAINTENANCE_CALL_TIMEOUT_MS,
			},
		]);
		expect(state.compaction.progress.phase).toBe("done");
		const page = dialogHtml();
		expect(page).toContain("Trimmed context in place from 142k");
		expect(page).toContain("No summary was written");
		expect(page).not.toContain("marker you can expand");
	});

	test("smolscan runs through compactEx and leaves a summary marker", async () => {
		await load(snapshot());
		selectCompactionMode("smolscan");
		setCompactionFocus("the auth rewrite");
		answers.compactEx = () => ({
			ok: true,
			data: {
				mode: "smolscan",
				appliedMethod: "smolscan",
				summary: "Key turns marked",
				firstKeptEntryId: "n9",
				historyRetained: true,
			},
		});
		await startCompaction();
		expect(calls.map((c) => c.method)).toContain("compactEx");
		const page = dialogHtml();
		expect(page).toContain("The summary is in the transcript as a marker you can expand.");
	});

	test("shake's result never promises a marker it does not write", async () => {
		await load(snapshot());
		selectCompactionMode("shake");
		setState("compaction", "result", {
			mode: "shake",
			appliedMethod: "shake",
			summary: "Dropped 3 blocks",
			tokensBefore: 142_000,
			historyRetained: true,
		});
		const page = dialogHtml();
		expect(page).toContain("Trimmed context in place");
		expect(page).not.toContain("marker you can expand");
	});

	test("unavailable spotlight and smolscan carry the snapshot's refusal", async () => {
		const spotlightReason =
			"Spotlight is unavailable for this session: it needs confirmed Stencil access.";
		const smolscanReason = "smolscan needs a configured @smol model (modelRoles.smol).";
		await load(
			snapshot({
				eligibility: {
					...ALL_ELIGIBLE,
					spotlight: { eligible: false, reason: spotlightReason },
					smolscan: { eligible: false, reason: smolscanReason },
				},
			}),
		);

		const spotlight = modeRow("spotlight");
		expect(radioDisabled(spotlight)).toBe(true);
		expect(spotlight).toContain(spotlightReason);

		const smolscan = modeRow("smolscan");
		expect(radioDisabled(smolscan)).toBe(true);
		expect(smolscan).toContain(smolscanReason);
	});
});

describe("pending cold-resume/model-switch pass", () => {
	const pending = {
		method: "spotlight",
		methods: ["spotlight", "shake"],
		reason: "model-switch",
		targetTokens: 60_000,
		contextTokens: 148_000,
		thresholdTokens: 120_000,
	} as const;

	test("shows the method, trigger and trim budget", async () => {
		await load(snapshot({ pendingColdCompaction: pending }));
		const page = dialogHtml();
		expect(page).toContain("Spotlight runs before your next message");
		expect(page).toContain("after a model switch");
		expect(page).toContain("to about 60k tokens");
		expect(page).toContain("Cancel pending compaction");
	});

	test("a cold resume names its trigger instead of a model switch", async () => {
		await load(
			snapshot({
				pendingColdCompaction: { ...pending, reason: "expired", targetTokens: undefined },
			}),
		);
		const page = dialogHtml();
		expect(page).toContain("after the prompt cache expired");
		expect(page).toContain("from about 120k tokens");
	});

	test("Cancel calls the SDK's own method and the refreshed snapshot clears the banner", async () => {
		let current = snapshot({ pendingColdCompaction: pending });
		answers.compactionSnapshot = () => current;
		await refreshCompactionEligibility();
		answers.cancelPendingColdCompaction = () => {
			current = snapshot({ pendingColdCompaction: null });
			return { cancelled: true };
		};
		await cancelPendingColdCompaction();

		expect(calls).toContainEqual({
			method: "cancelPendingColdCompaction",
			args: [],
			timeoutMs: 15_000,
		});
		expect(state.compaction.pendingColdCompaction).toBeNull();
		expect(dialogHtml()).not.toContain("runs before your next message");
	});

	test("a failed cancel keeps the banner and reports the error", async () => {
		await load(snapshot({ pendingColdCompaction: pending }));
		answers.cancelPendingColdCompaction = () => {
			throw new Error("Compaction already in progress");
		};
		await cancelPendingColdCompaction();
		expect(state.compaction.pendingColdCancel).toBe(false);
		expect(state.compaction.pendingColdCompaction).not.toBeNull();
		expect(state.compaction.error).toContain("already in progress");
	});
});
