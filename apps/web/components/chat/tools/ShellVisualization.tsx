import { createMemo, For, Show, type Component } from "solid-js";
import type { ShellVizRowDto, ShellVizVariableDto } from "#lib/wire/protocol";
import { shellVizOmitted, shellVizRows, type ShellVizView } from "../../../chat/shell-viz";
import { capRows } from "../../../chat/tool-rows";
import { ShellPrograms } from "./ShellPrograms";
import { createRowToggle, toolRowCap } from "./ToolCardShell";

/** Nesting levels drawn as indentation. */
const MAX_INDENT = 12;

const GUTTER_MARK = { fail: "×", active: "▶" } as const;

const Variables: Component<{ variables: readonly ShellVizVariableDto[] }> = (props) => (
	<span class="shell-viz-vars">
		<For each={props.variables}>
			{(variable) => (
				<span class="shell-viz-var">
					<span class="shell-viz-var-name">{variable.name}</span>
					<span class="shell-viz-var-eq"> = </span>
					<span class="shell-viz-var-value">
						{JSON.stringify(variable.value)}
						{variable.cut ? "…" : ""}
					</span>
				</span>
			)}
		</For>
	</span>
);

const Row: Component<{ row: ShellVizRowDto }> = (props) => (
	<div
		class="shell-viz-row"
		data-gutter={props.row.gutter}
		data-dim={props.row.dim ? "" : undefined}
		data-failed={props.row.failed ? "" : undefined}
	>
		<span class="shell-viz-gutter" aria-hidden={props.row.gutter === undefined}>
			{props.row.gutter ? GUTTER_MARK[props.row.gutter] : ""}
			<Show when={props.row.gutter}>
				<span class="visually-hidden">{props.row.gutter === "fail" ? "failed" : "running"}</span>
			</Show>
		</span>
		<span class="shell-viz-line">
			<span class="shell-viz-indent" aria-hidden="true">
				{"  ".repeat(Math.min(props.row.depth, MAX_INDENT))}
			</span>
			<Show when={props.row.effects}>
				<span class="shell-viz-effects">{props.row.effects} </span>
			</Show>
			<For each={props.row.segments}>
				{(segment) => (
					<>
						<Show when={segment.failed}>
							<span class="shell-viz-fail-mark">
								<span aria-hidden="true">× </span>
								<span class="visually-hidden">failed: </span>
							</span>
						</Show>
						<span
							class="shell-viz-seg"
							data-tone={segment.tone}
							data-dim={segment.dim ? "" : undefined}
						>
							{segment.text}
						</span>
					</>
				)}
			</For>
			<Show when={props.row.meta}>
				<span class="shell-viz-meta" data-failed={props.row.failed ? "" : undefined}>
					{"  "}
					{props.row.meta}
				</span>
			</Show>
			<Show when={props.row.variables}>
				{(variables) => (
					<span class="shell-viz-annotation">
						{"  ‹ "}
						<Variables variables={variables()} />
						{" ›"}
					</span>
				)}
			</Show>
		</span>
	</div>
);

/**
 * The SDK's Pseudo (Python-like) presentation of one bash call's shell trace, as the TUI draws it in
 * place of the command: failed commands marked, the executing statement marked while the call runs,
 * the latest variable values after the statement that set them. Past the card's row cap (the
 * Appearance sheet's Rows choice) it keeps the last rows, as the TUI does, behind the same "hidden
 * lines" note as the output; Ctrl+O and a running call show every row. Under the rows, the Work Tape's
 * breakdown of the programs the run started folds closed, open while the call runs (`ShellPrograms`).
 */
export const ShellVisualization: Component<{
	view: ShellVizView;
	/** Every row shows regardless of the card's own choice: Ctrl+O, or the call is running. */
	open: boolean;
}> = (props) => {
	const rows = createMemo(() => shellVizRows(props.view, "pseudo"));
	const toggle = createRowToggle(() => props.open);
	const capped = createMemo(() => capRows(rows(), toolRowCap(), "tail"));
	const shown = () => (toggle.expanded() ? rows() : capped().shown);
	return (
		<div class="shell-viz-body">
			<Show when={props.view.message}>
				<p class="shell-viz-note">{props.view.message}</p>
			</Show>
			<div class="shell-viz-rows">
				<For each={shown()}>{(row) => <Row row={row} />}</For>
			</div>
			<Show when={toggle.noteLabel(capped().hidden)}>
				{(label) => (
					<button
						type="button"
						class="tool-collapsed-note"
						title="Ctrl+O expands every tool output"
						aria-expanded={toggle.userExpanded()}
						onClick={toggle.toggle}
					>
						{label()}
					</button>
				)}
			</Show>
			<Show when={shellVizOmitted(props.view, "pseudo") > 0}>
				<p class="shell-viz-note" role="note">
					{shellVizOmitted(props.view, "pseudo")} more rows left out to fit the answer.
				</p>
			</Show>
			<ShellPrograms view={props.view} open={props.view.running} />
		</div>
	);
};
