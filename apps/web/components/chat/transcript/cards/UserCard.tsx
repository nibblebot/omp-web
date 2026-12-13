import {
	createEffect,
	createSignal,
	For,
	Match,
	onCleanup,
	onMount,
	Show,
	Switch,
	type Component,
} from "solid-js";
import type { RichTextAtom, RichTextPart } from "@oh-my-pi/pi-wire";
import { pushNotice, type ChatItem } from "../../../../state";
import type { ImageArg } from "#lib/wire/protocol";
import { userRichSegments } from "../../../../chat/user-rich-text";
import {
	inlineImageIndexes,
	PASTE_PREVIEW_CHARS,
	richTextPlainText,
} from "../../../../chat/wire-refs";
import { imageObjectUrl, isUnresolvedImage } from "../../../../text/images";
import { hideWireRefPreview, showWireRefPreview } from "../../../../text/wire-ref-decoration";
import { ImageThumb } from "../../../ui/ImageThumb";
import {
	forkFromCard,
	openRewindPicker,
	runTurnAction,
	type TurnRef,
} from "../../../../store/graph";
import { CopyButton } from "../../../ui/CopyButton";
import { BranchIcon, PencilIcon, RefreshIcon, ResetIcon } from "../../../ui/icons";

/** How long a finger rests on a user message before its actions show (touch). */
const LONG_PRESS_MS = 500;

/**
 * One attached image or video atom: a thumbnail chip. Hover (or focus) shows
 * the full-size preview, a click opens the existing lightbox.
 */
const UserMediaChip: Component<{
	atom: Extract<RichTextAtom, { type: "image" | "video" }>;
	images: readonly ImageArg[];
	onZoom: (image: ImageArg) => void;
}> = (props) => {
	const label = () => `${props.atom.type} #${props.atom.ref ?? props.atom.n}`;
	const image = () => {
		const found = props.images[props.atom.n - 1];
		return found !== undefined && !isUnresolvedImage(found) ? found : undefined;
	};
	const title = () => {
		const parts = [label()];
		if (props.atom.link !== undefined) parts.push(props.atom.link);
		if (props.atom.dims !== undefined) parts.push(`${props.atom.dims.w}x${props.atom.dims.h}`);
		return parts.join(" · ");
	};
	const preview = (anchor: HTMLElement) =>
		showWireRefPreview(anchor, { image: image(), title: title() });
	return (
		<Show
			when={image()}
			fallback={
				<span class="wire-ref-chip wire-ref-chip--image" title={title()}>
					{label()}
				</span>
			}
		>
			{(img) => (
				<button
					type="button"
					class="wire-ref-chip wire-ref-chip--image"
					title={title()}
					aria-label={title()}
					onPointerEnter={(e) => preview(e.currentTarget)}
					onPointerLeave={hideWireRefPreview}
					onFocus={(e) => preview(e.currentTarget)}
					onBlur={hideWireRefPreview}
					onClick={() => props.onZoom(img())}
				>
					<img class="wire-ref-chip-thumb" src={imageObjectUrl(img())} alt="" decoding="async" />
					<span class="wire-ref-chip-label">{label()}</span>
				</button>
			)}
		</Show>
	);
};

/** One kept paste: a chip that expands to the full text, and previews it on hover. */
const UserPasteChip: Component<{ atom: Extract<RichTextAtom, { type: "paste" }> }> = (props) => {
	const label = () => `paste #${props.atom.ref ?? props.atom.n}`;
	const text = () => richTextPlainText(props.atom.content);
	const lines = () => (text() === "" ? 0 : text().split("\n").length);
	const title = () => `${label()} · ${lines()} line${lines() === 1 ? "" : "s"}`;
	const preview = (anchor: HTMLElement) =>
		showWireRefPreview(anchor, {
			paste: {
				text: text().slice(0, PASTE_PREVIEW_CHARS),
				lines: lines(),
				truncated: text().length > PASTE_PREVIEW_CHARS,
			},
			title: title(),
		});
	return (
		<details class="wire-ref-paste">
			<summary
				class="wire-ref-chip wire-ref-chip--att"
				title={title()}
				onPointerEnter={(e) => preview(e.currentTarget)}
				onPointerLeave={hideWireRefPreview}
				onFocus={(e) => preview(e.currentTarget)}
				onBlur={hideWireRefPreview}
			>
				<span class="wire-ref-chip-label">{label()}</span>
			</summary>
			<pre class="wire-ref-paste-body">{text()}</pre>
		</details>
	);
};

