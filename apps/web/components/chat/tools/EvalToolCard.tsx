import { createMemo, For, Show, type JSX } from "solid-js";
import { effectiveStatus } from "../../../chat/background-job";
import {
	describeStatusEvent,
	EVAL_STATUS_COLLAPSED,
	evalNotes,
	evalStatusOf,
	evalViews,
	splitEvalOutput,
	stripEvalLogBlock,
	type EvalOutputPart,
} from "../../../chat/eval-details";
import {
	bashAccessOf,
	changesOmittedCount,
	formatChangesOmitted,
	toolCommandChanges,
} from "../../../chat/tool-commands";
import type { ToolItem } from "../../../state";
import { ImageThumbnails } from "../../ui/ImageThumbnails";
import { JsonTree } from "../../ui/JsonTree";
import { Markdown } from "../../ui/Markdown";
import { EvalTable } from "./EvalTable";
import { HighlightedText } from "./HighlightedText";
import { CollapsibleOutput, createRowExpansion, ToolCardShell } from "./ToolCardShell";
import { ToolCommandCards } from "./ToolCommandCards";

/** One piece of a settled cell's output: printed text, or the view standing in place of the text it matched. */
function renderPart(item: ToolItem, part: EvalOutputPart): JSX.Element {
	if (part.kind === "text") return <CollapsibleOutput item={item} output={part.text} tail />;
	const view = part.view;
	switch (view.kind) {
		case "table":
			return (
				<div class="eval-view">
					<EvalTable columns={view.columns} rows={view.rows} />
				</div>
			);
		case "json":
			return (
				<div class="eval-view">
					<JsonTree value={view.value} />
				</div>
			);
		case "markdown":
			return (
				<div class="eval-view">
					<Markdown src={view.text} />
				</div>
			);
	}
}

/**
 * eval tool: language arg in the header, highlighted code block, then the cell's
 * output. A settled cell shows what it printed in order, with each printed
 * DataFrame as a table, JSON value as a collapsible tree and Markdown object as
 * Markdown in place of its text (the model only ever sees the text). The status
 * events helpers logged (`log()`, MCP progress, `agent()` snapshots) list below,
 * live while the cell runs. Images the cell printed follow.
 */
export function EvalToolCard(props: { item: ToolItem }): JSX.Element {
	const args = () => (props.item.args as { code?: string; language?: string } | null) ?? {};
	const code = () => args().code ?? "";
	const language = () => args().language ?? "";
	// Views exist only once the cell settled with its own result; a running card shows the live tail as text,
	// and a backgrounded call's output is its job's, not the one its returned details describe.
	// The model's result ends with a `log()` block that the status events below already list.
	const output = createMemo(() => stripEvalLogBlock(props.item.output, props.item.details));
	const parts = createMemo((): EvalOutputPart[] | undefined => {
		if (effectiveStatus(props.item) === "running" || props.item.background !== undefined)
			return undefined;
		const views = evalViews(props.item.details);
		return views.length > 0 ? splitEvalOutput(output(), views) : undefined;
	});
	const status = createMemo(() => evalStatusOf(props.item));
	const notes = createMemo(() => evalNotes(props.item.details));
	const changes = () => toolCommandChanges(props.item.details);
	const omitted = () => changesOmittedCount(props.item.details);
	const access = () => bashAccessOf(props.item.details);
	// The folded card keeps the newest events behind an "N earlier" button that lists the whole kept log
	// for this card (Ctrl+O does it for every card).
	const expansion = createRowExpansion(() => props.item);
	const shownStatus = () => {
		const events = status()?.status ?? [];
		return expansion.expanded() ? events : events.slice(-EVAL_STATUS_COLLAPSED);
	};
	const foldable = () => (status()?.status.length ?? 0) > EVAL_STATUS_COLLAPSED;
	// With Ctrl+O or a running call the log is already open and only the card's own choice can fold it back.
	const toggleable = () => foldable() && (!expansion.expanded() || expansion.userExpanded());
	const earlier = () => {
		const log = status();
		if (log === undefined) return 0;
		return (log.elided ?? 0) + log.status.length - shownStatus().length;
	};
	return (
		<ToolCardShell
			item={props.item}
			name="eval"
			arg={language() ? `(${language()})` : undefined}
			status={effectiveStatus(props.item)}
			background={props.item.background}
			class="bash-tool"
			meta={
				<>
					<Show when={access()}>
						{(kind) => (
							<span
								class="bash-access"
								data-access={kind()}
								title="What the cell did through the filesystem"
							>
								{kind()}
							</span>
						)}
					</Show>
					<Show when={omitted()}>
						{(count) => (
							<span class="tool-meta" title="Changed files past the per-card caps">
								{formatChangesOmitted(count())}
							</span>
						)}
					</Show>
				</>
			}
		>
			<Show when={code()}>
				<pre class="terminal tool-code">
					<HighlightedText code={code()} lang={language()} />
				</pre>
			</Show>
			<Show
				when={parts()}
				fallback={<CollapsibleOutput item={props.item} output={output()} tail />}
			>
				{(list) => <For each={list()}>{(part) => renderPart(props.item, part)}</For>}
			</Show>
			<Show when={status()}>
				<ul class="eval-status" aria-label="Status events">
					<Show when={earlier() > 0 || expansion.userExpanded()}>
						<li class="eval-status-earlier">
							<Show when={toggleable()} fallback={<>{earlier()} earlier</>}>
								<button
									type="button"
									class="eval-status-earlier-btn"
									aria-expanded={expansion.userExpanded()}
									onClick={expansion.toggle}
								>
									{expansion.userExpanded()
										? "Show fewer events"
										: `${earlier()} earlier, show all`}
								</button>
							</Show>
						</li>
					</Show>
					<For each={shownStatus()}>
						{(event) => {
							const line = describeStatusEvent(event);
							return (
								<li class="eval-status-line">
									<span class="eval-status-op">{line.op}</span>
									<For each={line.fields}>
										{(field) => (
											<span class="eval-status-field">
												<span class="eval-status-key">{field.key}=</span>
												{field.value}
											</span>
										)}
									</For>
									<Show when={line.progress}>
										<span class="eval-status-progress">{line.progress}</span>
									</Show>
								</li>
							);
						}}
					</For>
				</ul>
			</Show>
			<Show when={changes().length > 0}>
				<div class="tool-meta tool-changes-label">Changed files</div>
				<ToolCommandCards item={props.item} dispatches={changes()} kind="change" />
			</Show>
			<For each={notes()}>{(note) => <div class="tool-meta">{note}</div>}</For>
			<ImageThumbnails images={props.item.images} />
		</ToolCardShell>
	);
}
