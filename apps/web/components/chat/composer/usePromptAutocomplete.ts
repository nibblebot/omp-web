import { createEffect, createMemo, createSignal, on, type Accessor, type Setter } from "solid-js";
import {
	currentToken,
	fenceOpen,
	fuzzyRank,
	sameToken,
	type AcToken,
} from "../../../prompt/autocomplete";
import { commandUsage, currentCommandRegistry } from "../../../prompt/commands";
import {
	emojiInlineReplace,
	emojiSuggestions,
	ensureEmojiTable,
	extractTrigger as extractEmojiTrigger,
} from "../../../prompt/emoji";
import {
	applyExtensionEdit,
	extensionQueryWindow,
	extensionRows,
	extensionToken,
	type ExtensionRow,
} from "../../../prompt/extension-completions";
import { call, listFiles, state } from "../../../state";
import { createDebouncer } from "../../../store/search-debounce";
import { settingValue } from "../../../store/settings";
import { commandLiveState, rankCommands } from "../../../prompt/command-registry";
import { modelMentionRows } from "../../../prompt/model-mention";
import {
	integrationMentionRows,
	parseIntegrationMention,
} from "../../../prompt/mention-integrations";
import {
	integrationMentionEntries,
	loadIntegrationMentions,
} from "../../../store/mention-integrations";
import { loadModelBrowser, recentModels } from "../../../store/models";
import type { AcItem } from "./AutocompletePopup";

/** SDK default for `autocompleteMaxVisible`; the TUI editor clamps to 3..20. */
const MAX_VISIBLE_DEFAULT = 10;

/** Popup row cap from the `autocompleteMaxVisible` setting, clamped like the TUI editor. */
export function clampMaxVisible(value: number | undefined): number {
	const n =
		typeof value === "number" && Number.isFinite(value) ? Math.round(value) : MAX_VISIBLE_DEFAULT;
	return Math.min(20, Math.max(3, n));
}

export interface PromptAutocomplete {
	token: Accessor<AcToken | null>;
	setToken: Setter<AcToken | null>;
	dismissed: Accessor<boolean>;
	setDismissed: Setter<boolean>;
	selected: Accessor<number>;
	setSelected: Setter<number>;
	refreshToken: () => void;
	items: () => AcItem[];
	open: () => boolean;
	apply: (item: AcItem) => void;
	autoGrow: () => void;
	/** Popup row cap (`autocompleteMaxVisible`, clamped 3..20). */
	maxVisible: () => number;
	/** Rewrites a just-typed `:name:` shortcode or emoticon in the textarea; true when it did. */
	inlineEmoji: () => boolean;
}

/**
 * AutocompletePopup state for the prompt composer: the `/…`, `@…`, and `:…`
 * (emoji) token under the caret, popup selection/dismissal, the debounced
 * server-side file walk, and the ranked completion list. PromptBox owns the
 * keyboard state machine and drives everything here; the composer wires it to
 * the textarea events.
 */
