import {
	createComputed,
	createEffect,
	createMemo,
	For,
	Match,
	on,
	onCleanup,
	onMount,
	Show,
	Switch,
	untrack,
	type Component,
	type JSX,
} from "solid-js";
import type { EmbedContext } from "../../../chat/embed-hosts";
import { thinkingHeader } from "../../../chat/thinking-duration";
import type { WireRefTable } from "../../../chat/wire-refs";
import { openLightbox, state, type Block, type ChatItem } from "../../../state";
import { downloadSessionFile } from "../../../store/downloads";
import { setLiveThinkingOpen } from "../../../store/chat";
import { createLazyOpen } from "../../ui/lazy-open";
import { ArrowDownIcon } from "../../ui/icons";
import { ToolCard } from "../tools/ToolCard";
import { ActiveToolCardContext } from "../tools/ToolCardShell";
import { WaitToolCard } from "../tools/WaitToolCard";
import {
	cacheMissMarker,
	expandThinkingBlocks,
	hideThinkingBlock,
	proseOnlyThinking,
	renderEmbeds,
	toolActivityHidden,
	usageItems,
} from "../../../chat/display-prefs";
import {
	createTranscriptIndex,
	isRunMember,
	type ToolSlot,
	type WaitSlot,
} from "../../../chat/transcript-index";
import type { Run } from "../../../chat/tool-runs";
import { presentable } from "../../../chat/presentation";
import type { WaitRun } from "../../../chat/wait-runs";
import { createTranscriptWindow, revealDownTo } from "../../../chat/transcript-window";
import { registerToolReveal } from "../../../chat/tool-jump";
import {
	captureScrollAnchors,
	restoreScrollAnchor,
	type ScrollAnchor,
} from "../../../chat/scroll-anchor";
import { isActivitiesOpen } from "../../../store/activities";
import { useStickyScroll } from "./useStickyScroll";
import { StreamingBlock } from "./StreamingBlock";
import {
	AdvisorCard,
	AgentMessageCard,
	AssistantCard,
	CompactionCard,
	CustomMessageCard,
	GuestPromptCard,
	JobNotifyCard,
	NoticeCard,
	StepCaption,
	ToolRunRow,
	UserCard,
	UserCommandCard,
} from "./cards";
import { lazyComponent } from "../../ui/lazy";

// Side-question notes are rare and not on the first paint: their card and its thread view load on first use.
const BtwNoteCard = lazyComponent(() => import("./cards/BtwNoteCard").then((m) => m.BtwNoteCard));
// Extension presenters answer only with `extensionRenderers.transcriptPresenters` on, and a todo
// reminder comes only at a stop with open todos: both cards load on first use.
const PresentedCard = lazyComponent(() =>
	import("./cards/PresentedCard").then((m) => m.PresentedCard),
);
const TodoReminderCard = lazyComponent(() =>
	import("./cards/TodoReminderCard").then((m) => m.TodoReminderCard),
);

/** How many viewports of mounted content the reader keeps above the top of the screen before older items mount. */
const LOAD_AHEAD_SCREENS = 2;

/** Work one backfill chunk aims at, so it is never a long task. */
const BACKFILL_SLICE_MS = 16;
/** Longest an idle callback waits before it runs anyway: a page that never goes idle still backfills. */
const BACKFILL_IDLE_TIMEOUT_MS = 40;
/** Items in the first backfill chunk, and the most one chunk takes. */
const BACKFILL_FIRST_CHUNK = 4;
const BACKFILL_MAX_CHUNK = 120;

/** Run `task` when the browser is idle (at the latest after a timeout); a timer where idle callbacks do not exist. */
const scheduleIdle = (task: (idle: { timeRemaining(): number }) => void): number =>
	typeof requestIdleCallback === "function"
		? requestIdleCallback(task, { timeout: BACKFILL_IDLE_TIMEOUT_MS })
		: window.setTimeout(() => task({ timeRemaining: () => 0 }), 16);
const cancelIdle = (handle: number): void => {
	if (typeof cancelIdleCallback === "function") cancelIdleCallback(handle);
	else clearTimeout(handle);
};

/** The run a slot holds, or undefined for a member: a run draws at its first call. */
const toolRunOf = (slot: ToolSlot): Run | undefined => (isRunMember(slot) ? undefined : slot);
const waitRunOf = (slot: WaitSlot): WaitRun | undefined => (isRunMember(slot) ? undefined : slot);

/**
 * A thinking block of the live message. It starts as the settled card will draw it (open with
 * `display.expandThinkingBlocks`, else folded under a `thinking…` summary), so a quick block never
 * flashes its text open before the card folds it. A fold the user changes by hand is recorded on the
 * block (`setLiveThinkingOpen`) and kept by the settled card at `message_end`. A folded body mounts
 * on its first open, so a block nobody opens does no streaming work.
 */
