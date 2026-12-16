import { AdvisorCard } from "../../../../../web/components/chat/transcript/cards/AdvisorCard";
import { JobNotifyCard } from "../../../../../web/components/chat/transcript/cards/JobNotifyCard";
import { PresentedCard } from "../../../../../web/components/chat/transcript/cards/PresentedCard";
import { UserCommandCard } from "../../../../../web/components/chat/transcript/cards/UserCommandCard";
import {
	presentedAdvisorItem,
	presentedJobNotifyItem,
	presentedRunItem,
	presentedRunLabelledItem,
} from "../../../../fixtures/presented";
import { chatBashItems } from "../../../../fixtures/chat";
import { defineStory } from "../../../../registry";

const fullRun = chatBashItems[0]!;

export default defineStory({
	id: "chat-transcript-cards-presented-card",
	title: "PresentedCard",
	component: {
		file: "apps/web/components/chat/transcript/cards/PresentedCard.tsx",
		export: "PresentedCard",
	},
	variants: [
		{
			name: "Full (no answer)",
			description:
				"No extension transcript presenter answered: the block draws as its own card, unchanged.",
			render: () => (
				<PresentedCard item={fullRun}>
					<UserCommandCard item={fullRun} />
				</PresentedCard>
			),
		},
		{
			name: "Compact run",
			description:
				"A presenter answered `compact` for a `!` run: one row with the web's summary (the command, and a failing exit code). A click unfolds the run's card; its output mounts on that first unfold.",
			render: () => (
				<PresentedCard item={presentedRunItem}>
					<UserCommandCard item={presentedRunItem} />
				</PresentedCard>
			),
		},
		{
			name: "Label and rows",
			description:
				"`{ compact: { label, rows } }`: the presenter's label replaces the summary and each row draws below it.",
			render: () => (
				<PresentedCard item={presentedRunLabelledItem}>
					<UserCommandCard item={presentedRunLabelledItem} />
				</PresentedCard>
			),
		},
		{
			name: "Compact advisor and job output",
			description:
				"Advisor notes and job notify output are presented blocks too: the row counts the notes (and blockers) or names the reporting jobs.",
			render: () => (
				<>
					<PresentedCard item={presentedAdvisorItem}>
						<AdvisorCard item={presentedAdvisorItem} />
					</PresentedCard>
					<PresentedCard item={presentedJobNotifyItem}>
						<JobNotifyCard item={presentedJobNotifyItem} />
					</PresentedCard>
				</>
			),
		},
	],
});
