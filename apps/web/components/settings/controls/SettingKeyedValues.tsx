import { createSignal, createUniqueId, For, Show, type Component } from "solid-js";
import { keyedEntries, withKeyedEntry, withoutKeyedEntry } from "../../../prefs/setting-controls";
import type { SettingsOption } from "#lib/wire/protocol";
import { PlusIcon, XIcon } from "../../ui/icons";

/**
 * A record of name to value strings edited as rows (per-agent prewalk is one): the name,
 * a value field, and a remove button per entry, then an add line. Names suggest from
 * `keySuggestions` (names already listed drop out) and values from `valueOptions`, but both
 * fields take any text, so a model pattern or a user-defined agent works. Each change
 * commits the whole record at once; a blank or repeated name and a blank value are refused
 * inline, so nothing the session would reject leaves the page. The same control serves
 * any record of this shape.
 */
export const SettingKeyedValues: Component<{
	label: string;
	value: unknown;
	keyLabel: string;
	keySuggestions: string[];
	valueLabel: string;
	valuePlaceholder: string;
	valueOptions: SettingsOption[];
	disabled?: boolean;
	onCommit: (value: Record<string, string>) => void;
}> = (props) => {
	const id = createUniqueId();
	const record = () => Object.fromEntries(keyedEntries(props.value));
	const names = () => keyedEntries(props.value).map(([name]) => name);
	const [error, setError] = createSignal("");
	const [newName, setNewName] = createSignal("");
	const [newValue, setNewValue] = createSignal("");
	const suggestions = () => props.keySuggestions.filter((name) => !names().includes(name));

	const commitEdit = (name: string, raw: string, input: HTMLInputElement) => {
		if (raw.trim() === (record()[name] ?? "")) {
			setError("");
			input.value = record()[name] ?? "";
			return;
		}
		const result = withKeyedEntry(record(), name, raw, name);
		if (!result.ok) {
			setError(result.error);
			input.value = record()[name] ?? "";
			return;
		}
		setError("");
		props.onCommit(result.record);
	};
	const add = () => {
		const result = withKeyedEntry(record(), newName(), newValue());
		if (!result.ok) {
			setError(result.error);
			return;
		}
		setError("");
		props.onCommit(result.record);
		setNewName("");
		setNewValue("");
	};

	return (
		<span class="settings-keyed-values" role="group" aria-label={props.label}>
			<Show when={names().length > 0}>
				<ul class="settings-keyed-list">
					<For each={names()}>
						{(name) => (
							<li class="settings-keyed-row">
								<span class="settings-keyed-name" title={name}>
									{name}
								</span>
								<input
									class="settings-text-input"
									aria-label={`${props.valueLabel} for ${name}`}
									list={`${id}-values`}
									placeholder={props.valuePlaceholder}
									value={record()[name] ?? ""}
									disabled={props.disabled}
									spellcheck={false}
									autocomplete="off"
									onChange={(e) => commitEdit(name, e.currentTarget.value, e.currentTarget)}
								/>
								<button
									type="button"
									class="settings-reset"
									aria-label={`Remove ${name}`}
									title={`Remove ${name}`}
									disabled={props.disabled}
									onClick={() => {
										setError("");
										props.onCommit(withoutKeyedEntry(record(), name));
									}}
								>
									<XIcon />
								</button>
							</li>
						)}
					</For>
				</ul>
			</Show>
			<span class="settings-keyed-add">
				<input
					class="settings-text-input settings-keyed-new-name"
					aria-label={`New ${props.keyLabel.toLowerCase()} name`}
					list={`${id}-names`}
					placeholder={props.keyLabel}
					value={newName()}
					disabled={props.disabled}
					spellcheck={false}
					autocomplete="off"
					onInput={(e) => setNewName(e.currentTarget.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter") add();
					}}
				/>
				<input
					class="settings-text-input"
					aria-label={`New ${props.valueLabel.toLowerCase()}`}
					list={`${id}-values`}
					placeholder={props.valuePlaceholder}
					value={newValue()}
					disabled={props.disabled}
					spellcheck={false}
					autocomplete="off"
					onInput={(e) => setNewValue(e.currentTarget.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter") add();
					}}
				/>
				<button
					type="button"
					class="settings-reset"
					aria-label={`Add ${props.keyLabel.toLowerCase()}`}
					title={`Add ${props.keyLabel.toLowerCase()}`}
					disabled={props.disabled}
					onClick={add}
				>
					<PlusIcon />
				</button>
			</span>
			<Show when={error()}>
				<span class="settings-json-error" role="alert">
					{error()}
				</span>
			</Show>
			<datalist id={`${id}-names`}>
				<For each={suggestions()}>{(name) => <option value={name} />}</For>
			</datalist>
			<datalist id={`${id}-values`}>
				<For each={props.valueOptions}>
					{(option) => <option value={option.value} label={option.description ?? option.label} />}
				</For>
			</datalist>
		</span>
	);
};