/** An audio, model, skill, mention or secret atom: a labelled chip, no content revealed. */
const UserLabelChip: Component<{ atom: RichTextAtom }> = (props) => {
	const label = () => {
		const atom = props.atom;
		switch (atom.type) {
			case "audio":
				return `audio #${atom.ref ?? atom.n}`;
			case "model":
				return atom.name !== "" ? atom.name : atom.selector;
			case "skill":
				return `/skill:${atom.name}`;
			case "mention":
				return atom.label !== "" ? atom.label : (atom.fallbackLabel ?? atom.url);
			case "secret":
				return "secret";
			default:
				return "";
		}
	};
	const title = () => {
		const atom = props.atom;
		switch (atom.type) {
			case "audio": {
				const parts = [`audio #${atom.ref ?? atom.n}`];
				if (atom.duration !== undefined) parts.push(`${Math.round(atom.duration)}s`);
				if (atom.link !== undefined) parts.push(atom.link);
				return parts.join(" · ");
			}
			case "model":
				return atom.selector;
			case "skill":
				return atom.path ?? `/skill:${atom.name}`;
			case "mention":
				return atom.url;
			case "secret":
				return atom.ephemeral === true
					? "Session-only secret"
					: atom.id !== undefined && atom.id !== ""
						? `Saved secret @s:${atom.id}`
						: "Secret";
			default:
				return "";
		}
	};
	return (
		<span class={`wire-ref-chip wire-ref-chip--${props.atom.type}`} title={title()}>
			{label()}
		</span>
	);
};

/** One atom of an authored prompt, drawn as the chip that stood in the composer. */
const UserRichAtom: Component<{
	atom: RichTextAtom;
	images: readonly ImageArg[];
	onZoom: (image: ImageArg) => void;
}> = (props) => (
	<Switch fallback={<UserLabelChip atom={props.atom} />}>
		<Match when={props.atom.type === "image" || props.atom.type === "video"}>
			<UserMediaChip
				atom={props.atom as Extract<RichTextAtom, { type: "image" | "video" }>}
				images={props.images}
				onZoom={props.onZoom}
			/>
		</Match>
		<Match when={props.atom.type === "paste"}>
			<UserPasteChip atom={props.atom as Extract<RichTextAtom, { type: "paste" }>} />
		</Match>
	</Switch>
);

/** The authored prompt, atom by atom, in the order it was written. */
const UserRichText: Component<{
	rich: readonly RichTextPart[];
	images: readonly ImageArg[];
	onZoom: (image: ImageArg) => void;
}> = (props) => (
	<For each={userRichSegments(props.rich)}>
		{(segment) =>
			segment.type === "text" ? (
				segment.text
			) : (
				<UserRichAtom atom={segment.atom} images={props.images} onZoom={props.onZoom} />
			)
		}
	</For>
);

/**
 * User message card: copy button, the turn actions, branch-from-here, text,
 * rich-text chips and image thumbs. A prompt written with rich text (a TUI or
 * Tern prompt) draws its image, paste, model tag, skill, mention and secret
 * atoms as the chips the author saw; images among them keep out of the
 * thumbnail row. A prompt with a message timestamp names its turn (the SDK's
 * `TurnMessage`; the session resolves it on the current branch, never by text
 * equality): Edit & resend and Retry turn stop the running response, drop the
 * queue and rewind past the prompt in the same file, Rewind to here… opens the
 * session tree on it, and Fork from here copies the conversation up to the
 * message into a new session file. Without a turn stamp (an agent-attributed
 * follow-up) the fork opens the tree picker filtered by the text. `branchable`
 * false hides every session action (a subagent's transcript is not a
 * branchable session). `fold` opts into clamping long text (chat.css
 * `.msg-user-text-folded`) behind a Show all toggle.
 *
 * The actions show on hover or focus with a mouse. Touch has no hover, so they
 * stay hidden until a long press on the message (`data-actions`, chat.css) and
 * hide again on a press outside it or once one runs.
 */
