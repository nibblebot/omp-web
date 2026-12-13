import { autoPending, toggleAutoCompaction } from "../../store/compaction";
import { reportError } from "../../store/toasts";
import { call, setState, state } from "../../state";
import { SamplingField } from "./controls/SamplingField";
import { SettingToggle } from "./controls/SettingToggle";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRowLayout } from "./SettingsRow";

const FAST_MODE_UNSUPPORTED = "Fast mode is not available for the current model.";
const ULTRAFAST_MODE_UNSUPPORTED = "Ultrafast is not available for the current model.";

/**
 * This Session tab body: toggles that act on the attached session through its
 * RPC methods and nothing else. Each one overrides the saved default until
 * the session process restarts, so the descriptions say so. The sheet renders
 * this tab only while a session is attached (the fleet fallback has no live
 * session, so these calls would only error).
 */
export function SessionSettings() {
	return (
		<>
			<SettingsGroup>
				<SettingsRowLayout
					label="Fast Mode"
					description="Priority service tier for this session. Overrides the saved default until the session process restarts."
				>
					<SettingToggle
						label="Fast Mode"
						checked={state.fastModeEnabled && !state.ultrafastModeEnabled}
						onChange={(checked) =>
							void call("setFastMode", [checked])
								.then((supported) => {
									if (supported === false) setState("error", FAST_MODE_UNSUPPORTED);
								})
								.catch(reportError)
						}
					/>
				</SettingsRowLayout>
				<SettingsRowLayout
					label="Ultrafast"
					description="The OpenAI family's Ultrafast tier for this session, above Fast. Overrides the saved default until the session process restarts; unsupported models keep their tier."
				>
					<SettingToggle
						label="Ultrafast"
						checked={state.ultrafastModeEnabled}
						onChange={(checked) =>
							void call("setUltrafastMode", [checked])
								.then((supported) => {
									if (supported === false) setState("error", ULTRAFAST_MODE_UNSUPPORTED);
								})
								.catch(reportError)
						}
					/>
				</SettingsRowLayout>
				<SettingsRowLayout
					label="Auto-Retry"
					description="Retry a failed model request in this session. Overrides the saved default until the session process restarts."
				>
					<SettingToggle
						label="Auto-Retry"
						checked={state.autoRetryEnabled}
						onChange={(checked) => void call("setAutoRetry", [checked]).catch(reportError)}
					/>
				</SettingsRowLayout>
				<SettingsRowLayout
					label="Auto-Compact"
					description="Compact this session automatically when the context fills up. Overrides the saved default until the session process restarts."
				>
					<SettingToggle
						label="Auto-Compact"
						checked={state.autoCompactionEnabled}
						disabled={autoPending()}
						onChange={toggleAutoCompaction}
					/>
				</SettingsRowLayout>
			</SettingsGroup>
			{/* Session-scoped `/sampling` overrides: they change the next request only and never the saved settings. */}
			<SettingsGroup title="Sampling">
				<SettingsRowLayout
					label="Temperature"
					description="This session's temperature. Leave it empty to follow the saved default; provider support varies."
				>
					<SamplingField
						parameter="temperature"
						label="Temperature"
						value={state.sampling?.overrides?.temperature}
						effective={state.sampling?.temperature}
					/>
				</SettingsRowLayout>
				<SettingsRowLayout
					label="Top P"
					description="Nucleus sampling cutoff for this session, from 0 to 1. Empty follows the saved default; provider support varies."
				>
					<SamplingField
						parameter="topP"
						label="Top P"
						value={state.sampling?.overrides?.topP}
						effective={state.sampling?.topP}
					/>
				</SettingsRowLayout>
				<SettingsRowLayout
					label="Top K"
					description="Sample from this many top tokens in this session. Empty follows the saved default; provider support varies."
				>
					<SamplingField
						parameter="topK"
						label="Top K"
						value={state.sampling?.overrides?.topK}
						effective={state.sampling?.topK}
					/>
				</SettingsRowLayout>
			</SettingsGroup>
		</>
	);
}
