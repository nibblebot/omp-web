import type { Model } from "@oh-my-pi/pi-ai";
import { pickerPrice } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser";
import type { ModelPrice, ModelPricingState } from "#lib/wire/protocol";

/** U+0336, the combining strike the SDK overlays on a list price the plan includes. */
const STRIKE = "\u0336";

/** The SDK's short pricing labels (`PRICING_LABELS`), by the state they name. */
const STATE_BY_LABEL: Record<string, ModelPricingState> = {
	free: "free",
	included: "included",
	varies: "variable",
	unknown: "unknown",
};

/**
 * A browser row's price, read from the SDK picker's own `pickerPrice` so the declaration rules
 * (a model's `pricingStatus`, catalog policy, dated rate cards, free rates) are never re-derived
 * here: `$3·15` becomes its two legs, a struck text sets `included`, a bare label becomes its state.
 */
export function modelPrice(model: Model): ModelPrice {
	const text = pickerPrice(model);
	const included = text.includes(STRIKE);
	const plain = included ? text.replaceAll(STRIKE, "") : text;
	const legs = /^\$([^·]+)·(.+)$/u.exec(plain);
	if (legs)
		return { in: legs[1]!, out: legs[2]!, ...(included ? { included: true as const } : {}) };
	return { status: STATE_BY_LABEL[plain] ?? "unknown" };
}
