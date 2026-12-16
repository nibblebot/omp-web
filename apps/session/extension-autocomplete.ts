// Extension autocomplete providers (`ctx.ui.addAutocompleteProvider`) in the web host.
//
// The SDK's terminal host stacks every registered factory over its built-in editor provider, in
// registration order (modes/interactive-mode.ts #applyAutocompleteProvider). The browser composer
// keeps its own built-in completions (slash commands, files, models, emoji), so here the stack sits
// over an empty base: `getSuggestions` answers null and `applyCompletion` replaces the prefix, as
// the SDK's CombinedAutocompleteProvider does for a plain item. Factories are kept for the life of
// the entry; an extension that registers again (kata, per UI context) guards itself.
//
// Advertisement: `extensionAutocompleteAdvert` feeds the additive `extensionAutocomplete` field of
// the `state` frame (daemon-broker buildStateSnapshot). The state frame is primed to every client
// that attaches and rebroadcast whenever a factory is added (the listener collab-session installs),
// so the composer learns that providers exist, and which characters trigger them, without a
// round trip and without a new frame type.
//
// The composer asks `extensionCompletions` with `[text, cursor]`. Every row's edit is precomputed
// here by the stack's `applyCompletion`, so picking a row is synchronous in the browser and never
// calls back; `onApplied` never runs.

import type {
	AutocompleteItem,
	AutocompleteProvider,
} from "@oh-my-pi/pi-coding-agent/autocomplete/autocomplete";
import type { AutocompleteProviderFactory } from "@oh-my-pi/pi-coding-agent/extensibility/extensions/types";
import type {
	ExtensionAutocompleteAdvert,
	ExtensionCompletionEdit,
	ExtensionCompletionItem,
	ExtensionCompletionsReply,
} from "#lib/wire/protocol";
import type { SessionEntry } from "./session-entry";

/** Rows one answer carries: the SDK editor's most visible autocomplete rows. */
export const EXTENSION_COMPLETION_MAX_ITEMS = 20;
/** Characters kept of a row's label and description. */
const TEXT_CAP = 200;
/** Longest a provider may take before the call answers null. */
export const EXTENSION_COMPLETION_TIMEOUT_MS = 5_000;
/** Trigger strings advertised at most, and the longest one kept. */
const MAX_TRIGGERS = 16;
const MAX_TRIGGER_CHARS = 8;

interface ProviderStack {
	factories: AutocompleteProviderFactory[];
	/** The factories applied over the base, rebuilt when one is added; kept so a wrapper's own state survives between calls. */
	provider: AutocompleteProvider | null;
	/** The call in flight; a newer call aborts it. */
	pending: AbortController | null;
	onChange: (() => void) | null;
}

const stacks = new WeakMap<SessionEntry, ProviderStack>();

function stackOf(entry: SessionEntry): ProviderStack {
	let stack = stacks.get(entry);
	if (!stack) {
		stack = { factories: [], provider: null, pending: null, onChange: null };
		stacks.set(entry, stack);
	}
	return stack;
}

/** The empty base: no rows of its own; a plain item replaces the prefix before the cursor. */
function baseProvider(): AutocompleteProvider {
	return {
		getSuggestions: async () => null,
		applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
			const line = lines[cursorLine] ?? "";
			const beforePrefix = line.slice(0, cursorCol - prefix.length);
			const next = [...lines];
			next[cursorLine] = beforePrefix + item.value + line.slice(cursorCol);
			return { lines: next, cursorLine, cursorCol: beforePrefix.length + item.value.length };
		},
	};
}

/** Every factory over the base, in order; one that throws or returns no provider is skipped, as the TUI does. */
function buildProvider(factories: readonly AutocompleteProviderFactory[]): AutocompleteProvider {
	let provider = baseProvider();
	for (const factory of factories) {
		try {
			const wrapped = factory(provider);
			if (
				wrapped &&
				typeof wrapped.getSuggestions === "function" &&
				typeof wrapped.applyCompletion === "function"
			) {
				provider = wrapped;
			} else {
				console.warn(
					"omp-session: extension autocomplete provider factory returned an invalid provider; skipping it",
				);
			}
		} catch (error) {
			console.warn(
				`omp-session: extension autocomplete provider factory threw; skipping it: ${String(error)}`,
			);
		}
	}
	return provider;
}

/** `ctx.ui.addAutocompleteProvider` of the browser host: stack the factory and tell attached clients. */
export function addExtensionAutocompleteProvider(
	entry: SessionEntry,
	factory: AutocompleteProviderFactory,
): void {
	const stack = stackOf(entry);
	stack.factories.push(factory);
	stack.provider = buildProvider(stack.factories);
	stack.onChange?.();
}

/** Run `onChange` (a state broadcast) whenever a factory is added to `entry`'s stack. */
export function watchExtensionAutocomplete(entry: SessionEntry, onChange: () => void): void {
	stackOf(entry).onChange = onChange;
}

