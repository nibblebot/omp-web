import { createSignal } from "solid-js";
import { BranchesGraph } from "../../../web/features/branches";
import type { BranchRow } from "../../../web/store/branches";
import { defineStory } from "../../registry";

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
		entryLabel: "minimal-plan",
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

/** The graph with its selection held here, as the Branches tab holds it: click a row or use Up/Down. */
const Selectable = (props: { rows: BranchRow[]; initial: string }) => {
	const [selected, setSelected] = createSignal<string>(props.initial);
	return <BranchesGraph rows={props.rows} selectedAt={selected()} onSelect={setSelected} />;
};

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
				"The current branch goes on through two split points; each abandoned branch closes before the line it left continues, as the terminal graph draws it. The minimal plan's last entry carries a label.",
			render: () => <BranchesGraph rows={nestedRows} />,
		},
		{
			name: "One split, two ends",
			render: () => <BranchesGraph rows={simpleRows} />,
		},
		{
			name: "Selected row",
			description:
				"Rows are selectable: click one or move with Up/Down. In the session tree pane the selected row shows the summarize option and Switch here under it.",
			render: () => <Selectable rows={nestedRows} initial="a5" />,
		},
	],
});
