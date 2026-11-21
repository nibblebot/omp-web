import { For, onMount, Show, type Component } from "solid-js";
import type { UsageLimit } from "@oh-my-pi/pi-ai";
import { formatUnitAmount, resolveUsedPercent, usageAccountTitle } from "../../usage/usage";
import { refreshUsageReports, state } from "../../state";
import { Modal } from "../ui/Modal";

/** One limit row: label, window, amount (used/limit + bar), status, notes. */
const LimitRow: Component<{ limit: UsageLimit }> = (props) => {
	const limit = () => props.limit;
	const w = () => limit().window;
	const pct = () => resolveUsedPercent(limit());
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
