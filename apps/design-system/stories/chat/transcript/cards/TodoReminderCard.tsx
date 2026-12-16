import { TodoReminderCard } from "../../../../../web/components/chat/transcript/cards/TodoReminderCard";
import {
	todoReminderCompactItem,
	todoReminderItem,
	todoReminderKataItem,
	todoReminderLastItem,
} from "../../../../fixtures/presented";
import { defineStory } from "../../../../registry";

export default defineStory({
	id: "chat-transcript-cards-todo-reminder-card",
	title: "TodoReminderCard",
	component: {
		file: "apps/web/components/chat/transcript/cards/TodoReminderCard.tsx",
		export: "TodoReminderCard",
	},
	variants: [
		{
			name: "Full",
			description:
				"The agent stopped with open todos and the session reminded it (`todo_reminder`): a warning card with the reminder count and each open todo with its status, as the TUI draws it. Live only: a reload drops it.",
			render: () => <TodoReminderCard item={todoReminderItem} />,
		},
		{
			name: "Last reminder, one todo",
			description: "The final attempt over a single open todo.",
			render: () => <TodoReminderCard item={todoReminderLastItem} />,
		},
		{
			name: "Compact",
			description:
				"An extension transcript presenter answered `compact`: one row with the web's summary (open todos and the attempt). A click unfolds the full card; Ctrl+O unfolds every row.",
			render: () => <TodoReminderCard item={todoReminderCompactItem} />,
		},
		{
			name: "Kata plan (label and rows)",
			description:
				"The kata plugin's presenter relabels the reminder `{ compact: { label, rows } }`: its plan as the row's text and one row per open task below it, unfolding into the full card.",
			render: () => <TodoReminderCard item={todoReminderKataItem} />,
		},
	],
});