/** The `state` frame's `extensionAutocomplete` field; undefined while no provider is registered. */
export function extensionAutocompleteAdvert(
	entry: SessionEntry,
): ExtensionAutocompleteAdvert | undefined {
	const provider = stacks.get(entry)?.provider;
	if (!provider) return undefined;
	// pi's optional provider field; the SDK's AutocompleteProvider type does not declare it.
	const raw = "triggerCharacters" in provider ? provider.triggerCharacters : undefined;
	if (!Array.isArray(raw)) return {};
	const triggers = [
		...new Set(
			raw.filter(
				(t): t is string => typeof t === "string" && t.length > 0 && t.length <= MAX_TRIGGER_CHARS,
			),
		),
	].slice(0, MAX_TRIGGERS);
	return triggers.length > 0 ? { triggers } : {};
}

/** Validates the text and UTF-16 cursor args (as the word-prediction calls do). */
function checkedTextCursor(text: unknown, cursor: unknown): { text: string; cursor: number } {
	if (
		typeof text !== "string" ||
		typeof cursor !== "number" ||
		!Number.isInteger(cursor) ||
		cursor < 0 ||
		cursor > text.length
	) {
		throw new Error("cursor must be an integer UTF-16 offset within text");
	}
	return { text, cursor };
}

function plain(text: string): string {
	return Bun.stripANSI(text).slice(0, TEXT_CAP);
}

/** The edit that turns `before` into `after`: the span between their common prefix and suffix. */
function diffEdit(before: string, after: string, caret: number): ExtensionCompletionEdit {
	const max = Math.min(before.length, after.length);
	let start = 0;
	while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
	let tail = 0;
	while (
		tail < max - start &&
		before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)
	) {
		tail++;
	}
	return {
		start,
		end: before.length - tail,
		insert: after.slice(start, after.length - tail),
		caret,
	};
}

/** The edit `applyCompletion` makes for `item`; null when it throws or answers something malformed. */
function editFor(
	provider: AutocompleteProvider,
	text: string,
	lines: string[],
	cursorLine: number,
	cursorCol: number,
	item: AutocompleteItem,
	prefix: string,
): ExtensionCompletionEdit | null {
	let applied: { lines: unknown; cursorLine: unknown; cursorCol: unknown } | undefined;
	try {
		// A copy: an apply that edits the array in place must not leak into the next row's.
		applied = provider.applyCompletion([...lines], cursorLine, cursorCol, item, prefix);
	} catch {
		return null;
	}
	const { lines: next, cursorLine: line, cursorCol: col } = applied ?? {};
	if (
		!Array.isArray(next) ||
		!next.every((l) => typeof l === "string") ||
		typeof line !== "number" ||
		typeof col !== "number" ||
		!Number.isInteger(line) ||
		!Number.isInteger(col) ||
		line < 0 ||
		line >= next.length ||
		col < 0 ||
		col > next[line]!.length
	) {
		return null;
	}
	let caret = col;
	for (let i = 0; i < line; i++) caret += next[i]!.length + 1;
	return diffEdit(text, next.join("\n"), caret);
}

/** Resolves null once `signal` aborts. */
function whenAborted(signal: AbortSignal): Promise<null> {
	const { promise, resolve } = Promise.withResolvers<null>();
	if (signal.aborted) resolve(null);
	else signal.addEventListener("abort", () => resolve(null), { once: true });
	return promise;
}

async function extensionCompletions(
	entry: SessionEntry,
	args: unknown[],
): Promise<ExtensionCompletionsReply> {
	const { text, cursor } = checkedTextCursor(args[0], args[1]);
	const stack = stacks.get(entry);
	const provider = stack?.provider;
	if (!stack || !provider) return null;
	stack.pending?.abort();
	const controller = new AbortController();
	stack.pending = controller;
	const timer = setTimeout(() => controller.abort(), EXTENSION_COMPLETION_TIMEOUT_MS);
	try {
		const lines = text.split("\n");
		const before = text.slice(0, cursor);
		const cursorLine = lines.length - text.slice(cursor).split("\n").length;
		const cursorCol = cursor - (before.lastIndexOf("\n") + 1);
		let found: { items: AutocompleteItem[]; prefix: string } | null;
		try {
			found = await Promise.race([
				provider.getSuggestions(lines, cursorLine, cursorCol, controller.signal),
				whenAborted(controller.signal),
			]);
		} catch {
			return null;
		}
		if (controller.signal.aborted || !found || typeof found.prefix !== "string") return null;
		if (!Array.isArray(found.items)) return null;
		const items: ExtensionCompletionItem[] = [];
		for (const item of found.items) {
			if (items.length >= EXTENSION_COMPLETION_MAX_ITEMS) break;
			if (!item || typeof item.value !== "string") continue;
			const edit = editFor(provider, text, lines, cursorLine, cursorCol, item, found.prefix);
			if (!edit) continue;
			const label = plain(typeof item.label === "string" ? item.label : item.value);
			const description =
				typeof item.description === "string" ? plain(item.description) : undefined;
			items.push(description ? { label, description, edit } : { label, edit });
		}
		return items.length > 0 ? { prefix: found.prefix, items } : null;
	} finally {
		clearTimeout(timer);
		if (stack.pending === controller) stack.pending = null;
	}
}

/** The `extensionCompletions` session method. */
export function createExtensionAutocompleteMethods(): Record<
	string,
	(entry: SessionEntry, args: unknown[]) => Promise<unknown>
> {
	return { extensionCompletions };
}
