import { mkdir, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { resolveLocalRoot } from "@oh-my-pi/pi-coding-agent/internal-urls/local-root";
import type { SavePasteFileReply } from "#lib/wire/protocol";
import type { SessionEntry } from "./session-entry";

type PasteMethod = (entry: SessionEntry, args: unknown[]) => Promise<unknown>;

/**
 * `savePasteFile`: the browser's twin of the terminal's `paste.autoFileThreshold` save
 * (input-controller `#attachPasteAsFile`). Writes `[text]` to the next free `paste-<n>.md` in the
 * session's `local://` root, the exact directory the read tool's `local://` resolver maps to
 * (`resolveLocalRoot` over the session's artifacts dir and id), and answers its `local://` reference.
 * It changes no session state but writes to disk, so it is a mutation (no READ_ONLY_METHODS row):
 * a parked call keeps the attachment scope it was issued under and never lands the file in the
 * `local://` store of a different session than the draft's.
 */
export function createPasteMethods(): Record<"savePasteFile", PasteMethod> {
	return {
		savePasteFile: async (entry, args): Promise<SavePasteFileReply> => {
			const text = args[0];
			if (typeof text !== "string" || text.length === 0) {
				throw new Error("savePasteFile: expected the pasted text");
			}
			const { sessionManager } = entry.session;
			const root = resolveLocalRoot({
				getArtifactsDir: () => sessionManager.getArtifactsDir(),
				getSessionId: () => sessionManager.getSessionId(),
			});
			await mkdir(root, { recursive: true });
			// Exclusive create: a concurrent save or an earlier paste's file is never overwritten.
			for (let n = 1; ; n++) {
				const name = `paste-${n}.md`;
				try {
					await writeFile(path.join(root, name), text, { flag: "wx" });
					return { url: `local://${name}` };
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
				}
			}
		},
	};
}
