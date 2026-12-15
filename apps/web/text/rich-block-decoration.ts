import { parseLocation } from "@oh-my-pi/pi-tui/text/markdown/location";
import { moveRovingFocus } from "../components/ui/roving";

/**
 * The interactive parts of rich blocks (`rich-blocks.ts`), added to mounted markdown after it was
 * sanitized, with DOM APIs only: the HTML string never carries a handler, a script or an attribute
 * the sanitizer would not allow. A tab group becomes a tab strip over its panels; a `path:line`
 * chip becomes a button that hands its path to the caller. Both are idempotent per element, and
 * what they build reads only class names and the chip's `data-loc`, so markup a model writes by
 * hand to look like either gains nothing a written block or location would not.
 */

/** Tab groups decorated on this page, for unique tab and panel ids. */
let groupCount = 0;

/** A settled group of two or more tabs as a tab strip (roving focus, arrows/Home/End) over its panels. */
function tabify(group: HTMLElement): void {
	const panels = Array.from(group.children).filter(
		(child): child is HTMLElement =>
			child instanceof HTMLElement && child.matches("section.md-tab"),
	);
	if (panels.length < 2) return;
	const id = `md-tabs-${++groupCount}`;
	const strip = document.createElement("div");
	strip.className = "ui-tabs md-tab-strip";
	strip.setAttribute("role", "tablist");
	const buttons: HTMLButtonElement[] = [];
	const select = (active: number): void => {
		buttons.forEach((button, index) => {
			button.setAttribute("aria-selected", String(index === active));
			button.tabIndex = index === active ? 0 : -1;
		});
		panels.forEach((panel, index) => {
			panel.hidden = index !== active;
		});
	};
	panels.forEach((panel, index) => {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "ui-tab";
		button.id = `${id}-tab-${index}`;
		button.setAttribute("role", "tab");
		button.setAttribute("aria-controls", `${id}-panel-${index}`);
		button.textContent =
			panel.querySelector(":scope > .md-tab-label")?.textContent ?? `Tab ${index + 1}`;
		button.addEventListener("click", () => select(index));
		buttons.push(button);
		panel.id = `${id}-panel-${index}`;
		panel.setAttribute("role", "tabpanel");
		panel.setAttribute("aria-labelledby", button.id);
	});
	strip.addEventListener("keydown", (event) => {
		const target = moveRovingFocus(
			event,
			buttons,
			buttons.indexOf(event.target as HTMLButtonElement),
			"horizontal",
			true,
		);
		if (target !== null) select(target);
	});
	strip.append(...buttons);
	group.prepend(strip);
	group.dataset.tabbed = "";
	select(0);
}

/**
 * A chip as a button that hands its path to `open`; its label and title come from `data-loc` alone.
 * A `~/` path stays a label: the session's file route resolves paths in its working directory.
 */
function linkChip(chip: HTMLElement, open: (path: string) => void): void {
	const text = chip.dataset.loc ?? "";
	const location = parseLocation(text);
	if (location === undefined || location.path.startsWith("~/")) return;
	const label = document.createElement("span");
	label.className = "md-loc-label";
	label.textContent = text.slice(location.path.lastIndexOf("/") + 1);
	const button = document.createElement("button");
	button.type = "button";
	button.className = "md-loc";
	button.title = `Download ${location.path}`;
	button.append(label);
	button.addEventListener("click", () => open(location.path));
	chip.replaceWith(button);
}

/**
 * Decorates the rich blocks under `root`. `tabs` turns tab groups into tab strips: off for a
 * streaming tail, which is drawn again every frame (its groups show every panel under its label
 * until they settle). `onFileChip` makes `path:line` chips buttons; without it they stay labels
 * with the whole location in their title.
 */
export function decorateRichBlocks(
	root: HTMLElement,
	options: { tabs: boolean; onFileChip?: (path: string) => void },
): void {
	if (options.tabs) {
		for (const group of root.querySelectorAll<HTMLElement>(".md-tabs:not([data-tabbed])")) {
			tabify(group);
		}
	}
	const open = options.onFileChip;
	if (open === undefined) return;
	for (const chip of root.querySelectorAll<HTMLElement>("span.md-loc[data-loc]")) {
		linkChip(chip, open);
	}
}
