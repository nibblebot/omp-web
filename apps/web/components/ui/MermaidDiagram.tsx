import { createEffect, createSignal, onCleanup, Show, type Component } from "solid-js";
import { renderMermaid } from "../../text/mermaid";

/**
 * A `<pre class="mermaid">` from an ask form, drawn by Mermaid as an inert SVG image (see
 * `text/mermaid.ts`). Until it draws, or when the source cannot be drawn, the source shows
 * as preformatted text, as it did before the browser drew diagrams.
 */
export const MermaidDiagram: Component<{ source: string }> = (props) => {
	const [src, setSrc] = createSignal<string>();
	createEffect(() => {
		const source = props.source;
		setSrc(undefined);
		let live = true;
		onCleanup(() => {
			live = false;
		});
		void renderMermaid(source).then((uri) => {
			if (live && uri !== undefined) setSrc(uri);
		});
	});
	return (
		<Show
			when={src()}
			fallback={<pre class="ask-form-pre ask-form-mermaid-source">{props.source}</pre>}
		>
			{(uri) => <img class="ask-form-mermaid" src={uri()} alt="Mermaid diagram" decoding="async" />}
		</Show>
	);
};
