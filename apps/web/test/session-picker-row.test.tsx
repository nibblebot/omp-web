/**
 * The resume row's SDK 19.6.0 facts, rendered with solid's SSR runtime: the
 * last reply's model, a folded rewind/edit/retry family (with the disclosure
 * that opens its copies), an opened copy's fork badge, and a conversation that
 * went on in a newer file. The disclosure is a separate control from the
 * resume click, so its state and label matter.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { SessionPickerRow } from "../components/sessions/SessionPickerRow";
import type { SessionRow } from "../store/session-list";
import { installJsxShim, restoreJsxShim } from "./web.testkit";

beforeEach(() => installJsxShim());
afterAll(() => restoreJsxShim());

const BASE: SessionRow = {
	id: "sess_pick",
	file: "/sessions/root.jsonl",
	cwd: "/work/app",
	projectLabel: "app",
	title: "Plan the session picker",
	modifiedMs: 1_000_000,
	messageCount: 8,
	status: "complete",
	pinned: false,
	scope: "local",
};

const render = (row: Partial<SessionRow>, props: { onToggleFamily?: () => void } = {}): string =>
	renderToString(() =>
		createComponent(SessionPickerRow, {
			row: { ...BASE, ...row },
			size: "full",
			nowMs: 1_060_000,
			onChoose: () => {},
			...props,
		}),
	);

describe("SessionPickerRow SDK 19.6.0 facts", () => {
	test("shows the last reply's provider/model with its full value on the tooltip", () => {
		const html = render({ model: "openai/gpt-5.2" });
		expect(html).toContain("session-pick-model");
		expect(html).toContain("openai/gpt-5.2");
		expect(html).toContain("Last model: openai/gpt-5.2");
	});

	test("a folded family offers a separate disclosure naming the hidden copies", () => {
		const html = render(
			{ familyRoot: "/sessions/root.jsonl", foldedCount: 2, forkTrigger: "rewind" },
			{ onToggleFamily: () => {} },
		);
		expect(html).toContain("session-pick-family");
		expect(html).toContain('aria-expanded="false"');
		expect(html).toContain("Show 2 more variants of this session");
		expect(html).toContain("2 more");
		// A folded row is not itself a drawn copy, so no fork badge shows yet.
		expect(html).not.toContain("session-pick-fork");
	});

	test("an opened family's root offers folding, and a copy carries its fork badge", () => {
		const root = render(
			{ familyRoot: "/sessions/root.jsonl", familyOpen: true, familyDepth: 0 },
			{ onToggleFamily: () => {} },
		);
		expect(root).toContain('aria-expanded="true"');
		expect(root).toContain("Fold the variants of this session");

		const copy = render({
			file: "/sessions/copy.jsonl",
			familyRoot: "/sessions/root.jsonl",
			familyOpen: true,
			familyDepth: 1,
			forkTrigger: "rewind",
			parentSessionFile: "/sessions/root.jsonl",
		});
		expect(copy).toContain("session-pick-fork");
		expect(copy).toContain("Rewind");
		expect(copy).toContain("padding-left");
		// A non-root copy has no fold control of its own.
		expect(copy).not.toContain("session-pick-family");
	});

	test("a conversation continued in a newer file is tagged, with the newer path", () => {
		const html = render({ continuedInFile: "/sessions/2026-02-01T11-00-00-000Z_new.jsonl" });
		expect(html).toContain("continued");
		expect(html).toContain("2026-02-01T11-00-00-000Z_new.jsonl");
	});

	test("without a family toggle callback the disclosure is not drawn", () => {
		const html = render({ familyRoot: "/sessions/root.jsonl", foldedCount: 1 });
		expect(html).not.toContain("session-pick-family");
		expect(html).not.toContain("1 more");
	});
});