export function usePromptAutocomplete(
	getTextarea: () => HTMLTextAreaElement | undefined,
	message: () => string,
	setMessage: Setter<string>,
): PromptAutocomplete {
	const [token, setToken] = createSignal<AcToken | null>(null, { equals: sameToken });
	const [dismissed, setDismissed] = createSignal(false);
	const [selected, setSelected] = createSignal(0);
	const [files, setFiles] = createSignal<string[]>([]);
	const [emojiReady, setEmojiReady] = createSignal(false);
	/** The latest extension answer, for the token and session it was asked for. */
	const [extension, setExtension] = createSignal<{
		sessionId: string;
		token: AcToken;
		rows: ExtensionRow[];
	} | null>(null);
	let debounceTimer: number | undefined;

	// settingValue is reactive: memoized lists and handlers follow live changes.
	const emojiOn = () => settingValue<boolean>("emojiAutocomplete") !== false;
	const maxVisible = () => clampMaxVisible(settingValue<number>("autocompleteMaxVisible"));

	const autoGrow = () => {
		const ta = getTextarea();
		if (!ta) return;
		ta.style.height = "auto";
		// scrollHeight leaves out the borders that the border-box height includes; without them
		// the box is 2px short and overflows, which shows a classic scrollbar.
		ta.style.height = `${ta.scrollHeight + ta.offsetHeight - ta.clientHeight}px`;
	};

	/** `:name` token ending at the caret; null outside the setting, inside a code fence, or with no trigger. */
	const emojiToken = (text: string, caret: number): AcToken | null => {
		if (!emojiOn()) return null;
		const before = text.slice(0, caret);
		if (fenceOpen(before)) return null;
		const trig = extractEmojiTrigger(before);
		if (!trig) return null;
		void ensureEmojiTable().then(() => setEmojiReady(true));
		return { mode: "emoji", query: trig.query, start: caret - trig.prefix.length, end: caret };
	};

	const refreshToken = () => {
		if (dismissed()) return;
		const ta = getTextarea();
		const text = message();
		const caret = ta?.selectionStart ?? text.length;
		setToken(
			currentToken(text, caret) ??
				emojiToken(text, caret) ??
				extensionToken(text, caret, state.extensionAutocomplete),
		);
	};

	// Extension completions (`ctx.ui.addAutocompleteProvider` in the session): one call per
	// typing pause, only while the session advertises a provider whose trigger the token holds
	// (extensionToken). Latest wins; an answer for another session, token or draft is dropped.
	// A failed call (an older session, a timeout) only shows no rows: it never toasts or logs.
	const extensionAsk = createDebouncer(150);
	let extensionSeq = 0;
	const dropExtension = () => {
		extensionSeq++;
		extensionAsk.cancel();
		setExtension(null);
	};
	createEffect(() => {
		const t = token();
		if (t?.mode !== "extension") {
			dropExtension();
			return;
		}
		extensionAsk.schedule(() => {
			const seq = ++extensionSeq;
			const sessionId = state.sessionId;
			const text = message();
			const { args, offset } = extensionQueryWindow(text, t.end);
			call("extensionCompletions", args, 10_000).then(
				(reply) => {
					if (seq !== extensionSeq || state.sessionId !== sessionId || message() !== text) return;
					setExtension({ sessionId, token: t, rows: extensionRows(reply, offset, args[0].length) });
				},
				() => {
					if (seq === extensionSeq) setExtension(null);
				},
			);
		});
	});
	// A session switch drops the answer and any pending ask.
	createEffect(on(() => state.sessionId, dropExtension, { defer: true }));

	// @-file completions: debounced server-side walk, latest-wins. An `@int:`
	// token lists integrations only, so it never walks the project.
	createEffect(() => {
		const t = token();
		if (t?.mode !== "file" || parseIntegrationMention(t.query).scoped) return;
		window.clearTimeout(debounceTimer);
		debounceTimer = window.setTimeout(() => {
			listFiles(t.query)
				.then(setFiles)
				.catch(() => setFiles([]));
		}, 150);
	});

	// The @-completion's integration rows come from the session (the SDK's
	// mention source). The cache is per session, so a token in a new session
	// reloads; every @int: popup refetches, catching MCP catalogs that finished
	// loading since. A session without the call simply shows no integration rows.
	let mentionKey: string | null = null;
	createEffect(() => {
		const t = token();
		const scoped = t?.mode === "file" ? parseIntegrationMention(t.query).scoped : null;
		if (scoped === null) return;
		// The session id is part of the key: a switch while a popup is open reloads.
		const key = `${state.sessionId}:${scoped}`;
		if (key === mentionKey) return;
		mentionKey = key;
		void loadIntegrationMentions(scoped);
	});

	// `^` model completions read the browser catalog, which only the Models dialog
	// loads: fetch it once when a model token opens. Keyed on the mode flip, not the
	// catalog, so a failed load (which leaves it empty) is not retried every keystroke.
	createEffect(
		on(
			() => token()?.mode === "model",
			(modelToken) => {
				if (modelToken && (state.modelBrowser ?? []).length === 0) void loadModelBrowser();
			},
		),
	);

	// Ranked completion list, memoized on its real inputs (completion token /
	// query signal, file results, emoji table readiness, and the remote command
	// list) so the fuzzyRank pass over every command runs once per change, not
	// 2-3x per keystroke. Navigation/selection handlers read the same memoized
	// array and never mutate it.
	const rankedItems = createMemo<AcItem[]>(() => {
		const t = token();
		if (!t) return [];
		if (t.mode === "emoji") {
			if (!emojiReady()) return [];
			const found = emojiSuggestions(message().slice(0, t.end));
			return found ? found.items.map((e) => ({ label: e.label, apply: e.emoji })) : [];
		}
		if (t.mode === "file") {
			const integration = parseIntegrationMention(t.query);
			// Tool mentions lead the mixed list: `@computer` must stay one row away
			// even when the file walk fills the popup. `@int:` is integrations only.
			const mentionItems = integrationMentionRows(t.query, integrationMentionEntries()).map(
				(row) => ({ label: row.label, detail: row.detail, apply: row.apply }),
			);
			if (integration.scoped) return mentionItems;
			return [
				...mentionItems,
				...files().map((f) => ({
					label: `@${f}`,
					apply: f.includes(" ") ? `@"${f}" ` : `@${f} `,
				})),
			];
		}
		if (t.mode === "extension") {
			const answer = extension();
			if (!answer || answer.sessionId !== state.sessionId || !sameToken(answer.token, t)) return [];
			return answer.rows.map((row) => ({
				label: row.label,
				detail: row.description,
				apply: row.edit.insert,
				edit: row.edit,
			}));
		}
		if (t.mode === "model") {
			return modelMentionRows(t.query, state.modelBrowser ?? [], recentModels()).map((row) => ({
				label: `^${row.value}`,
				detail: row.detail,
				apply: `^${row.value} `,
			}));
		}
		return rankCommands(currentCommandRegistry(), t.query, commandUsage(), fuzzyRank).map(
			({ entry }) => ({
				label: `/${entry.name}`,
				detail: entry.description,
				hint: entry.hint,
				live: commandLiveState(entry.name, state),
				apply: `/${entry.name} `,
			}),
		);
	});

	const items = (): AcItem[] => rankedItems();

	const open = () => token() !== null && items().length > 0;

	const apply = (item: AcItem) => {
		const t = token();
		if (!t) return;
		let pos: number;
		if (item.edit) {
			const next = applyExtensionEdit(message(), item.edit);
			setMessage(next.text);
			pos = next.caret;
		} else {
			setMessage(message().slice(0, t.start) + item.apply + message().slice(t.end));
			pos = t.start + item.apply.length;
		}
		setToken(null);
		const ta = getTextarea();
		requestAnimationFrame(() => {
			ta?.focus();
			ta?.setSelectionRange(pos, pos);
			autoGrow();
		});
	};

	const inlineEmoji = (): boolean => {
		if (!emojiOn()) return false;
		const ta = getTextarea();
		if (!ta) return false;
		const caret = ta.selectionStart;
		const before = ta.value.slice(0, caret);
		// Shortcodes need the table; load it on a closing colon, not every keystroke.
		if (before.endsWith(":")) void ensureEmojiTable().then(() => setEmojiReady(true));
		const r = emojiInlineReplace(before);
		if (!r) return false;
		const start = caret - r.replaceLen;
		const next = ta.value.slice(0, start) + r.insert + ta.value.slice(caret);
		const pos = start + r.insert.length;
		ta.value = next;
		ta.setSelectionRange(pos, pos);
		setMessage(next);
		return true;
	};

	return {
		token,
		setToken,
		dismissed,
		setDismissed,
		selected,
		setSelected,
		refreshToken,
		items,
		open,
		apply,
		autoGrow,
		maxVisible,
		inlineEmoji,
	};
}
