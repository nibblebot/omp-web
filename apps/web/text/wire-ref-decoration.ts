// Lazy entry point for citation chips. The chip renderer (labels, DOM chips,
// the floating preview) loads on first use, as embeds do, so a transcript
// without citations never pays for it in the entry chunk. Calls made before
// the chunk lands apply to whatever is mounted then; decoration is idempotent
// and skips its own chips.

import type { ImageArg } from "#lib/wire/protocol";
import type { WireRefTable } from "../chat/wire-refs";
import type {
	decorateWireRefs as decorateChips,
	hideWireRefPreview as hideChips,
	showWireRefPreview as showChips,
	WireRefPreview,
} from "./wire-ref-chips";

interface ChipsModule {
	readonly decorateWireRefs: typeof decorateChips;
	readonly hideWireRefPreview: typeof hideChips;
	readonly showWireRefPreview: typeof showChips;
}

let chips: Promise<ChipsModule> | undefined;
/** Latest preview request; a show that resolves after a hide must not appear. */
let previewRequest = 0;

function chipsChunk(): Promise<ChipsModule> {
	chips ??= import("./wire-ref-chips").catch((error: unknown) => {
		// A failed chunk load is retried by the next citation or hover.
		chips = undefined;
		throw error;
	});
	return chips;
}

/** Replace citation tokens in `root` once the chip renderer has loaded. */
export function decorateWireRefs(
	root: HTMLElement,
	table: WireRefTable,
	onZoom?: (image: ImageArg) => void,
): void {
	void chipsChunk().then(
		(module) => {
			if (root.isConnected) module.decorateWireRefs(root, table, onZoom);
		},
		() => undefined,
	);
}

/** Show the floating preview once the chip renderer has loaded. */
export function showWireRefPreview(anchor: HTMLElement, preview: WireRefPreview): void {
	const request = ++previewRequest;
	void chipsChunk().then(
		(module) => {
			if (request === previewRequest && anchor.isConnected)
				module.showWireRefPreview(anchor, preview);
		},
		() => undefined,
	);
}

export function hideWireRefPreview(): void {
	previewRequest++;
	chips?.then(
		(module) => module.hideWireRefPreview(),
		() => undefined,
	);
}
