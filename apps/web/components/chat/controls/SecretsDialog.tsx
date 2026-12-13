import { createSignal, For, onMount, Show, type Component } from "solid-js";
import type { AddNamedSecretResultDto, SavedSecretDto, SecretsDto } from "#lib/wire/protocol";
import {
	addNamedSecret,
	loadSecrets,
	removeNamedSecret,
	savedSecretLabel,
	secretRemovedText,
	sessionSecretLabel,
} from "../../../store/schedule-secrets";
import { ConfirmButton } from "../../ui/ConfirmButton";
import { Modal } from "../../ui/Modal";

/** A saved secret the add form collided with; the typed value stays only in its form signals until the replace confirm. */
interface ReplaceRequest {
	id: string;
}

function messageOf(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/**
 * `/secrets`: saved secrets (`@s:<id>`) and session-only ones (`#<n>`), storage,
 * the add form whose value field is the only place a secret value is typed, and
 * two-click removal per row. A saved secret's value never comes back from the
 * session, so this dialog can only list references; replacing an existing id asks
 * for a second click before resending the value the user just typed.
 */
export const SecretsDialog: Component<{ onClose: () => void; initialName?: string }> = (props) => {
	const [snapshot, setSnapshot] = createSignal<SecretsDto | null>(null);
	const [loading, setLoading] = createSignal(true);
	const [error, setError] = createSignal<string | null>(null);
	const [reply, setReply] = createSignal<string | null>(null);
	const [busy, setBusy] = createSignal(false);
	const [name, setName] = createSignal(props.initialName ?? "");
	const [value, setValue] = createSignal("");
	const [replace, setReplace] = createSignal<ReplaceRequest | null>(null);

	const load = async (first: boolean): Promise<void> => {
		if (first) setLoading(true);
		try {
			setSnapshot(await loadSecrets());
			setError(null);
		} catch (err) {
			setError(messageOf(err));
		} finally {
			setLoading(false);
		}
	};

	onMount(() => void load(true));

	const clearForm = (): void => {
		setName("");
		setValue("");
		setReplace(null);
	};

	const saved = (result: AddNamedSecretResultDto): void => {
		if (result.status !== "saved") return;
		clearForm();
		const storage = result.encrypted
			? ""
			: " It is stored in agent.db because the OS keychain is unavailable.";
		setReply(
			result.active
				? `Saved ${savedSecretLabel(result.id)}.${storage}`
				: `Saved ${savedSecretLabel(result.id)}, but it could not be activated in this session.${storage}`,
		);
		void load(false);
	};

	const submit = async (overwrite: boolean): Promise<void> => {
		const secretName = name().trim();
		const secretValue = value();
		if (!secretName) {
			setError("Enter a secret name.");
			return;
		}
		if (secretValue.length === 0) {
			setError("A secret value cannot be empty.");
			return;
		}
		setBusy(true);
		setError(null);
		setReply(null);
		try {
			const result = await addNamedSecret(secretName, secretValue, overwrite);
			if (result.status === "exists") {
				setReplace({ id: result.id });
				return;
			}
			saved(result);
		} catch (err) {
			setError(messageOf(err));
		} finally {
			setBusy(false);
		}
	};

	const remove = async (ref: string): Promise<void> => {
		setBusy(true);
		setReply(null);
		try {
			const result = await removeNamedSecret(ref);
			setReply(secretRemovedText(result));
			await load(false);
		} catch (err) {
			setError(messageOf(err));
		} finally {
			setBusy(false);
		}
	};

	const addForm = () => (
		<section class="secrets-add">
			<h3 class="stats-subhead">Add a secret</h3>
			<Show
				when={snapshot()?.canAdd !== false}
				fallback={
					<div class="msg-notice" role="status">
						Secret protection is disabled. Turn on Hide Secrets (secrets.enabled) to add one.
					</div>
				}
			>
				<form
					class="secrets-form"
					onSubmit={(event) => {
						event.preventDefault();
						void submit(false);
					}}
				>
					<label class="secrets-field">
						<span class="picker-label">Name</span>
						<input
							type="text"
							ref={(el) => {
								// `/secrets add <name>` prefills the name; a bare add starts at it.
								if (!props.initialName) queueMicrotask(() => el.focus());
							}}
							value={name()}
							placeholder="e.g. stripe-api-key"
							autocomplete="off"
							spellcheck={false}
							onInput={(event) => {
								setReplace(null);
								setName(event.currentTarget.value);
							}}
						/>
					</label>
					<label class="secrets-field">
						<span class="picker-label">Value</span>
						<input
							type="password"
							ref={(el) => {
								if (props.initialName) queueMicrotask(() => el.focus());
							}}
							value={value()}
							placeholder="Hidden; never shown again"
							autocomplete="new-password"
							spellcheck={false}
							onInput={(event) => {
								setReplace(null);
								setValue(event.currentTarget.value);
							}}
						/>
					</label>
					<button type="submit" class="settings-control-btn" disabled={busy()}>
						Add secret
					</button>
				</form>
				<Show when={replace()}>
					{(request) => (
						<div class="msg-notice" role="alert">
							{savedSecretLabel(request().id)} already exists with a different value.
							<ConfirmButton
								class="settings-control-btn"
								label="Replace"
								confirmLabel="Confirm replace"
								disabled={busy()}
								onConfirm={() => void submit(true)}
							/>
						</div>
					)}
				</Show>
				<p class="picker-detail">
					The value is sent once to the session and stored; it is never shown again here.
				</p>
			</Show>
		</section>
	);

	const savedRow = (secret: SavedSecretDto) => (
		<div class="secrets-row">
			<span class="picker-label">{savedSecretLabel(secret.id)}</span>
			<span class="picker-detail">updated {new Date(secret.updatedAt).toLocaleString()}</span>
			<ConfirmButton
				class="settings-control-btn"
				label="Remove"
				confirmLabel="Confirm remove"
				disabled={busy()}
				onConfirm={() => void remove(secret.id)}
			/>
		</div>
	);

	return (
		<Modal title="Secrets" class="secrets-dialog" onClose={props.onClose}>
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
				<div class="schedule-empty">Loading secrets…</div>
			</Show>
			<Show when={!loading() && snapshot()}>
				{(data) => (
					<>
						<p class="picker-detail">
							Storage: {data().encrypted ? "OS keychain" : "agent.db (OS keychain unavailable)"}.
							Values are never shown again after saving.
						</p>
						<section>
							<h3 class="stats-subhead">Saved secrets</h3>
							<Show when={data().saved.length > 0} fallback={<div class="secrets-empty">None</div>}>
								<For each={data().saved}>{(secret) => savedRow(secret)}</For>
							</Show>
						</section>
						<section>
							<h3 class="stats-subhead">Session-only secrets</h3>
							<Show
								when={data().session.length > 0}
								fallback={<div class="secrets-empty">None</div>}
							>
								<For each={data().session}>
									{(secret) => (
										<div class="secrets-row">
											<span class="picker-label">{sessionSecretLabel(secret.n)}</span>
											<span class="picker-detail">this session only</span>
											<ConfirmButton
												class="settings-control-btn"
												label="Remove"
												confirmLabel="Confirm remove"
												disabled={busy()}
												onConfirm={() => void remove(sessionSecretLabel(secret.n))}
											/>
										</div>
									)}
								</For>
							</Show>
						</section>
					</>
				)}
			</Show>
			{addForm()}
		</Modal>
	);
};
