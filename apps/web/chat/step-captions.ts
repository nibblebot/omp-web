import type { ChatItem } from "../state";

/**
 * Where each tool-calling step's caption (`display.stepSummaries`) draws: under the last call the step
 * made, mapped from that call's item id to the `timestamp`s of the assistant messages whose steps end
 * there, in stream order. A step is an assistant item and the calls that follow it before the next
 * assistant or user item; one with no call drawn has no caption (the answer that ends a turn, or a step
 * whose cards are hidden). `cardOf` names the call whose card draws a call: a folded wait run draws at
 * its first call, so every step ending anywhere in it captions that card. Pass the items that draw.
 */
export function stepCaptionAnchors(
	items: readonly ChatItem[],
	cardOf: (toolItemId: number) => number,
): Map<number, number[]> {
	const anchors = new Map<number, number[]>();
	let step: { timestamp: number; last: number | undefined } | undefined;
	const close = (): void => {
		if (step?.last === undefined) return;
		const host = cardOf(step.last);
		const stamps = anchors.get(host);
		if (stamps === undefined) anchors.set(host, [step.timestamp]);
		else stamps.push(step.timestamp);
	};
	for (const item of items) {
		if (item.kind === "tool") {
			if (step !== undefined) step.last = item.id;
		} else if (item.kind === "assistant" || item.kind === "user") {
			close();
			step =
				item.kind === "assistant" && item.timestamp !== undefined
					? { timestamp: item.timestamp, last: undefined }
					: undefined;
		}
	}
	close();
	return anchors;
}
