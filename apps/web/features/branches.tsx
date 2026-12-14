import {
	batch,
	createEffect,
	createMemo,
	createSignal,
	For,
	on,
	onCleanup,
	onMount,
	Show,
	type Component,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { PickerRow } from "../components/ui/PickerRow";
import {
	branchRowFor,
	branchRowsMatching,
	branchSummary,
	loadBranches,
	type BranchGraphShape,
	type BranchRow,
	type SessionBranchesPage,
} from "../store/branches";
import type { BranchesTabProps, FeatureModule } from "./registry";
import "./branches.css";

/** Horizontal room of one lane and height of a branch row, in px; the copy column follows. */
const LANE_PX = 18;
const ROW_PX = 44;
const HALF_ROW = ROW_PX / 2;
/** Lane colours cycle left to right, as a git graph colours its branches. */
const LANE_TONES = ["var(--accent)", "var(--success)", "var(--warning)"] as const;

function laneTone(lane: number): string {
	return LANE_TONES[lane % LANE_TONES.length]!;
}

function laneCount(shape: BranchGraphShape): number {
	return Math.max(1, shape.cells.length, shape.below.length);
}

/**
 * The graph gutter of one row: its marker in its lane, rails past it, and the
 * branch-out from the marker to the lanes its forks open. Decorative: the row's
 * label and detail carry the meaning for assistive tech.
 */
const BranchLanes: Component<{
	shape: BranchGraphShape;
	kind: BranchRow["kind"];
	current: boolean;
}> = (props) => {
	const width = () => laneCount(props.shape) * LANE_PX;
	const nodeLane = () => Math.max(0, props.shape.cells.indexOf("node"));
	const nodeX = () => nodeLane() * LANE_PX + LANE_PX / 2;
	/** Lanes a rail runs through on this row (a cross is a rail under the branch-out). */
	const rails = () =>
		props.shape.cells.flatMap((cell, lane) => (cell === "rail" || cell === "cross" ? [lane] : []));
	/** Lanes the row's branch-out opens, left to right. */
	const opened = () =>
		props.shape.cells.flatMap((cell, lane) => (cell === "tee" || cell === "corner" ? [lane] : []));
	/** Horizontal branch-out pieces, each in the colour of the lane it opens. */
	const segments = createMemo(() => {
		const out: Array<{ from: number; to: number; tone: string }> = [];
		let from = nodeLane();
		for (const lane of opened()) {
			if (lane <= from) continue;
			out.push({ from, to: lane, tone: laneTone(lane) });
			from = lane;
		}
		return out;
	});

	return (
		<svg
			class="branches-lanes"
			width={width()}
			height={ROW_PX}
			viewBox={`0 0 ${width()} ${ROW_PX}`}
			aria-hidden="true"
		>
			<For each={rails()}>
				{(lane) => (
					<line
						class="branches-rail"
						x1={lane * LANE_PX + LANE_PX / 2}
						y1={0}
						x2={lane * LANE_PX + LANE_PX / 2}
						y2={ROW_PX}
						style={{ stroke: laneTone(lane) }}
					/>
				)}
			</For>
			<Show when={props.shape.top}>
				<line
					class="branches-rail"
					x1={nodeX()}
					y1={0}
					x2={nodeX()}
					y2={HALF_ROW}
					style={{ stroke: laneTone(nodeLane()) }}
				/>
			</Show>
			<Show when={props.shape.below[nodeLane()] === true}>
				<line
					class="branches-rail"
					x1={nodeX()}
					y1={HALF_ROW}
					x2={nodeX()}
					y2={ROW_PX}
					style={{ stroke: laneTone(nodeLane()) }}
				/>
			</Show>
			<For each={segments()}>
				{(segment) => (
					<line
						class="branches-rail"
						x1={segment.from * LANE_PX + LANE_PX / 2}
						y1={HALF_ROW}
						x2={segment.to * LANE_PX + LANE_PX / 2}
						y2={HALF_ROW}
						style={{ stroke: segment.tone }}
					/>
				)}
			</For>
			<For each={opened()}>
				{(lane) => (
					<Show when={props.shape.below[lane] === true}>
						<line
							class="branches-rail"
							x1={lane * LANE_PX + LANE_PX / 2}
							y1={HALF_ROW}
							x2={lane * LANE_PX + LANE_PX / 2}
							y2={ROW_PX}
							style={{ stroke: laneTone(lane) }}
						/>
					</Show>
				)}
			</For>
			<circle
				class="branches-marker"
				cx={nodeX()}
				cy={HALF_ROW}
				r={props.kind === "split" ? 4 : 4.5}
				style={{
					fill: props.kind === "split" ? "var(--panel-2)" : laneTone(nodeLane()),
					stroke: laneTone(nodeLane()),
				}}
			/>
			<Show when={props.current}>
				<circle
					class="branches-marker-ring"
					cx={nodeX()}
					cy={HALF_ROW}
					r={7.5}
					style={{ stroke: "var(--accent)" }}
				/>
			</Show>
		</svg>
	);
};

/** The lanes still running under a row, carried down beside the block shown under it. Decorative. */
const BranchRails: Component<{ shape: BranchGraphShape }> = (props) => (
	<span
		class="branches-rails"
		style={{ width: `${laneCount(props.shape) * LANE_PX}px` }}
		aria-hidden="true"
	>
		<For each={props.shape.below}>
			{(running, lane) => (
				<Show when={running}>
					<span
						class="branches-rails-line"
						style={{ left: `${lane() * LANE_PX + LANE_PX / 2}px`, background: laneTone(lane()) }}
					/>
				</Show>
			)}
		</For>
	</span>
);

export interface BranchesGraphProps {
	rows: readonly BranchRow[];
	/** The selected row's entry: that row is marked and shows `detail` under it. */
	selectedAt?: string | null;
	/** A row was picked, by click or Up/Down. */
	onSelect?: (at: string) => void;
	/** Enter on a row; Shift+Enter asks for a summary of the branch left behind. */
	onActivate?: (row: BranchRow, opts: { summarize: boolean }) => void;
	/** Shown under the selected row, beside the lanes running past it (the session tree pane's actions). */
	detail?: Component<{ row: BranchRow }>;
}

/**
 * The session tree's Branches graph: one selectable row per split (where
 * branches part) and branch end, in the SDK's `/tree` Branches order, with the
 * lane graph the terminal draws beside each. Up/Down move between rows, Enter
 * activates the focused one.
 */
export const BranchesGraph: Component<BranchesGraphProps> = (props) => {
	let listEl: HTMLOListElement | undefined;

	/** Select a row and move DOM focus to it, so Enter acts on the same row. */
	const pick = (at: string): void => {
		props.onSelect?.(at);
		const item = Array.from(listEl?.querySelectorAll<HTMLElement>("[data-at]") ?? []).find(
			(el) => el.dataset.at === at,
		);
		item?.querySelector<HTMLElement>("button.branches-row")?.focus();
		item?.scrollIntoView({ block: "nearest" });
	};

	const onKeyDown = (e: KeyboardEvent): void => {
		// Only the row buttons own these keys; inputs in the detail block keep theirs.
		if (!(e.target instanceof HTMLElement) || !e.target.matches("button.branches-row")) return;
		const rows = props.rows;
		if (rows.length === 0) return;
		// Keys act from the focused row so Tab focus and arrows agree; selection is the fallback.
		const focusedAt = e.target.closest<HTMLElement>("[data-at]")?.dataset.at;
		const idx = rows.findIndex((row) => row.at === (focusedAt ?? props.selectedAt));
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			const from = idx < 0 ? (e.key === "ArrowDown" ? -1 : rows.length) : idx;
			const to = Math.min(rows.length - 1, Math.max(0, from + (e.key === "ArrowDown" ? 1 : -1)));
			pick(rows[to]!.at);
			return;
		}
		if (e.key === "Enter" && idx >= 0) {
			// preventDefault also stops the button's synthetic click.
			e.preventDefault();
			props.onActivate?.(rows[idx]!, { summarize: e.shiftKey });
		}
	};

	return (
		<ol
			class="branches-rows"
			aria-label="Session branches"
			ref={(el) => (listEl = el)}
			onKeyDown={onKeyDown}
		>
			<For each={props.rows}>
				{(row) => {
					const selected = () => props.selectedAt === row.at;
					return (
						<li
							class="branches-item"
							data-at={row.at}
							data-kind={row.kind}
							data-current={row.current ? "true" : undefined}
						>
							<PickerRow
								class="branches-row"
								aria-selected={selected()}
								onClick={() => pick(row.at)}
							>
								<BranchLanes shape={row.shape} kind={row.kind} current={row.current} />
								<span class="branches-copy">
									<span class="branches-line">
										<span class="branches-label" title={row.label}>
											{row.label}
										</span>
										<span class="branches-tag" data-kind={row.kind}>
											{row.kind === "split" ? "split" : "end"}
										</span>
										<Show when={row.current}>
											<span class="branches-tag branches-tag-current">current</span>
										</Show>
										<Show when={row.entryLabel}>
											{(label) => (
												<span class="branches-badge" title={`Label: ${label()}`}>
													{label()}
												</span>
											)}
										</Show>
									</span>
									<Show when={row.detail}>
										{(detail) => <span class="branches-detail">{detail()}</span>}
									</Show>
								</span>
							</PickerRow>
							<Show when={selected() ? props.detail : undefined}>
								{(detail) => (
									<div class="branches-under">
										<BranchRails shape={row.shape} />
										<div class="branches-under-body">
											<Dynamic component={detail()} row={row} />
										</div>
									</div>
								)}
							</Show>
						</li>
					);
				}}
			</For>
		</ol>
	);
};

