import { Show, type Component } from "solid-js";
import type { IntegrationMentionEntry } from "#lib/wire/protocol";
import { GlobeIcon, LinkIcon, MonitorIcon, PlugIcon, ServerIcon, XIcon } from "../../ui/icons";

/**
 * The SDK's icon name as the web's glyph: `computer`, `globe`, `link` (an MCP
 * resource), and `mcp`, which sessions older than SDK 19.7 send for resources.
 */
function mentionGlyph(icon: string) {
	return icon === "computer" ? (
		<MonitorIcon class="attachment-chip-icon" />
	) : icon === "globe" ? (
		<GlobeIcon class="attachment-chip-icon" />
	) : icon === "link" ? (
		<LinkIcon class="attachment-chip-icon" />
	) : icon === "mcp" ? (
		<PlugIcon class="attachment-chip-icon" />
	) : (
		<ServerIcon class="attachment-chip-icon" />
	);
}

/**
 * A tool mention in the composer draft (`help://eval/computer`,
 * `help://eval/browser`, `mcp://<uri>`): the SDK token is what the session
 * parses on submit, and this chip names it and removes it. The URL shows as the
 * chip title, never in the label.
 */
export const IntegrationMentionChip: Component<{
	mention: IntegrationMentionEntry;
	onRemove: () => void;
}> = (props) => (
	<span class="attachment-chip attachment-chip--mention" title={props.mention.url}>
		{mentionGlyph(props.mention.icon)}
		<span class="attachment-chip-name">{props.mention.label}</span>
		<Show when={props.mention.server}>
			<span class="attachment-chip-meta">{props.mention.server}</span>
		</Show>
		<button
			type="button"
			class="attachment-chip-remove"
			aria-label={`Remove the ${props.mention.label} mention`}
			onClick={() => props.onRemove()}
		>
			<XIcon class="attachment-chip-icon" />
		</button>
	</span>
);
