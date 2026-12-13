import { BranchesGraph, BranchesPanel } from "../../../web/features/branches";
import type { BranchRow, SessionBranchesPage } from "../../../web/store/branches";
import { defineStory } from "../../registry";
import { answerCalls } from "../../session";

/**
 * Fixtures are the SDK's own `/tree` Branches rows: the first question split
 * once, then a branch that went on and split again. The main line's rows carry
 * `current: true`, as the server marks the path through the attached leaf.
 */
const nestedRows: BranchRow[] = [
	{
		kind: "split",
		at: "a1",
		keys: [],
		shape: { depth: 0, top: false, parent: true, cells: ["node", "corner"], below: [true, true] },
		label: "after “Plan the release”",
		current: true,
	},
	{
		kind: "leaf",
		at: "a2",
		keys: ["a2"],
		shape: { depth: 1, top: true, parent: false, cells: ["rail", "node"], below: [true] },
		label: "Ship on Friday",
		detail: "→ Friday works",
		current: false,
	},
	{
		kind: "split",
		at: "a3",
		keys: [],
		shape: { depth: 0, top: true, parent: true, cells: ["node", "corner"], below: [true, true] },
		label: "after “Ship on Monday”",
		current: true,
	},
	{
		kind: "leaf",
		at: "a5",
		keys: ["a5"],
		shape: { depth: 1, top: true, parent: false, cells: ["rail", "node"], below: [true] },
		label: "Keep it minimal",
		detail: "→ Minimal plan",
		current: false,
	},
	{
		kind: "leaf",
		at: "a4",
		keys: ["a4"],
		shape: { depth: 0, top: true, parent: false, cells: ["node"], below: [] },
		label: "Add a rollout note",
		detail: "→ Rollout note added",
		current: true,
	},
];

const simpleRows: BranchRow[] = [
	{
		kind: "split",
		at: "g1",
		keys: [],
		shape: { depth: 0, top: false, parent: true, cells: ["node", "corner"], below: [true, true] },
		label: "after “Pick a store for the sessions”",
		current: true,
	},
	{
		kind: "leaf",
		at: "g3",
		keys: ["g3"],
		shape: { depth: 1, top: true, parent: false, cells: ["rail", "node"], below: [true] },
		label: "Use Redis instead",
		detail: "→ Redis works for the cache",
		current: false,
	},
	{
		kind: "leaf",
		at: "g2",
		keys: ["g2"],
		shape: { depth: 0, top: true, parent: false, cells: ["node"], below: [] },
		label: "Use SQLite",
		detail: "→ SQLite for the session store",
		current: true,
	},
];

const linearRows: BranchRow[] = [
	{
		kind: "leaf",
		at: "l1",
		keys: ["l1"],
		shape: { depth: 0, top: false, parent: false, cells: ["node"], below: [] },
		label: "Explain the build",
		detail: "→ The build compiles the app",
		current: true,
	},
];

const page = (rows: BranchRow[], revision: string): SessionBranchesPage => ({
	sessionId: "sess_9d2c",
	revision,
	leafId: rows.findLast((row) => row.current && row.kind === "leaf")?.at ?? null,
	rows,
});

export default defineStory({
	id: "sessions-branches-graph",
	title: "BranchesGraph",
	component: {
		file: "apps/web/features/branches.tsx",
		export: "BranchesGraph",
	},
	variants: [
		{
			name: "Nested splits",
			description:
				"The current branch goes on through two split points; each abandoned branch closes before the line it left continues, as the terminal graph draws it.",
			render: () => <BranchesGraph rows={nestedRows} />,
		},
		{
			name: "One split, two ends",
			render: () => <BranchesGraph rows={simpleRows} />,
		},
		{
			name: "Dock panel",
			description:
				"The panel as its dock body mounts it: a real getSessionBranches answer, the summary line and Refresh control.",
			seed: () => {
				answerCalls({ getSessionBranches: () => page(nestedRows, "rev_24") });
			},
			render: () => <BranchesPanel />,
		},
		{
			name: "No branches yet",
			description:
				"A session that never branched has one leaf row; like the terminal tree, the panel says so instead of drawing a one-branch graph.",
			seed: () => {
				answerCalls({ getSessionBranches: () => page(linearRows, "rev_25") });
			},
			render: () => <BranchesPanel />,
		},
		{
			name: "Load failed",
			seed: () => {
				answerCalls({
					getSessionBranches: () => {
						throw new Error("revision mismatch: the session changed while branches loaded");
					},
				});
			},
			render: () => <BranchesPanel />,
		},
	],
});