export const UserCard: Component<{
	user: Extract<ChatItem, { kind: "user" }>;
	onZoom: (img: ImageArg) => void;
	branchable?: boolean;
	fold?: boolean;
}> = (props) => {
	let root!: HTMLDivElement;
	let textRef: HTMLDivElement | undefined;
	const [actionsShown, setActionsShown] = createSignal(false);
	let pressTimer: ReturnType<typeof setTimeout> | undefined;
	const cancelPress = () => clearTimeout(pressTimer);
	const showActions = () => {
		cancelPress();
		if (actionsShown()) return;
		setActionsShown(true);
		navigator.vibrate?.(10);
	};
	onCleanup(cancelPress);
	createEffect(() => {
		if (!actionsShown()) return;
		const onOutside = (e: PointerEvent) => {
			if (!root.contains(e.target as Node | null)) setActionsShown(false);
		};
		document.addEventListener("pointerdown", onOutside, true);
		onCleanup(() => document.removeEventListener("pointerdown", onOutside, true));
	});
	const [expanded, setExpanded] = createSignal(false);
	const [overflowing, setOverflowing] = createSignal(false);
	onMount(() => {
		if (!props.fold || !textRef) return;
		const el = textRef;
		// Measured while clamped; re-measured as the width (and so the wrapping) changes.
		const observer = new ResizeObserver(() => {
			if (!expanded()) setOverflowing(el.scrollHeight > el.clientHeight + 1);
		});
		observer.observe(el);
		onCleanup(() => observer.disconnect());
	});
	const images = () => props.user.images ?? [];
	const richText = () => props.user.richText;
	// Images the authored prompt draws as inline chips keep out of the thumbnail row.
	const rowImages = () => {
		const inline = inlineImageIndexes(richText());
		return images().filter((_, index) => !inline.has(index + 1));
	};
	const turn = (): TurnRef | undefined =>
		props.user.timestamp === undefined ? undefined : { role: "user", at: props.user.timestamp };
	const [busy, setBusy] = createSignal(false);
	/** Run one session action at a time; failures land as an error notice. */
	const run = (action: () => Promise<void>) => {
		if (busy()) return;
		setBusy(true);
		setActionsShown(false);
		void action()
			.catch((err) => pushNotice("error", String(err instanceof Error ? err.message : err)))
			.finally(() => setBusy(false));
	};
	return (
		<div
			class="msg-user"
			ref={root}
			data-actions={actionsShown() ? "" : undefined}
			onPointerDown={(e) => {
				if (e.pointerType !== "touch") return;
				cancelPress();
				pressTimer = setTimeout(showActions, LONG_PRESS_MS);
			}}
			onPointerUp={cancelPress}
			onPointerCancel={cancelPress}
			// Android raises the long-press menu (and TalkBack's double-tap-and-hold) as
			// contextmenu: show the actions instead of the browser's menu.
			onContextMenu={(e) => {
				if (!matchMedia("(pointer: coarse)").matches) return;
				e.preventDefault();
				showActions();
			}}
		>
			<div class="msg-toolbar">
				<CopyButton
					class="msg-copy-btn"
					title="Copy message text"
					icon
					text={() => props.user.text}
				/>
				<Show when={props.branchable !== false && turn()}>
					{(t) => (
						<>
							<button
								type="button"
								class="msg-action-btn"
								title="Edit & resend: stop the response, rewind past this prompt and put it in the composer"
								aria-label="Edit & resend"
								disabled={busy()}
								onClick={() => run(() => runTurnAction("edit", t()))}
							>
								<PencilIcon />
							</button>
							<button
								type="button"
								class="msg-action-btn"
								title="Retry turn: stop the response, rewind past this prompt and send it again"
								aria-label="Retry turn"
								disabled={busy()}
								onClick={() => run(() => runTurnAction("retry", t()))}
							>
								<RefreshIcon />
							</button>
							<button
								type="button"
								class="msg-action-btn"
								title="Rewind to here…: open the session tree at this turn (same file; the old path stays a branch)"
								aria-label="Rewind to here…"
								disabled={busy()}
								onClick={() => run(() => openRewindPicker(t()))}
							>
								<ResetIcon />
							</button>
						</>
					)}
				</Show>
				<Show when={props.branchable !== false}>
					<button
						type="button"
						class="msg-branch-btn"
						title={
							turn()
								? "Fork from here: copy the conversation up to this message into a new session"
								: "Fork from here"
						}
						aria-label="Fork from here"
						disabled={busy() || (!props.user.text && images().length === 0)}
						onClick={() =>
							run(() =>
								forkFromCard({
									...(turn() ? { turn: turn() } : {}),
									text: props.user.text,
									imageCount: images().length,
								}),
							)
						}
					>
						<BranchIcon />
					</button>
				</Show>
			</div>
			{(props.user.text !== "" || richText() !== undefined) && (
				<div
					class="msg-user-text"
					classList={{ "msg-user-text-folded": props.fold === true && !expanded() }}
					ref={textRef}
				>
					<Show when={richText()} fallback={props.user.text}>
						{(rich) => <UserRichText rich={rich()} images={images()} onZoom={props.onZoom} />}
					</Show>
				</div>
			)}
			<Show when={props.fold === true && (overflowing() || expanded())}>
				<button
					class="msg-user-fold-toggle"
					type="button"
					aria-expanded={expanded()}
					onClick={() => setExpanded(!expanded())}
				>
					{expanded() ? "Show less" : "Show all"}
				</button>
			</Show>
			<Show when={rowImages().length > 0}>
				<div class="msg-user-images">
					<For each={rowImages()}>
						{(img) => (
							<ImageThumb
								image={img}
								alt={`user attached image (${img.mimeType})`}
								onZoom={props.onZoom}
							/>
						)}
					</For>
				</div>
			</Show>
		</div>
	);
};
