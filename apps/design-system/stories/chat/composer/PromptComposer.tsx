import { createEffect, createSignal, onMount } from "solid-js";
import type { ImageArg } from "#lib/wire/protocol";
import type { TextAttachment } from "../../../../web/prompt/attachments";
import type { AudioAttachment } from "../../../../web/prompt/audio";
import { PromptComposer } from "../../../../web/components/chat/composer/PromptComposer";
import { useGhostText } from "../../../../web/components/chat/composer/useGhostText";
import { usePromptAutocomplete } from "../../../../web/components/chat/composer/usePromptAutocomplete";
import { setState } from "../../../../web/state";
import { screenIntegrationMentions, screenPredictions } from "../../../fixtures/composer";
import { askFormParams, askFormRequest } from "../../../fixtures/dialogs";
import { screenAudio } from "../../../fixtures/audio";
import { browserEntries } from "../../../fixtures/models";
import { sessionModel } from "../../../fixtures/overlays";
import {
	screenDraft,
	screenImage,
	screenLongPaste,
	screenSessionSeed,
} from "../../../fixtures/screen";
import { defineStory } from "../../../registry";
import { answerCalls } from "../../../session";

const screenTextFiles: TextAttachment[] = [
	{ id: "story-ts", name: "router.ts", size: 1840, text: "export const route = () => {};\n" },
	{
		id: "story-bin",
		name: "build.bin",
		size: 2_400_000,
		error: '"build.bin" is too large (over ~1MB).',
	},
];

/**
 * Owns the message and attachment signals the way PromptBox does, and wires
 * the real autocomplete and ghost-text hooks so a leading "/" or "@" opens the
 * real popup and Tab, Right and the predictions list work on the keyboard.
 * `lift` pushes the composer down so an open popup (max 300px, above the
 * composer) stays inside the frame. `endsTurn` ends the streamed turn the
 * seed started, which is when the session predicts the next message;
 * `openList` presses Tab once the hint shows. The session predicts only
 * over an empty draft, so `draftAfterPrediction` is typed once the
 * prediction has arrived.
 */
function ComposerHarness(props: {
	initialText: string;
	initialImages?: ImageArg[];
	initialFiles?: TextAttachment[];
	initialAudios?: AudioAttachment[];
	lift?: boolean;
	endsTurn?: boolean;
	openList?: boolean;
	draftAfterPrediction?: string;
}) {
	const [message, setMessage] = createSignal(props.initialText);
	const [images, setImages] = createSignal<ImageArg[]>(props.initialImages ?? []);
	const [audios, setAudios] = createSignal<AudioAttachment[]>(props.initialAudios ?? []);
	const [files, setFiles] = createSignal<TextAttachment[]>(props.initialFiles ?? []);
	let textarea: HTMLTextAreaElement | undefined;
	const ac = usePromptAutocomplete(() => textarea, message, setMessage);
	const ghost = useGhostText(() => textarea, message, setMessage);
	onMount(() => {
		ac.refreshToken();
		if (props.endsTurn) setState("streaming", false);
	});
	let typed = false;
	createEffect(() => {
		if (props.draftAfterPrediction !== undefined && !typed && ghost.text() !== "") {
			typed = true;
			setMessage(props.draftAfterPrediction);
		}
	});
	let listed = false;
	createEffect(() => {
		if (props.openList && !listed && ghost.hint() !== "") {
			listed = true;
			ghost.openAlternatives();
		}
	});
	return (
		<div class="ds-frame">
			<div class="prompt-box">
				<div style={{ "margin-top": props.lift ? "320px" : "0" }}>
					<PromptComposer
						message={message}
						setMessage={setMessage}
						images={images}
						setImages={setImages}
						audios={audios}
						setAudios={setAudios}
						files={files}
						setFiles={setFiles}
						ac={ac}
						ghost={ghost}
						onKeyDown={(e) => {
							// PromptBox's ghost-text keys: the list first, then Tab or Right accepts, Tab lists.
							if (ghost.alternatives.onKeyDown(e)) return;
							if ((e.key === "Tab" && !e.shiftKey) || e.key === "ArrowRight") {
								if (ghost.accept()) e.preventDefault();
								else if (e.key === "Tab" && ghost.openAlternatives()) e.preventDefault();
							}
						}}
						setTextareaRef={(el) => {
							textarea = el;
						}}
						historyOpen={() => false}
						closeHistory={() => {}}
					/>
				</div>
			</div>
		</div>
	);
}

