import { onMount, type Component } from "solid-js";
import { AskForm } from "../../../web/components/requests/AskForm";
import {
	askFormAcceptingImages,
	askFormDeclinable,
	askFormParams,
	askFormWithDeadline,
	askLongFormParams,
	askRequiredFormParams,
} from "../../fixtures/dialogs";
import { defineStory } from "../../registry";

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

/**
 * The ask tool's HTML form, drawn by the AskBar for a `formDialog` ui_request: titled
 * sections, context blocks (text, list, pre, table, pictures) and fields (radio and
 * checkbox groups with an Other answer, selects, inputs, textareas). A chosen option
 * offers a Note button, and on a request that accepts images the note takes pasted ones. The AskBar story shows it docked above the composer; these
 * variants render the form itself.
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
			name: "Required and out-of-range fields",
			description:
				"Submit validates with the SDK's field rules: a missing version, an unchecked required group and a rollout over its maximum.",
			render: () => <AskForm id="form_72" params={askRequiredFormParams} />,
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
