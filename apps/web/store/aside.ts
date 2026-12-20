import type { AsideAnswer, AsideHandBack, ImageArg } from "#lib/wire/protocol";
import { splitTextAttachments } from "../prompt/attachments";
import { setPromptInsert } from "./chat";
import { composerContent } from "./drafts";
import { settingValue } from "./settings";
import { pushNotice } from "../state";
import { call } from "./transport";

/**
 * `steeringTarget: aside`. While the agent works, a plain message goes to the session's aside
 * (`steerAside`): a /btw side turn answers it at once, in the agent's voice, as a transcript note,
 * and steers the agent only with what it must act on. Whatever the aside has not judged when the
 * run ends is sent to the agent unchanged, or, when the run was stopped, comes back here
 * (`aside_handback`) into the composer that sent it.
 */

/** The ids `steerAside` answered this tab, until their hand-back or the end of the page. */
const sent = new Set<string>();
/** A bound on the ids kept, so a long session cannot grow the set without limit. */
const MAX_REMEMBERED = 200;

/**
 * Whether an aside answers a plain message sent now: the user chose it, the agent is working, and the
 * message is not audio (a side turn cannot hear it). Read live from the boot settings, as the
 * terminal reads it on each submit.
 */
export function asideSteeringApplies(streaming: boolean, hasAudio: boolean): boolean {
	return streaming && !hasAudio && settingValue<string>("steeringTarget") === "aside";
}

/** Sends a message through the aside; the session steers the agent as usual when no side turn took it. */
export async function steerViaAside(text: string, images: ImageArg[] | undefined): Promise<void> {
	const answer = (await call("steerAside", [text, images])) as AsideAnswer;
	if (answer.taken) {
		sent.add(answer.id);
		if (sent.size > MAX_REMEMBERED) sent.delete(sent.values().next().value as string);
		return;
	}
	await call("steer", [text, images]);
}

/**
 * Messages the aside gave back (the agent was stopped before it passed them on): the ones this tab
 * sent return to the composer, ahead of whatever was typed since, as a stopped turn's draft does.
 */
export function applyAsideHandBack(messages: readonly AsideHandBack[]): void {
	const mine = messages.filter((message) => sent.delete(message.id));
	if (mine.length === 0) return;
	const restored = mine.map((message) => splitTextAttachments(message.text));
	const text = restored
		.map((part) => part.text)
		.filter((part) => part.length > 0)
		.join("\n");
	const files = restored.flatMap((part) => part.files);
	const images = mine.flatMap((message) => message.images ?? []);
	const later = composerContent();
	setPromptInsert({
		text: later.text.length > 0 ? (text ? `${text}\n${later.text}` : later.text) : text,
		...(images.length > 0 || later.images.length > 0
			? { images: [...images, ...later.images] }
			: {}),
		...(files.length > 0 || later.files.length > 0 ? { files: [...files, ...later.files] } : {}),
		replace: true,
	});
	pushNotice(
		"info",
		mine.length === 1
			? "The agent stopped: your message went back to the editor"
			: `The agent stopped: your ${mine.length} messages went back to the editor`,
	);
}
