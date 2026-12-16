import { AppearanceSheet } from "../../../web/components/app/AppearanceSheet";
import { setState } from "../../../web/state";
import { seedAppearanceSettings } from "../../fixtures/appearance";
import { seedThemes } from "../../fixtures/themes";
import { answerCalls } from "../../session";
import { defineStory } from "../../registry";

export default defineStory({
	id: "app-appearance-sheet",
	title: "AppearanceSheet",
	component: { file: "apps/web/components/app/AppearanceSheet.tsx", export: "AppearanceSheet" },
	tabs: true,
	variants: [
		{
			name: "Defaults",
			description:
				"Right side sheet, separate from Settings. Groups in order: Theme & text, Transcript, Status, Composer, Motion, Sidebar. Composer holds the Enter Key choice (Auto sends with a mouse and inserts a newline on touch). Theme & text holds the Mode control, the theme picker with its link toggle, the themes footer (folder, Reload themes, failed files) and Font Size. Toggles apply live; the SDK rows write like the Settings sheet did, the browser rows persist under omp.display.* and omp.sidebar*. Transcript's Tool Cards picks Collapsed or Expanded, Tool Layout picks Full or Consolidated, and Tool Output Rows shows while Expanded is selected; Tool Activity picks Detailed, Concise or Hidden. Status's Usage Items lists the facts usage lines hold.",
			seed: () => {
				seedAppearanceSettings();
				seedThemes();
			},
			render: (ctx) => <AppearanceSheet onClose={ctx.close} />,
		},
		{
			name: "Unlinked themes",
			description:
				"The chain toggle is released: Light theme and Dark theme pickers, each listing the themes that have that variant, with Mode set to Light.",
			seed: () => {
				seedAppearanceSettings();
				seedThemes({ mode: "light", linked: false, light: "gruvbox", dark: "everforest" });
			},
			render: (ctx) => <AppearanceSheet onClose={ctx.close} />,
		},
		{
			name: "Selected theme unavailable",
			description:
				"The stored dark theme file is gone: the picker says so, the app renders the default for that scheme, and the stored id is kept.",
			seed: () => {
				seedAppearanceSettings();
				seedThemes({ linked: false, dark: "removed-theme" });
			},
			render: (ctx) => <AppearanceSheet onClose={ctx.close} />,
		},
		{
			name: "Consolidated tool layout, expanded cards",
			description:
				"Tool Layout is Consolidated while Tool Cards stays Expanded: Tool Output Rows still shows (it follows Expanded regardless of layout), and each tool run starts open with expanded card bodies inside; clicking its summary row folds it.",
			seed: () => {
				seedAppearanceSettings();
				seedThemes();
				setState("display", { toolCards: "expanded", toolLayout: "consolidated" });
			},
			render: (ctx) => <AppearanceSheet onClose={ctx.close} />,
		},
		{
			name: "Collapsed cards, consolidated tool layout",
			description:
				"Tool Cards Collapsed with Tool Layout Consolidated: Tool Output Rows hides, runs start closed as summary rows, and opening one draws its cards header-only.",
			seed: () => {
				seedAppearanceSettings();
				seedThemes();
				setState("display", { toolCards: "collapsed", toolLayout: "consolidated" });
			},
			render: (ctx) => <AppearanceSheet onClose={ctx.close} />,
		},
		{
			name: "Preferences on",
			description: "Soft Fade and both sidebar row options on; the same rows from the store.",
			seed: () => {
				seedAppearanceSettings();
				seedThemes();
				setState("display", "softFade", true);
				setState({ sidebarSessionTitleLines: 2, sidebarTitleFirst: true, sidebarUsage: false });
			},
			render: (ctx) => <AppearanceSheet onClose={ctx.close} />,
		},
		{
			name: "Settings loading",
			description:
				"The session's settings have not arrived: the SDK rows are replaced by a note, the browser rows work.",
			seed: () => {
				seedThemes();
				setState("currentWorkspaceId", "sess_09a41c");
				answerCalls({ getSettings: () => Promise.withResolvers<unknown>().promise });
			},
			render: (ctx) => <AppearanceSheet onClose={ctx.close} />,
		},
	],
});
