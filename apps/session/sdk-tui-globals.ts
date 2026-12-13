import { ensureTheme } from "@oh-my-pi/pi-coding-agent/ui/theme/service";

/**
 * Process-level terminal-global bootstrap for the web host (called once at boot
 * by index.ts).
 *
 * The browser host renders no TUI, so nothing else initializes the SDK's
 * terminal globals, while SDK code that runs in this process still reads them:
 * - SDK strings that reach the browser take glyphs from the active theme (the ask
 *   tool's "Done selecting" row reads `currentTheme().symbols`), so the theme
 *   service starts here with its defaults, as the SDK's own CLI does for every
 *   mode, RPC included (main.ts `ensureTheme`);
 * - ask notifications write OSC/BEL bytes straight to stdout, which this
 *   session reserves for OMP_SESSION| contract lines (`<state dir>/session-logs`
 *   captures it), so terminal notifications stay suppressed here; the SDK's own
 *   RPC mode does the same for its stdout protocol channel, and the browser
 *   has its own notification path (apps/web/store/chat.ts).
 *
 * Library theme defaults are deliberate here: the browser renders none of
 * these strings' colors, so the user's theme/symbol settings never need to load
 * before the session exists.
 */
export function initSdkTuiGlobals(): void {
	process.env.PI_NOTIFICATIONS = "off";
	ensureTheme();
}
