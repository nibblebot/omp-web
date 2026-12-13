import type { Plugin } from "vite";

/**
 * Guard for the entry chunk's size, which `build.chunkSizeWarningLimit` no longer
 * covers: that limit was raised for Mermaid's lazy diagram engines, and a warning
 * there would fail the warning-free build. The entry chunk is downloaded before
 * anything draws, so it keeps its own budget. The budget is the number in
 * `apps/web/build/entry-budget.json`; raising it is a deliberate change (see the
 * 500 kB bundle-size review), never a side effect of a lazy feature chunk.
 */
export function entryChunkBudget(limitBytes: number): Plugin {
	return {
		name: "omp-entry-chunk-budget",
		generateBundle(_options, bundle) {
			for (const chunk of Object.values(bundle)) {
				if (chunk.type !== "chunk" || !chunk.isEntry) continue;
				const bytes = Buffer.byteLength(chunk.code, "utf8");
				if (bytes <= limitBytes) continue;
				const kib = (bytes / 1024).toFixed(1);
				const limitKib = (limitBytes / 1024).toFixed(1);
				this.warn(
					`entry chunk ${chunk.fileName} is ${kib} KiB, past its ${limitKib} KiB budget; split it or raise apps/web/build/entry-budget.json deliberately`,
				);
			}
		},
	};
}
