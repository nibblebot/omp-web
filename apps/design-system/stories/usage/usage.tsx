import { SessionStatsDialog } from "../../../web/components/usage/SessionStatsDialog";
import { UsageLimitsDialog } from "../../../web/components/usage/UsageLimitsDialog";
import { setState } from "../../../web/state";
import {
	contextBreakdown,
	sessionStatsAccounting,
	sessionStatsSummary,
} from "../../fixtures/overlays";
import {
	accountUsageReports,
	retryAfterUsageReports,
	rosterUsageReports,
	ultraUsageReports,
} from "../../fixtures/roster";
import { answerCalls, answerRoutes } from "../../session";
import { defineStory } from "../../registry";

const pending = () => Promise.withResolvers<unknown>().promise;

export default [
	defineStory({
		id: "usage-session-stats-dialog",
		title: "SessionStatsDialog",
		component: {
			file: "apps/web/components/usage/SessionStatsDialog.tsx",
			export: "SessionStatsDialog",
		},
		tabs: true,
		seed: { currentWorkspaceId: "sess_09a41c", autoCompactionEnabled: true },
		variants: [
			{
				name: "Session totals",
				description:
					"Overview tab: key figures and details first. Context and Tools are separate tabs.",
				seed: () =>
					answerCalls({
						getSessionStats: () => sessionStatsSummary,
						getContextBreakdown: () => contextBreakdown,
						getToolSchemas: () => [],
					}),
				render: (ctx) => <SessionStatsDialog onClose={ctx.close} />,
			},
			{
				name: "Usage accounting",
				description:
					"Server-reported AI credits with calls that missed their billing frame, Kiro's billed credits, calls without token counts, and the spend this session held when it was forked (earlier spend).",
				seed: () =>
					answerCalls({
						getSessionStats: () => sessionStatsAccounting,
						getContextBreakdown: () => contextBreakdown,
						getToolSchemas: () => [],
					}),
				render: (ctx) => <SessionStatsDialog onClose={ctx.close} />,
			},
			{
				name: "Auto-compaction off",
				description: "The auto-compaction switch below the actions, in its off position.",
				seed: () => {
					setState("autoCompactionEnabled", false);
					answerCalls({
						getSessionStats: () => sessionStatsSummary,
						getContextBreakdown: () => contextBreakdown,
						getToolSchemas: () => [],
					});
				},
				render: (ctx) => <SessionStatsDialog onClose={ctx.close} />,
			},
			{
				name: "Breakdown unavailable",
				description:
					"Totals load; the context breakdown call fails. The Context tab shows a fallback note.",
				seed: () =>
					answerCalls({
						getSessionStats: () => sessionStatsSummary,
						getContextBreakdown: () => {
							throw new Error("context breakdown unavailable");
						},
						getToolSchemas: () => [],
					}),
				render: (ctx) => <SessionStatsDialog onClose={ctx.close} />,
			},
			{
				name: "Loading",
				seed: () =>
					answerCalls({
						getSessionStats: pending,
						getContextBreakdown: pending,
						getToolSchemas: pending,
					}),
				render: (ctx) => <SessionStatsDialog onClose={ctx.close} />,
			},
		],
	}),
	defineStory({
		id: "usage-limits-dialog",
		title: "UsageLimitsDialog",
		component: {
			file: "apps/web/components/usage/UsageLimitsDialog.tsx",
			export: "UsageLimitsDialog",
		},
		tabs: true,
		variants: [
			{
				name: "Provider windows",
				description:
					"Rate-limit windows per provider with reset times, and a LiteLLM gateway's USD key and user budgets (the user budget has no cap, so no bar).",
				seed: () => answerRoutes({ "GET /ctl/usage": () => rosterUsageReports }),
				render: (ctx) => <UsageLimitsDialog onClose={ctx.close} />,
			},
			{
				name: "Plans and API keys",
				description:
					"Each account headed by its subscription plan as the TUI's /usage labels it (Max 20x, Pro), and two API-key accounts with no email or account id, told apart by the stored credential they were fetched with.",
				seed: () => answerRoutes({ "GET /ctl/usage": () => accountUsageReports }),
				render: (ctx) => <UsageLimitsDialog onClose={ctx.close} />,
			},
			{
				name: "Session AI credits",
				description:
					"The TUI /usage dashboard's session meter above the provider reports: server-reported AI credits, marked as a lower bound when calls missed their billing frame.",
				seed: () => {
					setState("stats", sessionStatsAccounting);
					answerRoutes({ "GET /ctl/usage": () => rosterUsageReports });
				},
				render: (ctx) => <UsageLimitsDialog onClose={ctx.close} />,
			},
			{
				name: "Google AI Ultra shares",
				description:
					"One pooled monthly allowance with each model's share of the usage so far, as SDK 19.6.0 reports it: a stacked share bar and a per-model legend below the allowance.",
				seed: () => answerRoutes({ "GET /ctl/usage": () => ultraUsageReports }),
				render: (ctx) => <UsageLimitsDialog onClose={ctx.close} />,
			},
			{
				name: "Retry-after blocks",
				description:
					"Usage synthesized from retry-after refusals for a provider without a usage endpoint: the blocked account reads blocked until its reset and the unblocked sibling available, both without a percent bar or a dash amount.",
				seed: () => answerRoutes({ "GET /ctl/usage": () => retryAfterUsageReports }),
				render: (ctx) => <UsageLimitsDialog onClose={ctx.close} />,
			},
			{
				name: "Loading",
				seed: () => answerRoutes({ "GET /ctl/usage": pending }),
				render: (ctx) => <UsageLimitsDialog onClose={ctx.close} />,
			},
			{
				name: "Fetch failed",
				seed: () =>
					answerRoutes({
						"GET /ctl/usage": () =>
							Response.json({ error: "Usage endpoint returned 503" }, { status: 503 }),
					}),
				render: (ctx) => <UsageLimitsDialog onClose={ctx.close} />,
			},
			{
				name: "No reports",
				seed: () => answerRoutes({ "GET /ctl/usage": () => [] }),
				render: (ctx) => <UsageLimitsDialog onClose={ctx.close} />,
			},
		],
	}),
];
