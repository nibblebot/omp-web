import { createEffect, createSignal, on, onCleanup, onMount, Show, type Component } from "solid-js";
import { Dynamic } from "solid-js/web";
import { ConnectionBar } from "./components/app/ConnectionBar";
import { MainHeader } from "./components/app/MainHeader";
import { NoActiveSessionPane } from "./components/app/NoActiveSessionPane";
import { DockHost } from "./components/app/DockHost";
import { StoppedSessionStrip } from "./components/app/StoppedSessionStrip";
import { PromptBox, QueueBar, SessionConfigBar, SessionTitle, Transcript } from "./components/chat";
import { FleetSidebar } from "./components/fleet";
import { ActivityBar } from "./components/activities/ActivityBar";
import { ModalHost } from "./ModalHost";
import { SplitPanes } from "./components/app/SplitPanes";
import { UrlPreviewPane } from "./components/app/UrlPreviewPane";
import { postPaneAttached, SPLIT_PANE_MESSAGE, isSplitPane } from "./store/split-pane";
import { switchToSession } from "./store/roster";
import { openActivities, reconcileMissingActivities } from "./store/activities";
import { isActivitiesShortcut, pruneDockLayoutsToRoster } from "./store/dock";
import {
	applyDisplayAttributes,
	bootAuth,
	reloadThemes,
	closeDrawers,
	connect,
	hasLiveSession,
	initAuth,
	isSwitching,
	isUserStopped,
	resyncTheme,
	setState,
	setView,
	state,
	restartSessionById,
	toggleToolsExpanded,
} from "./state";
import { openModelDialog } from "./store/models";
import { openCommandPalette } from "./store/palette";
import { trackViewportHeight } from "./prefs/viewport";
import { featureView } from "./features/registry";
import { featurePreferences } from "./features/preferences";
import { displayTitle } from "./components/ui/title-icons";
import { onHashChange, restoreInitialRoute, syncRouteToAttached } from "./store/deep-link";
import { installLifecycle } from "./store/lifecycle";
import { installOverlayHistory } from "./store/overlay-history";
import { transcriptExiting } from "./components/chat/transcript/useTranscriptTransition";
import { installWindowFileDrop } from "./prompt/file-drop";
applyDisplayAttributes();

/**
 * Chat mode: the roster sidebar (it owns its own narrow-viewport scrim, first
 * so it docks LEFT) plus the main pane: the full-width MainHeader over the
 * centered conversation column. App mounts it only while `state.view === "chat"`.
 */
const ChatMode: Component = () => (
	<>
		<Show when={!isSplitPane}>
			<FleetSidebar />
		</Show>
		{/* No live session (stopped/removed session, or none picked yet): the
		    empty pane replaces the chat column. A switch in flight (or failed)
		    and a vanished session's fade-out keep the chat column, which shows
		    their skeleton / failed panel / fade. */}
		<Show
			when={!(hasLiveSession() || isSwitching() || transcriptExiting())}
			fallback={
				<div class="main-pane">
					<MainHeader title={<SessionTitle />} session />
					<ConnectionBar />
					<main class="app-main">
						<Transcript />
						<QueueBar />
						<Show when={isUserStopped(state.currentWorkspaceId)}>
							<StoppedSessionStrip
								onRestart={() => void restartSessionById(state.currentWorkspaceId)}
							/>
						</Show>
						{/* Composer: the activity bar (progress text, Activities buttons), the prompt box, and the session config bar (model, thinking, meters) as its bottom row. */}
						<ActivityBar />
						<PromptBox />
						<SessionConfigBar />
					</main>
				</div>
			}
		>
			<div class="main-pane">
				<MainHeader />
				<ConnectionBar />
				<main class="app-main">
					<NoActiveSessionPane />
				</main>
			</div>
		</Show>
		<SplitPanes />
		<DockHost />
		<UrlPreviewPane />
	</>
);

/**
 * Analysis mode: the transcript sidebar + detail pane, supplied by the
 * analysis feature's `view` slot. Keep-alive: the first entry into Analysis
 * mounts the view; later Chat/Analysis swaps only toggle its host's display,
 * so the sidebar list, scroll, search, project filter, and selected transcript
 * all survive view switches. While hidden the view does no work: it reads
 * `state.view` itself and pauses its stats sync and live tail (tx/TranscriptBrowser.tsx).
 * Renders nothing while analysis is disabled.
 */
const AnalysisMode: Component = () => {
	const [opened, setOpened] = createSignal(false);
	createEffect(() => {
		if (state.view === "analysis") setOpened(true);
	});
	return (
		<Show when={opened() && featureView("analysis")}>
			{(View) => (
				<div class="tx-keepalive" classList={{ hidden: state.view !== "analysis" }}>
					<Dynamic component={View()} />
				</div>
			)}
		</Show>
	);
};

/**
 * Everything the page asks of the fleet at boot: dial the browser socket,
 * mirror auth snapshots into state (the sign-in modal opens on signedOut) and
 * probe the session (404 means disabled), and fetch the fleet theme list
 * (built-ins plus custom files; installing its stylesheet re-applies the
 * stored selection). None of it needs a component, so index.tsx starts it
 * before the first render and mounts `<App booted />`; any other host mounts
 * `<App />` and App starts it on mount.
 */
export function startBoot(): void {
	connect();
	initAuth();
	bootAuth();
	void reloadThemes();
}

