import type { UiFormGiven, UiFormParams } from "#lib/wire/ask-form";
import type { ClientCommand, ImageArg } from "#lib/wire/protocol";
import { setState, state } from "../state";
import { createDebouncer } from "./search-debounce";
import { isConnected, sendCommand } from "./transport";

/**
 * Modals/login domain (Phase 3 store facade split): server-pushed login
 * prompts and ExtensionUIContext dialog answers. The modal registry mirror
 * (state.modal, ModalName, loginUrl/loginCodeRequest/uiRequest fields) stays
 * in state.ts alongside the mux that populates it.
 */

export function sendLoginCode(requestId: string, code: string): void {
	setState("loginCodeRequest", null);
	if (!isConnected()) return;
	void sendCommand({
		type: "login_code",
		id: crypto.randomUUID(),
		requestId,
		code,
	} satisfies ClientCommand).catch(() => {});
}

// Phase 3: answer the server's ui_request (ExtensionUIContext dialogs).
// Routing is by stream attachment; no sessionId on the command. The
// ui_request id doubles as the command dedup id.
export function sendUiResponse(id: string, result: unknown): void {
	if (state.uiRequest?.id === id) setState("uiRequest", null);
	if (!isConnected()) return;
	void sendCommand({ type: "ui_response", id, result } satisfies ClientCommand).catch(() => {});
}

// Cancellation resolves the request undefined, NOT the error variant. The
// AskToolCard rich-dialog path (tools/ask.ts) maps an undefined result to
// ToolAbortError("Ask tool was cancelled by the user"); a rejected promise
// (`error` field) would surface the raw error text instead.
export function cancelUiRequest(id: string): void {
	if (state.uiRequest?.id === id) setState("uiRequest", null);
	if (!isConnected()) return;
	void sendCommand({ type: "ui_response", id } satisfies ClientCommand).catch(() => {});
}

/** Pause after the last change to an ask form before its `ui_given` report goes out. */
export const UI_GIVEN_PAUSE_MS = 500;

const givenPause = createDebouncer(UI_GIVEN_PAUSE_MS);
/** The shown form's latest report, waiting out the pause. */
let givenWaiting: { requestId: string; given: UiFormGiven } | null = null;

/**
 * Report what the user has answered so far in the shown ask form (a form whose params set a
 * `reportGiven` token, which `given.form` names): sent once the changes pause, or at once by
 * {@link flushUiGiven}. The session keeps the latest report from any tab and gives it to the ask
 * tool should a message the user sends close the form before its submit. Never an answer:
 * Submit still sends the whole form.
 */
export function reportUiGiven(requestId: string, given: UiFormGiven): void {
	givenWaiting = { requestId, given };
	givenPause.schedule(flushUiGiven);
}

/**
 * Forget the waiting report of the form whose token is `form` (any waiting report without one):
 * the form went away (answered, cancelled, ended, remounted after a reconnect) or the session
 * view was reset, so nothing it held may reach a later form.
 */
export function dropUiGiven(form?: string): void {
	if (givenWaiting === null || (form !== undefined && givenWaiting.given.form !== form)) return;
	givenPause.cancel();
	givenWaiting = null;
}

/**
 * Send the waiting report now, if there is one. The composer calls it before every send, so
 * the session holds the form's latest answers when the message closes it. The report goes only
 * to the very form it was made in, still shown: request ids count per session process, so
 * another session, or a restarted process, can show a different form under the same id, which
 * the form's token tells apart. Any other report is dropped; while the connection is down it
 * waits for the next flush.
 */
export function flushUiGiven(): void {
	givenPause.cancel();
	const report = givenWaiting;
	if (report === null || !isConnected()) return;
	givenWaiting = null;
	const shown = state.uiRequest;
	if (
		shown?.id !== report.requestId ||
		(shown.params as UiFormParams | null)?.reportGiven !== report.given.form
	)
		return;
	void sendCommand({
		type: "ui_given",
		id: crypto.randomUUID(),
		requestId: report.requestId,
		given: report.given,
	} satisfies ClientCommand).catch(() => {});
}

/** Full-size image overlay (ModalHost mounts ImageLightbox while the slot is set). */
export function openLightbox(image: ImageArg): void {
	setState("lightboxImage", image);
}

export function closeLightbox(): void {
	setState("lightboxImage", null);
}

/** Session details dialog (ModalHost mounts it while the id resolves to a roster entry). */
export function openSessionDetails(workspaceId: string): void {
	setState("sessionDetailsId", workspaceId);
}

export function closeSessionDetails(): void {
	setState("sessionDetailsId", null);
}

/** Worktree session list dialog for one roster session (ModalHost mounts it for `state.modal === "worktree-sessions"`). */
export function openWorktreeSessions(workspaceId: string): void {
	setState({ modal: "worktree-sessions", worktreeSessionsId: workspaceId });
}

export function closeWorktreeSessions(): void {
	setState({
		worktreeSessionsId: null,
		...(state.modal === "worktree-sessions" && { modal: null }),
	});
}
