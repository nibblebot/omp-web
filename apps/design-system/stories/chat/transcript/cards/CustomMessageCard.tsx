import { CustomMessageCard } from "../../../../../web/components/chat/transcript/cards/CustomMessageCard";
import {
	customMessageBtwItem,
	customMessageExcludedItem,
	customMessageItem,
	customMessageLabelOnlyItem,
	customMessageLongItem,
	customMessageTransferItem,
} from "../../../../fixtures/custom-messages";
import { defineStory } from "../../../../registry";

export default defineStory({
	id: "chat-transcript-cards-custom-message-card",
	title: "CustomMessageCard",
	component: {
		file: "apps/web/components/chat/transcript/cards/CustomMessageCard.tsx",
		export: "CustomMessageCard",
	},
	variants: [
		{
			name: "Extension message",
			description:
				"An extension showed a message with `pi.sendMessage({ display: true })`: its `customType` labels the card and its text renders as sanitized Markdown.",
			render: () => <CustomMessageCard item={customMessageItem} />,
		},
		{
			name: "Not sent to the model",
			description:
				"The extension set `excludeFromContext` (SDK 19.0.0): the message is shown and saved but never reaches the model, so the card is dimmed and says so.",
			render: () => <CustomMessageCard item={customMessageExcludedItem} />,
		},
		{
			name: "Session notice",
			description:
				"A displayable notice of the session's own that has no card of its own, here the note a session moved from another machine leaves.",
			render: () => <CustomMessageCard item={customMessageTransferItem} />,
		},
		{
			name: "Side question steering",
			description:
				"A /btw answer's steering prompt sent to the main session (`btw-inject`, SDK 19.8.2): labelled `btw → main` in the side-question accent, not as the user's own message or with its raw type.",
			render: () => <CustomMessageCard item={customMessageBtwItem} />,
		},
		{
			name: "Long message, folded",
			description:
				"Text past 20 lines or 2000 characters folds behind the header, which says how long it is; its Markdown is parsed when the card is first opened.",
			render: () => <CustomMessageCard item={customMessageLongItem} />,
		},
		{
			name: "No text",
			description:
				"An extension that draws its message with its own TUI renderer may send no text: the card is its label alone.",
			render: () => <CustomMessageCard item={customMessageLabelOnlyItem} />,
		},
	],
});
