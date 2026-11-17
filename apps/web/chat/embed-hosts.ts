/** What an assistant reply needs to draw its embeds (`chat/embeds.ts` builds them, loaded on the first reply that has one). */
export interface EmbedContext {
	/** Session whose download route serves a path embed; none draws only http(s) and data: sources. */
	workspaceId: string | undefined;
	/** The reply has settled: pages may mount. While it streams, only pictures draw, so no page is mounted twice. */
	live: boolean;
}
