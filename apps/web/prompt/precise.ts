import { call, pushNotice, setState, state } from "../state";

/**
 * `/precise [prompt]`: TUI-only in the SDK registry (builtin-modes.ts `precise`
 * carries `handleTui` only). Bare toggles precise mode; a prompt enters precise
 * mode with that prompt as the first turn (handlePreciseModeCommand semantics).
 * The session enforces the terminal's exclusivity with plan, vibe and goal mode.
 */
export function preciseDispatch(args = ""): {
	method: "setPreciseModeState";
	args: [{ enabled: boolean }];
} {
	return {
		method: "setPreciseModeState",
		args: [{ enabled: args.trim() ? true : !state.preciseModeEnabled }],
	};
}

/** The `/precise` handler; the session bar's precise badge runs it too (bare, to exit). */
export function preciseToggle(args: string): void {
	const d = preciseDispatch(args);
	if (args.trim() && !state.preciseModeEnabled) {
		pushNotice("info", "Precise mode on. Cut corners auto-continue, up to 3 corrections per turn.");
	}
	void call(d.method, d.args)
		.then(() => (args.trim() ? call("prompt", [args.trim()]) : undefined))
		.catch((err) => {
			// The SDK's error class name is noise in a toast (CMD-08).
			setState("error", String(err).replace(/^\w+Error: /, ""));
		});
}
