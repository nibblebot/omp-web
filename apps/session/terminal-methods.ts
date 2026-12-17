/**
 * Web methods for the terminal dock pane: one PTY-backed shell owned by the
 * session process (`terminalOpen`, `terminalAttach`, `terminalInput`,
 * `terminalResize`, `terminalClose`). The PTY host lives in `terminal.ts`; it
 * starts lazily on the first open and is shared by every attached browser
 * (all tabs see the same shell). `hasLiveTerminal` feeds the idle-exit check
 * and `disposeTerminals` runs at session shutdown. See TERMINAL_METHODS in
 * lib/wire/protocol.ts for the scope and state-broadcast rules.
 */

import type { WebMethodName } from "#lib/wire/protocol";
import { broadcastTo } from "./client-delivery";
import type { SessionEntry } from "./session-entry";
import { createTerminalHost, terminalDims, type TerminalHost } from "./terminal";

export interface TerminalMethodDeps {
	/** The session's bound cwd; the shell runs here. */
	cwd: string;
	/** True while any browser consumer is attached (direct socket or pair stream). */
	hasBrowserConsumers: () => boolean;
	/** Bytes queued for browser consumers, for flush pacing. */
	deliveryBacklogBytes: () => number;
}

export interface TerminalMethods {
	methods: Partial<
		Record<WebMethodName, (entry: SessionEntry, args: unknown[]) => Promise<unknown>>
	>;
	hasLiveTerminal: () => boolean;
	disposeTerminals: () => void;
}

export function createTerminalMethods(deps: TerminalMethodDeps): TerminalMethods {
	let host: TerminalHost | null = null;

	const ensure = (entry: SessionEntry): TerminalHost =>
		(host ??= createTerminalHost({
			cwd: deps.cwd,
			broadcast: (frame) => broadcastTo(entry.handle, frame),
			hasReceivers: deps.hasBrowserConsumers,
			backlogBytes: deps.deliveryBacklogBytes,
		}));

	return {
		methods: {
			terminalOpen: async (entry, args) => {
				const dims = terminalDims(args[0], args[1]);
				return ensure(entry).open(dims);
			},
			terminalAttach: async (entry) => ensure(entry).snapshot(),
			terminalInput: async (entry, args) =>
				typeof args[0] === "string" ? ensure(entry).write(args[0]) : false,
			terminalResize: async (entry, args) => ensure(entry).resize(terminalDims(args[0], args[1])),
			terminalClose: async (entry) => {
				ensure(entry).close();
				return { ok: true };
			},
		},
		hasLiveTerminal: () => host?.alive === true,
		disposeTerminals: () => {
			host?.dispose();
			host = null;
		},
	};
}
