import path from "node:path";
import { acquireFileLock, LockHeldError } from "#lib/platform/file-lock";
import type { FileLock } from "#lib/platform/file-lock";

// ---------------------------------------------------------------------------
// Session-file locks follow the live session file. Several session processes
// can share one cwd (and so one session dir); the `<file>.lock` pidfile keeps
// two of them off one transcript, and the fleet reads it to tell a live
// session from a dead one. So the process holds the lock of the file it is on
// and of nothing it left: a switch claims its target first and is refused
// while another live process holds it, a fresh file (new session, branch,
// fork, SDK relocation) is locked as soon as it is live, and the file left
// behind is released once no session change is still running (a change that
// fails rolls back onto the old file, which must still be ours).
// ---------------------------------------------------------------------------

/** A switch onto a session file another live session process holds. */
export class SessionOpenElsewhereError extends Error {
	constructor(holderPid: number) {
		super(
			`This session is already open in another session process (pid ${holderPid}); close it there before switching to it here.`,
		);
		this.name = "SessionOpenElsewhereError";
	}
}

export interface SessionLocks {
	/**
	 * Lock `file` for this process; a no-op when it already holds it. Throws
	 * {@link LockHeldError} while another live process holds it (boot turns
	 * that into the locked-session exit).
	 */
	hold(file: string): void;
	/**
	 * Run a session change that may move the process to another session file.
	 * `target` names the existing file a switch moves to: it is claimed before
	 * `run` starts, and a live holder elsewhere fails the change with
	 * {@link SessionOpenElsewhereError} without running it. While any change
	 * runs nothing is released; when the last one ends the held set is settled
	 * to the live file alone.
	 */
	change<T>(target: string | undefined, run: () => Promise<T>): Promise<T>;
	/**
	 * Lock the live file if this process does not hold it yet, then, unless a
	 * change is running, release every other lock. A live file another process
	 * holds is reported through `onLiveFileHeld`, never thrown.
	 */
	settle(): void;
	/** Release every lock for good (shutdown); later calls hold nothing. */
	releaseAll(): void;
}

export interface SessionLocksOptions {
	/** The holder name written into each lock file. */
	holder: string;
	/** The process's live session file (undefined while none exists or in memory). */
	liveFile: () => string | undefined;
	/** The live file turned out to be locked by another live process. */
	onLiveFileHeld: (file: string, holderPid: number) => void;
}

export function createSessionLocks(options: SessionLocksOptions): SessionLocks {
	const held = new Map<string, FileLock>();
	let changing = 0;
	let closed = false;

	function hold(file: string): void {
		if (closed) return;
		const key = path.resolve(file);
		if (held.has(key)) return;
		held.set(key, acquireFileLock(`${key}.lock`, options.holder));
	}

	function settle(): void {
		if (closed) return;
		const raw = options.liveFile();
		const live = raw ? path.resolve(raw) : undefined;
		if (live !== undefined) {
			try {
				hold(live);
			} catch (error) {
				if (!(error instanceof LockHeldError)) throw error;
				options.onLiveFileHeld(live, error.holderPid);
			}
		}
		if (changing > 0) return;
		for (const [file, lock] of held) {
			if (file === live) continue;
			lock.release();
			held.delete(file);
		}
	}

	async function change<T>(target: string | undefined, run: () => Promise<T>): Promise<T> {
		if (target !== undefined) {
			try {
				hold(target);
			} catch (error) {
				if (error instanceof LockHeldError) throw new SessionOpenElsewhereError(error.holderPid);
				throw error;
			}
		}
		changing++;
		try {
			return await run();
		} finally {
			changing--;
			settle();
		}
	}

	function releaseAll(): void {
		closed = true;
		for (const lock of held.values()) lock.release();
		held.clear();
	}

	return { hold, change, settle, releaseAll };
}
