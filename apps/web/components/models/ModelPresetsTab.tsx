import {
	createEffect,
	createMemo,
	createSignal,
	For,
	on,
	Show,
	type Component,
	type JSX,
} from "solid-js";
import type { ModelPresetDetail } from "#lib/wire/protocol";
import { state } from "../../state";
import {
	applyModelPreset,
	clearModelPreset,
	deleteModelPreset,
	presetNameError,
	saveModelPreset,
	updateModelPreset,
} from "../../store/models";
import { ArrowLeftIcon, PlusIcon, TrashIcon, WarningIcon } from "../ui/icons";
import {
	presetEditsSummary,
	presetSourceLabel,
	presetLockReason,
	presetRoleRows,
	type ModelDialogPane,
} from "../../usage/model-roles";

/** Focus `id` once the DOM has re-rendered; inline editors unmount the control that held focus. */
function focusSoon(id: string): void {
	queueMicrotask(() => document.getElementById(id)?.focus());
}

/** A hover reason on a control that is disabled (a disabled button swallows its own tooltip). */
const Tip: Component<{ reason: string | undefined; children: JSX.Element }> = (props) => (
	<span class="model-dialog-tip" title={props.reason}>
		{props.children}
	</span>
);

/** Escape cancels an inline editor without closing the dialog (Modal skips `data-inline-escape` targets). */
const cancelOnEscape = (cancel: () => void) => (e: KeyboardEvent) => {
	if (e.key !== "Escape") return;
	e.preventDefault();
	e.stopPropagation();
	cancel();
};

/**
 * Presets tab: every saved preset in a sidebar (active badge on the one the session is on,
 * edited badge while it holds unsaved edits to it, source badge, warning for a malformed one,
 * inline delete confirm, inline save field) and the selected preset's read-only roles on the
 * right, with Activate and Update from current roles. On the session's own preset those read
 * Drop edits and Save edits while it is edited, and Leave preset switches to the configured roles.
 */
