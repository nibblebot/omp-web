import { createSignal, type Accessor } from "solid-js";

let heldSignal: Accessor<boolean> | undefined;

/**
 * Whether Ctrl or Cmd is held: the follow-up modifier (Ctrl/Cmd+Enter queues), under which the
 * composer's Steer button turns into Queue. Key events and pointer events both carry the
 * modifier state, so a modifier pressed while another window had focus shows on the first
 * pointer move; a window blur releases it, since the keyup then lands elsewhere. One set of
 * window listeners, installed on first read, for the page's lifetime.
 */
export function queueModifierHeld(): boolean {
	if (heldSignal === undefined) {
		const [held, setHeld] = createSignal(false);
		if (typeof window !== "undefined") {
			const track = (e: KeyboardEvent | PointerEvent) => setHeld(e.ctrlKey || e.metaKey);
			for (const type of ["keydown", "keyup", "pointerdown", "pointermove"] as const)
				window.addEventListener(type, track, { capture: true, passive: true });
			window.addEventListener("blur", () => setHeld(false));
		}
		heldSignal = held;
	}
	return heldSignal();
}
