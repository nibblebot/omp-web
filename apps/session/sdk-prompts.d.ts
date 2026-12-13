/**
 * The SDK's prompt templates (package export `./prompts/*`, which maps to `src/prompts/*.md`),
 * imported as text (`with { type: "text" }`, as the SDK imports them) and rendered with
 * pi-utils' `prompt.render`.
 */
declare module "@oh-my-pi/pi-coding-agent/prompts/*" {
	const template: string;
	export default template;
}
