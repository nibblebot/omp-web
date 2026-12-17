import {
	createContext,
	createEffect,
	createMemo,
	createSignal,
	For,
	Match,
	on,
	Show,
	Switch,
	useContext,
	type Component,
	type JSX,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { effectiveStatus, type BackgroundJob } from "../../../chat/background-job";
import { toolActivity } from "../../../chat/display-prefs";
import { callElapsedMs, conciseRow } from "../../../chat/tool-concise";
import { compactSpec } from "../../../chat/presentation";
import { toolKind, type ToolIconKey } from "../../../chat/tool-kinds";
import { capRows, toolRowLimit } from "../../../chat/tool-rows";
import { createVisibleInterval } from "../../../page-visibility";
import { state, type ToolItem, type ToolStatus } from "../../../state";
import { Card } from "../../ui/Card";
import { createLazyOpen } from "../../ui/lazy-open";
import { BackgroundBadge } from "./BackgroundBadge";
import {
	BotIcon,
	BracesIcon,
	CheckIcon,
	CodeIcon,
	FileTextIcon,
	GlobeIcon,
	ListChecksIcon,
	LoaderIcon,
	MessageCircleQuestionIcon,
	MessagesSquareIcon,
	PencilIcon,
	PlugIcon,
	SearchIcon,
	StopIcon,
	TerminalIcon,
	WarningIcon,
	WrenchIcon,
	type IconProps,
} from "../../ui/icons";

/** Rows of tool output a card shows before its "hidden lines" note (the Appearance sheet's Rows choice); Ctrl+O (toolsExpanded) reveals the rest. */
export const toolRowCap = (): number => toolRowLimit(state.display.toolRows);

/** Cards stay expanded while running (a call parked on a background job counts) or when the user toggles Ctrl+O. */
export const toolExpanded = (item: ToolItem): boolean =>
	state.toolsExpanded || effectiveStatus(item) === "running";

/**
 * Per-card row expansion. The "N hidden lines" button lifts the row cap for one card, the
 * touch route to what Ctrl+O (`toolsExpanded`, every card at once) shows. Ctrl+O resets the
 * per-card choice, as it does for card headers.
 */
export function createRowExpansion(item: () => ToolItem) {
	return createRowToggle(() => toolExpanded(item()));
}

/**
 * Row expansion of a capped output that is no tool call's (a job's notify output): `open`
 * says when every row shows regardless of the card's own choice.
 */
export function createRowToggle(open: () => boolean) {
	const [userExpanded, setUserExpanded] = createSignal(false);
	createEffect(
		on(
			() => state.toolsExpanded,
			() => setUserExpanded(false),
			{ defer: true },
		),
	);
	return {
		/** Every row shows: Ctrl+O, a running call or this card's own choice. */
		expanded: () => open() || userExpanded(),
		/** This card's own choice is on, so its note offers to fold the rows again. */
		userExpanded,
		toggle: () => setUserExpanded((v) => !v),
		/** The note button's label, or undefined when no note shows (nothing hidden, or Ctrl+O/running opened it). */
		noteLabel: (hidden: number): string | undefined => {
			if (hidden <= 0) return undefined;
			if (userExpanded()) return "Show fewer lines";
			return open() ? undefined : `Show ${hidden} hidden lines`;
		},
	};
}

/** The tool call a card renders; `ToolCardShell` stamps it on the card root as `data-tool-call-id` so a jump from elsewhere in the transcript finds the card (`chat/tool-jump.ts`). */
export const ToolCallIdContext = createContext<string>();

/**
 * Whether a call's card is the transcript's active one (`TranscriptIndex.activeCard`): the
 * Full layout's most recent call, while its turn goes on and no assistant message has started
 * after it. Collapsed density keeps that card open meanwhile, then folds it. A card drawn
 * outside a transcript stream (an Activities panel, a story) has no answer and is never active.
 */
export const ActiveToolCardContext = createContext<(id: number) => boolean>();

interface ToolShellProps {
	/** Tool name: the header label, also the key for the category color and icon (chat/tool-kinds.ts). */
	name: string;
	/** The call this card renders: the concise row's clock, intent and elapsed (`display.toolActivity: concise`), and an extension presenter's `presentation` of it. */
	item?: ToolItem;
	/** One-line argument shown after the name, in the monospace arg slot (command, path, pattern...). */
	arg?: JSX.Element;
	/** Replaces the icon, name and arg with custom header content (bash shows its `$ command`). */
	title?: JSX.Element;
	/** Tool status ("running" | "done" | "error" | "interrupted"): drives the card border and the right-edge status slot. */
	status?: ToolStatus;
	/** Run time the concise row shows instead of the call's own, running or settled (a folded wait run's total wait time). */
	elapsedMs?: number;
	/** Extra card class, e.g. "bash-tool". */
	class?: string;
	/** Extra header content between the arg and the status slot (diff +n −m). */
	meta?: JSX.Element;
	/** The job this call handed its card to: a badge with its clock sits before the status slot (chat/background-job.ts). */
	background?: BackgroundJob;
	/** Render as a <details> that stays open while running (GenericToolCard). */
	collapsible?: boolean;
	children?: JSX.Element;
}

const TOOL_ICONS: Record<ToolIconKey, Component<IconProps>> = {
	terminal: TerminalIcon,
	code: CodeIcon,
	"file-text": FileTextIcon,
	pencil: PencilIcon,
	search: SearchIcon,
	globe: GlobeIcon,
	braces: BracesIcon,
	bot: BotIcon,
	"messages-square": MessagesSquareIcon,
	"message-circle-question": MessageCircleQuestionIcon,
	"list-checks": ListChecksIcon,
	plug: PlugIcon,
	wrench: WrenchIcon,
};

/** Shared tool card: header ([icon] name arg meta, status slot pinned right) plus a tool-specific body. */
export const ToolCardShell: Component<ToolShellProps> = (props) => {
	// User intent for the <details> toggle. A trusted toggle that differs from
	// the reactive default is a user click; the browser also fires trusted
	// toggles for our own open changes (running → done), which match the default
	// and are ignored. Ctrl+O clears the intent on every card.
	const [userOpen, setUserOpen] = createSignal<boolean | null>(null);
	createEffect(
		on(
			() => state.toolsExpanded,
			() => setUserOpen(null),
			{ defer: true },
		),
	);
	const cardClass = () => {
		const base = props.class ? `tool-card ${props.class}` : "tool-card";
		return concise() ? `${base} tool-concise` : base;
	};
	const kind = createMemo(() => toolKind(props.name));
	const toolCallId = useContext(ToolCallIdContext);
	const item = props.item;
	// `display.toolActivity: concise` draws one row per call (the TUI's status row,
	// opened by a click or the tool-output toggle) instead of the full header. The
	// Collapsed card density draws header-only in both tool layouts (a consolidated
	// run's cards too): a <details> closed until clicked (or running, or Ctrl+O),
	// whatever the card's body. An extension presenter's compact answer draws the
	// same row whatever the density, its `label` in place of the summary and its
	// `rows` below (`chat/presentation.ts`).
	const presented = createMemo(() => compactSpec(item?.presentation));
	const concise = () => presented() !== undefined || toolActivity() === "concise";
	const headerOnly = () => state.display.toolCards === "collapsed";
	const collapsible = () => props.collapsible || headerOnly() || concise();
	// The status the card shows (a folded wait card passes its run's last call).
	const rowStatus = (): ToolStatus | undefined =>
		props.status ?? (item === undefined ? undefined : effectiveStatus(item));
	// The card the transcript's tail leaves active stays open past its run, so the user can read
	// the result until the assistant's next message starts. Only Collapsed density folds cards,
	// so only there is there anything to hold open.
	const activeCard = useContext(ActiveToolCardContext);
	const active = () => headerOnly() && item !== undefined && activeCard?.(item.id) === true;
	// The open state without a user choice: Ctrl+O, and a running or active card except in
	// concise mode, where a running call stays one row and its elapsed ticks.
	const defaultOpen = () =>
		state.toolsExpanded || (!concise() && (props.status === "running" || active()));
	const isOpen = () => userOpen() ?? defaultOpen();
	// The row's clock, intent and elapsed. The clock only needs a re-render when the
	// call settles; a running call ticks once a second while the page is visible.
	const [now, setNow] = createSignal(Date.now());
	createEffect(() => {
		if (!concise() || rowStatus() !== "running") return;
		setNow(Date.now());
		createVisibleInterval(() => setNow(Date.now()), 1000);
	});
	const row = createMemo(() => {
		const status = rowStatus();
		if (!concise() || isOpen() || item === undefined || status === undefined) return undefined;
		return conciseRow(item, now(), status, callElapsedMs(item), props.elapsedMs);
	});
	// A <details> card that has never been open has no body in the DOM: it mounts on
	// the first open (click, Ctrl+O, running) and stays mounted after a close. Most
	// cards of a long session are never opened.
	const lazy = createLazyOpen(false);
	const bodyMounted = createMemo(
		(was: boolean) => was || !collapsible() || isOpen() || lazy.opened(),
		false,
	);
	const presenterRows = () => (row() === undefined ? undefined : presented()?.rows);
	return (
		<Card
			class={cardClass()}
			status={props.status}
			data={{ "tool-call-id": toolCallId }}
			collapsible={collapsible()}
			open={isOpen()}
			onClick={lazy.onClick}
			onToggle={(e) => {
				lazy.onToggle(e);
				if (!e.isTrusted) return;
				// In concise mode a click on the row opens the card and a click on the
				// open card's summary folds it back to the row; store the user's choice.
				if (concise()) setUserOpen(e.currentTarget.open);
				else if (e.currentTarget.open !== defaultOpen()) setUserOpen(e.currentTarget.open);
			}}
			header={
				<>
					<Show
						when={row()}
						fallback={
							<>
								<Show
									when={props.title}
									fallback={
										<>
											<span class="tool-kind" data-kind={kind().category}>
												<Dynamic component={TOOL_ICONS[kind().icon]} />
												<span class="tool-name">{props.name}</span>
											</span>
											<Show when={props.arg}>
												<span class="tool-arg">{props.arg}</span>
											</Show>
										</>
									}
								>
									{(title) => title()}
								</Show>
								{props.meta}
								<Show when={props.background}>{(job) => <BackgroundBadge job={job()} />}</Show>
								<Show when={props.status}>
									<span class="tool-state" data-status={props.status} title={props.status}>
										<Switch>
											<Match when={props.status === "running"}>
												<LoaderIcon class="tool-spin" />
											</Match>
											<Match when={props.status === "error"}>
												<WarningIcon />
											</Match>
											<Match when={props.status === "interrupted"}>
												<StopIcon />
											</Match>
										</Switch>
										<span class="visually-hidden">{props.status}</span>
									</span>
								</Show>
							</>
						}
					>
						{(line) => (
							<span class="tool-concise-row">
								<Show when={line().clock}>
									{(clock) => <span class="tool-concise-clock">{clock()}</span>}
								</Show>
								<span class="tool-concise-state" data-status={line().status} title={props.status}>
									<Switch>
										<Match when={line().status === "pending"}>
											<LoaderIcon class="tool-spin" />
										</Match>
										<Match when={line().status === "success"}>
											<CheckIcon />
										</Match>
										<Match when={line().status === "error"}>
											<WarningIcon />
										</Match>
										<Match when={line().status === "aborted"}>
											<StopIcon />
										</Match>
									</Switch>
									<span class="visually-hidden">{line().status}</span>
								</span>
								<span class="tool-concise-name">{line().name}</span>
								<span class="tool-concise-summary" title={presented()?.label ?? line().summary}>
									{presented()?.label ?? line().summary}
								</span>
								<Show when={line().elapsed}>
									{(elapsed) => <span class="tool-concise-elapsed">{elapsed()}</span>}
								</Show>
							</span>
						)}
					</Show>
					<Show when={presenterRows()?.length}>
						<span class="presented-rows">
							<For each={presenterRows()}>
								{(text) => <span class="presented-row">{text}</span>}
							</For>
						</span>
					</Show>
				</>
			}
		>
			<Show when={bodyMounted()}>{props.children}</Show>
		</Card>
	);
};

interface CollapsiblePreProps {
	item: ToolItem;
	/** Raw tool output; nothing renders while empty. */
	output: string;
	/** Lines shown while collapsed. */
	maxLines?: number;
	/** Keep the LAST N lines (terminal-style tail) instead of the first N. */
	tail?: boolean;
	/** Render numbered .write-line rows (read/write cards) instead of a bare <pre>. */
	numbered?: boolean;
	/** First line number when numbered (default 1). */
	startNo?: number;
}

/** Terminal output body with the shared "Show N hidden lines" button under it. */
export const CollapsibleOutput: Component<CollapsiblePreProps> = (props) => {
	const limit = () => props.maxLines ?? toolRowCap();
	const rows = createRowExpansion(() => props.item);
	const lines = createMemo(() => props.output.split("\n"));
	const capped = () => capRows(lines(), limit(), props.tail ? "tail" : "head");
	const shown = () => (rows.expanded() ? lines() : capped().shown);
	const hidden = () => capped().hidden;
	return (
		<Show when={props.output}>
			<Show when={props.numbered} fallback={<pre class="terminal">{shown().join("\n")}</pre>}>
				<For each={shown()}>
					{(line, i) => (
						<div class="write-line">
							<span class="line-no">{(props.startNo ?? 1) + i()}</span>
							{line}
						</div>
					)}
				</For>
			</Show>
			<Show when={rows.noteLabel(hidden())}>
				{(label) => (
					<button
						type="button"
						class="tool-collapsed-note"
						title="Ctrl+O expands every tool output"
						aria-expanded={rows.userExpanded()}
						onClick={rows.toggle}
					>
						{label()}
					</button>
				)}
			</Show>
		</Show>
	);
};
