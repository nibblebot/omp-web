/**
 * The panes animation: the same scripted-journey machinery as hero.ts (recorder.ts, paused page
 * clock), in a wide desktop window.
 *
 * Journey (demo session `dmn_a002`): Ctrl+click two sidebar sessions, which open as split panes
 * beside the attached one; close them; open the terminal pane, where the demo shell runs a dev
 * server; Ctrl+click its address, which opens in the URL preview pane to the right of the terminal.
 */
import type { Page } from "playwright-core";
import { DEFAULT_THEME, newContext, openPage, visible, visibleIn, type Env } from "./browser";
import { act, createRecorder, frames, framesWhile, until, type Recorder } from "./recorder";
import {
	LOADED,
	PANE_FRAME,
	PREVIEW_FRAME,
	SESSION,
	SPLIT_SESSIONS,
	TERMINAL_LINK,
	USAGE_LOADED,
	VIEWPORTS,
	type Scheme,
} from "./scenes";

/** Width in pixels the 1600 px frames are scaled to when encoded: sharp in a full-width README image, and a file under the size budget. */
export const PANES_OUTPUT_WIDTH = 1280;

/** Where the pointer rests between clicks, so no row keeps its hover controls: the usage panel's foot. */
const REST = { x: 120, y: 885 };

/** Frames held before the first click, so the loop starts on the idle page. */
const IDLE_BEFORE = 12;
/** Frames each new pane stays in view before the next step. */
const HOLD_ON_PANE = 30;
/** Frames the three transcripts stay side by side. */
const HOLD_ON_SPLIT = 50;
/** Frames between closing the panes. */
const HOLD_ON_CLOSE = 10;
/** Frames the terminal shows its dev server before the link is clicked. */
const HOLD_ON_TERMINAL = 30;
/** Frames the URL preview stays up at the end. */
const HOLD_ON_PREVIEW = 70;
/** A pane, the terminal or the preview loads well inside this; running past it means the journey is broken. */
const MAX_LOAD_FRAMES = 150;

/**
 * Wait, in real time and with the page clock held, for what the clock does not drive: the iframe
 * `selector` matches loading its document (the demo's scripts and stylesheet come over the network)
 * and every font face it declares. What follows is then paced by the clock alone, so a new pane
 * shows up on the same frame in every run.
 */
async function loadFrame(page: Page, selector: string): Promise<void> {
	const handle = await page.locator(selector).elementHandle();
	const frame = await handle?.contentFrame();
	if (frame === null || frame === undefined) throw new Error(`no document in ${selector}`);
	await frame.waitForLoadState("load");
	await frame.evaluate(() =>
		Promise.all([...document.fonts].map((face) => face.load())).then(() => undefined),
	);
}

/** Record frames until `selector` shows inside the iframe `frame`. */
async function framesUntilIn(rec: Recorder, frame: string, selector: string): Promise<void> {
	await framesWhile(
		rec,
		() => visibleIn(rec.page, frame, selector).isVisible(),
		MAX_LOAD_FRAMES,
		`${selector} never appeared in ${frame}`,
	);
}

/** Record `dir/f001.png ...` for `scheme`; returns the frame count. */
export async function capturePanes(env: Env, scheme: Scheme, dir: string): Promise<number> {
	const theme = { id: DEFAULT_THEME, scheme };
	const ctx = await newContext(env, { viewport: VIEWPORTS.wide, scale: 1, theme });
	try {
		const page = await openPage(ctx, `${env.base}${SESSION}`, theme, "paused");
		const rec = createRecorder(page, dir);
		await until(page, LOADED);
		// The usage meters land last; the loop must not start on their loading line.
		await until(page, USAGE_LOADED);
		await page.mouse.move(REST.x, REST.y);
		await frames(rec, IDLE_BEFORE);

		for (const [index, pane] of SPLIT_SESSIONS.entries()) {
			await act(page, async () => {
				await visible(page, pane.row).click({ modifiers: ["Control"] });
				await page.mouse.move(REST.x, REST.y);
				await loadFrame(page, `${PANE_FRAME} >> nth=${index}`);
			});
			await framesUntilIn(rec, `${PANE_FRAME} >> nth=${index}`, pane.shows);
			await frames(rec, HOLD_ON_PANE);
		}
		await frames(rec, HOLD_ON_SPLIT);

		for (let left = SPLIT_SESSIONS.length; left > 0; left--) {
			await act(page, () =>
				visibleIn(
					page,
					`${PANE_FRAME} >> nth=${left - 1}`,
					"button[aria-label='Close split pane']",
				).click(),
			);
			await frames(rec, HOLD_ON_CLOSE);
		}

		await act(page, async () => {
			await visible(page, "header.main-header button[aria-label='Terminal']").click();
			// The renderer's WebAssembly compiles in real time; its canvas appears once it is ready.
			await visible(page, ".terminal-pane canvas").waitFor();
		});
		await framesWhile(
			rec,
			async () =>
				(await visible(page, ".terminal-pane canvas").isVisible()) &&
				(await page.locator(".terminal-overlay").count()) === 0,
			MAX_LOAD_FRAMES,
			"the terminal never drew its shell",
		);
		await frames(rec, HOLD_ON_TERMINAL);

		await act(page, async () => {
			await visible(page, ".terminal-pane canvas").click({
				modifiers: ["Control"],
				position: TERMINAL_LINK,
			});
			await loadFrame(page, PREVIEW_FRAME);
		});
		await framesUntilIn(rec, PREVIEW_FRAME, "text=Getting started");
		await frames(rec, HOLD_ON_PREVIEW);
		return rec.count;
	} finally {
		await ctx.close();
	}
}
