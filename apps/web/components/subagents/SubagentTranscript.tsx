import { createEffect, onCleanup, Show, type Component } from "solid-js";
import {
	holdSubagentTranscript,
	subagentTranscript,
	syncSubagentTranscript,
} from "../../store/subagents";
import { state } from "../../state";
import { ShellVizSubagentContext } from "../chat/tools/ShellVisualizer";
import { TranscriptStream } from "../chat/transcript/TranscriptStream";

/**
 * Live transcript of one agent, drawn with the main chat's own cards. Fills
 * its parent and holds the scroller: it pins to the live edge, with a
 * jump-to-live control once the user scrolls away.
 */
export const SubagentTranscript: Component<{ id: string }> = (props) => {
	// While mounted the store keeps this agent's transcript; once closed it is among the few retained.
	createEffect(() => onCleanup(holdSubagentTranscript(props.id)));
	createEffect(() => syncSubagentTranscript(props.id));
	const transcript = () => subagentTranscript(props.id);
	return (
		<ShellVizSubagentContext.Provider value={props.id}>
			<TranscriptStream
				items={transcript().items}
				variant="agent"
				class="subagent-transcript"
				embedSession={state.currentWorkspaceId || undefined}
			>
				<Show when={transcript().loading}>
					<p class="subagent-transcript-status">Loading transcript…</p>
				</Show>
				<Show when={transcript().error}>
					{(error) => (
						<p class="subagent-transcript-error" role="alert">
							{error()}
						</p>
					)}
				</Show>
			</TranscriptStream>
		</ShellVizSubagentContext.Provider>
	);
};