export const ModelPresetsTab: Component<{
	pane: ModelDialogPane;
	onPane: (pane: ModelDialogPane) => void;
	onClose: () => void;
}> = (props) => {
	const [selected, setSelected] = createSignal<string | undefined>();
	const [confirmDelete, setConfirmDelete] = createSignal<string | undefined>();
	const [confirmUpdate, setConfirmUpdate] = createSignal(false);
	const [busy, setBusy] = createSignal(false);
	const [saving, setSaving] = createSignal(false);
	const [name, setName] = createSignal("");
	const [saveError, setSaveError] = createSignal<string | undefined>();

	const presets = createMemo(() =>
		[...(state.modelPresetDetails ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
	);
	// The preset the session is on, edited or not; a session that predates `current` reports only
	// `active`, and cannot leave a preset.
	const active = (): string | undefined =>
		state.modelPresets?.current ?? state.modelPresets?.active;
	const edited = (): boolean => state.modelPresets?.edited === true;
	const current = createMemo<ModelPresetDetail | undefined>(() => {
		const all = presets();
		return all.find((p) => p.name === selected()) ?? all.find((p) => p.name === active()) ?? all[0];
	});
	const nameError = (): string | undefined =>
		presetNameError(name().trim(), state.modelPresets?.names ?? []);
	const shownError = (): string | undefined =>
		name() === "" ? undefined : (saveError() ?? nameError());

	createEffect(
		on(
			() => current()?.name,
			() => setConfirmUpdate(false),
			{ defer: true },
		),
	);

	const select = (preset: ModelPresetDetail): void => {
		setSelected(preset.name);
		props.onPane("detail");
	};

	const remove = async (preset: ModelPresetDetail): Promise<void> => {
		setBusy(true);
		const deleted = await deleteModelPreset(preset.name);
		setBusy(false);
		setConfirmDelete(undefined);
		focusSoon(deleted ? "model-preset-save-open" : `model-preset-trash-${preset.name}`);
	};

	const cancelDelete = (preset: ModelPresetDetail): void => {
		setConfirmDelete(undefined);
		focusSoon(`model-preset-trash-${preset.name}`);
	};

	const activate = async (preset: ModelPresetDetail): Promise<void> => {
		setBusy(true);
		const ok = await applyModelPreset(preset.name);
		setBusy(false);
		if (ok) props.onClose();
	};

	const update = async (preset: ModelPresetDetail): Promise<void> => {
		setBusy(true);
		const ok = await updateModelPreset(preset.name);
		setBusy(false);
		if (ok) setConfirmUpdate(false);
	};

	const leave = async (): Promise<void> => {
		setBusy(true);
		const ok = await clearModelPreset();
		setBusy(false);
		if (ok) props.onClose();
	};

	const openSave = (): void => {
		setSaving(true);
		focusSoon("model-preset-name");
	};
	const cancelSave = (): void => {
		setSaving(false);
		setName("");
		setSaveError(undefined);
		focusSoon("model-preset-save-open");
	};
	const submitSave = async (e: SubmitEvent): Promise<void> => {
		e.preventDefault();
		const value = name().trim();
		if (nameError() !== undefined || busy()) return;
		setBusy(true);
		const error = await saveModelPreset(value);
		setBusy(false);
		if (error !== undefined) {
			setSaveError(error);
			return;
		}
		setSelected(value);
		setSaving(false);
		setName("");
		focusSoon("model-preset-save-open");
	};

	return (
		<div class="model-dialog-split" data-pane={props.pane}>
			<div class="model-dialog-side">
				<ul class="model-dialog-list" aria-label="Presets">
					<For each={presets()}>
						{(preset) => {
							const deleteReason = (): string | undefined => presetLockReason(preset, "delete");
							return (
								<li
									class="model-dialog-row"
									classList={{ selected: current()?.name === preset.name }}
								>
									<Show
										when={confirmDelete() === preset.name}
										fallback={
											<>
												<button
													type="button"
													class="model-dialog-row-main"
													aria-current={current()?.name === preset.name ? "true" : undefined}
													onClick={() => select(preset)}
												>
													<span class="model-dialog-row-name">{preset.name}</span>
													<Show when={preset.name === active()}>
														<span class="picker-chip">active</span>
														<Show when={edited()}>
															<span class="picker-chip">edited</span>
														</Show>
													</Show>
													<Show when={presetSourceLabel(preset)}>
														{(label) => (
															<span class="picker-chip" title={presetLockReason(preset, "delete")}>
																{label()}
															</span>
														)}
													</Show>
													<Show when={preset.invalid}>
														{(reason) => (
															<span class="model-dialog-warn" title={reason()}>
																<WarningIcon />
																<span class="visually-hidden">Malformed preset</span>
															</span>
														)}
													</Show>
												</button>
												<Tip reason={deleteReason()}>
													<button
														type="button"
														id={`model-preset-trash-${preset.name}`}
														class="model-dialog-icon-btn"
														aria-label={`Delete preset ${preset.name}`}
														disabled={deleteReason() !== undefined || busy()}
														onClick={() => {
															setConfirmDelete(preset.name);
															focusSoon(`model-preset-delete-cancel-${preset.name}`);
														}}
													>
														<TrashIcon />
													</button>
												</Tip>
											</>
										}
									>
										<div
											class="model-dialog-confirm"
											role="group"
											aria-label={`Delete preset ${preset.name}`}
											data-inline-escape
											onKeyDown={cancelOnEscape(() => cancelDelete(preset))}
										>
											<span class="model-dialog-confirm-text">Delete "{preset.name}"?</span>
											<button
												type="button"
												class="settings-control-btn model-dialog-danger"
												disabled={busy()}
												onClick={() => void remove(preset)}
											>
												Delete
											</button>
											<button
												type="button"
												id={`model-preset-delete-cancel-${preset.name}`}
												class="settings-control-btn"
												onClick={() => cancelDelete(preset)}
											>
												Cancel
											</button>
										</div>
									</Show>
								</li>
							);
						}}
					</For>
				</ul>
				<div class="model-dialog-side-foot">
					<Show
						when={saving()}
						fallback={
							<button
								type="button"
								id="model-preset-save-open"
								class="settings-control-btn model-dialog-save-open"
								onClick={openSave}
							>
								<PlusIcon /> Save preset
							</button>
						}
					>
						<form
							class="model-dialog-save"
							data-inline-escape
							onSubmit={(e) => void submitSave(e)}
							onKeyDown={cancelOnEscape(cancelSave)}
						>
							<input
								id="model-preset-name"
								class="picker-filter"
								type="text"
								placeholder="Preset name"
								aria-label="Preset name"
								aria-invalid={shownError() !== undefined}
								aria-describedby="model-preset-name-error"
								autocomplete="off"
								spellcheck={false}
								value={name()}
								onInput={(e) => {
									setName(e.currentTarget.value);
									setSaveError(undefined);
								}}
							/>
							<p id="model-preset-name-error" class="model-dialog-error" role="alert">
								{shownError()}
							</p>
							<div class="model-dialog-actions">
								<button
									type="submit"
									class="settings-control-btn"
									disabled={nameError() !== undefined || busy()}
								>
									Save
								</button>
								<button type="button" class="settings-control-btn" onClick={cancelSave}>
									Cancel
								</button>
							</div>
						</form>
					</Show>
				</div>
			</div>
			<section class="model-dialog-detail" aria-label="Preset detail">
				<button
					type="button"
					class="picker-back model-dialog-back"
					onClick={() => props.onPane("list")}
				>
					<ArrowLeftIcon /> Back
				</button>
				<Show
					when={current()}
					fallback={
						<div class="model-dialog-empty">
							<Show
								when={state.modelPresetDetails !== undefined}
								fallback={<p class="picker-detail">Loading presets...</p>}
							>
								<p class="model-dialog-empty-title">No presets yet</p>
								<p class="picker-detail">
									A preset saves your current model roles and default thinking level under a name,
									so you can switch the whole setup in one step. Use Save preset to snapshot the
									roles as they are now. While a session is on a preset, its role edits stay in that
									session until you save the preset.
								</p>
							</Show>
						</div>
					}
				>
					{(preset) => {
						const isActive = (): boolean => preset().name === active();
						// Switching to the preset drops the session's edits; saving it keeps them.
						const isEdited = (): boolean => isActive() && edited();
						const updateReason = (): string | undefined => presetLockReason(preset(), "update");
						const activateReason = (): string | undefined =>
							preset().invalid !== undefined
								? "This preset is malformed and cannot be activated."
								: undefined;
						const rows = createMemo(() =>
							presetRoleRows(preset(), state.modelRoleCatalog ?? [], !isActive() || isEdited()),
						);
						return (
							<>
								<header class="model-dialog-detail-head">
									<h3 class="model-dialog-detail-title">{preset().name}</h3>
									<Show when={isActive()}>
										<span class="picker-chip">active</span>
									</Show>
									<Show when={isEdited()}>
										<span class="picker-chip">edited</span>
									</Show>
									<Show when={presetSourceLabel(preset())}>
										{(label) => <span class="picker-chip">{label()}</span>}
									</Show>
								</header>
								<Show when={preset().invalid === undefined}>
									<p class="picker-detail">
										Default thinking: {preset().defaultThinkingLevel ?? "inherit"}
									</p>
								</Show>
								<Show when={preset().name === state.modelPresets?.startup}>
									<p class="picker-detail">New sessions start on this preset.</p>
								</Show>
								<Show when={isEdited()}>
									<p class="picker-detail">
										This session has unsaved edits to the preset
										<Show when={state.modelPresetEdits}>
											{(edits) => (
												<>: {presetEditsSummary(edits(), state.modelRoleCatalog ?? [])}</>
											)}
										</Show>
										. Save edits writes them into the preset; Drop edits switches back to it as
										saved.
									</p>
								</Show>
								<div class="model-dialog-actions">
									<Tip reason={activateReason()}>
										<button
											type="button"
											class="settings-control-btn model-dialog-primary"
											disabled={
												(isActive() && !isEdited()) || preset().invalid !== undefined || busy()
											}
											title={
												isEdited()
													? "Switch back to the preset as saved, dropping this session's edits."
													: undefined
											}
											onClick={() => void activate(preset())}
										>
											{isEdited() ? "Drop edits" : isActive() ? "Active" : "Activate"}
										</button>
									</Tip>
									<Show when={isActive() && state.modelPresets?.current !== undefined}>
										<button
											type="button"
											class="settings-control-btn"
											disabled={busy()}
											title="Switch this session to the configured role models; new sessions start on no preset."
											onClick={() => void leave()}
										>
											Leave preset
										</button>
									</Show>
									<Show
										when={confirmUpdate()}
										fallback={
											<Tip reason={updateReason()}>
												<button
													type="button"
													class="settings-control-btn"
													disabled={updateReason() !== undefined || busy()}
													onClick={() => {
														setConfirmUpdate(true);
														focusSoon("model-preset-update-cancel");
													}}
												>
													{isEdited() ? "Save edits" : "Update from current roles"}
												</button>
											</Tip>
										}
									>
										<div
											class="model-dialog-confirm"
											role="group"
											aria-label="Update preset"
											data-inline-escape
											onKeyDown={cancelOnEscape(() => {
												setConfirmUpdate(false);
											})}
										>
											<span class="model-dialog-confirm-text">
												{isEdited()
													? `Save this session's edits into "${preset().name}"?`
													: `Overwrite "${preset().name}" with the current roles?`}
											</span>
											<button
												type="button"
												class="settings-control-btn model-dialog-danger"
												disabled={busy()}
												onClick={() => void update(preset())}
											>
												Update
											</button>
											<button
												type="button"
												id="model-preset-update-cancel"
												class="settings-control-btn"
												onClick={() => setConfirmUpdate(false)}
											>
												Cancel
											</button>
										</div>
									</Show>
								</div>
								{/* Disabled buttons never fire touch events, so the lock reasons that
								    otherwise live in the Tip tooltips print here on touch. */}
								<For
									each={[
										activateReason(),
										updateReason(),
										presetLockReason(preset(), "delete"),
									].filter((reason) => reason !== undefined)}
								>
									{(reason) => <p class="picker-detail model-dialog-touch-reason">{reason}</p>}
								</For>
								<Show
									when={preset().invalid}
									fallback={
										<ul class="model-dialog-role-list" aria-label="Preset roles">
											<For each={rows()}>
												{(row) => (
													<li class="model-dialog-role-row">
														<span class="model-dialog-role-name">{row.label}</span>
														<Show
															when={row.model}
															fallback={<span class="model-dialog-role-model">unset</span>}
														>
															{(model) => (
																<>
																	<span class="model-dialog-role-model">{model()}</span>
																	<span class="picker-detail">
																		thinking {row.level ?? "inherit"}
																	</span>
																</>
															)}
														</Show>
														<Show when={row.current}>
															{(live) => <span class="model-dialog-diff">current: {live()}</span>}
														</Show>
													</li>
												)}
											</For>
										</ul>
									}
								>
									{(reason) => (
										<p class="model-dialog-invalid" role="alert">
											<WarningIcon /> {reason()}
										</p>
									)}
								</Show>
							</>
						);
					}}
				</Show>
			</section>
		</div>
	);
};
