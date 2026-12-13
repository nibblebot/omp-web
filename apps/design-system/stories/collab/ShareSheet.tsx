import { ShareSheet } from "../../../web/components/collab/ShareSheet";
import { COLLAB_OFF, type CollabStatus } from "../../../web/store/slices/collab";
import { liveCollabStatus as liveStatus } from "../../fixtures/collab";
import { defineStory } from "../../registry";

const withRelay = (relay: "reconnecting" | "reconnected"): CollabStatus => {
	const status = structuredClone(liveStatus);
	if (status.state === "live") status.relay = relay;
	return status;
};
const reconnectingStatus = withRelay("reconnecting");
const reconnectedStatus = withRelay("reconnected");

export default defineStory({
	id: "collab-share-sheet",
	title: "ShareSheet",
	component: {
		file: "apps/web/components/collab/ShareSheet.tsx",
		export: "ShareSheet",
	},
	tabs: true,
	variants: [
		{
			name: "Not sharing, no relay configured",
			description: "The public relay opt-in and its disclosure show before any click.",
			seed: { modal: "share", collabStatus: COLLAB_OFF },
			render: (ctx) => <ShareSheet onClose={ctx.close} />,
		},
		{
			name: "Starting",
			seed: { modal: "share", collabStatus: { state: "starting" } },
			render: (ctx) => <ShareSheet onClose={ctx.close} />,
		},
		{
			name: "Live with guests",
			description:
				"Control and view links, the browser link QR, the omp join command, and the roster.",
			seed: { modal: "share", collabStatus: liveStatus },
			render: (ctx) => <ShareSheet onClose={ctx.close} />,
		},
		{
			name: "Reconnecting to the relay",
			description:
				"The relay socket dropped; the room headline warns and the links stay valid while it retries.",
			seed: { modal: "share", collabStatus: reconnectingStatus },
			render: (ctx) => <ShareSheet onClose={ctx.close} />,
		},
		{
			name: "Reconnected",
			description: "The relay is back; a transient confirmation follows the warning.",
			seed: { modal: "share", collabStatus: reconnectedStatus },
			render: (ctx) => <ShareSheet onClose={ctx.close} />,
		},
		{
			name: "Start failed",
			seed: {
				modal: "share",
				collabStatus: { state: "error", error: "relay wss://relay.example refused the room" },
			},
			render: (ctx) => <ShareSheet onClose={ctx.close} />,
		},
	],
});
