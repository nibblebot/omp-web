import { CompactionDialog } from "../../../../web/components/chat/controls/CompactionDialog";
import { setState } from "../../../../web/state";
import { selectCompactionMode, setCompactionFocus } from "../../../../web/store/compaction";
import {
	compactionSnapshotHandoffRunning,
	compactionSnapshotNewModesBlocked,
	compactionSnapshotPendingCold,
	compactionSnapshotReady,
	compactionSnapshotRemoteBlocked,
	compactionSnapshotStreaming,
	pendingColdCompactionFixture,
	pendingColdResumeCompactionFixture,
} from "../../../fixtures/dialogs";
import { answerCalls } from "../../../session";
import { defineStory } from "../../../registry";

const ready = (): void => answerCalls({ compactionSnapshot: () => compactionSnapshotReady });

/** A pending pass whose Cancel clears it, so the story's cancel action is real. */
const pendingPass = (
	pending: typeof pendingColdCompactionFixture | typeof pendingColdResumeCompactionFixture,
): void => {
	let queued: typeof pending | null = pending;
	answerCalls({
		compactionSnapshot: () => ({
			...compactionSnapshotPendingCold,
			pendingColdCompaction: queued,
		}),
		cancelPendingColdCompaction: () => {
			const cancelled = queued !== null;
			queued = null;
			return { cancelled };
		},
	});
};

export default defineStory({
	id: "chat-controls-compaction-dialog",
	title: "CompactionDialog",
	component: {
		file: "apps/web/components/chat/controls/CompactionDialog.tsx",
		export: "CompactionDialog",
	},
	tabs: true,
	variants: [
		{
			name: "Ready, soft selected",
			seed: ready,
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Auto-compaction off",
			description: "The switch under the mode list shows the off position.",
			seed: () => {
				ready();
				setState("autoCompactionEnabled", false);
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Remote refused on this route",
			seed: () => {
				answerCalls({ compactionSnapshot: () => compactionSnapshotRemoteBlocked });
				selectCompactionMode("remote");
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Snapcompact rejects focus text",
			seed: () => {
				ready();
				selectCompactionMode("snapcompact");
				setCompactionFocus("keep the vitest migration notes");
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Spotlight selected with focus",
			description:
				"Spotlight accepts focus text as its ranking query; the pass trims in place and writes no summary.",
			seed: () => {
				ready();
				selectCompactionMode("spotlight");
				setCompactionFocus("keep the API decisions and the release checklist");
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Spotlight unavailable without Stencil access",
			description:
				"The snapshot's real availability disables Spotlight and names the missing Stencil access.",
			seed: () => {
				answerCalls({ compactionSnapshot: () => compactionSnapshotNewModesBlocked });
				selectCompactionMode("spotlight");
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Shake rejects focus text",
			description:
				"Shake is an in-place trim with no LLM call, so the SDK rejects focus; the dialog disables the field and explains the refusal.",
			seed: () => {
				ready();
				selectCompactionMode("shake");
				setCompactionFocus("keep the release checklist");
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Smolscan without a smol role",
			description:
				"Smolscan needs the configured @smol model; without one the snapshot disables it with the reason.",
			seed: () => {
				answerCalls({ compactionSnapshot: () => compactionSnapshotNewModesBlocked });
				selectCompactionMode("smolscan");
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Handoff while a reply streams",
			description:
				"Handoff selected under Advanced with focus text: it runs beside the streaming reply, so the dialog says the reply keeps going instead of warning that compacting stops it.",
			seed: () => {
				answerCalls({ compactionSnapshot: () => compactionSnapshotStreaming });
				setState("streaming", true);
				selectCompactionMode("handoff");
				setCompactionFocus("keep the release checklist and the API decisions");
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Handoff writing in the background",
			seed: () => {
				answerCalls({ compactionSnapshot: () => compactionSnapshotHandoffRunning });
				setState("streaming", true);
				selectCompactionMode("handoff");
				setState("compaction", "progress", { phase: "running", startedAt: Date.now() - 40_000 });
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Handoff finished",
			seed: () => {
				ready();
				selectCompactionMode("handoff");
				setState("compaction", "progress", { phase: "done" });
				setState("compaction", "result", {
					mode: "handoff",
					summary: "# Handoff\nRelease checklist: tag after the docs build passes.",
					historyRetained: true,
				});
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Compaction running",
			seed: () => {
				answerCalls({ compactionSnapshot: () => ({ ...compactionSnapshotReady, active: true }) });
				setState("compaction", "progress", { phase: "running", startedAt: Date.now() - 12_000 });
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Compaction finished",
			seed: () => {
				ready();
				setState("compaction", "progress", { phase: "done" });
				setState("compaction", "preEstimate", { usedTokens: 142_000, contextWindow: 200_000 });
				setState("compaction", "postEstimate", { usedTokens: 58_400, contextWindow: 200_000 });
				setState("compaction", "result", {
					mode: "soft",
					summary:
						"Overlay stories: SessionTreePanel and BtwSheet covered. Remaining: DownloadDialog consent phase.",
					firstKeptEntryId: "n06",
					tokensBefore: 142_000,
					tokensAfterEstimate: 58_400,
					historyRetained: true,
				});
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Spotlight finished in place",
			description:
				"Spotlight writes no compaction summary: the dialog confirms the trim and says no marker was written instead of promising one.",
			seed: () => {
				ready();
				selectCompactionMode("spotlight");
				setState("compaction", "progress", { phase: "done" });
				setState("compaction", "preEstimate", { usedTokens: 142_000, contextWindow: 200_000 });
				setState("compaction", "postEstimate", { usedTokens: 58_400, contextWindow: 200_000 });
				setState("compaction", "result", {
					mode: "spotlight",
					appliedMethod: "spotlight",
					summary: "Trimmed 14 tool results and 3 fenced blocks",
					tokensBefore: 142_000,
					tokensAfterEstimate: 58_400,
					historyRetained: true,
				});
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Pending pass after a model switch",
			description:
				"The session queued Spotlight before the next message when the model changed; the banner names the method, budget and trigger, with a Cancel action.",
			seed: () => pendingPass(pendingColdCompactionFixture),
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Pending pass after a cold resume",
			description:
				"After the prompt cache expired the session previews the same prefix-free pass on the next message; Cancel clears it in the story.",
			seed: () => pendingPass(pendingColdResumeCompactionFixture),
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Snapshot failed",
			seed: () => {
				answerCalls({
					compactionSnapshot: () => {
						throw new Error("compaction service unavailable: session d_7f3a is busy");
					},
				});
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
		{
			name: "Maintenance finished",
			seed: () => {
				ready();
				setState("compaction", "shake", {
					phase: "done",
					summary: "Dropped 14 tool results and 3 thinking blocks",
					tokensFreed: 21_300,
					removed: 17,
				});
			},
			render: (ctx) => <CompactionDialog onClose={ctx.close} />,
		},
	],
});
