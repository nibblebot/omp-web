import {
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
import { pushNotice, state } from "../../state";
import { featureBranchesTab } from "../../features/registry";
import { PickerRow } from "../ui/PickerRow";
import {
	forkFromEntry,
	graphGeneration,
	loadGraph,
	navigateToEntry,
	openingTreeView,
	reanswerAsk,
	takeTreeFocus,
	takeTreeSeed,
	treeFocus,
	treeSeed,
	type GraphFilter,
	type GraphNode,
	type GraphPage,
} from "../../store/graph";
import { stashUnsent } from "../../store/drafts";
import { createDebouncer } from "../../store/search-debounce";
import { settingValue } from "../../store/settings";

/**
 * Session tree pane body, hosted by the dock (DockHost). Mirrors the
 * TUI tree selector: while the Branches Graph feature fills its slot, a
 * Branches tab (the session's splits and branch ends) beside the entry list,
 * whose nodes are indented by depth with the active path marked and server
 * filters. Up/Down to move, Enter to navigate, Shift+Enter to navigate with an
 * abandoned-branch summary. Rewind and Switch stay in this file; Fork copies to
 * a new file. Selecting a node keeps the pane open and the transcript follows.
 * `treeFilterMode` picks the list the pane opens on.
 */

const FILTERS: Array<{ value: GraphFilter; label: string }> = [
	{ value: "all", label: "all" },
	{ value: "user", label: "user-only" },
	{ value: "conversation", label: "no-tools" },
	{ value: "tool", label: "tools" },
	{ value: "label", label: "labeled-only" },
];

function kindLabel(n: GraphNode): string {
	switch (n.type) {
		case "user":
			return "user";
		case "assistant":
			return "assistant";
		case "tool":
			return "tool";
		case "ask":
			return "ask re-answer";
		case "compaction":
			return "compaction";
		case "summary":
			return "summary";
		case "model":
			return "model";
		case "control":
			return "control";
		default:
			return n.label ? `other · ${n.label}` : "other";
	}
}

function relTime(iso: string): string {
	if (!iso) return "";
	const t = Date.parse(iso);
	if (!Number.isFinite(t)) return "";
	const d = Date.now() - t;
	if (d < 60_000) return "just now";
	if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
	if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
	return new Date(t).toLocaleString();
}

/** Depth of each node through its loaded ancestors. A filtered page can drop
 *  intermediate parents, so depth is relative to what is on screen. */
export function depthIndex(nodes: GraphNode[]): Map<string, number> {
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const depth = new Map<string, number>();
	const chain: GraphNode[] = [];
	const climbing = new Set<string>();
	for (const n of nodes) {
		// Climb to the first ancestor whose depth is known (or off the page), then number the
		// climbed chain on the way down, so every node is visited once. A malformed parent
		// cycle ends where it re-enters itself.
		let above: GraphNode | undefined = n;
		while (above && !depth.has(above.id) && !climbing.has(above.id)) {
			climbing.add(above.id);
			chain.push(above);
			above = above.parentId ? byId.get(above.parentId) : undefined;
		}
		let d = above === undefined || climbing.has(above.id) ? 0 : (depth.get(above.id) ?? 0) + 1;
		while (chain.length > 0) depth.set(chain.pop()!.id, d++);
		climbing.clear();
	}
	return depth;
}

/** Ids from the leaf back to the root through loaded nodes: the active path. */
export function activePath(nodes: GraphNode[], leafId: string | null): Set<string> {
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const path = new Set<string>();
	let cur = leafId ? byId.get(leafId) : undefined;
	while (cur && !path.has(cur.id)) {
		path.add(cur.id);
		cur = cur.parentId ? byId.get(cur.parentId) : undefined;
	}
	return path;
}

export const SessionTreePanel: Component = () => {
	const [page, setPage] = createSignal<GraphPage | null>(null);
	const [error, setError] = createSignal<string | null>(null);
	const [filter, setFilter] = createSignal("");
	const [kind, setKind] = createSignal<GraphFilter>("all");
	/** The Branches tab is the chosen list; it shows while a feature fills the slot. */
	const [branchesOn, setBranchesOn] = createSignal(false);
	const [selectedId, setSelectedId] = createSignal<string | null>(null);
	const [summarize, setSummarize] = createSignal(false);
	const [instructions, setInstructions] = createSignal("");
	const [busy, setBusy] = createSignal<{ id: string; action: "navigate" | "fork" } | null>(null);
	const [askPending, setAskPending] = createSignal(false);
	const [foldNote, setFoldNote] = createSignal<string | null>(null);
	/** Bumped whenever the session tree changed: the Branches tab reloads its rows. */
	const [treeVersion, setTreeVersion] = createSignal(0);
	let listEl: HTMLDivElement | undefined;

	const showingBranches = () => branchesOn() && featureBranchesTab() !== undefined;

	const revision = createMemo(() => page()?.revision);
	const nodes = createMemo(() => page()?.nodes ?? []);
	const depths = createMemo(() => depthIndex(nodes()));
	/** Loaded children per parent id: a row's children and siblings are counts off one pass. */
	const childCounts = createMemo(() => {
		const counts = new Map<string, number>();
		for (const n of nodes()) {
			if (n.parentId !== null) counts.set(n.parentId, (counts.get(n.parentId) ?? 0) + 1);
		}
		return counts;
	});
	const onPath = createMemo(() => activePath(nodes(), page()?.leafId ?? null));
	const busyWith = (id: string, action: "navigate" | "fork"): boolean =>
		busy()?.id === id && busy()?.action === action;

	/** Typing in the node search refreshes once per pause, not per keystroke. */
	const typingPause = createDebouncer();
	onCleanup(typingPause.cancel);
	/** Issue number of the latest fresh load: an older answer, or an append for an older page, is dropped. */
	let refreshIssue = 0;
	/** Filter and search of the latest fresh entry load. */
	let loadedQuery = "";
	/** Node to select once a load shows it (a card's Rewind to here…); a miss searches for its id. */
	let pendingFocus: string | null = null;
	/** Entry the next entry load selects when it holds it (the row Branches had selected). */
	let pendingSelect: string | null = null;
	/** The Branches row selected last; the entry list selects its entry when the pane swaps back. */
	let branchAt: string | null = null;
	/** Branches came from `treeFilterMode`, not a click: the tab's first load may still turn it down. */
	let automatic = false;
	/** `treeFilterMode` as the pane opened. */
	let openingMode: unknown;
	const refresh = (opts: { cursor?: string; append?: boolean; keepError?: boolean } = {}): void => {
		typingPause.cancel();
		const issue = opts.append ? refreshIssue : ++refreshIssue;
		if (!opts.append) loadedQuery = `${kind()}\u0000${filter().trim()}`;
		void loadGraph({
			filter: kind(),
			text: filter().trim(),
			...(opts.cursor ? { cursor: opts.cursor } : {}),
			limit: 100,
		})
			.then((p) => {
				if (issue !== refreshIssue) return;
				if (opts.append && page()) {
					const prev = page()!;
					setPage({ ...p, nodes: [...prev.nodes, ...p.nodes] });
				} else {
					setPage(p);
				}
				if (!opts.keepError) setError(null);
				if (opts.append) return;
				if (pendingFocus !== null) {
					const id = pendingFocus;
					if (p.nodes.some((n) => n.id === id)) {
						pendingFocus = null;
						select(id);
					} else if (filter() !== id) {
						// Older than the first page: the node search matches entry ids too.
						setFilter(id);
						refresh();
					} else pendingFocus = null;
				} else if (pendingSelect !== null) {
					const id = pendingSelect;
					pendingSelect = null;
					if (p.nodes.some((n) => n.id === id)) select(id);
				}
			})
			.catch((err) => {
				if (issue === refreshIssue) setError(String(err instanceof Error ? err.message : err));
			});
	};

	/** The session tree changed: reload the entry list and have the Branches tab reload its rows. */
	const treeChanged = (opts: { keepError?: boolean } = {}): void => {
		setTreeVersion((v) => v + 1);
		refresh(opts);
	};

	/**
	 * Show the entry list under `next`. Leaving Branches selects the entry of the row Branches had
	 * selected when the list holds it; the list reloads only when its filter or search moved.
	 */
	const showEntries = (next: GraphFilter): void => {
		if (branchesOn()) pendingSelect = branchAt;
		automatic = false;
		setBranchesOn(false);
		setKind(next);
		if (`${next}\u0000${filter().trim()}` !== loadedQuery) {
			refresh();
			return;
		}
		const id = pendingSelect;
		pendingSelect = null;
		if (id !== null && nodes().some((n) => n.id === id)) select(id);
	};

	/** The tab's loads: the first one turns an automatic Branches choice down for an unbranched session. */
	const onBranchesLoad = (rows: number | null): void => {
		if (!automatic) return;
		automatic = false;
		const view = openingTreeView(openingMode, rows ?? 0);
		if (view === "branches") return;
		// Nobody picked a row yet: the entry list opens as it would have, focus untouched.
		branchAt = null;
		showEntries(view);
	};

	onMount(() => {
		// Stash the leaving composer's unsent text (Main preserved on focus
		// changes); navigation restores returned editorText explicitly.
		stashUnsent();
		const pre = takeTreeSeed();
		if (pre) setFilter(pre);
		const focus = takeTreeFocus();
		if (focus) focusOn(focus);
		// A card's Rewind to here… or branch opens the entry list; otherwise the setting picks.
		if (pre === null && focus === null) {
			openingMode = settingValue("treeFilterMode");
			const view = openingTreeView(openingMode);
			if (view === "branches") {
				automatic = true;
				setBranchesOn(true);
			} else setKind(view);
		}
		refresh();
	});
	// A card branch re-seeds the filter even when the pane is already open.
	createEffect(
		on(
			treeSeed,
			(seed) => {
				if (seed === null) return;
				takeTreeSeed();
				automatic = false;
				setBranchesOn(false);
				setFilter(seed);
				refresh();
			},
			{ defer: true },
		),
	);
	// A card's Rewind to here… selects its node even when the pane is already open.
	createEffect(
		on(
			treeFocus,
			(focus) => {
				if (focus === null) return;
				takeTreeFocus();
				automatic = false;
				setBranchesOn(false);
				focusOn(focus);
				refresh();
			},
			{ defer: true },
		),
	);
	// A finished turn adds entries and changes the page revision; a pane left open would
	// otherwise keep a stale revision and refuse every navigation.
	createEffect(
		on(
			() => state.streaming,
			(streaming, was) => {
				if (was && !streaming) treeChanged();
			},
			{ defer: true },
		),
	);
	// A replaced transcript (a landed rewind, switch, fork or ask re-answer, from this pane or
	// a transcript card) moves the tree under both lists.
	createEffect(on(graphGeneration, () => treeChanged(), { defer: true }));
	// Turning the Branches Graph off while its tab shows drops back to the entry list.
	createEffect(
		on(
			featureBranchesTab,
			(tab, prev) => {
				if (tab === undefined && prev !== undefined && branchesOn()) showEntries(kind());
			},
			{ defer: true },
		),
	);

	/** Show every node unfiltered so the next load can select `id`. */
	const focusOn = (id: string): void => {
		pendingFocus = id;
		pendingSelect = null;
		setKind("all");
		setFilter("");
	};

	const onFilterInput = (value: string): void => {
		setFilter(value);
		// The Branches tab searches its loaded rows; the entry list reloads when it shows again.
		if (!showingBranches()) typingPause.schedule(refresh);
	};

	/** Select a row and move DOM focus to it so Enter acts on the same node. */
	const select = (id: string): void => {
		setSelectedId(id);
		const row = Array.from(listEl?.querySelectorAll<HTMLElement>("[data-node-id]") ?? []).find(
			(el) => el.dataset.nodeId === id,
		);
		row?.querySelector<HTMLElement>("button.graph-row")?.focus();
		row?.scrollIntoView({ block: "nearest" });
	};

	const onListKeyDown = (e: KeyboardEvent): void => {
		// Only the row buttons own these keys; inputs inside the detail keep theirs.
		if (!(e.target instanceof HTMLElement) || !e.target.matches("button.graph-row")) return;
		const rows = nodes();
		if (rows.length === 0) return;
		// Keys act from the focused row so Tab focus and arrows agree; selection is the fallback.
		const focusedId = e.target.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId;
		const idx = rows.findIndex((n) => n.id === (focusedId ?? selectedId()));
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			const from = idx < 0 ? (e.key === "ArrowDown" ? -1 : rows.length) : idx;
			const to = Math.min(rows.length - 1, Math.max(0, from + (e.key === "ArrowDown" ? 1 : -1)));
			select(rows[to]!.id);
			return;
		}
		if (e.key === "Enter" && idx >= 0) {
			// preventDefault also stops the button's synthetic click.
			e.preventDefault();
			runNavigate(rows[idx]!.id, { summarize: e.shiftKey });
		}
	};

	/**
	 * Rewind or switch to `targetId`, against `opts.revision` (a Branches page's) or the entry
	 * page's. A landed pick replaces the transcript, so the generation effect reloads both lists;
	 * the store toasts the rewind and its Undo ("Already at this point" included).
	 */
	const runNavigate = (
		targetId: string,
		opts: { summarize?: boolean; revision?: string } = {},
	): void => {
		if (busy()) return;
		setBusy({ id: targetId, action: "navigate" });
		setFoldNote(null);
		const summary = opts.summarize ?? summarize();
		void navigateToEntry(
			targetId,
			{
				...(summary ? { summarize: true } : {}),
				...(instructions().trim() ? { customInstructions: instructions().trim() } : {}),
			},
			opts.revision ?? revision(),
		)
			.then((out) => {
				if (out.kind === "askReopen") {
					// busy stays set until the re-answer settles.
					runAskReanswer(targetId);
					return;
				}
				setBusy(null);
			})
			.catch((err) => {
				setBusy(null);
				const text = String(err instanceof Error ? err.message : err);
				setError(text);
				// A stale selection means the page revision moved on (a turn finished or the
				// transcript was replaced); reload so the next pick runs against the current tree.
				if (/stale/i.test(text)) treeChanged({ keepError: true });
			});
	};

	/** Fork at `entryId`; the session moves onto the new file and the generation effect loads its tree. */
	const runFork = (entryId: string): void => {
		if (busy()) return;
		setBusy({ id: entryId, action: "fork" });
		void forkFromEntry(entryId)
			.then(() => setBusy(null))
			.catch((err) => {
				setBusy(null);
				setError(String(err instanceof Error ? err.message : err));
			});
	};

	/** Probe answered: the session now asks in the composer; wait for the answer, then resume. */
	const runAskReanswer = (targetId: string): void => {
		setAskPending(true);
		void reanswerAsk(targetId)
			.then((committed) => {
				if (!committed) pushNotice("info", "Re-answer cancelled.");
			})
			.catch((err) => {
				const text = String(err instanceof Error ? err.message : err);
				setError(text);
				if (/stale|changed/i.test(text)) treeChanged({ keepError: true });
			})
			.finally(() => {
				setAskPending(false);
				setBusy(null);
			});
	};

	/** The summarize option and its focus instructions, in both lists' action blocks. */
	const SummaryOptions: Component = () => (
		<>
			<label class="graph-opt">
				<input
					type="checkbox"
					checked={summarize()}
					onChange={(e) => setSummarize(e.currentTarget.checked)}
				/>
				summarize abandoned branch at target (Shift+Enter)
			</label>
			<Show when={summarize()}>
				<input
					class="picker-filter"
					aria-label="Summary instructions"
					placeholder="Summary focus (optional)…"
					value={instructions()}
					onInput={(e) => setInstructions(e.currentTarget.value)}
				/>
			</Show>
		</>
	);

	/**
	 * The action block under the Branches tab's selected row: the pane runs its switch. No Fork, as
	 * in the TUI's Branches tab: a branch end usually stands on bookkeeping, which the SDK cannot fork at.
	 */
	const BranchActions: Component<{ entryId: string; revision: string }> = (p) => (
		<div class="graph-detail">
			<SummaryOptions />
			<div class="graph-actions">
				<button
					type="button"
					class="graph-action-primary"
					title="Switch here: same-file navigation to this point, the branch you leave is kept (stops a running response)"
					disabled={busy() !== null}
					onClick={() => runNavigate(p.entryId, { revision: p.revision })}
				>
					{busyWith(p.entryId, "navigate") ? "Switching…" : "Switch here"}
				</button>
			</div>
		</div>
	);

	return (
		<>
			<div class="picker-group-name">
				Rewind and Switch stay in this file (the branch you leave is kept). Fork copies to a NEW
				file.
			</div>
			<Show when={askPending()}>
				<div class="tool-collapsed-note" role="status">
					Answer the question in the composer (the old answer is kept).
				</div>
			</Show>
			<div class="graph-filters" role="group" aria-label="Session tree filter">
				<Show when={featureBranchesTab()}>
					<button
						type="button"
						class="graph-filter"
						aria-pressed={showingBranches()}
						onClick={() => {
							// Picked by hand: it stays, even for a session that has not branched.
							automatic = false;
							setBranchesOn(true);
						}}
					>
						branches
					</button>
				</Show>
				<For each={FILTERS}>
					{(f) => (
						<button
							type="button"
							class="graph-filter"
							aria-pressed={!showingBranches() && kind() === f.value}
							onClick={() => showEntries(f.value)}
						>
							{f.label}
						</button>
					)}
				</For>
			</div>
			<input
				class="picker-filter"
				aria-label={showingBranches() ? "Search branches" : "Search nodes"}
				placeholder={showingBranches() ? "Search branches…" : "Search text or label…"}
				value={filter()}
				onInput={(e) => onFilterInput(e.currentTarget.value)}
			/>
			<Show when={error()}>{(err) => <div class="msg-notice">{err()}</div>}</Show>
			<Show when={foldNote()}>{(n) => <div class="tool-collapsed-note">{n()}</div>}</Show>
			<Show
				when={showingBranches() ? featureBranchesTab() : undefined}
				keyed
				fallback={
					<>
						<div
							class="picker-list graph-list"
							ref={(el) => (listEl = el)}
							onKeyDown={onListKeyDown}
						>
							<For each={nodes()}>
								{(n) => {
									const selected = () => selectedId() === n.id;
									const kids = () => childCounts().get(n.id) ?? 0;
									const sibs = () =>
										n.parentId === null ? 0 : (childCounts().get(n.parentId) ?? 1) - 1;
									const isLeaf = () => n.id === page()?.leafId;
									return (
										<div
											class="graph-node"
											classList={{ active: selected(), "on-path": onPath().has(n.id) }}
											data-node-id={n.id}
										>
											<PickerRow
												class="picker-row graph-row"
												aria-selected={selected()}
												onClick={() => select(n.id)}
											>
												<span
													class="graph-indent"
													style={{ width: `${(depths().get(n.id) ?? 0) * 14}px` }}
													aria-hidden="true"
												/>
												<span class="graph-marker" aria-hidden="true">
													{isLeaf() ? "●" : onPath().has(n.id) ? "│" : " "}
												</span>
												<span class="picker-chip">{kindLabel(n)}</span>
												<span class="picker-label">{n.preview || "(no text)"}</span>
												<span class="picker-meta">
													{n.label ? `🏷 ${n.label} · ` : ""}
													{relTime(n.timestamp)}
													{n.hasImages ? " · 🖼" : ""}
													{isLeaf() ? " · leaf" : ""}
												</span>
											</PickerRow>
											<Show when={selected()}>
												<div class="graph-detail">
													<Show when={sibs() > 0}>
														<div class="tool-collapsed-note">
															{sibs()} sibling{sibs() === 1 ? "" : "s"} on this fork (same page)
														</div>
													</Show>
													<Show when={kids() > 0}>
														<div class="tool-collapsed-note">
															{kids()} child{kids() === 1 ? "" : "ren"} below
														</div>
													</Show>
													<SummaryOptions />
													<div class="graph-actions">
														<button
															type="button"
															title="Rewind here: same-file navigation, previous branch kept (stops a running response)"
															disabled={busy() !== null}
															onClick={() => runNavigate(n.id)}
														>
															{busyWith(n.id, "navigate") ? "Rewinding…" : "Rewind here"}
														</button>
														<button
															type="button"
															title="Fork into a new session file holding the conversation up to this entry"
															disabled={busy() !== null}
															onClick={() => runFork(n.id)}
														>
															{busyWith(n.id, "fork") ? "Forking…" : "Fork to new session"}
														</button>
													</div>
												</div>
											</Show>
										</div>
									);
								}}
							</For>
							{nodes().length === 0 && !error() && (
								<div class="tool-collapsed-note">no matching nodes</div>
							)}
						</div>
						<Show when={page()?.hasMore}>
							<button
								type="button"
								class="picker-row"
								onClick={() => {
									const c = page()?.nextCursor;
									if (c) refresh({ cursor: c, append: true });
									else
										setFoldNote(
											"Older history is available server-side; paging continues on next.",
										);
								}}
							>
								Load older history…
							</button>
						</Show>
					</>
				}
			>
				{(Tab) => (
					<div class="picker-list graph-list">
						<Tab
							query={filter()}
							treeVersion={treeVersion()}
							initialEntry={selectedId()}
							onSelect={(at) => (branchAt = at)}
							onLoad={onBranchesLoad}
							onSwitch={(at, rev, opts) =>
								runNavigate(at, { summarize: opts.summarize, revision: rev })
							}
							actions={BranchActions}
						/>
					</div>
				)}
			</Show>
		</>
	);
};
