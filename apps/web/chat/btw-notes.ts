import type { ChatItem } from "../state";
import type { BtwRecordView } from "../store/slices/btw";

/**
 * Put the saved side questions into a transcript where they were asked: each note goes before
 * the first user or assistant message created after its question (the TUI's rule; the
 * session keeps no transcript entry for a side question), or at the end when no later message
 * exists. Two notes at one place keep the order they were asked in.
 *
 * Every other item keeps its object, and a note already in `items` keeps its own, so a
 * transcript that already shows the notes comes back as `items` itself. A note whose record
 * is gone drops out. `nextId` allocates the ids of new notes.
 */
export function placeBtwNotes(
	items: readonly ChatItem[],
	records: readonly BtwRecordView[],
	nextId: () => number,
): ChatItem[] {
	const shown = new Map<string, ChatItem>();
	const base: ChatItem[] = [];
	for (const item of items) {
		if (item.kind === "btw") shown.set(item.recordId, item);
		else base.push(item);
	}
	// Message creation times in transcript order; tool, shell and notice items have none of their own.
	const anchors: { at: number; index: number }[] = [];
	base.forEach((item, index) => {
		if ((item.kind === "user" || item.kind === "assistant") && typeof item.timestamp === "number") {
			anchors.push({ at: item.timestamp, index });
		}
	});
	const byIndex = new Map<number, ChatItem[]>();
	for (const record of [...records].sort(
		(a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1),
	)) {
		const at = anchors.find((anchor) => anchor.at > record.createdAt)?.index ?? base.length;
		const note = shown.get(record.id) ?? { kind: "btw", id: nextId(), recordId: record.id };
		const group = byIndex.get(at);
		if (group) group.push(note);
		else byIndex.set(at, [note]);
	}
	const placed: ChatItem[] = [];
	for (let index = 0; index <= base.length; index++) {
		const group = byIndex.get(index);
		if (group) placed.push(...group);
		if (index < base.length) placed.push(base[index]!);
	}
	return placed.length === items.length && placed.every((item, index) => item === items[index])
		? (items as ChatItem[])
		: placed;
}
