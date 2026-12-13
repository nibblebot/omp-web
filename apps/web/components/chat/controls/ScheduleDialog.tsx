import { createSignal, For, onMount, Show, type Component } from "solid-js";
import type { ScheduledPromptDto } from "#lib/wire/protocol";
import { createNow } from "../../../activities/clock";
import { createVisibleInterval } from "../../../page-visibility";
import {
	cancelScheduledPrompt,
	loadScheduledPrompts,
	scheduleCancelText,
	scheduledPromptRow,
} from "../../../store/schedule-secrets";
import { ConfirmButton } from "../../ui/ConfirmButton";
import { Modal } from "../../ui/Modal";

/**
 * `/schedule`: the prompts the terminal UI scheduled for this session, when each
 * sends, and a two-click cancel per row. Scheduling a new prompt stays a terminal
 * command; this dialog lists and cancels, as the web's `/schedule` route promises.
 * Countdowns tick against the session clock the answer carried, so browser clock
 * skew never misstates when a prompt sends.
 */
export const ScheduleDialog: Component<{ onClose: () => void }> = (props) => {
	const clock = createNow();
	const [skew, setSkew] = createSignal(0);
	const [prompts, setPrompts] = createSignal<ScheduledPromptDto[]>([]);
	const [loading, setLoading] = createSignal(true);
	const [error, setError] = createSignal<string | null>(null);
	const [reply, setReply] = createSignal<string | null>(null);
	const [busy, setBusy] = createSignal(false);

	const sessionNow = () => clock() + skew();

	const load = async (first: boolean): Promise<void> => {
		if (first) setLoading(true);
		try {
			const answer = await loadScheduledPrompts();
			setSkew(answer.now - Date.now());
			setPrompts(answer.prompts);
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setLoading(false);
		}
	};

	onMount(() => void load(true));
	// A prompt that sends while the dialog is open leaves the list without a frame of its own;
	// refresh while the tab is visible (the clock helper stops this while it is hidden).
	createVisibleInterval(() => {
		if (!busy()) void load(false);
	}, 15_000);

	const cancel = async (target: number | "all"): Promise<void> => {
		setBusy(true);
		setReply(null);
		try {
			const result = await cancelScheduledPrompt(target);
			setReply(scheduleCancelText(result.cancelled, target));
			await load(false);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Modal title="Scheduled prompts" class="schedule-dialog" onClose={props.onClose}>
			<Show when={error()}>
				{(message) => (
					<div class="msg-notice" role="alert">
						{message()}
					</div>
				)}
			</Show>
			<Show when={reply()}>
				{(message) => (
					<div class="msg-notice" role="status">
						{message()}
					</div>
				)}
			</Show>
			<Show when={loading()}>
				<div class="schedule-empty">Loading scheduled prompts…</div>
			</Show>
			<Show when={!loading() && prompts().length === 0}>
				<div class="schedule-empty">
					No scheduled prompts. Schedule one in the terminal with /schedule
					&lt;2h30m|14:05|reset&gt; &lt;prompt&gt;.
				</div>
			</Show>
			<Show when={!loading() && prompts().length > 0}>
				<div class="schedule-list">
					<For each={prompts()}>
						{(prompt) => {
							const row = () => scheduledPromptRow(prompt, sessionNow());
							return (
								<div class="schedule-row">
									<div class="schedule-row-head">
										<span class="picker-label">#{row().id}</span>
										<span class="picker-detail">{row().when}</span>
									</div>
									<div class="schedule-row-preview">{row().preview}</div>
									<ConfirmButton
										class="settings-control-btn"
										label="Cancel"
										confirmLabel="Confirm cancel"
										disabled={busy()}
										onConfirm={() => void cancel(prompt.id)}
									/>
								</div>
							);
						}}
					</For>
				</div>
				<div class="schedule-actions">
					<Show when={prompts().length > 1}>
						<ConfirmButton
							class="settings-control-btn"
							label="Cancel all"
							confirmLabel="Confirm cancel all"
							disabled={busy()}
							onConfirm={() => void cancel("all")}
						/>
					</Show>
				</div>
			</Show>
			<p class="picker-detail">
				Scheduled prompts are kept across restarts and sent as a normal user turn when due.
			</p>
		</Modal>
	);
};
