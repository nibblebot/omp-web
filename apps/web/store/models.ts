import { createSignal } from "solid-js";
import type { ModelBrowserEntry, ModelBrowserPage, ModelPresetsAnswer } from "#lib/wire/protocol";
import { call, pushNotice, setState, state } from "../state";
import type { ModelDialogTab } from "../state";

export interface ModelMention {
	agent: string;
	selector: string;
	name: string;
}

/** `^selector` tokens in composer text (shared TUI regex semantics). */
export const MODEL_MENTION_RE = /(^|\s)\^([^\s^]+)(?=\s|$)/g;

let mentionCache: ModelMention[] | null = null;
let mentionCacheGen = -1;

/** Branch-local mentions, restored on resume/rewind from the journal
 *  (server-owned; the browser only mirrors). A chip is the REQUESTED
 *  delegation target, never proof a worker launched. Pass the graph
 *  generation when known so resume/rewind invalidates the mirror; -1
 *  bypasses the generation check. */
export async function getModelMentions(graphGen = -1): Promise<ModelMention[]> {
	if (mentionCache && (graphGen < 0 || mentionCacheGen === graphGen)) return mentionCache;
	const data = (await call("getModelMentions", [])) as { mentions: ModelMention[] };
	mentionCache = data.mentions;
	mentionCacheGen = graphGen;
	return mentionCache;
}

/** Forget the mirror after branch/resume/rewind; the next read restores. */
export function invalidateMentions(): void {
	mentionCache = null;
	mentionCacheGen = -1;
}

/** SDK prompt handling expands and journals `^selector` tokens using its
 * private registry. Keep text literal until submit: allocating aliases in the
 * browser would desynchronize that registry and falsely imply persistence. */
export async function expandMentionChips(
	text: string,
): Promise<{ text: string; mentions: ModelMention[] }> {
	return { text, mentions: await getModelMentions() };
}

/** Restore `<model agent="mN">` tags to editable `^selector` chips using
 *  the branch-local mapping; unknown agents stay literal. */
export function expandTagsForEdit(text: string, mentions: ModelMention[]): string {
	return text.replace(/<model agent="(m\d+)" name="([^"]*)"\/>/g, (tag: string, agent: string) => {
		const m = mentions.find((x) => x.agent === agent);
		return m ? `^${m.selector}` : tag;
	});
}

/** Models dialog state, session-only model switching, Task model override,
 * presets, thinking picks and role writes. Every action reports its outcome
 * as a transcript notice; failures carry the server's real error text. */

const RECENT_KEY = "omp-web.recentModels";
const RECENT_MAX = 8;

function readRecent(): string[] {
	try {
		const raw = globalThis.localStorage?.getItem(RECENT_KEY);
		const parsed: unknown = raw ? JSON.parse(raw) : [];
		return Array.isArray(parsed)
			? parsed.filter((s): s is string => typeof s === "string").slice(0, RECENT_MAX)
			: [];
	} catch {
		// Corrupt or unavailable storage: start with no recents.
		return [];
	}
}

const [recent, setRecent] = createSignal<string[]>(readRecent());
/** Recently switched-to `provider/id` selectors, most recent first. */
export const recentModels = recent;

/** Replace the recents list (design-system stories seed it). */
export function seedRecentModels(selectors: string[]): void {
	setRecent(selectors.slice(0, RECENT_MAX));
}