export const App: Component<{ booted?: boolean }> = (props) => {
	onMount(() => {
		if (!props.booted) startBoot();
		// Back/Forward and pasted hash links reattach the session the hash names.
		window.addEventListener("hashchange", onHashChange);
		onCleanup(() => window.removeEventListener("hashchange", onHashChange));
		// Android Back closes the topmost popover, dialog or drawer before it navigates (popstate runs before hashchange).
		onCleanup(installOverlayHistory());
		// A split pane follows theme/font changes made in the host or another pane,
		// and takes a host retarget request (an open request for another session).
		if (isSplitPane) {
			const followTheme = () => resyncTheme();
			window.addEventListener("storage", followTheme);
			onCleanup(() => window.removeEventListener("storage", followTheme));
			const onSplitMessage = (event: MessageEvent) => {
				if (event.origin !== location.origin || event.source !== window.parent) return;
				const data: unknown = event.data;
				if (typeof data !== "object" || data === null) return;
				const message = data as { type?: unknown; event?: unknown; workspaceId?: unknown };
				if (
					message.type !== SPLIT_PANE_MESSAGE ||
					message.event !== "open" ||
					typeof message.workspaceId !== "string"
				)
					return;
				void switchToSession(message.workspaceId);
			};
			window.addEventListener("message", onSplitMessage);
			onCleanup(() => window.removeEventListener("message", onSplitMessage));
		}
		// Resume (foreground, bfcache, network back) redials the socket at once; offline holds the dials.
		onCleanup(installLifecycle());
		onCleanup(trackViewportHeight());
		onCleanup(installWindowFileDrop());
		// Ctrl+O toggles all tool cards open/closed, even while the composer has focus.
		window.addEventListener("keydown", (e) => {
			if (e.key.toLowerCase() !== "o" || !e.ctrlKey || e.shiftKey || e.altKey) return;
			e.preventDefault();
			toggleToolsExpanded();
		});
		// Ctrl+K opens the command palette (commands, sessions, settings, models).
		window.addEventListener("keydown", (e) => {
			if (e.key.toLowerCase() !== "k" || !e.ctrlKey || e.shiftKey || e.altKey) return;
			e.preventDefault();
			openCommandPalette();
		});
		// Ctrl+, opens Settings; Alt+A opens the Activities panel from anywhere, composer included.
		// Option+A on mac types "å", so the exact "a" key match already excludes it.
		window.addEventListener("keydown", (e) => {
			if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key === ",") {
				e.preventDefault();
				setState("modal", "settings");
				return;
			}
			if (!isActivitiesShortcut(e)) return;
			e.preventDefault();
			openActivities();
		});
		// Alt+M opens the Models dialog on Roles; Alt+P opens it on Presets.
		window.addEventListener("keydown", (e) => {
			if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
			const key = e.key.toLowerCase();
			if (key !== "m" && key !== "p") return;
			e.preventDefault();
			openModelDialog(key === "m" ? "roles" : "presets");
		});
	});
	// Drawer sidebars (below 1024px) get out of the way once the main pane
	// changes (attach, session switch) or any dialog/sheet opens over it.
	createEffect(
		on([() => state.currentWorkspaceId, () => state.sessionFile], () => closeDrawers(), {
			defer: true,
		}),
	);
	createEffect(() => {
		if (
			state.modal !== null ||
			state.sessionDetailsId !== null ||
			state.deleteWorkspaceTarget !== null ||
			state.removeProjectTarget !== null
		)
			closeDrawers();
	});
	// Switching Analysis off in Settings leaves Analysis immediately rather
	// than strand the user until reload.
	createEffect(() => {
		if (state.view === "analysis" && !featurePreferences().analysis) setView("chat");
	});
	// The URL mirrors the attached session. The first non-empty roster restores
	// the hash, so a reload lands back on the same session.
	createEffect(
		on(
			() => state.sessionRoster,
			(roster) => {
				if (roster.length > 0) restoreInitialRoute();
			},
		),
	);
	createEffect(
		on([() => state.currentWorkspaceId, () => state.sessionId], () => syncRouteToAttached(), {
			defer: true,
		}),
	);
	// The dock is part of the URL too: opening or retargeting it rewrites the hash.
	createEffect(
		on(
			() => JSON.stringify(state.dock),
			() => syncRouteToAttached(),
			{ defer: true },
		),
	);
	// A saved or opened subagent/job that is not in the attached session falls back to
	// the list; it waits until the session's forest and the job poll have loaded.
	createEffect(() => reconcileMissingActivities());
	// Per-workspace dock layouts of workspaces that left the roster are dropped.
	createEffect(
		on(
			() => JSON.stringify(state.sessionRoster.map((d) => d.workspaceId)),
			() => pruneDockLayoutsToRoster(),
		),
	);
	// A split pane reports its attached session to the host, so the host's pane
	// list (sidebar highlight, duplicate closing, retarget) follows in-pane navigation.
	createEffect(() => {
		if (isSplitPane && state.currentWorkspaceId !== "") postPaneAttached(state.currentWorkspaceId);
	});
	// Tab title names the attached session.
	createEffect(() => {
		const title = state.currentWorkspaceId === "" ? "" : displayTitle(state.sessionName);
		document.title = title ? `${title} · omp web` : "omp web";
	});
	return (
		<div class="app">
			{/* finding #P1: always-mounted aria-live region (WCAG 4.1.3). Announcements
				    are written by state.announce(), never conditionally rendered, so
				    screen readers register the polite region at mount. */}
			<div role="status" aria-live="polite" class="visually-hidden">
				{state.announcement}
			</div>
			<div class="app-body">
				{/* The inactive mode renders nothing (Chat) or a display:none
				    host (Analysis keep-alive), so the active mode lays out alone. */}
				<Show when={state.view === "chat"}>
					<ChatMode />
				</Show>
				<AnalysisMode />
			</div>
			<ModalHost />
		</div>
	);
};
