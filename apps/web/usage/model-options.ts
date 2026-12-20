import type { ModelPrice } from "#lib/wire/protocol";
import { formatCompactTokens } from "./context";

/** How a model row draws its price. */
export interface ModelPriceView {
	/** The picker's compact fact: `$3·15` per million tokens, or the pricing state (`free`, `included`, `varies`, `unknown`). */
	text: string;
	/** The list price of a model the plan includes: drawn struck through, followed by `(included)`. */
	struck: boolean;
	/** Plain-language form for a tooltip. */
	title: string;
}

/** The SDK's wording for a pricing state: its picker label and its detail sentence. */
const PRICING_STATE_LABELS = {
	free: { text: "free", title: "Free" },
	included: { text: "included", title: "Included in your plan" },
	variable: { text: "varies", title: "Price varies" },
	unknown: { text: "unknown", title: "Pricing unknown" },
} as const;

/** Price display of a browser row; undefined when the session sent none. */
export function formatModelPrice(price: ModelPrice | undefined): ModelPriceView | undefined {
	if (!price) return undefined;
	if ("status" in price) {
		const label = PRICING_STATE_LABELS[price.status];
		return label && { text: label.text, struck: false, title: label.title };
	}
	return {
		text: `$${price.in}·${price.out}`,
		struck: price.included === true,
		title: `$${price.in} in, $${price.out} out per million tokens${price.included ? " (included)" : ""}`,
	};
}

/** Compact context-window label for model rows, e.g. "ctx 128k" / "ctx 1.2M". */
export function formatCtx(tokens: number | null | undefined): string | undefined {
	if (!tokens || tokens <= 0) return undefined;
	return `ctx ${formatCompactTokens(tokens, false)}`;
}
