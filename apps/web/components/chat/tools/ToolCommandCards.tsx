import { For, Show, type Component } from "solid-js";
import { Dynamic } from "solid-js/web";
import { dispatchItem, type ToolCommandDispatch } from "../../../chat/tool-commands";
import type { ToolItem } from "../../../state";
import { GenericToolCard } from "./GenericToolCard";
import { RENDERERS } from "./renderers";

/** One nested dispatch's card: the wrapped tool's renderer over the dispatch's args and details. */
const ToolCommandCard: Component<{
	item: ToolItem;
	dispatch: ToolCommandDispatch;
	index: number;
	kind: "command" | "change";
}> = (props) => (
	<Dynamic
		component={RENDERERS[props.dispatch.tool] ?? GenericToolCard}
		item={dispatchItem(props.item, props.dispatch, props.index, props.kind)}
	/>
);

/**
 * The nested cards of one bash run's tool commands and changed files. A dispatch renders through
 * the same per-tool renderer a top-level call gets (falling back to the generic card), fed its
 * args and details; the cards live inside the owning bash or eval card, so the transcript keeps
 * one item for the call and nested bodies mount only with the card's own body.
 */
export const ToolCommandCards: Component<{
	/** The bash or eval call that hosted the dispatches. */
	item: ToolItem;
	dispatches: readonly ToolCommandDispatch[];
	kind: "command" | "change";
}> = (props) => (
	<div
		class={props.kind === "change" ? "tool-changes" : "tool-commands"}
		role="group"
		aria-label={props.kind === "change" ? "Changed files" : "Tool commands"}
	>
		<For each={props.dispatches}>
			{(dispatch, index) => (
				<Show
					when={dispatch.mode === "execute"}
					fallback={
						<div class="tool-command-help">
							<code>{dispatch.tool} --help</code>
							<Show when={dispatch.exitCode !== 0}>
								<span class="tool-command-exit">exit {dispatch.exitCode}</span>
							</Show>
						</div>
					}
				>
					<ToolCommandCard
						item={props.item}
						dispatch={dispatch}
						index={index()}
						kind={props.kind}
					/>
				</Show>
			)}
		</For>
	</div>
);
