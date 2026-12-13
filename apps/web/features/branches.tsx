import { createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from "solid-js";
import {
	branchSummary,
	loadBranches,
	type BranchGraphShape,
	type BranchRow,
	type SessionBranchesPage,
} from "../store/branches";
import type { FeatureModule } from "./registry";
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

/**
 * The graph gutter of one row: its marker in its lane, rails past it, and the
 * branch-out from the marker to the lanes its forks open. Decorative: the row's
 * label and detail carry the meaning for assistive tech.
 */
export const BranchLanes: Component<{
	shape: BranchGraphShape;
	kind: BranchRow["kind"];
	current: boolean;
}> = (props) => {
	const laneCount = () => Math.max(1, props.shape.cells.length, props.shape.below.length);
	const width = () => laneCount() * LANE_PX;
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

export interface BranchesGraphProps {
	rows: readonly BranchRow[];
	/** Show a Refresh control (the dock panel passes its loader); absent leaves the graph read-only. */
	onRefresh?: () => void;
	busy?: boolean;
}

/**
 * The session tree's Branches graph: one row per split (where branches part)
 * and branch end, in the SDK's `/tree` Branches order, with the lane graph the
 * terminal draws beside each. A session that never branched has one row and is
 * shown as such by its host (the SDK's tree swaps to its entry list).
 */
export const BranchesGraph: Component<BranchesGraphProps> = (props) => {
	const summary = createMemo(() => branchSummary(props.rows));
	return (
		<section class="branches-graph" aria-label="Session branches">
			<header class="branches-head">
				<span class="branches-count">
					{summary().branches} {summary().branches === 1 ? "branch" : "branches"} ·{" "}
					{summary().splits} {summary().splits === 1 ? "split point" : "split points"}
				</span>
				<Show when={props.onRefresh !== undefined}>
					<button
						type="button"
						class="branches-refresh"
						onClick={() => props.onRefresh?.()}
						disabled={props.busy}
						aria-busy={props.busy === true}
					>
						Refresh
					</button>
				</Show>
			</header>
			<div class="branches-legend" aria-hidden="true">
				<span class="branches-legend-item">
					<i class="branches-key" data-kind="leaf" /> branch end
				</span>
				<span class="branches-legend-item">
					<i class="branches-key" data-kind="split" /> split point
				</span>
				<span class="branches-legend-item">
					<i class="branches-key" data-kind="current" /> current
				</span>
			</div>
			<ol class="branches-rows">
				<For each={props.rows}>
					{(row) => (
						<li
							class="branches-row"
							data-kind={row.kind}
							data-current={row.current ? "true" : undefined}
						>
							<BranchLanes shape={row.shape} kind={row.kind} current={row.current} />
							<div class="branches-copy">
								<div class="branches-line">
									<span class="branches-label" title={row.label}>
										{row.label}
									</span>
									<span class="branches-tag" data-kind={row.kind}>
										{row.kind === "split" ? "split" : "end"}
									</span>
									<Show when={row.current}>
										<span class="branches-tag branches-tag-current">current</span>
									</Show>
								</div>
								<Show when={row.detail !== undefined}>
									<span class="branches-detail">{row.detail}</span>
								</Show>
							</div>
						</li>
					)}
				</For>
			</ol>
		</section>
	);
};

/**
 * Dock body for the eventual Branches panel. In development: the manifest keeps
 * the feature off, so the app never mounts this; the design-system story renders
 * its graph directly, and this host exercises the real wire answer.
 */
export const BranchesPanel: Component = () => {
	const [page, setPage] = createSignal<SessionBranchesPage | null>(null);
	const [error, setError] = createSignal<string | null>(null);
	const [busy, setBusy] = createSignal(false);
	/** Latest load: an older answer that lands late never replaces the shown page. */
	let issue = 0;

	const load = (refresh: boolean): void => {
		const mine = ++issue;
		setBusy(true);
		void loadBranches({ refresh })
			.then((next) => {
				if (mine !== issue) return;
				setPage(next);
				setError(null);
			})
			.catch((err) => {
				if (mine === issue) setError(err instanceof Error ? err.message : String(err));
			})
			.finally(() => {
				if (mine === issue) setBusy(false);
			});
	};

	onMount(() => load(false));
	onCleanup(() => {
		issue += 1;
	});

	return (
		<div class="branches-panel">
			<Show when={error()}>
				{(message) => (
					<div class="branches-error" role="alert">
						<span>{message()}</span>
						<button type="button" class="branches-refresh" onClick={() => load(true)}>
							Retry
						</button>
					</div>
				)}
			</Show>
			<Show
				when={page()}
				fallback={
					<Show when={busy()}>
						<div class="branches-loading" role="status">
							Loading branches…
						</div>
					</Show>
				}
			>
				{(data) => (
					<Show
						when={data().rows.length > 1}
						fallback={
							<div class="branches-empty">
								This session has not branched yet. Rewinds, edits, and retries add branches here.
							</div>
						}
					>
						<BranchesGraph rows={data().rows} onRefresh={() => load(true)} busy={busy()} />
					</Show>
				)}
			</Show>
		</div>
	);
};

export default {
	id: "branches",
	docks: { branches: { title: "Branches", body: BranchesPanel } },
} satisfies FeatureModule;