const LiveThinkingBlock: Component<{
	block: Block;
	/** Content index of the block in the live message. */
	index: number;
	refs: WireRefTable;
}> = (props) => {
	const open = () => props.block.open ?? expandThinkingBlocks();
	const { opened, onToggle, onClick } = createLazyOpen(untrack(open));
	return (
		<details
			class="thinking-block"
			open={open()}
			onToggle={(event) => {
				onToggle(event);
				// The toggle that follows a setting change finds the open state already agreeing.
				if (event.currentTarget.open !== open())
					setLiveThinkingOpen(props.index, event.currentTarget.open);
			}}
			onClick={onClick}
		>
			<summary>{thinkingHeader(props.block.duration, true)}</summary>
			<Show when={opened()}>
				<StreamingBlock block={props.block} proseOnly refs={props.refs} />
			</Show>
		</details>
	);
};

/**
 * The sticky-scrolling message stream over one list of chat items: the same
 * cards, pin-to-bottom and jump-to-live control for the main session and for
 * a subagent. Owns useStickyScroll, so the hook's setup and onMount run when
 * the stream mounts.
 *
 * `variant` selects what is main-only. "session": the live streaming turn,
 * branch-from-here on user cards, and pin state mirrored into
 * the store. "agent": none of those, and the first user message (the agent's
 * assignment) is folded behind a Show all toggle. `children` render after the
 * items, inside the observed content (status lines grow the stream like items).
 */
