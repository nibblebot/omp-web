import { createMemo, For, Show, type Component } from "solid-js";
import { effectiveStatus } from "../../../chat/background-job";
import { taskSpawnSteps } from "../../../chat/task-steps";
import type { ToolItem } from "../../../state";
import { openActivities } from "../../../store/activities";
import { fanoutTotals, subagentTree } from "../../../store/subagents";
import { SubagentFanoutTotals } from "../../subagents/SubagentFanoutTotals";
import { SubagentTree } from "../../subagents/SubagentTree";
import { createStableSubagentOrder } from "../../../subagents/tree";
import { Markdown } from "../../ui/Markdown";
import { ToolCardShell } from "./ToolCardShell";

/**
 * The batch call's shared `context` as Markdown. The model sometimes writes it as a
 * JSON-encoded string; decode that one layer rather than showing its escapes.
 */
function contextSource(value: unknown): string {
	if (typeof value !== "string") return "";
	const source = value.trim();
	if (!source.startsWith('"')) return source;
	try {
		const decoded = JSON.parse(source);
		return typeof decoded === "string" ? decoded : source;
	} catch {
		return source;
	}
}

/** task tool: the agent tree this tool call spawned (scoped by parentToolCallId), in a
 *  remembered order (createStableSubagentOrder). Rows open the agent pane; the header totals the whole fan-out.
 *  A `task.steps` call also lists each spawn's planned steps (the SDK reports no current-step marker, so no step state),
 *  and a batch call's shared context opens above them (the same context its subagents open with). */
export const TaskToolCard: Component<{ item: ToolItem }> = (props) => {
	const description = () => {
		const args = props.item.args as {
			description?: string;
			task?: string;
			steps?: unknown;
			taskFile?: string;
			prompt?: string;
		} | null;
		// `task.steps` replaces `task` with ordered `steps`; the first one names the call (the plan lists them all).
		const firstStep = Array.isArray(args?.steps)
			? args.steps.find((step) => typeof step === "string")
			: undefined;
		// `taskFile` (a path in place of `task`) only appears in calls recorded before SDK 18.19.0.
		return args?.description ?? args?.task ?? firstStep ?? args?.taskFile ?? args?.prompt ?? "";
	};
	const order = createStableSubagentOrder();
	const plans = createMemo(() => taskSpawnSteps(props.item.args));
	const context = createMemo(() =>
		contextSource((props.item.args as { context?: unknown } | null)?.context),
	);
	// One evaluation per forest build, shared by every read below; a card whose agents did not change gets
	// the same arrays back and updates nothing.
	const forest = createMemo(() => order(subagentTree(props.item.toolCallId)));
	const totals = createMemo(() => fanoutTotals(props.item.toolCallId));
	return (
		<ToolCardShell
			item={props.item}
			name="task"
			arg={description()}
			status={effectiveStatus(props.item)}
			background={props.item.background}
			class="task-tool"
			meta={
				<Show when={forest().length > 0}>
					<SubagentFanoutTotals totals={totals()} placement="header" />
				</Show>
			}
		>
			<Show when={context()}>
				{(source) => (
					<details class="task-shared-context">
						<summary>Shared context</summary>
						<div class="task-shared-context-body">
							<Markdown src={source()} />
						</div>
					</details>
				)}
			</Show>
			<For each={plans()}>
				{(plan) => (
					<div class="task-plan">
						<div class="task-plan-name">{plan.label ?? "Steps"}</div>
						<ol class="task-plan-steps">
							<For each={plan.steps}>{(step) => <li class="task-plan-step">{step}</li>}</For>
						</ol>
					</div>
				)}
			</For>
			<Show when={forest().length > 0}>
				<SubagentTree
					nodes={forest()}
					label="Agents spawned by this task"
					onOpen={(id) => openActivities({ item: { section: "subagents", id } })}
				/>
			</Show>
		</ToolCardShell>
	);
};
