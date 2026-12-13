import { onMount, type Component } from "solid-js";
import { AskForm } from "../../../web/components/requests/AskForm";
import {
	askDeckFormParams,
	askFormAcceptingImages,
	askFormDeclinable,
	askFormParams,
	askFormWithDeadline,
	askLongFormParams,
	askRequiredFormParams,
	askRichFormParams,
} from "../../fixtures/dialogs";
import { defineStory } from "../../registry";

/** A required form with a value out of range typed in: its rule is flagged, and Submit still sends. */
const FormWithRuleBreaks: Component = () => {
	let host!: HTMLDivElement;
	onMount(() => {
		setTimeout(() => {
			const rollout = host.querySelector<HTMLInputElement>('input[type="number"]');
			if (rollout === null) return;
			rollout.value = "250";
			rollout.dispatchEvent(new Event("input", { bubbles: true }));
		}, 0);
	});
	return (
		<div ref={host}>
			<AskForm id="form_78" params={askRequiredFormParams} />
		</div>
	);
};

/** The agent form with the preselected option's note open and typed into, as a user would. */
const FormWithNote: Component = () => {
	let host!: HTMLDivElement;
	onMount(() => {
		// After the stage has attached the form: its controls answer real clicks and input.
		setTimeout(() => {
			host.querySelector<HTMLButtonElement>(".ask-form-note-toggle")?.click();
			const note = host.querySelector<HTMLTextAreaElement>(".ask-form-note-input");
			if (note === null) return;
			note.value = "Keep the file next to the session logs so backups pick it up.";
			note.dispatchEvent(new Event("input", { bubbles: true }));
		}, 0);
	});
	return (
		<div ref={host}>
			<AskForm id="form_75" params={askFormParams} />
		</div>
	);
};

