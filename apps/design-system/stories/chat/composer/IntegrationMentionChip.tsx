import { IntegrationMentionChip } from "../../../../web/components/chat/composer/IntegrationMentionChip";
import { screenIntegrationMentions } from "../../../fixtures/composer";
import { defineStory } from "../../../registry";

export default defineStory({
	id: "chat-composer-integration-mention-chip",
	title: "IntegrationMentionChip",
	component: {
		file: "apps/web/components/chat/composer/IntegrationMentionChip.tsx",
		export: "IntegrationMentionChip",
	},
	variants: [
		{
			name: "Computer use",
			description:
				"A draft carrying help://eval/computer shows this chip: the session's label and glyph, the SDK URL as the tooltip, and a remove button that deletes the token.",
			render: () => (
				<div class="ds-frame">
					<div class="attachment-tray">
						<IntegrationMentionChip mention={screenIntegrationMentions[0]!} onRemove={() => {}} />
					</div>
				</div>
			),
		},
		{
			name: "MCP resource",
			description:
				"An MCP resource mention (@int:) names its server beside the label. Removing it takes the mcp:// URI out of the draft.",
			render: () => (
				<div class="ds-frame">
					<div class="attachment-tray">
						<IntegrationMentionChip mention={screenIntegrationMentions[2]!} onRemove={() => {}} />
					</div>
				</div>
			),
		},
	],
});
