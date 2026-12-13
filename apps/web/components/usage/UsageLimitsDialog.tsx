import { For, onMount, Show, type Component } from "solid-js";
import type { UsageLimit } from "@oh-my-pi/pi-ai";
import {
	formatAiuCredits,
	formatModelShare,
	formatTimeRemaining,
	formatUnitAmount,
	isRetryAfterLimit,
	resolveUsedPercent,
	retryAfterState,
	usageAccountTitle,
} from "../../usage/usage";
import { refreshUsageReports, state } from "../../state";
import { Modal } from "../ui/Modal";

/** One limit row: label, window, amount (used/limit + bar), status, notes, per-model shares. */
const LimitRow: Component<{ limit: UsageLimit }> = (props) => {
	const limit = () => props.limit;
	const w = () => limit().window;
	const pct = () => resolveUsedPercent(limit());
	const shares = () => limit().modelUsages ?? [];
	const shareTotal = () =>
		shares().reduce((sum, share) => sum + Math.max(0, share.usedPercentage), 0);
	return (
		<div class="usage-limit">
			<div class="usage-limit-head">
				<span class="picker-label">{limit().label}</span>
				{w()?.label && <span class="picker-detail">{w()!.label}</span>}
				{limit().status && limit().status !== "ok" && (
					<span class="usage-status" data-status={limit().status}>
						{limit().status}
					</span>
				)}
			</div>
			<Show
				when={isRetryAfterLimit(limit())}
				fallback={
					<>
						<Show when={pct() !== undefined}>
							<div class="amount-bar">
								<div class="amount-bar-fill" style={{ width: `${pct()!}%` }} />
							</div>
						</Show>
						<div class="usage-limit-amount">
							<span>{formatUnitAmount(limit().amount)}</span>
							{w()?.resetsAt !== undefined && (
								<span class="picker-detail">
									{w()?.resetLabel ?? "resets"} {new Date(w()!.resetsAt!).toLocaleString()}
								</span>
							)}
						</div>
					</>
				}
			>
				{/* A retry-after row's 0/1 fraction is blocked/not, not a quota share: no bar, no
				    "-" amount; name the block and its reset instead. */}
				<div class="usage-limit-amount">
					<span>
						{retryAfterState(limit()) === "blocked"
							? "blocked until its retry-after reset"
							: "available (no active retry-after block)"}
					</span>
					{w()?.resetsAt !== undefined && (
						<span class="picker-detail">
							resets {new Date(w()!.resetsAt!).toLocaleString()} ·{" "}
							{formatTimeRemaining(w()!.resetsAt!, Date.now())} left
						</span>
					)}
				</div>
			</Show>
			<Show when={shareTotal() > 0}>
				<div class="usage-shares">
					<span class="picker-detail">Share of usage by model</span>
					<div class="usage-shares-bar" role="img" aria-label="Share of usage by model">
						<For each={shares()}>
							{(share, i) => (
								<div
									class={`usage-shares-seg usage-shares-seg--${i() % 6}`}
									style={{
										width: `${(Math.max(0, share.usedPercentage) / shareTotal()) * 100}%`,
									}}
									title={formatModelShare(share)}
								/>
							)}
						</For>
					</div>
					<div class="usage-shares-legend">
						<For each={shares()}>
							{(share, i) => (
								<span class="usage-shares-legend-item">
									<i
										class={`usage-shares-swatch usage-shares-seg--${i() % 6}`}
										aria-hidden="true"
									/>
									{formatModelShare(share)}
								</span>
							)}
						</For>
					</div>
				</div>
			</Show>
			{limit().notes?.map((n) => (
				<div class="usage-note">{n}</div>
			))}
		</div>
	);
};

/** Reports fetched within this window are not fetched again when the dialog opens. */
const USAGE_FRESH_MS = 60_000;

/**
 * Phase 9: /usage parity, one section per provider account headed by its
 * provider, account and subscription plan (`usageAccountTitle`), with 5h/7d
 * windows, utilization bars, status and notes. Data comes from the fleet GET
 * /ctl/usage (via the usage store slice); providers without reporting resolve
 * to the empty state.
 */
export const UsageLimitsDialog: Component<{ onClose: () => void }> = (props) => {
	// The sidebar widget keeps the mirror fresh: reports fetched moments ago are shown as they are.
	onMount(() => {
		const at = state.usageRefreshedAt;
		const fresh =
			at !== null &&
			state.usageReports !== null &&
			state.usageError === null &&
			Date.now() - at < USAGE_FRESH_MS;
		if (!fresh) refreshUsageReports();
	});
	// Only the first load replaces the list with a placeholder; a refresh keeps the old reports on screen.
	const firstLoad = () => state.usageLoading && state.usageReports === null;

	return (
		<Modal title="Usage reports" onClose={props.onClose}>
			{/* The TUI's /usage dashboard carries the session's AI-credit meter above the provider
			    reports; it is session data, not an account limit, so it stays out of the report list. */}
			<Show when={state.stats?.aiu}>
				{(aiu) => (
					<div class="usage-note" title="Server-reported session AI-credit charge">
						<span class="picker-label">Session AI credits:</span> {formatAiuCredits(aiu())}
						{aiu().unknownCalls > 0
							? ` (lower bound; ${aiu().unknownCalls.toLocaleString("en-US")} call${aiu().unknownCalls === 1 ? "" : "s"} without a billing frame)`
							: ""}
					</div>
				)}
			</Show>
			<Show when={firstLoad()}>
				<span class="usage-empty">Loading usage reports…</span>
			</Show>
			<Show when={!firstLoad() && state.usageError !== null}>
				<div class="usage-empty">Failed to load usage: {state.usageError}</div>
			</Show>
			<Show
				when={!firstLoad() && state.usageError === null && (state.usageReports?.length ?? 0) === 0}
			>
				<div class="usage-empty">No usage reporting for the active provider.</div>
			</Show>
			<Show
				when={!firstLoad() && state.usageError === null && (state.usageReports?.length ?? 0) > 0}
			>
				<div class="usage-list">
					<For each={state.usageReports}>
						{(report) => (
							<section class="usage-provider">
								<h3 class="stats-subhead">
									{usageAccountTitle(report)}
									<span class="picker-detail">
										{" "}
										fetched {new Date(report.fetchedAt).toLocaleString()}
									</span>
								</h3>
								{report.notes?.map((n) => (
									<div class="usage-note">{n}</div>
								))}
								<For each={report.limits}>{(limit) => <LimitRow limit={limit} />}</For>
							</section>
						)}
					</For>
				</div>
			</Show>
		</Modal>
	);
};
