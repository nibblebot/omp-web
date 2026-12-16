import {
	createEffect,
	createMemo,
	createSignal,
	For,
	Match,
	on,
	Show,
	Switch,
	type Component,
	type JSX,
} from "solid-js";
import { toolActivityHidden } from "../../../../chat/display-prefs";
import {
	compactSpec,
	presentationOf,
	presentedSummary,
	type CompactSpec,
	type PresentedSummary,
} from "../../../../chat/presentation";
import { state, type ChatItem } from "../../../../state";
import { Card } from "../../../ui/Card";
import { createLazyOpen } from "../../../ui/lazy-open";

interface PresentedCardProps {
	/** The presented item: its `presentation` says how it draws (absent: `children` as they are), its kind the compact row's title and summary. */
	item: ChatItem;
	/** The item's full card, drawn in full or when the compact row is unfolded. */
	children: JSX.Element;
}

/**
 * A transcript block (a `!`/`$` run, an advisor card, job notify output, a todo reminder) drawn
 * the way extension transcript presenters ask (`chat/presentation.ts`): in full as its own card,
 * not at all (`hidden`), or as one compact row (`compact`: the web's summary; `{ compact }`: the
 * presenter's label and one row per `rows` entry) that unfolds into the full card. Like the TUI,
 * a compact row is tool activity: hidden tool activity hides it. The full card mounts on the
 * row's first unfold (Ctrl+O unfolds every row).
 */
export const PresentedCard: Component<PresentedCardProps> = (props) => {
	const presentation = () => presentationOf(props.item);
	const compact = createMemo(() => {
		const spec = compactSpec(presentation());
		const row = spec && presentedSummary(props.item);
		return spec && row ? { spec, row } : undefined;
	});
	return (
		<Switch fallback={props.children}>
			<Match when={presentation() === "hidden"}>{null}</Match>
			<Match when={compact()}>
				{(shown) => (
					<Show when={!toolActivityHidden()}>
						<CompactRow spec={shown().spec} row={shown().row}>
							{props.children}
						</CompactRow>
					</Show>
				)}
			</Match>
		</Switch>
	);
};

const CompactRow: Component<{
	spec: CompactSpec;
	row: PresentedSummary;
	children: JSX.Element;
}> = (props) => {
	// The user's fold choice; Ctrl+O (toolsExpanded) clears it on every row.
	const [userOpen, setUserOpen] = createSignal<boolean | null>(null);
	createEffect(
		on(
			() => state.toolsExpanded,
			() => setUserOpen(null),
			{ defer: true },
		),
	);
	const isOpen = () => userOpen() ?? state.toolsExpanded;
	const lazy = createLazyOpen(false);
	const bodyMounted = createMemo((was: boolean) => was || isOpen() || lazy.opened(), false);
	const text = () => props.spec.label ?? props.row.summary;
	return (
		<Card
			class="presented-card"
			collapsible
			open={isOpen()}
			onClick={lazy.onClick}
			onToggle={(e) => {
				lazy.onToggle(e);
				if (e.isTrusted) setUserOpen(e.currentTarget.open);
			}}
			header={
				<>
					<span class="tool-concise-row">
						<span class="tool-concise-name">{props.row.title}</span>
						<span class="tool-concise-summary" title={text()}>
							{text()}
						</span>
					</span>
					{/* Unfolded, the full card says what the rows summed up. */}
					<Show when={!isOpen() && props.spec.rows.length > 0}>
						<span class="presented-rows">
							<For each={props.spec.rows}>{(row) => <span class="presented-row">{row}</span>}</For>
						</span>
					</Show>
				</>
			}
		>
			<Show when={bodyMounted()}>
				<div class="presented-body">{props.children}</div>
			</Show>
		</Card>
	);
};
