import { createSignal, For, Show, type Component } from "solid-js";
import { openLightbox, pushNotice, state, type ChatItem } from "../../../../state";
import {
	expandThinkingBlocks,
	hideThinkingBlock,
	proseOnlyThinking,
	usageItems,
} from "../../../../chat/display-prefs";
import type { EmbedContext } from "../../../../chat/embed-hosts";
import { isProseless } from "../../../../chat/tool-runs";
import { formatThinkingForDisplay, hasDisplayableThinking } from "../../../../chat/thinking";
import { thinkingHeader } from "../../../../chat/thinking-duration";
import { turnErrorMetaText, turnErrorNoteText } from "../../../../chat/turn-error";
import { formatTurnUsage, usageRowText, type TurnMeta } from "../../../../chat/turn-usage";
import { formatTokens } from "../../../../usage/context";
import {
	forkFromCard,
	openRewindPicker,
	runTurnAction,
	type TurnRef,
} from "../../../../store/graph";
import { downloadSessionFile } from "../../../../store/downloads";
import { CopyButton } from "../../../ui/CopyButton";
import { BranchIcon, RefreshIcon, ResetIcon } from "../../../ui/icons";
import { createLazyOpen } from "../../../ui/lazy-open";
import { Markdown } from "../../../ui/Markdown";

/** Thinking text as displayed, or null when nothing displayable remains. */
export function thinkingView(text: string): string | null {
	const formatted = formatThinkingForDisplay(text, proseOnlyThinking());
	return hasDisplayableThinking(text, formatted) ? formatted : null;
}

/** Assistant message card. With `thinking` false (a tool run consumed the
 *  message), thinking blocks are omitted and a card without prose or an
 *  interruption footer renders nothing at all, stats footer included.
 *  `display.hideThinkingBlock` omits thinking the same way. With
 *  `turnActions` (the session's own transcript), an answer with a message
 *  timestamp offers Retry turn (stops the response, then resends the last
 *  prompt before it), Rewind to here… and Fork from here (a new session file
 *  holding the conversation up to the answer) beside its copy button. */
