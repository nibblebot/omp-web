import { Show, type Component } from "solid-js";
import { state } from "../../state";
import {
	closeUrlPreviewPane,
	isSplitPane,
	urlPreviewPane,
	urlPreviewSandbox,
} from "../../store/split-pane";
import { ExternalLinkIcon, XIcon } from "../ui/icons";

/**
 * The single URL preview pane for http(s) links activated in a terminal. It
 * renders after the dock in the app row so a terminal link opens to the right
 * of the terminal pane, not to its left. A split-pane document asks its host
 * to open the preview instead (`requestOpenUrlPreview`), and below 1024px the
 * terminal opens links in a new tab, so this pane renders only in a host.
 */
export const UrlPreviewPane: Component = () => (
	<Show when={!isSplitPane && !state.drawerViewport}>
		<Show when={urlPreviewPane()}>
			{(pane) => (
				<section class="split-pane split-pane--url" aria-label="URL preview pane">
					<header class="split-pane-url-header">
						<span class="split-pane-url-title" title={pane().url}>
							{pane().url}
						</span>
						<a
							class="split-pane-url-action"
							href={pane().url}
							target="_blank"
							rel="noopener noreferrer"
							title="Open in new tab"
							aria-label="Open URL in new tab"
						>
							<ExternalLinkIcon />
						</a>
						<button
							type="button"
							class="split-pane-url-close"
							onClick={() => closeUrlPreviewPane()}
							title="Close URL preview"
							aria-label="Close URL preview"
						>
							<XIcon />
						</button>
					</header>
					<iframe
						class="split-pane-frame"
						title={`URL preview: ${pane().url}`}
						sandbox={urlPreviewSandbox(pane().url)}
						referrerpolicy="no-referrer"
						src={pane().url}
					/>
				</section>
			)}
		</Show>
	</Show>
);