/** A small screenshot stand-in: an SVG with a size. A model cannot take SVG, so the note converts it to PNG and reads `[Image #1, 320x120]` off the result. */
const SCREENSHOT = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120" viewBox="0 0 320 120">
<rect width="320" height="120" rx="8" fill="#1e1e2e"/>
<rect x="12" y="12" width="296" height="22" rx="4" fill="#313244"/>
<rect x="12" y="46" width="180" height="14" rx="3" fill="#89b4fa"/>
<rect x="12" y="68" width="240" height="14" rx="3" fill="#a6e3a1"/>
<rect x="12" y="90" width="120" height="14" rx="3" fill="#f9e2af"/>
</svg>`;

/** A form that takes images, its preselected option's note typed into and a screenshot pasted at the end, as a user would. */
const FormWithPastedImage: Component = () => {
	let host!: HTMLDivElement;
	onMount(() => {
		setTimeout(() => {
			host.querySelector<HTMLButtonElement>(".ask-form-note-toggle")?.click();
			const note = host.querySelector<HTMLTextAreaElement>(".ask-form-note-input");
			if (note === null) return;
			note.value = "The sizes match this panel: ";
			note.dispatchEvent(new Event("input", { bubbles: true }));
			// A real paste event through the note's own handler: the image is read, sized and added.
			const clipboardData = new DataTransfer();
			clipboardData.items.add(new File([SCREENSHOT], "screenshot.svg", { type: "image/svg+xml" }));
			note.dispatchEvent(
				new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
			);
		}, 0);
	});
	return (
		<div ref={host}>
			<AskForm id="form_76" params={askFormAcceptingImages} />
		</div>
	);
};

/** Paste the screenshot stand-in into the first textarea and the Other answer, as a user would. */
const FormWithFieldImages: Component = () => {
	let host!: HTMLDivElement;
	onMount(() => {
		setTimeout(() => {
			const paste = (box: HTMLTextAreaElement | HTMLInputElement | null): void => {
				if (box === null) return;
				box.focus();
				const clipboardData = new DataTransfer();
				clipboardData.items.add(
					new File([SCREENSHOT], "screenshot.svg", { type: "image/svg+xml" }),
				);
				box.dispatchEvent(
					new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
				);
			};
			paste(host.querySelector<HTMLTextAreaElement>(".ask-form-textarea"));
			paste(host.querySelector<HTMLInputElement>('input[aria-label^="Other:"]'));
		}, 0);
	});
	return (
		<div ref={host}>
			<AskForm id="form_77" params={askRichFormParams} />
		</div>
	);
};

/**
 * The ask tool's HTML form, drawn by the AskBar for a `formDialog` ui_request: titled
 * sections, context blocks (text, list, pre, table, pictures, a drawn Mermaid diagram,
 * `<mark>` highlights) and fields (radio and checkbox groups with an Other answer, selects,
 * inputs, textareas). A chosen option offers a Note button; a request that accepts images
 * takes pasted ones in notes, text fields and Other answers. A `<booldeck>` deck draws as a
 * swipe deck. Rule breaks are warnings and Submit always sends. The AskBar story shows the
 * dock above the composer; these variants render the form itself.
 */
export default defineStory({
	id: "requests-ask-form",
	title: "AskForm",
	component: { file: "apps/web/components/requests/AskForm.tsx", export: "AskForm" },
	variants: [
		{
			name: "Agent form",
			description:
				"A recommended radio option preselected, a checkbox group, a select, a number and a textarea, with a picture and a table as context.",
			render: () => <AskForm id="form_71" params={askFormParams} />,
		},
		{
			name: "Writing a note on a chosen option",
			description:
				"Note on the picked store opened and typed into: the note goes to the agent with the answer while that option stays chosen. Pick another option and the note stays as a draft that is not sent.",
			render: () => <FormWithNote />,
		},
		{
			name: "Pasting an image into a note",
			description:
				"A request that accepts images: pasting into the open note adds an [Image #N, WxH] marker at the cursor and a thumbnail with a remove button; the pasted SVG is converted to PNG first, as the image a model gets. Delete the marker and its thumbnail dims: an image without its marker is not sent. Without acceptImages the note takes no images and shows nothing new.",
			render: () => <FormWithPastedImage />,
		},
		{
			name: "Pasting images into fields and Other",
			description:
				"A request that accepts images: a paste into a text field or a choice's Other answer adds an [Image #N, WxH] marker at the cursor and a thumbnail. The submit carries the images beside the answer with the markers renumbered by appearance; deleting a marker drops its image.",
			render: () => <FormWithFieldImages />,
		},
		{
			name: "Highlights and a drawn diagram",
			description:
				'<mark> text draws highlighted, and a <pre class="mermaid"> diagram is drawn by Mermaid as a sanitized SVG image; the source shows until it draws or when it cannot.',
			render: () => <AskForm id="form_79" params={askRichFormParams} />,
		},
		{
			name: "Rule breaks are warnings",
			description:
				"The rollout is over its maximum: the field is flagged, a warning counts the broken answers, and Submit still sends them (SDK 19.2.0). A fresh form flags nothing until a field is touched.",
			render: () => <FormWithRuleBreaks />,
		},
		{
			name: "Required and out-of-range fields",
			description:
				"The SDK's field rules flag a missing version, an unchecked required group and a rollout over its maximum. None of them blocks Submit.",
			render: () => <AskForm id="form_72" params={askRequiredFormParams} />,
		},
		{
			name: "Swipe deck",
			description:
				"A <booldeck> deck: the top card's content, its Yes/No sides and Skip, a note, a pip per card to revisit it and a Back step. Swiping a card right, left or up decides it; every card decided shows the tally, and Submit sends the verdicts and notes.",
			render: () => <AskForm id="form_80" params={askDeckFormParams} />,
		},
		{
			name: "With a deadline",
			description: "The header counts down to the deadline the session set.",
			render: () => <AskForm id="form_73" params={askFormWithDeadline(Date.now() + 90_000)} />,
		},
		{
			name: "Declinable (MCP elicitation)",
			description:
				"An MCP server's elicitation: the header offers Decline, which tells the server the user refused to answer, while closing the form (Esc or Cancel) is still a cancel. Only a request that sets `declinable` draws it.",
			render: () => <AskForm id="form_77" params={askFormDeclinable} />,
		},
		{
			name: "Long form",
			description: "Eight sections: the body scrolls inside the dock.",
			render: () => <AskForm id="form_74" params={askLongFormParams} />,
		},
	],
});
