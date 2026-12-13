/**
 * The `/secrets` dialog's static contract: the value field is a password input
 * with no value bound from a saved secret, a prefilled name comes from the
 * command, and the copy states that values are never shown again. Rendered
 * through Solid's SSR runtime; the shared JSX shim drops the Modal shell.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import * as solidWeb from "solid-js/web";
import { SecretsDialog } from "../components/chat/controls/SecretsDialog";
import { Modal } from "../components/ui/Modal";
import { installJsxShim, restoreJsxShim } from "./web.testkit";

beforeEach(() => {
	installJsxShim({
		onElement: (type, props) => (type === Modal ? { value: props.children } : undefined),
	});
});

afterAll(() => {
	restoreJsxShim();
});

function render(initialName?: string): string {
	return solidWeb.renderToString(() =>
		createComponent(SecretsDialog, { onClose: () => {}, initialName }),
	);
}

describe("SecretsDialog", () => {
	test("the secret value field is a password input, never prefilled from a saved value", () => {
		const html = render();
		expect(html).toContain('type="password"');
		expect(html).toContain('autocomplete="new-password"');
		const password = /<input[^>]*type="password"[^>]*>/.exec(html)?.[0];
		expect(password).toBeDefined();
		expect(password).not.toMatch(/value="[^"]+"/);
	});

	test("/secrets add prefills the name, not the value", () => {
		const html = render("stripe-api-key");
		expect(html).toContain('value="stripe-api-key"');
		expect(html).not.toMatch(/<input[^>]*type="password"[^>]*value="stripe-api-key"/);
	});

	test("the add form states that a value is sent once and never shown again", () => {
		const html = render();
		expect(html).toContain("Add a secret");
		expect(html).toContain("Add secret");
		expect(html).toContain("never shown again");
	});
});
