import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { DEFAULT_PINNED_SETTINGS } from "#lib/sdk-settings/settings-model";

/**
 * Rows the SDK turns on only in its interactive TUI while no layer sets them, which the web draws
 * like the TUI does, so a session process holds their registry defaults (both `true`) as soft pins:
 * - `out.enabled`: unset, `out://` replies follow the `tuiTranscript` session option
 *   (`outRepliesActive`, internal-urls/out-protocol.ts). `tuiTranscript` stays off on purpose: it
 *   would also turn on the Mermaid, SVG and graph prompt hints. Subagents read the same pin through
 *   their settings overlay, but the SDK still refuses their `out://` writes (`taskDepth > 0`), so
 *   their replies stay with their result.
 * - `tools.intentTracing`: unset, tool-call intents follow `isInteractiveHost()`
 *   (`intentTracingActive`, sdk.ts), which is false in omp-session; the web shows intents in the
 *   working label and tool cards, and a subagent inherits the pin through its settings overlay.
 *
 * A soft pin is a runtime override of the registry default that holds only while no layer configures
 * the row. It never writes config.yml; a global write or unset of the row and a disk reload that
 * configures it drop the pin (the user's value wins, live), and every session of this process reads
 * the same `Settings`, so /new, resume and session switches inherit it. An environment variable
 * (`PI_INTENT_TRACING`) configures its row, so the pin leaves it alone.
 *
 * The SDK does not re-pin after a pin is dropped, so callers re-assert the pins where a session starts
 * or a row is unset: pinning is a no-op while any layer configures the row.
 */
export function pinWebDefaults(settings: Settings): void {
	for (const setting of DEFAULT_PINNED_SETTINGS) setting.pinDefault(settings);
}

/** {@link pinWebDefaults} for the settings of a session about to be replaced or switched; a stand-in session without settings has nothing to pin. */
export function holdWebDefaults(session: { settings?: Settings }): void {
	if (session.settings !== undefined) pinWebDefaults(session.settings);
}
