import { createSignal, Show, type Component } from "solid-js";
import type { ChatItem } from "../../../../state";
import { downloadHandoffBrief } from "../../../../store/downloads";

/** A notice longer than either limit collapses behind a disclosure (CMD-09). */
const COLLAPSE_LINES = 6;
const COLLAPSE_CHARS = 400;

/**
 * Notice card. A forwarded command's echo row carries its name; its reply renders
 * attached under that echo (`msg-notice-reply`) without repeating the name. A long
 * reply collapses to its first line behind a disclosure. A notice that saved a
 * file (`download`) offers it as a download through the session, never by path.
 */
export const NoticeCard: Component<{ item: Extract<ChatItem, { kind: "notice" }> }> = (props) => {
	const [saving, setSaving] = createSignal(false);
	const saveBrief = async (): Promise<void> => {
		if (saving()) return;
		setSaving(true);
		try {
			await downloadHandoffBrief();
		} finally {
			setSaving(false);
		}
	};
	return (
		<div
			class="msg-notice"
			classList={{
				"msg-notice-echo": props.item.level === "echo",
				"msg-notice-reply": props.item.command !== undefined,
			}}
		>
			<Show
				when={
					props.item.message.length > COLLAPSE_CHARS ||
					props.item.message.split("\n").length > COLLAPSE_LINES
				}
				fallback={props.item.message}
			>
				<details class="msg-notice-long">
					<summary>{(props.item.message.split("\n")[0] ?? "").slice(0, 80)}…</summary>
					<div class="msg-notice-body">{props.item.message}</div>
				</details>
			</Show>
			<Show when={props.item.download === "handoff-brief"}>
				<div class="msg-notice-download">
					<button
						type="button"
						disabled={saving()}
						title="Save the continuation brief this notice names"
						onClick={() => void saveBrief()}
					>
						{saving() ? "Saving…" : "Download brief"}
					</button>
				</div>
			</Show>
		</div>
	);
};
