import { createSignal, onCleanup, onMount, type Accessor } from "solid-js";

/**
 * Whether Ctrl or Cmd is held: the follow-up modifier (Ctrl/Cmd+Enter queues), under which the
 * composer's Steer button turns into Queue. Key events and pointer events both carry the
 * modifier state, so a modifier pressed while another window had focus shows on the first
 * pointer move; a window blur releases it, since the keyup then lands elsewhere. The window
 * listeners live from the calling owner's mount to its cleanup, so a server render installs none.
 */
export function createQueueModifier(): Accessor<boolean> {
	const [held, setHeld] = createSignal(false);
	onMount(() => {
		const track = (e: KeyboardEvent | PointerEvent) => setHeld(e.ctrlKey || e.metaKey);
		const release = () => setHeld(false);
		const types = ["keydown", "keyup", "pointerdown", "pointermove"] as const;
		const options = { capture: true, passive: true } as const;
		for (const type of types) window.addEventListener(type, track, options);
		window.addEventListener("blur", release);
		onCleanup(() => {
			for (const type of types) window.removeEventListener(type, track, options);
			window.removeEventListener("blur", release);
		});
	});
	return held;
}