/** A session that has Composer Predictions and Prediction Alternatives on and is mid-turn: the turn ends in the harness, then it predicts. */
function predictionsSeed(): void {
	setState({ streaming: true, settingValues: { "composer.predictions": true } });
	answerCalls({
		predictWord: () => ({ suffix: "" }),
		predictNextMessage: () => ({ text: screenPredictions[0], choices: screenPredictions }),
		restoreComposerPrediction: () => ({ text: null }),
		predictionShown: () => ({}),
		predictionAccepted: () => ({}),
	});
}

/** The session's model takes audio input, so the attach picker accepts WAV and MP3 clips. */
function audioModelSeed(): void {
	setState("model", { ...sessionModel, input: [...sessionModel.input, "audio"] });
}

/** The session answers `getModelBrowser`, which the `^` completion loads when a model token opens. */
function modelCatalogSeed(): void {
	answerCalls({ getModelBrowser: () => browserEntries });
}

/** The session answers `getIntegrationMentions`, which an `@` token and a draft mention both load. */
function integrationMentionsSeed(): void {
	answerCalls({ getIntegrationMentions: () => ({ entries: screenIntegrationMentions }) });
}

/** Same catalog with a model scope set: only anthropic rows carry the `scoped` marker. */
function scopedModelCatalogSeed(): void {
	answerCalls({
		getModelBrowser: () =>
			browserEntries.map((entry) =>
				entry.provider === "anthropic" ? { ...entry, scoped: true as const } : entry,
			),
	});
}

