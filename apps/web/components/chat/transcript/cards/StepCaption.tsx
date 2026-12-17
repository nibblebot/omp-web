import { For, Show, type Component } from "solid-js";
import { stepSummaryKey } from "#lib/wire/protocol";
import { state } from "../../../../state";

/**
 * The one-line captions (`display.stepSummaries`) of the tool-calling steps that end at the card above,
 * each in plain English under the step's last call. `steps` are the `timestamp`s of the steps' assistant
 * messages (chat/step-captions.ts); a step whose caption has not arrived (or the session wrote none) draws nothing.
 */
export const StepCaption: Component<{ steps: readonly number[] | undefined }> = (props) => (
	<For each={props.steps}>
		{(timestamp) => (
			<Show when={state.stepSummaries[stepSummaryKey(timestamp)]}>
				{(caption) => (
					<div class="step-caption" title="Step summary">
						{caption()}
					</div>
				)}
			</Show>
		)}
	</For>
);
