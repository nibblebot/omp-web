/**
 * Session-fed `@` integration mentions: the mentionable eval preludes
 * (`@computer`, `@browser`) and the connected MCP resources (`@int:`), as the
 * SDK's integration mention source lists them. Loaded once per attached session
 * and mirrored as a signal for the composer's autocomplete and chip tray; a
 * session that predates the call simply lists no integration rows.
 */
import { createSignal } from "solid-js";
import type { IntegrationMentionEntry } from "#lib/wire/protocol";
import { call, state } from "../state";

/** One row of the session's answer, checked before the list replaces the mirror. */
function isIntegrationMentionEntry(value: unknown): value is IntegrationMentionEntry {
	return (
		value !== null &&
		typeof value === "object" &&
		"url" in value &&
		typeof value.url === "string" &&
		"label" in value &&
		typeof value.label === "string" &&
		"detail" in value &&
		typeof value.detail === "string" &&
		"icon" in value &&
		typeof value.icon === "string" &&
		(!("server" in value) || typeof value.server === "string")
	);
}

const [entries, setEntries] = createSignal<IntegrationMentionEntry[]>([]);

/** The attached session's integration mention rows; empty until loaded. */
export const integrationMentionEntries = entries;

let loadedSession: string | undefined;
let pending: Promise<void> | null = null;

/**
 * Fetch the entries unless this session's list is already mirrored. Concurrent
 * callers share one call. `force` refetches (an `@int:` popup reopening picks up
 * MCP catalogs that finished loading since). A failure (an older session
 * without the method, or a dropped call) settles for this session with an empty
 * list instead of retrying on every keystroke.
 */
export function loadIntegrationMentions(force = false): Promise<void> {
	const session = state.sessionId;
	if (!force && session !== undefined && session === loadedSession) return Promise.resolve();
	if (pending) return pending;
	const request = call("getIntegrationMentions", [])
		.then((answer) => {
			const list =
				answer !== null &&
				typeof answer === "object" &&
				"entries" in answer &&
				Array.isArray(answer.entries)
					? answer.entries.filter(isIntegrationMentionEntry)
					: [];
			setEntries(list);
			loadedSession = session;
		})
		.catch(() => {
			setEntries([]);
			loadedSession = session;
		})
		.finally(() => {
			pending = null;
		});
	pending = request;
	return request;
}
