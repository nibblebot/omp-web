/**
 * SDK 19.0.0 made handoff a compaction mode: a background compaction that keeps a streaming
 * reply going and commits the handoff summary in place at the turn's next boundary. The Compact
 * dialog lists it with the session snapshot's eligibility, never warns that it stops the reply,
 * and runs it through the session's `handoff` call (the one `/handoff` uses) with the focus text.
 *
 * The dialog renders through Solid's SSR runtime (no DOM); the shared JSX shim drops the Modal
 * shell. `call` is stubbed per method, so every assertion is about what the dialog sends and shows.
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

function snapshot(eligibility: CompactionSnapshot["eligibility"]): CompactionSnapshot {
	return {
		eligibility,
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
	};
}

/** Loads `snap` as the session's compaction snapshot, as the open dialog does. */
async function loadSnapshot(snap: CompactionSnapshot): Promise<void> {
	answers.compactionSnapshot = () => snap;
	await refreshCompactionEligibility();
}

function dialogHtml(): string {
	return solidWeb.renderToString(() => createComponent(CompactionDialog, { onClose: () => {} }));
}

/** The handoff method's row under Advanced. */
function handoffRow(): string {
	const row = dialogHtml()
		.split(/<label class="compaction-mode\s*"\s*>/)
		.find((part) => part.includes('value="handoff"'));
	if (row === undefined) throw new Error("the dialog lists no handoff method");
	return row.split("</label>")[0]!;
}

const radioDisabled = (row: string) => /<input[^>]*\bdisabled\b/.test(row);

function notices(): string[] {
	return state.items.flatMap((item) => (item.kind === "notice" ? [item.message] : []));
}

describe("Compact dialog methods", () => {
	test("are SDK compact modes, with the same focus and background rules", () => {
		const rules = (name: string, rejectsFocus?: boolean, background?: boolean) => ({
			name,
			rejectsFocus: rejectsFocus === true,
			background: background === true,
		});
		expect(
			COMPACTION_MODE_META.map(({ name, rejectsFocus, background }) =>
				rules(name, rejectsFocus, background),
			),
		).toEqual(
			COMPACTION_MODE_META.map(({ name }) => {
				const mode = findCompactMode(name);
				return rules(
					mode?.name ?? `${name} (not an SDK mode)`,
					mode?.rejectsFocus,
					mode?.background,
				);
			}),
		);
	});
});

describe("handoff in the Compact dialog", () => {
	test("is listed with the eligibility the session's snapshot reports", async () => {
		const pending =
			"Post-prompt work is still pending (a delivery turn has not finished). Wait for it to settle before compacting so the pass does not race the delivery turn.";
		await loadSnapshot(
			snapshot({
				soft: ELIGIBLE,
				remote: ELIGIBLE,
				snapcompact: ELIGIBLE,
				handoff: { eligible: false, reason: pending },
			}),
		);
		let row = handoffRow();
		expect(row).toContain("Handoff summary in the background");
		expect(radioDisabled(row)).toBe(true);
		expect(row).toContain(pending);

		await loadSnapshot(
			snapshot({ soft: ELIGIBLE, remote: ELIGIBLE, snapcompact: ELIGIBLE, handoff: ELIGIBLE }),
		);
		row = handoffRow();
		expect(radioDisabled(row)).toBe(false);
		expect(row).not.toContain(pending);
		expect(row).toContain("about 20k recent");
	});

	test("a session process that predates handoff gets it refused, not a broken dialog", async () => {
		await loadSnapshot(snapshot({ soft: ELIGIBLE, remote: ELIGIBLE, snapcompact: ELIGIBLE }));
		const row = handoffRow();
		expect(radioDisabled(row)).toBe(true);
		expect(row).toContain("Restart the session to use it.");
		selectCompactionMode("handoff");
		expect(state.compaction.eligibility.eligible).toBe(false);
	});

	test("never says it stops a streaming reply; the other methods still warn", async () => {
		setState("streaming", true);
		await loadSnapshot(
			snapshot({
				soft: { eligible: true, interruptsTurn: true },
				remote: { eligible: true, interruptsTurn: true },
				snapcompact: { eligible: true, interruptsTurn: true },
				handoff: ELIGIBLE,
			}),
		);
		expect(dialogHtml()).toContain("Compacting stops it");
		selectCompactionMode("handoff");
		const html = dialogHtml();
		expect(html).not.toContain("Compacting stops it");
		expect(html).toContain("It keeps going");
	});

	test("runs the handoff call with the focus text and confirms it like /handoff", async () => {
		await loadSnapshot(
			snapshot({ soft: ELIGIBLE, remote: ELIGIBLE, snapcompact: ELIGIBLE, handoff: ELIGIBLE }),
		);
		selectCompactionMode("handoff");
		setCompactionFocus("  keep the API decisions  ");
		answers.handoff = () => ({ document: "# Handoff\nAPI decisions kept." });
		await startCompaction();

		const sent = calls.filter((c) => c.method !== "compactionSnapshot");
		expect(sent).toEqual([
			{
				method: "handoff",
				args: ["keep the API decisions"],
				timeoutMs: transport.MAINTENANCE_CALL_TIMEOUT_MS,
			},
		]);
		expect(state.compaction.progress.phase).toBe("done");
		expect(state.compaction.error).toBeNull();
		expect(notices()).toEqual(["Handoff complete. Context compacted in place."]);
		expect(dialogHtml()).toContain("Handed off");
	});

	test("a deadline that passes while the session still compacts reports the handoff as running", async () => {
		await loadSnapshot(
			snapshot({ soft: ELIGIBLE, remote: ELIGIBLE, snapcompact: ELIGIBLE, handoff: ELIGIBLE }),
		);
		selectCompactionMode("handoff");
		// The turn outlasted the call's deadline; the session's state frames still say compacting.
		setState("compacting", true);
		answers.handoff = () => {
			throw new Error('call "handoff" timed out');
		};
		await startCompaction();
		expect(state.compaction.error).toBeNull();
		expect(state.compaction.progress.phase).not.toBe("error");
		expect(notices()).toEqual([
			"The handoff is still running in the background. It applies when the current turn ends.",
		]);
	});

	test("a deadline that passes with nothing compacting is still a failure", async () => {
		await loadSnapshot(
			snapshot({ soft: ELIGIBLE, remote: ELIGIBLE, snapcompact: ELIGIBLE, handoff: ELIGIBLE }),
		);
		selectCompactionMode("handoff");
		answers.handoff = () => {
			throw new Error('call "handoff" timed out');
		};
		await startCompaction();
		expect(state.compaction.progress.phase).toBe("error");
		expect(state.compaction.error).toBe(
			"The session did not answer in time. Try again in a moment.",
		);
		expect(notices()).toEqual([]);
	});

	test("a cancelled handoff settles as cancelled, not as an error", async () => {
		await loadSnapshot(
			snapshot({ soft: ELIGIBLE, remote: ELIGIBLE, snapcompact: ELIGIBLE, handoff: ELIGIBLE }),
		);
		selectCompactionMode("handoff");
		answers.handoff = () => {
			throw new Error("CompactionCancelledError: Compaction cancelled by operator");
		};
		await startCompaction();
		expect(state.compaction.progress.phase).toBe("cancelled");
		expect(state.compaction.error).toBeNull();
		expect(notices()).toEqual(["Handoff cancelled."]);
	});
});