export const AssistantCard: Component<{
	assistant: Extract<ChatItem, { kind: "assistant" }>;
	thinking: boolean;
	/** Per-turn display metadata (turn time, cache miss) from buildTurnMeta. */
	meta?: TurnMeta;
	turnActions?: boolean;
	/** Draw `<img>`/`<iframe>` lines of the reply as embeds; absent leaves them plain. */
	embeds?: EmbedContext;
}> = (props) => {
	const blocks = () =>
		props.thinking && !hideThinkingBlock()
			? props.assistant.blocks
			: props.assistant.blocks.filter((b) => b.kind !== "thinking");
	const text = () => blocks().filter((b) => b.kind === "text");
	// Reactive: a tool run can consume the message after the card first drew.
	const empty = () => !props.thinking && isProseless(props.assistant);
	const turn = (): TurnRef | undefined =>
		props.turnActions && props.assistant.timestamp !== undefined
			? { role: "assistant", at: props.assistant.timestamp }
			: undefined;
	// `display.usage.items` turn.* facts on the reply that ends a turn (turn-usage.ts builds the summary).
	const turnUsage = () => {
		const summary = props.meta?.turnSummary;
		return summary === undefined ? undefined : formatTurnUsage(summary, usageItems());
	};
	const [busy, setBusy] = createSignal(false);
	/** Run one session action at a time; failures land as an error notice. */
	const run = (action: () => Promise<void>) => {
		if (busy()) return;
		setBusy(true);
		void action()
			.catch((err) => pushNotice("error", String(err instanceof Error ? err.message : err)))
			.finally(() => setBusy(false));
	};
	return (
		<Show when={!empty()}>
			<div class="msg-assistant">
				<For each={blocks()}>
					{(block) =>
						block.kind === "thinking" ? (
							<Show when={thinkingView(block.text)} keyed>
								{(formatted) => {
									// A collapsed thinking block renders its text on first open.
									// A choice the user made while the block streamed (`Block.open`) outranks the setting.
									const open = () => block.open ?? expandThinkingBlocks();
									const { opened, onToggle, onClick } = createLazyOpen(open());
									return (
										<details
											class="thinking-block"
											open={open()}
											onToggle={onToggle}
											onClick={onClick}
										>
											<summary>{thinkingHeader(block.duration)}</summary>
											<Show when={opened()}>
												<Markdown src={formatted} />
											</Show>
										</details>
									);
								}}
							</Show>
						) : (
							<Markdown
								src={block.text}
								embeds={props.embeds}
								refs={props.assistant.wireRefs ?? state.wireRefs}
								onZoom={openLightbox}
								onFileChip={downloadSessionFile}
							/>
						)
					}
				</For>
				<Show when={props.assistant.error}>
					{(detail) => (
						<div
							class="assistant-error"
							classList={{ "assistant-error-recovered": detail().recovered === true }}
							role={detail().recovered === true ? "status" : "alert"}
						>
							<div class="assistant-error-head">
								<span class="assistant-error-label">
									{detail().recovered === true ? "Recovered after retry" : detail().label}
								</span>
								<Show when={turnErrorNoteText(detail())}>
									{(note) => <span class="assistant-error-note">{note()}</span>}
								</Show>
							</div>
							<Show when={detail().message !== ""}>
								<div class="assistant-error-message">{detail().message}</div>
							</Show>
							<Show when={turnErrorMetaText(detail())}>
								{(meta) => <div class="assistant-error-meta">{meta()}</div>}
							</Show>
						</div>
					)}
				</Show>
				<Show when={props.assistant.interrupted}>
					<div class="interrupted-footer" role="status">
						Interrupted
					</div>
				</Show>
				<Show when={props.meta?.cacheMissTokens}>
					{(tokens) => (
						<div
							class="cache-miss-marker"
							title="The prompt cache went cold this turn; the prefix was re-processed"
						>
							⊘ cache miss · {formatTokens(tokens())} tokens
						</div>
					)}
				</Show>
				<div class="msg-footer" data-copy-feedback-bounds>
					<Show when={text().length > 0 || turn()}>
						<div class="msg-toolbar">
							<Show when={turn()}>
								{(t) => (
									<>
										<button
											type="button"
											class="msg-action-btn"
											title="Retry turn: stop the response, rewind past the prompt before this answer and send it again"
											aria-label="Retry turn"
											disabled={busy()}
											onClick={() => run(() => runTurnAction("retry", t()))}
										>
											<RefreshIcon />
										</button>
										<button
											type="button"
											class="msg-action-btn"
											title="Rewind to here…: open the session tree at this answer (same file; the old path stays a branch)"
											aria-label="Rewind to here…"
											disabled={busy()}
											onClick={() => run(() => openRewindPicker(t()))}
										>
											<ResetIcon />
										</button>
										<button
											type="button"
											class="msg-action-btn"
											title="Fork from here: copy the conversation up to this answer into a new session"
											aria-label="Fork from here"
											disabled={busy()}
											onClick={() =>
												run(() =>
													forkFromCard({
														turn: t(),
														text: text()
															.map((b) => b.text)
															.join("\n\n"),
														imageCount: 0,
													}),
												)
											}
										>
											<BranchIcon />
										</button>
									</>
								)}
							</Show>
							<Show when={text().length > 0}>
								<CopyButton
									class="msg-copy-btn msg-copy-btn--icon"
									title="Copy message markdown"
									icon
									copiedLabel="Message copied"
									text={() =>
										text()
											.map((b) => b.text)
											.join("\n\n")
									}
								/>
							</Show>
						</div>
					</Show>
					<Show when={usageRowText(props.assistant, usageItems(), props.meta?.turnMs, Date.now())}>
						{(summary) => (
							<div class="usage-row" title="per-turn usage">
								{summary()}
							</div>
						)}
					</Show>
				</div>
				<Show when={turnUsage()}>
					{(line) => (
						<div class="turn-usage" title={line().title}>
							{line().text}
						</div>
					)}
				</Show>
			</div>
		</Show>
	);
};