export const TranscriptStream: Component<{
	items: readonly ChatItem[];
	variant: "session" | "agent";
	/** Extra class on the root (which fills its parent and holds the scroller). */
	class?: string;
	/** Session whose files this transcript's embeds load from (a path embed has no other way to resolve). */
	embedSession?: string;
	children?: JSX.Element;
}> = (props) => {
	const session = () => props.variant === "session";
	// Embeds draw only where the setting is known on; a reply still streaming mounts no page.
	const embeds = (live: boolean): EmbedContext | undefined =>
		renderEmbeds() ? { workspaceId: props.embedSession, live } : undefined;
	const { containerRef, contentRef, jumpVisible, jumpToBottom, release } = useStickyScroll({
		mirrorSession: session(),
	});
	// What the rows ask of the whole list (tool runs, wait runs, turn metadata,
	// the cards the open Activities panel shows instead), answered per item id so
	// a row re-renders only when its own answer changes. Runs and turn metadata
	// stay computed on the full list; a subagent's own stream (inside the panel's
	// detail) keeps all its cards.
	// The streaming message carries prose: it ends the run its text follows. Read as one boolean so
	// the index hears it flip, not every delta.
	const liveProse = createMemo(
		() =>
			state.live.active &&
			state.live.blocks.some((block) => block.kind === "text" && block.text.trim() !== ""),
	);
	const index = createTranscriptIndex(
		() => props.items,
		() => ({
			consolidated: state.display.toolLayout === "consolidated",
			toolActivityHidden: toolActivityHidden(),
			hideActivityCards: session() && isActivitiesOpen(),
			hideThinking: hideThinkingBlock(),
			proseOnlyThinking: proseOnlyThinking(),
			usageItems: usageItems(),
			cacheMiss: cacheMissMarker(),
		}),
		// Only the main stream follows the live turn: a subagent's own stream shows its calls as they stand.
		() => ({
			turnActive: session() && (state.streaming || state.awaitingAsyncWork),
			liveStarted: session() && state.live.active,
			liveProse: session() && liveProse(),
		}),
	);
	// A long transcript opens at its tail and mounts the rest in time-sliced chunks
	// (see chat/transcript-window.ts).
	const win = createTranscriptWindow(() => props.items, { leadOf: index.leadOf });
	let scroller!: HTMLDivElement;
	let content!: HTMLDivElement;
	// Mount older items above the viewport without moving what the reader sees: a
	// pinned viewport re-snaps to the live edge, an unpinned one is anchored to the
	// card on screen. Returns whether anything was mounted.
	const mountEarlier = (count?: number): boolean => {
		// A pinned viewport needs nothing: the sticky-scroll observer re-snaps it after layout.
		if (!jumpVisible()) return win.showEarlier(count);
		const anchors = captureScrollAnchors(scroller, content.children);
		const mounted = win.showEarlier(count);
		restoreScrollAnchor(scroller, anchors);
		return mounted;
	};
	// Chunk size, steered to the slice: a mount has a cost per item plus one that grows with the
	// mounted list, so a measured per-item price would shrink the chunks as the list grows and
	// never recover. One controller serves the backfill, the near-top loader and jumps.
	let chunk = BACKFILL_FIRST_CHUNK;
	const mountSlice = (limit = Number.POSITIVE_INFINITY): boolean => {
		const count = Math.min(chunk, limit);
		const t0 = performance.now();
		const mounted = mountEarlier(count);
		if (count === chunk) {
			const took = Math.max(0.5, performance.now() - t0);
			const steer = Math.min(2, Math.max(0.5, BACKFILL_SLICE_MS / took));
			chunk = Math.max(1, Math.min(BACKFILL_MAX_CHUNK, Math.round(chunk * steer)));
		}
		return mounted;
	};
	// Older items mount before the reader runs out of mounted content: when the
	// top of the screen is within LOAD_AHEAD_SCREENS viewports of the oldest card.
	const loadEarlier = () => {
		if (win.hiddenBefore() === 0 || scroller.clientHeight === 0) return;
		if (scroller.scrollTop < scroller.clientHeight * LOAD_AHEAD_SCREENS) mountSlice();
	};
	// A pinned viewport scrolls on every snap; only the reader's own scrolling can near the top.
	const onScroll = () => {
		if (jumpVisible()) loadEarlier();
	};
	onMount(() => {
		// A reveal in flight when this stream unmounts has nothing left to mount into: the
		// window stops moving `hiddenBefore` once its owner is disposed.
		let disposed = false;
		onCleanup(() => {
			disposed = true;
		});
		scroller.addEventListener("scroll", onScroll, { passive: true });
		onCleanup(() => scroller.removeEventListener("scroll", onScroll));
		onCleanup(
			registerToolReveal(async (toolCallId) => {
				const target = win.revealStart(
					(item) => item.kind === "tool" && item.toolCallId === toolCallId,
				);
				if (target === undefined) return false;
				// The jump leaves the live edge: without the release, the content the mount adds re-snaps a pinned viewport to it.
				release();
				// Mount down to the card in slices, yielding between them so the page stays responsive;
				// another transcript opening meanwhile, or this stream unmounting, makes the card moot.
				return revealDownTo(win, target, { mountSlice, disposed: () => disposed });
			}),
		);
	});
	// Backfill: in idle time, mount older items in time-sliced chunks until the first item is
	// mounted. A new transcript (a session switch) cancels the old backfill.
	createEffect(
		on(win.epoch, () => {
			let cancelled = false;
			let handle: number | undefined;
			const next = () => {
				handle = scheduleIdle((idle) => {
					handle = undefined;
					// One chunk, and more while this idle period has room for them.
					do {
						if (cancelled || win.hiddenBefore() === 0) return;
						mountSlice();
					} while (idle.timeRemaining() > BACKFILL_SLICE_MS);
					next();
				});
			};
			next();
			onCleanup(() => {
				cancelled = true;
				if (handle !== undefined) cancelIdle(handle);
			});
		}),
	);
	// An unpinned viewport keeps its on-screen content where it is while cards
	// above it hide or return: capture before the list's DOM changes (a computed
	// runs before render effects), restore once it has (a user effect runs after).
	// A pinned viewport needs nothing: the sticky-scroll observer re-snaps it.
	let anchors: ScrollAnchor[] = [];
	createComputed(
		on(
			index.hiddenRev,
			() => {
				anchors = jumpVisible() ? captureScrollAnchors(scroller, content.children) : [];
			},
			{ defer: true },
		),
	);
	createEffect(
		on(
			index.hiddenRev,
			() => {
				restoreScrollAnchor(scroller, anchors);
				anchors = [];
			},
			{ defer: true },
		),
	);
	return (
		<div class={props.class ? `chat-transcript-wrap ${props.class}` : "chat-transcript-wrap"}>
			<div
				class="chat-transcript"
				ref={(el) => {
					scroller = el;
					containerRef(el);
				}}
			>
				{/* Observed by useStickyScroll's ResizeObserver: any growth here
				    (streamed text, tool output, mode switches, run toggles, image
				    decodes) re-pins a pinned viewport. The zoom overlay stays
				    outside since it's position:fixed and must not count as content. */}
				<div
					class="chat-transcript-content"
					ref={(el) => {
						content = el;
						contentRef(el);
					}}
				>
					<ActiveToolCardContext.Provider value={index.activeCard}>
						<For each={win.items()}>
							{(item) => (
								<Switch>
									<Match when={presentable(item) && index.hidden(item.id)}>{null}</Match>
									<Match when={item.kind === "user" && item}>
										{(user) => (
											<UserCard
												user={user()}
												onZoom={openLightbox}
												branchable={session()}
												fold={!session() && props.items[0]?.id === user().id}
											/>
										)}
									</Match>
									<Match when={item.kind === "assistant" && item}>
										{(assistant) => (
											<AssistantCard
												assistant={assistant()}
												thinking={!index.consumed(assistant().id)}
												meta={index.turnMeta(assistant().id)}
												turnActions={session()}
												embeds={embeds(true)}
											/>
										)}
									</Match>
									<Match when={item.kind === "tool" && index.toolSlot(item.id)}>
										{(slot) => (
											<Show when={toolRunOf(slot())}>
												{(run) => (
													<ToolRunRow
														run={run()}
														waitRuns={{ get: index.waitRunLed }}
														active={index.activeRun(run().key)}
														originOf={index.originOf}
														stepCaptions={index.stepCaptions}
													/>
												)}
											</Show>
										)}
									</Match>
									<Match
										when={item.kind === "tool" && item.name === "wait" && index.waitSlot(item.id)}
									>
										{(slot) => (
											<Show when={waitRunOf(slot())}>
												{(run) => (
													<>
														<WaitToolCard
															calls={run().items}
															notices={run().notices}
															woken={run().woken}
															originOf={index.originOf}
															drawn={(card) => !index.hidden(card.id)}
														/>
														<StepCaption steps={index.stepCaptions(item.id)} />
													</>
												)}
											</Show>
										)}
									</Match>
									<Match when={item.kind === "tool" && !toolActivityHidden() && item}>
										{(tool) => (
											<>
												<ToolCard item={tool()} />
												<StepCaption steps={index.stepCaptions(tool().id)} />
											</>
										)}
									</Match>
									<Match when={item.kind === "bash" && item}>
										{(bash) => (
											<Show
												when={bash().presentation !== undefined}
												fallback={<UserCommandCard item={bash()} />}
											>
												<PresentedCard item={bash()}>
													<UserCommandCard item={bash()} />
												</PresentedCard>
											</Show>
										)}
									</Match>
									<Match when={item.kind === "compaction" && item}>
										{(c) => <CompactionCard item={c()} />}
									</Match>
									<Match when={item.kind === "advisor" && item}>
										{(a) => (
											<Show
												when={a().presentation !== undefined}
												fallback={<AdvisorCard item={a()} />}
											>
												<PresentedCard item={a()}>
													<AdvisorCard item={a()} />
												</PresentedCard>
											</Show>
										)}
									</Match>
									<Match when={item.kind === "btw" && item}>
										{(note) => <BtwNoteCard item={note()} />}
									</Match>
									<Match when={item.kind === "guestPrompt" && item}>
										{(guest) => <GuestPromptCard item={guest()} />}
									</Match>
									<Match when={item.kind === "agentMessage" && item}>
										{(message) => <AgentMessageCard item={message()} />}
									</Match>
									{/* Output that woke a wait draws in that wait run's card. */}
									<Match when={item.kind === "jobNotify" && index.waitSlot(item.id)}>{null}</Match>
									{/* Notify output is tool activity, as in the TUI: hidden with it. */}
									<Match when={item.kind === "jobNotify" && !toolActivityHidden() && item}>
										{(notify) => {
											const card = () => (
												<JobNotifyCard
													item={notify()}
													originOf={index.originOf}
													drawn={(card) => !index.hidden(card.id)}
												/>
											);
											return (
												<Show when={notify().presentation !== undefined} fallback={card()}>
													<PresentedCard item={notify()}>{card()}</PresentedCard>
												</Show>
											);
										}}
									</Match>
									<Match when={item.kind === "todoReminder" && item}>
										{(reminder) => <TodoReminderCard item={reminder()} />}
									</Match>
									<Match when={item.kind === "customMessage" && item}>
										{(message) => <CustomMessageCard item={message()} />}
									</Match>
									<Match when={item.kind === "notice" && item}>
										{(notice) => <NoticeCard item={notice()} />}
									</Match>
								</Switch>
							)}
						</For>
					</ActiveToolCardContext.Provider>
					<Show when={session() && state.live.active}>
						<div class="msg-assistant live">
							<For each={state.live.blocks}>
								{(block, index) =>
									block.kind === "thinking" ? (
										<Show when={!hideThinkingBlock()}>
											<LiveThinkingBlock block={block} index={index()} refs={state.wireRefs} />
										</Show>
									) : (
										<StreamingBlock
											block={block}
											embeds={embeds(false)}
											refs={state.wireRefs}
											onZoom={openLightbox}
											onFileChip={downloadSessionFile}
										/>
									)
								}
							</For>
						</div>
						{/* Bash calls the model is still writing draw their card under the text; the call's start fills it in. */}
						<Show when={!toolActivityHidden()}>
							<For each={state.liveCalls}>{(call) => <ToolCard item={call} />}</For>
						</Show>
					</Show>
					{props.children}
				</div>
			</div>
			{/* Floated over the stream's lower-right while unpinned; one click
		    re-pins and lands at the live edge. */}
			<Show when={jumpVisible()}>
				<button
					class="jump-to-bottom"
					onClick={jumpToBottom}
					title="Jump to bottom"
					aria-label="Jump to bottom"
				>
					<ArrowDownIcon />
				</button>
			</Show>
		</div>
	);
};
