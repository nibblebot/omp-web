import { createMemo, Show, type Component } from "solid-js";
import { BTW_INJECT_TYPE, type CustomMessageItem } from "../../../../store/slices/custom-message";
import { Card } from "../../../ui/Card";
import { PackageIcon } from "../../../ui/icons";
import { createLazyOpen } from "../../../ui/lazy-open";
import { Markdown } from "../../../ui/Markdown";

/** Text past either limit folds behind the card's header, its Markdown parsed on first open. */
const FOLD_LINES = 20;
const FOLD_CHARS = 2000;

/**
 * Custom message card: a displayable message an extension (`pi.sendMessage` with
 * `display: true`) or the session itself added to the transcript, with no card of
 * its own. Its type is the label and its text renders as sanitized Markdown, as
 * the TUI's custom message box shows it; a long text folds until opened. A
 * message kept out of the model's context (`excludeFromContext`, SDK 19.0.0) is
 * dimmed and says so. A `/btw` steering prompt (`btw-inject`, SDK 19.8.2) is
 * labelled `btw → main`, as the TUI draws it, never with its raw type.
 */
export const CustomMessageCard: Component<{ item: CustomMessageItem }> = (props) => {
	const lines = createMemo(() => props.item.text.split("\n").length);
	const folded = () => props.item.text.length > FOLD_CHARS || lines() > FOLD_LINES;
	const { opened, onToggle, onClick } = createLazyOpen(false);
	const btw = () => props.item.customType === BTW_INJECT_TYPE;
	return (
		<Card
			class="custom-message-card"
			classList={{ dimmed: props.item.excludedFromContext, "custom-message-btw": btw() }}
			collapsible={folded()}
			onToggle={onToggle}
			onClick={onClick}
			header={
				<>
					<Show when={!btw()}>
						<PackageIcon class="custom-message-icon" />
					</Show>
					<span class="custom-message-type">{btw() ? "btw → main" : props.item.customType}</span>
					<Show when={folded()}>
						<span class="custom-message-size">
							{lines()} {lines() === 1 ? "line" : "lines"}
						</span>
					</Show>
					<Show when={props.item.excludedFromContext}>
						<span
							class="custom-message-excluded"
							title="Shown and saved in the session, never sent to the model"
						>
							not sent to the model
						</span>
					</Show>
				</>
			}
		>
			<Show when={props.item.text.trim() !== "" && (!folded() || opened())}>
				<Markdown src={props.item.text} class="custom-message-text" />
			</Show>
		</Card>
	);
};
