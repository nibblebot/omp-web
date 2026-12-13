import { Show, type Component } from "solid-js";
import type { SamplingParameter } from "#lib/wire/protocol";
import { acceptsSamplingValue, SAMPLING_PARAMETER_LABELS } from "#lib/wire/sampling";
import { createNumberDraft } from "../../../prefs/number-draft";
import { call } from "../../../state";
import { reportError } from "../../../store/toasts";

/**
 * One session-scoped `/sampling` override: a number typed against the SDK's
 * acceptance rule, with the effective value as its placeholder and a Default
 * action that clears the override (the saved setting applies again). Values are
 * validated here and again by the session method, so a refused value never
 * reaches the SDK.
 */
export const SamplingField: Component<{
	parameter: SamplingParameter;
	label: string;
	/** The session override; undefined follows the saved default. */
	value: number | undefined;
	/** The effective value on the next request, shown as the placeholder. */
	effective: number | undefined;
	disabled?: boolean;
}> = (props) => {
	const write = (value: number | null): void => {
		void call("setSamplingOverride", [props.parameter, value]).catch(reportError);
	};
	const typed = createNumberDraft({
		current: () => props.value,
		range: () => undefined,
		accepts: (value) => acceptsSamplingValue(props.parameter, value),
		write,
	});
	const commit = (raw: string): void => {
		typed.setDraft(raw);
		typed.commit();
	};

	return (
		<span class="settings-sampling-field">
			<input
				type="number"
				class="settings-sampling-input"
				aria-label={props.label}
				aria-invalid={typed.invalid() || undefined}
				title={
					typed.invalid()
						? `${props.label} expects ${SAMPLING_PARAMETER_LABELS[props.parameter].description}`
						: undefined
				}
				value={typed.draft()}
				placeholder={props.effective === undefined ? "default" : String(props.effective)}
				step={props.parameter === "topK" ? 1 : props.parameter === "topP" ? 0.05 : 0.1}
				min={0}
				disabled={props.disabled}
				onInput={(e) => typed.setDraft(e.currentTarget.value)}
				onBlur={(e) => commit(e.currentTarget.value)}
				onKeyDown={(e) => {
					if (e.key === "Enter") commit(e.currentTarget.value);
				}}
			/>
			<Show when={props.value !== undefined}>
				<button
					type="button"
					class="settings-sampling-reset"
					title="Clear this override and use the saved default"
					onClick={() => write(null)}
				>
					Default
				</button>
			</Show>
		</span>
	);
};
