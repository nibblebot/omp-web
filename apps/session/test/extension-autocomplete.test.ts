import { describe, expect, spyOn, test } from "bun:test";
import type {
	AutocompleteItem,
	AutocompleteProvider,
} from "@oh-my-pi/pi-coding-agent/autocomplete/autocomplete";
import type { AutocompleteProviderFactory } from "@oh-my-pi/pi-coding-agent/extensibility/extensions/types";
import type { ExtensionCompletionEdit, ExtensionCompletionsReply } from "#lib/wire/protocol";
import {
	addExtensionAutocompleteProvider,
	createExtensionAutocompleteMethods,
	extensionAutocompleteAdvert,
	watchExtensionAutocomplete,
} from "../extension-autocomplete";
import type { SessionEntry } from "../session-entry";

const { extensionCompletions } = createExtensionAutocompleteMethods();

function newEntry(): SessionEntry {
	return {} as SessionEntry;
}

async function ask(entry: SessionEntry, text: string, cursor = text.length) {
	return (await extensionCompletions!(entry, [text, cursor])) as ExtensionCompletionsReply;
}

function applied(text: string, edit: ExtensionCompletionEdit): { text: string; caret: number } {
	return {
		text: text.slice(0, edit.start) + edit.insert + text.slice(edit.end),
		caret: edit.caret,
	};
}

/** Shaped like kata's `ticketAutocomplete`: prefixes its rows over `current`, applies its own. */
function ticketFactory(
	tickets: { id: string; title: string }[],
): (current: AutocompleteProvider) => AutocompleteProvider & { triggerCharacters: string[] } {
	return (current) => {
		const ours = new Set<string>();
		const inner = current as AutocompleteProvider & { triggerCharacters?: string[] };
		return {
			triggerCharacters: [...new Set([...(inner.triggerCharacters ?? []), "#"])],
			async getSuggestions(lines, cursorLine, cursorCol, signal) {
				const base = await current.getSuggestions(lines, cursorLine, cursorCol, signal);
				const match = /(?:^|\s)#([^\s#]*)$/.exec((lines[cursorLine] ?? "").slice(0, cursorCol));
				if (!match) return base;
				const prefix = `#${match[1]}`;
				const found = tickets.filter((t) => t.id.split("#")[1]!.startsWith(match[1]!));
				if (found.length === 0) return base;
				if (base?.items.length && base.prefix !== prefix) return base;
				for (const t of found) ours.add(t.id);
				return {
					prefix,
					items: [
						...found.map((t) => ({ value: t.id, label: t.id, description: t.title })),
						...(base?.items ?? []),
					],
				};
			},
			applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
				if (!ours.has(item.value)) {
					return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
				}
				const line = lines[cursorLine] ?? "";
				const start = cursorCol - prefix.length;
				const inserted = `${item.value} `;
				const next = line.slice(0, start) + inserted + line.slice(cursorCol);
				return {
					lines: lines.map((l, i) => (i === cursorLine ? next : l)),
					cursorLine,
					cursorCol: start + inserted.length,
				};
			},
		};
	};
}

/** A provider registered under the ticket one: offers `items` for any `#` token, applied by the base. */
function plainFactory(items: AutocompleteItem[]): AutocompleteProviderFactory {
	return (current) => ({
		...current,
		getSuggestions: async (lines, cursorLine, cursorCol) => {
			const match = /#\S*$/.exec((lines[cursorLine] ?? "").slice(0, cursorCol));
			return match ? { prefix: match[0], items } : null;
		},
		applyCompletion: (...args) => current.applyCompletion(...args),
	});
}

describe("extension autocomplete providers", () => {
	test("a session without providers advertises nothing and answers null", async () => {
		const entry = newEntry();
		expect(extensionAutocompleteAdvert(entry)).toBeUndefined();
		expect(await ask(entry, "#ab")).toBeNull();
	});

	test("ticket rows come with their trigger and an edit that inserts the id at the token", async () => {
		const entry = newEntry();
		let changes = 0;
		watchExtensionAutocomplete(entry, () => changes++);
		addExtensionAutocompleteProvider(
			entry,
			ticketFactory([{ id: "omp-web#abcd", title: "\u001b[1mFix\u001b[0m the thing" }]),
		);
		expect(changes).toBe(1);
		expect(extensionAutocompleteAdvert(entry)).toEqual({ triggers: ["#"] });

		const text = "first line\nsee #ab please";
		const cursor = text.indexOf(" please");
		const reply = await ask(entry, text, cursor);
		expect(reply?.prefix).toBe("#ab");
		expect(reply?.items.map((i) => [i.label, i.description])).toEqual([
			["omp-web#abcd", "Fix the thing"],
		]);
		expect(applied(text, reply!.items[0]!.edit)).toEqual({
			text: "first line\nsee omp-web#abcd  please",
			caret: "first line\nsee omp-web#abcd ".length,
		});
	});

	test("rows of a provider below pass through to the base apply; a row whose apply throws is skipped", async () => {
		const entry = newEntry();
		addExtensionAutocompleteProvider(
			entry,
			plainFactory([
				{ value: "#abc-other", label: "other" },
				{ value: "boom", label: "boom" },
			]),
		);
		addExtensionAutocompleteProvider(entry, (current) => ({
			...current,
			getSuggestions: (...args) => current.getSuggestions(...args),
			applyCompletion: (lines, line, col, item, prefix) => {
				if (item.value === "boom") throw new Error("boom");
				return current.applyCompletion(lines, line, col, item, prefix);
			},
		}));
		addExtensionAutocompleteProvider(entry, ticketFactory([{ id: "omp-web#abcd", title: "T" }]));
		// A factory that throws is skipped (with a warning); the rest of the stack still answers.
		const warn = spyOn(console, "warn").mockImplementation(() => {});
		try {
			addExtensionAutocompleteProvider(entry, () => {
				throw new Error("broken factory");
			});
			expect(warn).toHaveBeenCalledTimes(1);
		} finally {
			warn.mockRestore();
		}

		const reply = await ask(entry, "x #ab");
		expect(reply?.items.map((i) => i.label)).toEqual(["omp-web#abcd", "other"]);
		expect(applied("x #ab", reply!.items[1]!.edit)).toEqual({
			text: "x #abc-other",
			caret: "x #abc-other".length,
		});
	});

	test("a newer call aborts the pending one, which answers null", async () => {
		const entry = newEntry();
		const signals: AbortSignal[] = [];
		addExtensionAutocompleteProvider(entry, (current) => ({
			...current,
			getSuggestions: (lines, cursorLine, cursorCol, signal) => {
				signals.push(signal!);
				if (signals.length === 1) return new Promise(() => {});
				return Promise.resolve({ prefix: "#a", items: [{ value: "#abc", label: "#abc" }] });
			},
		}));

		const first = ask(entry, "#a");
		const second = ask(entry, "#a");
		expect(await first).toBeNull();
		expect(signals[0]!.aborted).toBe(true);
		expect((await second)?.items.map((i) => i.label)).toEqual(["#abc"]);
	});

	test("rejects a cursor outside the text", async () => {
		await expect(extensionCompletions!(newEntry(), ["ab", 3])).rejects.toThrow(
			"cursor must be an integer UTF-16 offset within text",
		);
	});
});
