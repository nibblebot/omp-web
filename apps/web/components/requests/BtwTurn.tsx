import { For, Show, createMemo, type Component } from "solid-js";
import {
	BTW_INJECTED_LABEL,
	BTW_INJECT_LABEL,
	formatBtwInjectText,
	splitBtwInject,
	type BtwInjectDisplay,
	type BtwInjectParts,
} from "../../text/btw-inject";
import { StreamingBlock } from "../chat/transcript/StreamingBlock";
import { Markdown } from "../ui/Markdown";

/**
 * One turn of a side question: the question, its status, and the answer as markdown, with
 * the `<inject>` block (the steering prompt for the main session) railed apart from the
 * prose. The /btw sheet shows a thread of these; the transcript note shows the same.
 */

/** A turn's status as the thread names it. */
export function btwStatusLabel(status: string): string {
	switch (status) {
		case "complete":
			return "done";
		case "running":
			return "answering…";
		case "cancelled":
			return "cancelled";
		case "error":
			return "error";
		case "interrupted":
			return "interrupted";
		default:
			return status;
	}
}

/** What a block's footer says and the action it offers, by state. */
const INJECT_FOOT: Record<BtwInjectDisplay, { label: string; action?: string }> = {
	pending: { label: BTW_INJECT_LABEL, action: "Send" },
	sending: { label: "Sending…" },
	sent: { label: BTW_INJECTED_LABEL },
	failed: { label: BTW_INJECT_LABEL, action: "Retry" },
};

/**
 * The `<inject>` block of an answer: the steering prompt the main session receives, behind a
 * rail that is pink while it can still be sent and green once sent (`➤` on each line). Both
 * states take the same rows and text column, so sending recolours the block in place.
 */
const BtwInjectBlock: Component<{
	text: string;
	display: BtwInjectDisplay;
	failure?: string;
	/** Present while the block can be sent. */
	onSend?: () => void;
}> = (props) => {
	const foot = () => INJECT_FOOT[props.display];
	return (
		<div class="btw-inject" data-state={props.display}>
			<div class="btw-inject-body">
				<For each={props.text.split("\n")}>
					{(line) => (
						<div class="btw-inject-line">
							<span class="btw-inject-mark" aria-hidden="true">
								{props.display === "sent" ? "➤" : ""}
							</span>
							<span class="btw-inject-text">{line}</span>
						</div>
					)}
				</For>
			</div>
			<div class="btw-inject-foot">
				<span class="btw-inject-label">{foot().label}</span>
				<Show when={foot().action && props.onSend}>
					<button
						type="button"
						class="btw-action btw-inject-send"
						title="Send to the main session (Alt+I)"
						onClick={() => props.onSend?.()}
					>
						{foot().action}
					</button>
				</Show>
			</div>
			<Show when={props.display === "failed" && props.failure}>
				{(reason) => (
					<div class="msg-notice" role="alert">
						Not sent: {reason()}
					</div>
				)}
			</Show>
		</div>
	);
};

/** An answer around its `<inject>` block: prose, the railed block, prose. */
export const BtwInjectAnswer: Component<{
	parts: BtwInjectParts;
	display: BtwInjectDisplay;
	failure?: string;
	onSend?: () => void;
}> = (props) => (
	<>
		<Show when={props.parts.before.trim()}>{(prose) => <Markdown src={prose()} />}</Show>
		<BtwInjectBlock
			text={formatBtwInjectText(props.parts.inject)}
			display={props.display}
			failure={props.failure}
			onSend={props.onSend}
		/>
		<Show when={props.parts.after.trim()}>{(prose) => <Markdown src={prose()} />}</Show>
	</>
);

export const BtwTurn: Component<{
	question: string;
	answer: string;
	status: string;
	error?: string;
	streaming?: boolean;
	/** The turn's steering prompt state; absent for a turn with none (its answer is plain prose). */
	inject?: BtwInjectDisplay;
	failure?: string;
	onSend?: () => void;
}> = (props) => {
	// An unclosed block is prose in a finished answer.
	const parts = createMemo(() => {
		const split = props.inject ? splitBtwInject(props.answer) : undefined;
		return split && (split.closed || props.streaming) ? split : undefined;
	});
	return (
		<article class="btw-turn">
			<div class="btw-question">{props.question || "(empty question)"}</div>
			<div class="btw-meta">{btwStatusLabel(props.status)}</div>
			<Show when={props.answer || props.streaming}>
				<div class="btw-reply">
					<Show
						when={parts()}
						fallback={
							<Show when={props.streaming} fallback={<Markdown src={props.answer} />}>
								{/* Frozen blocks render once; only the open block re-renders per flush. */}
								<StreamingBlock
									block={{
										get text() {
											return props.answer;
										},
									}}
								/>
							</Show>
						}
					>
						{(split) => (
							<BtwInjectAnswer
								parts={split()}
								display={props.inject!}
								failure={props.failure}
								onSend={props.onSend}
							/>
						)}
					</Show>
					<Show when={props.streaming}>
						<span class="btw-cursor" aria-hidden="true" />
					</Show>
				</div>
			</Show>
			<Show when={props.error}>{(err) => <div class="msg-notice">{err()}</div>}</Show>
		</article>
	);
};
