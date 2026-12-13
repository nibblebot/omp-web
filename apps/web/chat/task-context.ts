/**
 * The shared `context` of a batch `task` call (`{ context, tasks[] }`, SDK
 * `task.batch`): what every spawned agent is told above its own assignment.
 * The model writes it as Markdown, sometimes JSON-encoded; decode that one
 * layer rather than showing its escapes. Pure, so the card and its tests share
 * the same reading.
 */
export function sharedContextOf(args: unknown): string {
	if (typeof args !== "object" || args === null || !("context" in args)) return "";
	const context = args.context;
	if (typeof context !== "string") return "";
	const source = context.trim();
	if (!source.startsWith('"')) return source;
	try {
		const decoded = JSON.parse(source);
		return typeof decoded === "string" ? decoded : source;
	} catch {
		return source;
	}
}
