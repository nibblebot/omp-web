import type { UsageReport } from "@oh-my-pi/pi-ai";
import { unwrap } from "solid-js/store";
import { setState, state } from "../state";
import { authedFetch } from "./auth";
import { ctlError } from "./settings";

/**
 * Usage domain (Phase 3 store facade split): provider usage reports from the
 * fleet control plane (GET /ctl/usage), mirrored into state.usage* with
 * single-flight refresh semantics. Usage is provider-account data,
 * not session data, so it needs neither the browser socket nor an attached
 * session. The SDK caches provider /usage for ~5min upstream (with jitter),
 * so the only periodic caller is the sidebar widget, re-running
 * refreshUsageReports() USAGE_AUTO_REFRESH_MS after the last fetch settled;
 * everything else refreshes on mount or on user action and reads the mirror.
 */

/** Auto-refresh period, matching the SDK's upstream usage cache. */
export const USAGE_AUTO_REFRESH_MS = 5 * 60_000;

/** localStorage key for the Phase 12 roster-sidebar usage widget toggle. */
const USAGE_SIDEBAR_KEY = "omp.sidebarUsage";

/**
 * A background answer laid over the mirror. The SDK leaves out an on-demand provider whose cached
 * report expired instead of probing it (pi-ai `auth/usage.ts`, `options.background`), so a provider
 * the answer lacks keeps its previous reports, in place, until a foreground fetch answers for it.
 */
export function mergeBackgroundUsage(
	previous: readonly UsageReport[] | null,
	answer: UsageReport[],
): UsageReport[] {
	if (!previous) return answer;
	const answered = new Set(answer.map((report) => report.provider));
	if (previous.every((report) => answered.has(report.provider))) return answer;
	const merged: UsageReport[] = [];
	const placed = new Set<string>();
	for (const report of previous) {
		if (!answered.has(report.provider)) merged.push(report);
		else if (!placed.has(report.provider)) {
			placed.add(report.provider);
			merged.push(...answer.filter((next) => next.provider === report.provider));
		}
	}
	for (const report of answer) if (!placed.has(report.provider)) merged.push(report);
	return merged;
}

/**
 * Fetch usage reports once (no-op while a fetch is already in flight).
 * Success mirrors the body into state.usageReports (a null body becomes [])
 * and clears state.usageError; failure lands in
 * state.usageError (the {error} message of a non-ok response, else the thrown
 * message). state.usageLoading tracks the in-flight window for both the modal
 * and the sidebar widget; state.usageRefreshedAt stamps when it settled,
 * success or failure, and anchors the next auto-refresh. `background` marks a
 * refresh nobody asked for (the sidebar's timer): `/ctl/usage?background=1`,
 * which the fleet hands to the SDK's `usage.reports` so it skips the on-demand
 * probes a user-requested refresh runs; its answer merges into the mirror
 * ({@link mergeBackgroundUsage}) instead of replacing it.
 */
export function refreshUsageReports(options?: { background?: boolean }): void {
	if (state.usageLoading) return;
	setState("usageLoading", true);
	void (async () => {
		try {
			const url = options?.background ? "/ctl/usage?background=1" : "/ctl/usage";
			const res = await (state.authStatus !== "disabled" ? authedFetch : fetch)(url);
			if (!res.ok) throw new Error(await ctlError(res));
			const answer = ((await res.json()) as UsageReport[] | null) ?? [];
			setState(
				"usageReports",
				options?.background ? mergeBackgroundUsage(unwrap(state.usageReports), answer) : answer,
			);
			setState("usageError", null);
		} catch (err) {
			setState("usageError", err instanceof Error ? err.message : String(err));
		} finally {
			setState({ usageLoading: false, usageRefreshedAt: Date.now() });
		}
	})();
}

/** Persist + apply the roster-sidebar usage widget toggle. */
export function setSidebarUsage(enabled: boolean): void {
	if (typeof localStorage !== "undefined") localStorage.setItem(USAGE_SIDEBAR_KEY, String(enabled));
	setState("sidebarUsage", enabled);
}