function recordRecentModel(selector: string): void {
	const next = [selector, ...recent().filter((s) => s !== selector)].slice(0, RECENT_MAX);
	setRecent(next);
	try {
		globalThis.localStorage?.setItem(RECENT_KEY, JSON.stringify(next));
	} catch {
		// Storage full or disabled: recents survive this page load only.
	}
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** Open the Models dialog on `tab`. The Roles tab selects `role` (default: `default`). */
export function openModelDialog(tab: ModelDialogTab, role?: string): void {
	setState({
		modal: "model",
		modelDialogTab: tab,
		modelDialogRole: tab === "roles" ? (role ?? "default") : undefined,
		modelPickerTask: false,
	});
	void loadModelBrowser();
	void loadModelPresets();
}

export function closeModelDialog(): void {
	setState("modal", null);
}

export function selectModelDialogTab(tab: ModelDialogTab): void {
	setState("modelDialogTab", tab);
}

export function selectModelDialogRole(role: string): void {
	setState("modelDialogRole", role);
}

/** All models tab: pick the Task subagent model instead of switching the session. */
export function setModelPickerTask(on: boolean): void {
	setState("modelPickerTask", on);
}

let browserLoad: Promise<void> | undefined;

/** Read the session's model catalog page by page; concurrent callers share one read. */
export function loadModelBrowser(): Promise<void> {
	browserLoad ??= readModelBrowser().finally(() => {
		browserLoad = undefined;
	});
	return browserLoad;
}

async function readModelBrowser(): Promise<void> {
	try {
		const models: ModelBrowserEntry[] = [];
		for (let from: number | undefined = 0; from !== undefined;) {
			const answer = (await call("getModelBrowser", [{ from }])) as
				| ModelBrowserPage
				| ModelBrowserEntry[];
			// A session from before paging ignores `from` and answers the whole catalog.
			if (Array.isArray(answer)) {
				setState("modelBrowser", answer);
				return;
			}
			for (const row of answer.entries) models.push(row);
			from = answer.next;
		}
		setState("modelBrowser", models);
	} catch (err) {
		setState("modelBrowser", []);
		pushNotice("error", `Could not load models: ${errorText(err)}`);
	}
}

/** Session-only switch to a model selector (`:level` suffix allowed): a bare id matches
 * fuzzily, a `provider/id` selector must name an exact id or alias. Roles and persisted
 * settings are untouched. `thinking` (auto, off or one of the model's efforts) switches the
 * level in the same call; absent, the server resolves it as the SDK's picker does. */
export async function switchSessionModel(selector: string, thinking?: string): Promise<boolean> {
	try {
		const data = (await call(
			"switchModel",
			thinking === undefined ? [selector] : [selector, thinking],
		)) as {
			provider: string;
			id: string;
			thinkingLevel?: string;
		};
		const label = `${data.provider}/${data.id}`;
		recordRecentModel(label);
		// A session process that predates the level argument ignores it and answers the level it
		// resolved on its own: apply the user's choice so it is not silently lost.
		if (thinking !== undefined && data.thinkingLevel !== thinking) {
			try {
				await call("setThinkingLevel", [thinking]);
				data.thinkingLevel = thinking;
			} catch (err) {
				pushNotice("error", `Thinking change failed: ${errorText(err)}`);
			}
		}
		pushNotice(
			"info",
			`Session-only model: ${label}${data.thinkingLevel ? ` (thinking ${data.thinkingLevel})` : ""}. Roles unchanged.`,
		);
		return true;
	} catch (err) {
		pushNotice("error", `Model switch failed: ${errorText(err)}`);
		return false;
	}
}

/** Session-only Task subagent model override. */
export async function pickTaskModel(selector: string): Promise<boolean> {
	try {
		await call("setTaskModel", [selector]);
		recordRecentModel(selector);
		pushNotice("info", `Task subagent model (session-only): ${selector}. Roles unchanged.`);
		return true;
	} catch (err) {
		pushNotice("error", `Task model failed: ${errorText(err)}`);
		return false;
	}
}

export async function clearTaskModel(): Promise<boolean> {
	try {
		await call("setTaskModel", [null]);
		pushNotice("info", "Task subagent model cleared; Task inherits the session model.");
		return true;
	} catch (err) {
		pushNotice("error", `Task model failed: ${errorText(err)}`);
		return false;
	}
}

export async function applyModelPreset(name: string): Promise<boolean> {
	try {
		const data = (await call("applyModelPreset", [name])) as {
			applied: string;
			warnings: string[];
		};
		pushNotice(
			data.warnings.length ? "warning" : "info",
			`Applied preset "${data.applied}"${data.warnings.length ? `: ${data.warnings.join("; ")}` : ""}.`,
		);
		return true;
	} catch (err) {
		pushNotice("error", `Preset apply failed: ${errorText(err)}`);
		return false;
	}
}

/** Leave the session's model preset for the configured role models (`/modelpreset clear`);
 * new sessions then start on none. True once the session left it, even when the live model
 * could not be switched (that outcome is a warning notice). */
export async function clearModelPreset(): Promise<boolean> {
	try {
		const data = (await call("clearModelPreset", [])) as { message: string; warning?: true };
		pushNotice(data.warning ? "warning" : "info", data.message);
		return true;
	} catch (err) {
		pushNotice("error", `Preset clear failed: ${errorText(err)}`);
		return false;
	}
}

export type ModelPresetAction = "list" | "save" | "apply" | "clear" | "delete";

/** A preset name in `/modelpreset list`: marked when the session is on it, and when it edited it. */
function listedPreset(name: string, presets: ModelPresetsAnswer): string {
	if (name === presets.active) return `${name} (active)`;
	if (name === presets.current)
		return presets.edited ? `${name} (active, edited)` : `${name} (active)`;
	return name;
}

/** `/modelpreset [list|save|apply|clear|delete] [name]`: every outcome is a notice. */
export async function runModelPresetCommand(
	action: ModelPresetAction,
	name?: string,
): Promise<void> {
	try {
		if (action === "list") {
			const data = (await call("getModelPresets", [])) as ModelPresetsAnswer;
			pushNotice(
				"info",
				data.names.length === 0
					? "No saved model presets."
					: `Presets: ${data.names.map((n) => listedPreset(n, data)).join(", ")}`,
			);
			return;
		}
		if (action === "clear") {
			if (name) pushNotice("error", "Usage: /modelpreset clear");
			else await clearModelPreset();
			return;
		}
		if (!name) {
			pushNotice("error", `Usage: /modelpreset ${action} <name>`);
			return;
		}
		if (action === "save") {
			const data = (await call("saveModelPreset", [name])) as SaveModelPresetAnswer;
			pushNotice(data.shadowed ? "warning" : "info", data.message);
			return;
		}
		if (action === "apply") {
			await applyModelPreset(name);
			return;
		}
		const data = (await call("deleteModelPreset", [name])) as {
			result: "deleted" | "project" | "missing";
		};
		if (data.result === "missing") pushNotice("warning", `No preset named "${name}".`);
		else if (data.result === "project") {
			pushNotice("warning", `Preset "${name}" lives in a project/overlay config; remove it there.`);
		} else pushNotice("info", `Deleted preset "${name}".`);
	} catch (err) {
		pushNotice("error", `Preset ${action} failed: ${errorText(err)}`);
	}
}

/** Preset details for the Models dialog Presets tab, with the session's unsaved edits to its preset. */
export async function loadModelPresets(): Promise<void> {
	try {
		const data = (await call("getModelPresets", [])) as ModelPresetsAnswer;
		setState({ modelPresetDetails: data.presets, modelPresetEdits: data.edits });
	} catch (err) {
		pushNotice("error", `Could not load presets: ${errorText(err)}`);
	}
}

/** Mirror of the SDK's `isValidModelPresetName`. */
const PRESET_NAME_RE = /^[a-zA-Z][\w-]*$/;

/** Inline validation for a new preset name; undefined when acceptable. */
export function presetNameError(name: string, existing: readonly string[]): string | undefined {
	if (name === "") return "Enter a name";
	if (!PRESET_NAME_RE.test(name)) return "Use a letter, then letters, digits, - or _";
	if (existing.includes(name)) return `A preset named "${name}" already exists`;
	return undefined;
}

/** `saveModelPreset` answer: `shadowed` when a project or overlay preset of the name still wins. */
interface SaveModelPresetAnswer {
	message: string;
	shadowed?: true;
}

/** Snapshot the current roles under a new name (server also overwrites a same-name global preset).
 * Resolves to undefined on success, else the server's error text (also posted as a notice). */
export async function saveModelPreset(name: string): Promise<string | undefined> {
	try {
		const data = (await call("saveModelPreset", [name])) as SaveModelPresetAnswer;
		pushNotice(data.shadowed ? "warning" : "info", data.message);
		await loadModelPresets();
		return undefined;
	} catch (err) {
		const text = errorText(err);
		pushNotice("error", `Preset save failed: ${text}`);
		return text;
	}
}

/** Overwrite an existing global preset with the current roles (the session's edits to it included). */
export async function updateModelPreset(name: string): Promise<boolean> {
	try {
		const data = (await call("saveModelPreset", [name])) as SaveModelPresetAnswer;
		if (data.shadowed) pushNotice("warning", data.message);
		else pushNotice("info", `Updated preset "${name}" from current roles.`);
		await loadModelPresets();
		return true;
	} catch (err) {
		pushNotice("error", `Preset update failed: ${errorText(err)}`);
		return false;
	}
}

/** True only when the preset was deleted; project/overlay and missing presets warn. */
export async function deleteModelPreset(name: string): Promise<boolean> {
	try {
		const data = (await call("deleteModelPreset", [name])) as {
			result: "deleted" | "project" | "missing";
		};
		if (data.result === "missing") pushNotice("warning", `No preset named "${name}".`);
		else if (data.result === "project") {
			pushNotice("warning", `Preset "${name}" lives in a project/overlay config; remove it there.`);
		} else pushNotice("info", `Deleted preset "${name}".`);
		await loadModelPresets();
		return data.result === "deleted";
	} catch (err) {
		pushNotice("error", `Preset delete failed: ${errorText(err)}`);
		return false;
	}
}

/** Set the session thinking level. The server rejects unsupported levels;
 * nothing is clamped silently. */
export async function setThinkingSelector(level: string): Promise<boolean> {
	try {
		await call("setThinkingLevel", [level]);
		pushNotice("info", `Thinking: ${level}.`);
		return true;
	} catch (err) {
		pushNotice("error", `Thinking change failed: ${errorText(err)}`);
		return false;
	}
}

/** Read and clear the Settings tab requested through `state.settingsTab`. */
export function consumeSettingsTab(): string | null {
	const tab = state.settingsTab;
	if (tab !== null) setState("settingsTab", null);
	return tab;
}

/** Persist (or clear, when `selector` is undefined) a model role in config.yml. */
export async function setModelRoleAssignment(
	role: string,
	selector: string | undefined,
	thinking?: string,
): Promise<boolean> {
	try {
		if (selector === undefined) {
			await call("clearModelRole", [role]);
			pushNotice("info", `Model role ${role} cleared.`);
			return true;
		}
		const slash = selector.indexOf("/");
		if (slash <= 0 || slash === selector.length - 1) {
			throw new Error(`Bad model selector "${selector}": want provider/model`);
		}
		await call("setModelRole", [
			role,
			selector.slice(0, slash),
			selector.slice(slash + 1),
			...(thinking ? [thinking] : []),
		]);
		pushNotice("info", `Model role ${role} set to ${selector}${thinking ? `:${thinking}` : ""}.`);
		return true;
	} catch (err) {
		pushNotice("error", `Model role ${role} failed: ${errorText(err)}`);
		return false;
	}
}

export async function setModelRoleHidden(role: string, hidden: boolean): Promise<boolean> {
	try {
		await call("setModelRoleHidden", [role, hidden]);
		return true;
	} catch (err) {
		pushNotice("error", `Model role ${role} failed: ${errorText(err)}`);
		return false;
	}
}