export default defineStory({
	id: "chat-composer-prompt-composer",
	title: "PromptComposer",
	component: {
		file: "apps/web/components/chat/composer/PromptComposer.tsx",
		export: "PromptComposer",
	},
	seed: screenSessionSeed,
	variants: [
		{
			name: "Draft",
			description: "A multi-line message ready to send.",
			render: () => <ComposerHarness initialText={screenDraft} />,
		},
		{
			name: "Slash command picker",
			description: "Typing /mo opens the command completions above the textarea.",
			render: () => <ComposerHarness initialText="/mo" lift />,
		},
		{
			name: "Side question draft",
			description:
				"A draft that starts with ? is the /btw shortcut: the field takes the purple side-question accent and label, and sending asks a side question, answered in a note, never a message to the agent.",
			render: () => <ComposerHarness initialText="?why does the router return a 404 here" />,
		},
		{
			name: "Model mention picker",
			description:
				"Typing ^ lists the session's usable chat models, ranked like the model picker; locked and non-chat models are left out. Accepting a row inserts ^provider/model.",
			seed: modelCatalogSeed,
			render: () => <ComposerHarness initialText="Review this with ^" lift />,
		},
		{
			name: "Model mention effort levels",
			description:
				"After ^provider/model: the popup lists the efforts that model supports (here claude-opus-5-5: low to xhigh). Accepting a row inserts ^provider/model:level, which sets the tagged subagent's effort.",
			seed: modelCatalogSeed,
			render: () => (
				<ComposerHarness initialText="Review this with ^anthropic/claude-opus-5-5:" lift />
			),
		},
		{
			name: "Model mention speed suffixes",
			description:
				"After the model's efforts, the popup lists the service-tier speeds it runs (here gemini-3-pro: fast, slow and std). Accepting one inserts ^provider/model:speed, which sets the tagged subagent's service tier.",
			seed: modelCatalogSeed,
			render: () => <ComposerHarness initialText="Review this with ^google/gemini-3-pro:" lift />,
		},
		{
			name: "Model mention effort and speed",
			description:
				"With an effort already picked, the popup offers only the model's speeds and writes both, as ^provider/model:effort:speed.",
			seed: modelCatalogSeed,
			render: () => (
				<ComposerHarness initialText="Review this with ^anthropic/claude-opus-5-5:high:" lift />
			),
		},
		{
			name: "Model mention in a model scope",
			description:
				"The session was started with a model scope (enabledModels or --models), so ^ lists only the scoped models (here the anthropic ones), as the terminal does.",
			seed: scopedModelCatalogSeed,
			render: () => <ComposerHarness initialText="Review this with ^" lift />,
		},
		{
			name: "Folded large paste",
			description: "A long pasted log, folded in the composer and sent in full.",
			render: () => <ComposerHarness initialText={screenLongPaste} />,
		},
		{
			name: "With image attachment",
			description: "A screenshot attached as a clip above the text.",
			render: () => (
				<ComposerHarness
					initialText="Compare this against the mock"
					initialImages={[screenImage]}
				/>
			),
		},
		{
			name: "With audio attachment",
			description:
				"A WAV clip attached for a model that takes audio: a chip with a player above the text. It is sent with the message and never saved with the draft.",
			seed: audioModelSeed,
			render: () => (
				<ComposerHarness
					initialText="Summarize the action items in this recording"
					initialAudios={[screenAudio]}
				/>
			),
		},
		{
			name: "Audio on a model without audio",
			description:
				"The clip stays attached after a switch to a model that does not take audio. The chip shows the error tone and Send refuses with a notice until the clip is removed.",
			render: () => (
				<ComposerHarness
					initialText="Summarize the action items in this recording"
					initialAudios={[screenAudio]}
				/>
			),
		},
		{
			name: "With text attachments",
			description:
				"A readable file as a removable chip, and an oversize file as a chip with its error in the error tone. Text is sent with the message, not pasted into the draft.",
			render: () => (
				<ComposerHarness
					initialText="Why does the router return a 404 here?"
					initialFiles={screenTextFiles}
				/>
			),
		},
		{
			name: "Tool mention picker",
			description:
				"Typing @ lists the session's tool mentions: @computer, @browser, and @int: entries from the SDK's integration mention source. Accepting a row inserts its mention URL unchanged.",
			seed: integrationMentionsSeed,
			render: () => <ComposerHarness initialText="Enable @" lift />,
		},
		{
			name: "With a tool mention",
			description:
				"A draft carrying the SDK's help://eval/computer token shows a removable chip labeled Computer use, fed by the session's mention entries; removing it deletes the token from the draft.",
			seed: integrationMentionsSeed,
			render: () => (
				<ComposerHarness initialText="Screenshot the settings window help://eval/computer and compare it with the mock" />
			),
		},
		{
			name: "Draft skips the agent's questions",
			description:
				"The ask tool's form waits above the composer (the PromptBox story shows both) and Enter would send this draft as a message, which skips the form: the notice says so. The model then gets the answers already given in the form. A command, a shell run or a follow-up leaves the form waiting and shows no notice.",
			seed: () =>
				setState({
					streaming: true,
					uiRequest: askFormRequest("form_64", { ...askFormParams, reportGiven: "story-form-64" }),
				}),
			render: () => <ComposerHarness initialText="Use Redis, and skip the migration for now" />,
		},
		{
			name: "Prediction ghost",
			description:
				"With Prediction Alternatives on, the turn's prediction request returned four messages. The empty composer ghosts the most likely; Tab or Right inserts it without sending.",
			seed: predictionsSeed,
			render: () => <ComposerHarness initialText="" endsTurn lift />,
		},
		{
			name: "Typed draft keeps a longer ghost",
			description:
				"The ghost follows the first prediction the draft is a prefix of: a typed draft that equals the shorter first prediction still ghosts the longer second.",
			seed: predictionsSeed,
			render: () => (
				<ComposerHarness
					initialText=""
					draftAfterPrediction={screenPredictions[0]!}
					endsTurn
					lift
				/>
			),
		},
		{
			name: "More predictions hint",
			description:
				"A draft that equals a prediction with no longer one to extend to shows the dim ⇥ N more hint; Tab lists them all.",
			seed: predictionsSeed,
			render: () => (
				<ComposerHarness
					initialText=""
					draftAfterPrediction={screenPredictions[3]!}
					endsTurn
					lift
				/>
			),
		},
		{
			name: "Predictions list",
			description:
				"Tab over the hint lists every prediction with the current line selected. Up and Down move, Enter, Tab or Right swap the whole line (never sending), Esc keeps it.",
			seed: predictionsSeed,
			render: () => (
				<ComposerHarness
					initialText=""
					draftAfterPrediction={screenPredictions[2]!}
					endsTurn
					openList
					lift
				/>
			),
		},
	],
});
