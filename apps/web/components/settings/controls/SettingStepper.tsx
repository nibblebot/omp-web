import { createEffect, createSignal, on, Show, type Component } from "solid-js";
import {
	inRange,
	numberUnit,
	numericOptionValue,
	optionStep,
	parseNumberInput,
	stepInRange,
	stepNumber,
} from "../../../prefs/setting-controls";
import type { SettingsOption, SettingsRange } from "#lib/wire/protocol";
import { MinusIcon, PlusIcon } from "../../ui/icons";

/**
 * Minus, value, plus. With `options` it walks the option list (`default` is -1)
 * and shows the option label. Without them it is a typed number with a unit
 * taken from the path. Either way it writes a number, never a string.
 *
 * With a `range` the number stays inside it: the buttons stop at the bounds, an
 * unset row steps from the value the SDK uses meanwhile (shown as the placeholder),
 * and typed input outside the range is refused with the field marked invalid, so a
 * value the SDK would reject never leaves the page.
 *
 * A step shows its result at once, so rapid clicks step from each other; the
 * model value takes over again when it changes.
 */
export const SettingStepper: Component<{
	label: string;
	path: string;
	/** Stored value; a number, or a string form of one. */
	value: unknown;
	options?: SettingsOption[];
	range?: SettingsRange;
	disabled?: boolean;
	/** Resolves true when the write is applied, false when it failed; a failure reverts the step. */
	onChange: (value: number) => Promise<boolean>;
}> = (props) => {
	const stored = (): number | undefined =>
		typeof props.value === "number" ? props.value : numericOptionValue(String(props.value ?? ""));
	const [pending, setPending] = createSignal<number | undefined>(undefined);
	createEffect(
		on(
			() => props.value,
			() => setPending(undefined),
			{ defer: true },
		),
	);
	const current = () => pending() ?? stored();
	// The latest write owns the pending value: an older failure must not undo a newer step.
	let latestWrite = 0;
	const write = (value: number) => {
		const id = ++latestWrite;
		setPending(value);
		void props.onChange(value).then((ok) => {
			if (!ok && id === latestWrite) setPending(undefined);
		});
	};

	const step = () => {
		const n = current();
		if (n === undefined || !props.options) return undefined;
		return optionStep(props.options, n);
	};
	const stepTo = (direction: -1 | 1) => {
		const n = current();
		if (props.range) {
			const next = stepInRange(n, direction, props.range);
			if (next !== undefined) write(next);
			return;
		}
		if (n === undefined) return;
		if (props.options) {
			const target = direction < 0 ? step()?.previous : step()?.next;
			if (target) write(numericOptionValue(target.value)!);
			return;
		}
		write(stepNumber(n, direction));
	};
	const atEdge = (direction: -1 | 1) => {
		if (props.range) return stepInRange(current(), direction, props.range) === undefined;
		if (props.options) {
			return direction < 0 ? !step()?.previous : !step()?.next;
		}
		return false;
	};

	const unit = () => numberUnit(props.path);
	const [draft, setDraft] = createSignal("");
	const [invalid, setInvalid] = createSignal(false);
	createEffect(() => setDraft(current() === undefined ? "" : String(current())));
	const commitDraft = () => {
		const n = parseNumberInput(draft());
		if (n === undefined || n === current()) {
			setInvalid(false);
			setDraft(current() === undefined ? "" : String(current()));
			return;
		}
		if (props.range && !inRange(n, props.range)) {
			setInvalid(true);
			return;
		}
		setInvalid(false);
		write(n);
	};
	const rangeNote = () =>
		props.range
			? `${props.range.minExclusive ? "above" : "from"} ${props.range.min}, up to ${props.range.max}`
			: undefined;

	return (
		<span class="settings-stepper" classList={{ typed: !props.options }}>
			<button
				type="button"
				class="settings-stepper-btn"
				aria-label={`Decrease ${props.label}`}
				disabled={props.disabled || (current() === undefined && !props.range) || atEdge(-1)}
				onClick={() => stepTo(-1)}
			>
				<MinusIcon />
			</button>
			<Show
				when={props.options}
				fallback={
					<span class="settings-stepper-number">
						<input
							type="number"
							aria-label={props.label}
							value={draft()}
							placeholder={props.range?.placeholder}
							min={props.range?.min}
							max={props.range?.max}
							step={props.range?.step}
							title={rangeNote()}
							aria-invalid={invalid() || undefined}
							disabled={props.disabled}
							onInput={(e) => {
								setDraft(e.currentTarget.value);
								setInvalid(false);
							}}
							onChange={commitDraft}
						/>
						<Show when={unit()}>
							<span class="settings-stepper-unit">{unit()}</span>
						</Show>
					</span>
				}
			>
				<span class="settings-stepper-value" aria-live="polite">
					{step()?.text ?? String(props.value ?? "")}
				</span>
			</Show>
			<button
				type="button"
				class="settings-stepper-btn"
				aria-label={`Increase ${props.label}`}
				disabled={props.disabled || (current() === undefined && !props.range) || atEdge(1)}
				onClick={() => stepTo(1)}
			>
				<PlusIcon />
			</button>
		</span>
	);
};