/**
 * The session tree pane's Branches tab (the TUI tree selector's first tab): the
 * session's splits and branch ends from `getSessionBranches`, searched in the
 * browser by the pane's search text. The selected row shows the pane's action
 * block; Enter switches to the row's entry, Shift+Enter with a summary of the
 * branch left behind. The pane runs every switch and says when the tree changed,
 * which reloads the rows.
 */
export const BranchesTab: Component<BranchesTabProps> = (props) => {
	const [page, setPage] = createSignal<SessionBranchesPage | null>(null);
	const [error, setError] = createSignal<string | null>(null);
	const [loading, setLoading] = createSignal(false);
	const [selectedAt, setSelectedAt] = createSignal<string | null>(null);
	/** Latest load: an older answer that lands late never replaces the shown page. */
	let issue = 0;

	const load = (): void => {
		const mine = ++issue;
		setLoading(true);
		void loadBranches()
			.then(
				(next) => {
					if (mine !== issue) return;
					// The first page starts on the entry list's selection; a reload keeps the row
					// picked while it still stands, else lands on the current branch's row.
					const from = page() === null ? props.initialEntry : selectedAt();
					batch(() => {
						setPage(next);
						setError(null);
						setSelectedAt(branchRowFor(next.rows, from, next.leafId)?.at ?? null);
					});
					props.onLoad(next.rows.length);
				},
				(err: unknown) => {
					if (mine !== issue) return;
					setError(err instanceof Error ? err.message : String(err));
					props.onLoad(null);
				},
			)
			.finally(() => {
				if (mine === issue) setLoading(false);
			});
	};

	onMount(load);
	createEffect(on(() => props.treeVersion, load, { defer: true }));
	onCleanup(() => {
		issue += 1;
	});

	const rows = () => page()?.rows ?? [];
	const shown = createMemo(() => branchRowsMatching(rows(), props.query));
	/** The selection as shown: the picked row while the search shows it, else the first row shown. */
	const selected = createMemo(() => {
		const at = selectedAt();
		const visible = shown();
		return visible.some((row) => row.at === at) ? at : (visible[0]?.at ?? null);
	});
	createEffect(
		on(selected, (at) => {
			if (at !== null) props.onSelect(at);
		}),
	);
	const summary = createMemo(() => branchSummary(rows()));
	const revision = () => page()?.revision ?? "";
	const Actions: Component<{ row: BranchRow }> = (p) => (
		<Dynamic component={props.actions} entryId={p.row.at} revision={revision()} />
	);

	return (
		<div class="branches-tab">
			<Show when={error()}>
				{(message) => (
					<div class="branches-error" role="alert">
						<span>{message()}</span>
						<button type="button" class="branches-retry" onClick={load} disabled={loading()}>
							Retry
						</button>
					</div>
				)}
			</Show>
			<Show
				when={page()}
				fallback={
					<Show when={loading()}>
						<div class="branches-loading" role="status">
							Loading branches…
						</div>
					</Show>
				}
			>
				<Show
					when={rows().length > 1}
					fallback={
						<div class="branches-empty">
							This session has not branched yet. Rewinds, edits, and retries add branches here.
						</div>
					}
				>
					<div class="branches-head">
						<span class="branches-count">
							{summary().branches} {summary().branches === 1 ? "branch" : "branches"} ·{" "}
							{summary().splits} {summary().splits === 1 ? "split point" : "split points"}
						</span>
						<span class="branches-legend" aria-hidden="true">
							<span class="branches-legend-item">
								<i class="branches-key" data-kind="leaf" /> branch end
							</span>
							<span class="branches-legend-item">
								<i class="branches-key" data-kind="split" /> split point
							</span>
							<span class="branches-legend-item">
								<i class="branches-key" data-kind="current" /> current
							</span>
						</span>
					</div>
					<BranchesGraph
						rows={shown()}
						selectedAt={selected()}
						onSelect={setSelectedAt}
						onActivate={(row, opts) => props.onSwitch(row.at, revision(), opts)}
						detail={Actions}
					/>
					<Show when={shown().length === 0}>
						<div class="tool-collapsed-note">no matching branches</div>
					</Show>
				</Show>
			</Show>
		</div>
	);
};

export default {
	id: "branches",
	branchesTab: BranchesTab,
} satisfies FeatureModule;
