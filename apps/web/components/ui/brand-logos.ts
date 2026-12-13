import type { Component } from "solid-js";
import type { UsageBrand } from "../../usage/usage";
import { AnthropicLogoIcon, OpenAILogoIcon, OpenCodeLogoIcon, type IconProps } from "./icons";

/**
 * Brand marks the web ships, keyed by {@link UsageBrand}: the sidebar usage
 * rows and the login dialog both draw one for a provider whose id or borrowed
 * `providerLogo` names it, and an initial for every other vendor.
 */
export const BRAND_LOGOS: Record<UsageBrand, Component<IconProps>> = {
	anthropic: AnthropicLogoIcon,
	openai: OpenAILogoIcon,
	opencode: OpenCodeLogoIcon,
};
