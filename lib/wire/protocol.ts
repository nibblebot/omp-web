import type { AgentMessage, ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import type { AssistantMessage, AssistantMessageEvent, Model, ToolExample } from "@oh-my-pi/pi-ai";
import type { ModelKind } from "@oh-my-pi/pi-catalog/types";
import type { ContextUsage } from "@oh-my-pi/pi-coding-agent";
import type { GoalModeState } from "@oh-my-pi/pi-coding-agent/goals/state";
import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session-events";
import type { WireAgentEnd as SdkWireAgentEnd } from "@oh-my-pi/pi-coding-agent/session/loop-end-wire";
import type { SessionStats } from "@oh-my-pi/pi-coding-agent/session/agent-session-types";
import type { FileEntry, SessionSpend } from "@oh-my-pi/pi-coding-agent/session/session-entries";
import type { AvailableSlashCommandSource } from "@oh-my-pi/pi-coding-agent/slash-commands/available-commands";
import type { TodoPhase } from "@oh-my-pi/pi-coding-agent/tools";
import type { Capability } from "./browser-ui-contract";
import type { UiFormGiven } from "./ask-form";
import type { ProviderKind } from "#lib/runtime/provider-protocol";

// ---------------------------------------------------------------------------
// Local copies of the RPC wire types (structurally verbatim from the
// @oh-my-pi/pi-coding-agent@17.1.8 RPC mode's protocol type definitions).
// The server no longer spawns the RPC child, so the protocol owns these.
// ---------------------------------------------------------------------------

/**
 * Why a model-browser row is unusable: no credentials for its provider, or the
 * provider is disabled. The web derives the sentence (`lockMessage`); the code
 * keeps every row small, so a `getModelBrowser` page holds many rows.
 */
export type ModelLockReason = "credentials" | "disabled";

/** A model's declared pricing state when it has no rate card to show (SDK `ModelPricingStatus`, less `fixed`). */
export type ModelPricingState = "free" | "included" | "variable" | "unknown";

/**
 * A model-browser row's price, as the SDK's model picker shows it (`pickerPrice`): the per-million
 * input and output legs as formatted strings (`"3"`, `"0.25"`, `"?"`), with `included` set when the
 * plan includes the model and the card is its list price (shown struck through, marked
 * "(included)"); or the pricing state alone when there is no rate card to show.
 */
export type ModelPrice =
	| { status: ModelPricingState }
	| { in: string; out: string; included?: true };

/** A model-browser row: every registry model, with the reason it cannot be used when it cannot. */
export type ModelBrowserEntry = Pick<Model, "provider" | "id" | "contextWindow" | "reasoning"> & {
	/** SDK `modelKind(model)`: "chat" for session-switchable models; others (search, tts, ...) only fill roles. */
	kind: ModelKind;
	/** Absent = usable. */
	locked?: ModelLockReason;
	/** The model's price; absent from sessions that predate the field, which the picker then shows without one. */
	price?: ModelPrice;
	/** Concrete thinking efforts the model supports, SDK order; absent when the model does not reason. */
	thinkingEfforts?: string[];
	/** The model's own default effort (SDK `thinking.defaultLevel`); only on models with `thinkingEfforts`. */
	thinkingDefault?: string;
	/** The model's SDK `thinking.effortMap` (an unserved effort answered as a served one); only when non-empty and the model has `thinkingEfforts`. */
	thinkingEffortMap?: Record<string, string>;
	/** Service-tier speeds the model runs as a `:<speed>` suffix (`:fast`, `:std`, ...), SDK order; absent when it has no service-tier family. */
	speeds?: string[];
	/**
	 * Explicit level of the first role that resolves to this model, which a session-only switch
	 * without a level applied before SDK 19.0.0. No longer sent: such a switch now keeps the
	 * session's level, so nothing role-specific is applied unasked.
	 */
	roleThinking?: string;
	/** Present (true) only when the session has a model scope and this row is in it; the `^` completion follows the scope. */
	scoped?: true;
};

/**
 * Serialized-size budget of the rows in one `getModelBrowser({ from })` page. A call answer must fit one
 * callback envelope (ENVELOPE_MAX_BYTES, 1 MiB) with the call_result wrapper around it, and a full registry
 * (thousands of discovered models) does not, so the browser reads the catalog a page at a time.
 */
export const MODEL_BROWSER_PAGE_BYTES = 768 * 1024;

/**
 * Answer of `getModelBrowser({ from })`: registry rows from index `from` within MODEL_BROWSER_PAGE_BYTES
 * (always at least one row while any remain), and `next`, the index to ask for, while more follow.
 * Without an argument the method answers the whole `ModelBrowserEntry[]`, as sessions before paging do.
 */
export interface ModelBrowserPage {
	entries: ModelBrowserEntry[];
	next?: number;
}

/** Settings layer that owns a model preset's effective definition. */
export type ModelPresetSource = "global" | "project" | "overlay" | "runtime";

/** One saved model preset with its contents, as listed by `getModelPresets`. */
export interface ModelPresetDetail {
	name: string;
	/** Layer owning the effective preset; only "global" can be deleted or overwritten from the web. */
	source: ModelPresetSource;
	/** role -> "provider/id" or "provider/id:level", leaving out roles the preset unsets; {} when invalid. */
	modelRoles: Record<string, string>;
	/** Additive: roles the preset unsets (`null`), so sessions on it run them unassigned; absent when none. */
	unsetRoles?: string[];
	defaultThinkingLevel?: string;
	/** Parse error for a malformed hand-edited preset; absent when valid. */
	invalid?: string;
}

/**
 * Additive: the session's own edits to its model preset, not yet saved back with `saveModelPreset`:
 * role values (`null`: unset in this session) and the default thinking level.
 */
export interface ModelPresetEdits {
	roles?: Record<string, string | null>;
	defaultThinkingLevel?: string;
}

/**
 * Where the session stands on model presets (SDK 19.6.1 binds a session to a preset by name).
 * `current`, `edited` and `startup` are additive.
 */
export interface ModelPresetState {
	names: string[];
	/** Preset the session is on; absent when it is on none, holds unsaved edits to it, or it is gone. */
	active?: string;
	/** Preset deciding the session's roles, edited or not; absent when it is on the configured roles. */
	current?: string;
	/** Present (true) when the session holds edits to `current` that were never saved back. */
	edited?: true;
	/** Preset new sessions start on (config `modelPreset`); absent when they start on none. */
	startup?: string;
}

/** `getModelPresets` answer: sorted names, where the session stands, and per-preset details. */
export interface ModelPresetsAnswer extends ModelPresetState {
	presets: ModelPresetDetail[];
	/** Additive: the session's unsaved edits to `current`; present only with `edited`. */
	edits?: ModelPresetEdits;
}

/**
 * Where a role assignment persists: global config.yml or project .omp/config.yml. Additive:
 * `session` while a model preset decides the session's roles, which keeps role edits in this
 * session until the preset is saved.
 */
export type ModelRoleStorage = "global" | "project" | "session";

/** One row of the roles picker catalog: every known role (built-in + custom), assigned or not. */
export interface ModelRoleCatalogEntry {
	role: string;
	/** Display name from getRoleInfo (built-in name or configured modelTags override). */
	name: string;
	/**
	 * TUI-parity tag from getRoleInfo (e.g. SMOL, PLAN); absent for custom
	 * roles, so render `tag ?? name`.
	 */
	tag?: string;
	/** Hidden roles stay functional but are filtered from picker view (modelTags.<role>.hidden). */
	hidden: boolean;
	/** Effective assigned model; absent when unassigned (auto-selection applies). */
	provider?: string;
	id?: string;
	/** Explicit thinking selector baked into the role value (`provider/model:level`); absent = inherit. */
	thinkingLevel?: string;
	/** Role value exactly as configured (what a preset stores); present
	 * whenever the role is configured, even when it resolves to no available model. */
	value?: string;
	/** Persisted layer owning the effective assignment. */
	source: "project" | "global" | "default";
}

/** Session sampling override keys, as the SDK's `SamplingParameter` names them. */
export type SamplingParameter = "temperature" | "topP" | "topK";

/**
 * Sampling for the next request of this session: the effective values the SDK
 * applies (`session.agent.*`) and the session-scoped overrides only. A key
 * missing from `overrides` follows the saved setting, so a UI can offer a reset.
 */
export interface SamplingState {
	temperature?: number;
	topP?: number;
	topK?: number;
	overrides?: Partial<Record<SamplingParameter, number>>;
}

export interface WebSessionState {
	sessionScope?: SessionScope;
	capabilities?: ServerCapabilities;
	model?: Model;
	/** Resolved model-role assignments (role -> provider/id) in canonical role order; undefined when nothing resolves. */
	modelRoles?: Array<{ role: string; provider: string; id: string }>;
	/** Full role catalog for the roles picker; undefined when the catalog cannot be built (no models). */
	modelRoleCatalog?: ModelRoleCatalogEntry[];
	/** Persistence scope for role edits: settings `modelRoleStorage`, or `session` while on a model preset. */
	modelRoleStorage?: ModelRoleStorage;
	thinkingLevel: ThinkingLevel | undefined;
	/** True when the configured selector is `auto`; `thinkingLevel` then holds the provisional or per-turn resolved effort. */
	autoThinking?: boolean;
	/** `session.getAvailableEffortSelectors()` for the active model, in SDK order. Empty or absent = no thinking dial. */
	thinkingSelectors?: string[];
	/** Saved model presets and where the session stands on them; absent when none exist and the session is on none. */
	modelPresets?: ModelPresetState;
	/** Effective Task subagent model `provider/id`; absent when Task inherits the session model. */
	taskModel?: string;
	isStreaming: boolean;
	/**
	 * Additive: the SDK session's run is open (`session.isRunActive`), including a run
	 * paused between model loops on a continuation, queued input or outside work (a
	 * background job, a subagent, a peer message), when `isStreaming` is false. The fleet
	 * edge counts the session as working while it holds, and reads it from every state
	 * frame (notably the pair-up one) so a terminal `agent_end` lost with the pair never
	 * leaves a stale working row. Absent on older sessions.
	 */
	runActive?: boolean;
	/**
	 * Ids of the ui_requests pending on the session that wait on the user (the
	 * `id` carried by the `ui_request`/`ui_request_end` frames; `browser_ui`
	 * display contributions are left out, as they never block). Lets the fleet
	 * edge rebuild a session's blocked state from any state frame, notably the one
	 * published at every pair-up, which the delta-only control mirror cannot replay.
	 */
	pendingUiRequestIds?: string[];
	isCompacting: boolean;
	sessionFile?: string;
	/**
	 * True once the SDK has materialized `sessionFile` on disk. The SDK writes the
	 * transcript lazily (first assistant message), so a fresh session's recorded
	 * path may lead nowhere; the fleet uses this to tell a never-prompted session
	 * (relaunch adopts the unwritten path) from a persisted one (relaunch is strict).
	 */
	sessionPersisted?: true;
	sessionId: string;
	/** Set once the omp-session readiness gate clears (R8): SDK session live + provider/model/auth resolved. */
	readyAt?: number;
	sessionName?: string;
	autoCompactionEnabled: boolean;
	/** New with the in-process SDK: real value instead of the client-side hack. */
	autoRetryEnabled: boolean;
	messageCount: number;
	queuedMessageCount: number;
	/** Messages a Stop withdrew from the queue and holds until Resume queue. */
	pausedQueueCount?: number;
	todoPhases: TodoPhase[];
	/** Current context window usage. */
	contextUsage?: ContextUsage;
	// --- Phase 9: modes & usage parity (cheap sync getters, refreshed every broadcast) ---
	/** Goal mode state (getGoalModeState()); undefined when no goal session is active. */
	goalModeState: GoalModeState | undefined;
	/** Plan mode presence (getPlanModeState()?.enabled). */
	planModeEnabled: boolean;
	/** A plan review awaits an operator decision (newest persisted review is waiting). */
	planReviewPending?: boolean;
	/** Priority-service flag for the active model family (isFastModeEnabled()); true for Ultrafast too. */
	fastModeEnabled: boolean;
	/** Additive: Ultrafast is the active OpenAI service tier (isUltrafastModeEnabled()). Absent on sessions that predate the field: treat as off. */
	ultrafastModeEnabled?: boolean;
	/** Additive: precise mode presence (getPreciseModeState()?.enabled). Absent on sessions that predate the field: treat as off. */
	preciseModeEnabled?: boolean;
	/** Additive: effective sampling values and this session's overrides. Absent on sessions that predate the field. */
	sampling?: SamplingState;
	/** Whether computer use is enabled for the session (settings.get("computer.enabled")). */
	computerToolEnabled: boolean;
	/**
	 * Additive: extension autocomplete providers (`ctx.ui.addAutocompleteProvider`) are registered,
	 * so the composer may ask `extensionCompletions`. Absent when none is (and on older sessions):
	 * the composer never asks.
	 */
	extensionAutocomplete?: ExtensionAutocompleteAdvert;
}

/**
 * What the session's stacked extension autocomplete provider answers for. `triggers` holds the
 * provider's `triggerCharacters` (pi convention; kata sets `["#"]`): the composer asks only for a
 * token at the caret that contains one. Without `triggers`, any word token at the caret may trigger.
 */
export interface ExtensionAutocompleteAdvert {
	triggers?: string[];
}

/**
 * One precomputed edit of `extensionCompletions`, against the `[text, cursor]` the call sent:
 * replace UTF-16 `[start, end)` with `insert`, then put the caret at `caret` (an offset in the
 * edited text).
 */
export interface ExtensionCompletionEdit {
	start: number;
	end: number;
	insert: string;
	caret: number;
}

/** One `extensionCompletions` row: plain-text label and description, and the edit picking it makes. */
export interface ExtensionCompletionItem {
	label: string;
	description?: string;
	edit: ExtensionCompletionEdit;
}

/**
 * `extensionCompletions` answer: the stacked provider's rows for the token at the cursor (`prefix`
 * is the text it matched before the cursor), or null when it has none or a newer call superseded it.
 */
export type ExtensionCompletionsReply = { prefix: string; items: ExtensionCompletionItem[] } | null;

/** One tool of the live session as `getToolSchemas` answers it (never part of `state`). */
export interface ToolSchemaInfo {
	name: string;
	description: string;
	parameters: unknown;
	examples?: readonly ToolExample[];
}

/** Description characters `getToolSchemas` keeps per tool when asked for a brief list. */
export const TOOL_BRIEF_DESCRIPTION_CHARS = 120;

/** One tool as `getToolSchemas` answers `[{ brief: true }]`: name and a description cut to `TOOL_BRIEF_DESCRIPTION_CHARS`. */
export type ToolBriefInfo = Pick<ToolSchemaInfo, "name" | "description">;

export interface AvailableSlashCommand {
	name: string;
	aliases?: string[];
	description?: string;
	input?: { hint?: string };
	subcommands?: Array<{ name: string; description?: string; usage?: string }>;
	source: AvailableSlashCommandSource;
}

export interface SubagentMessagesResult {
	sessionFile: string;
	fromByte: number;
	nextByte: number;
	/** True when more transcript bytes follow `nextByte` (page-forward cursor). */
	hasMore?: boolean;
	reset: boolean;
	entries: FileEntry[];
	messages: AgentMessage[];
}

/**
 * Serialized-size ceiling of a `getSubagentImage` answer. A call answer must fit one callback envelope
 * (ENVELOPE_MAX_BYTES, 1 MiB) with the call_result wrapper around it; an image whose base64 answer would
 * pass this is reported as `too_large` instead of failing the send.
 */
export const SUBAGENT_IMAGE_MAX_ANSWER_BYTES = 900 * 1024;

/**
 * Answer of `getSubagentImage({ subagentId, hash })`: one image a subagent transcript references as
 * `blob:sha256:<hash>`. `missing` means the transcript references the hash but the session's blob store no
 * longer holds it. A hash the transcript does not reference, or one that is not a sha256 hex digest, is an error.
 */
export type SubagentImageResult =
	| { status: "ok"; data: string; mimeType: string }
	| { status: "too_large"; bytes: number }
	| { status: "missing" };

/** Image payload accepted by prompt/steer/followUp (structurally compatible with pi-ai's ImageContent). */
export type ImageArg = { type: "image"; data: string; mimeType: string; detail?: string };

/**
 * Audio payload accepted as the optional third positional argument of prompt/steer/followUp/queueCommand
 * (`[text, images?, audios?]`; structurally pi-ai's AudioContent). The composer sends WAV (`audio/wav`)
 * and MP3 (`audio/mpeg`) only, for a model whose `input` lists "audio"; see `audio-limits.ts`.
 */
export type AudioArg = { type: "audio"; data: string; mimeType: string };

/** Kind of a user-authored queued message: a steer (delivered at the next model call) or a follow-up (after the turn). */
export type QueuedMessageKind = "steer" | "follow-up";
/** A queued message a Stop withdrew from the live queues; held until the queue is resumed. */
export interface PausedQueuedMessage {
	kind: QueuedMessageKind;
	text: string;
	/** How many images the held message carries; the bytes come back only from take/pop. */
	imageCount: number;
}
/** Queue snapshot for the composer queue bar. The first `liveSteered` entries of `steering` were already delivered into the running turn and cannot be removed. */
export interface QueuedMessagesSnapshot {
	steering: string[];
	followUp: string[];
	liveSteered: number;
	paused: PausedQueuedMessage[];
	/** Image count for each live steer, index-aligned with `steering` (0 when it has none). */
	steeringImageCounts?: number[];
	/** Image count for each live follow-up, index-aligned with `followUp`. */
	followUpImageCounts?: number[];
	/** Slash commands waiting for turn end, in run order: commands the SDK rejects while a turn runs, a `/compact` queued with the follow-up key, and the follow-ups held behind it (plain text). */
	commands?: string[];
	/** Image count for each queued command, index-aligned with `commands`. */
	commandImageCounts?: number[];
	/** True after a Stop: queued commands wait for Resume queue instead of running at turn end. */
	commandsPaused?: boolean;
}
/** Identifies one queue chip. `paused` is the index into the held list (omitted for live items); `text` verifies identity. */
export interface QueuedMessageRef {
	kind: QueuedMessageKind;
	text: string;
	paused?: number;
}
/** Identifies one queued slash command chip by its position in the command queue; `text` verifies identity. */
export interface QueuedCommandRef {
	index: number;
	text: string;
}
/** Args of `queueCompaction`: the parsed `/compact [soft|remote|snapcompact] [focus]`, as `compactEx` takes it. */
export interface QueueCompactionArgs {
	mode?: string;
	instructions?: string;
}
/**
 * Answer of Stop (`abort`) when it withdrew a turn that produced no output: the SDK's rewind moved
 * the leaf past the turn's prompt, whose draft goes back to the composer. Absent on a normal stop.
 */
export interface AbortAnswer {
	withdrawn: true;
	editorText?: string;
	editorImages?: ImageArg[];
	/** The withdrawn prompt's audio clips (additive); the SDK's draft restores images only. */
	editorAudios?: AudioArg[];
}

/**
 * Answer of `steerAside` (args `[id, text, images?]`; `id` is the browser's own name for the message):
 * whether the session's aside took it (`steeringTarget: aside`, the agent working, no side turn
 * refused it). A taken message is answered by a /btw side turn that streams as `btw_record` frames
 * and steers the agent only with what it must act on. When not taken, the caller steers as usual.
 */
export interface AsideAnswer {
	taken: boolean;
}

/**
 * A message the aside took and gave back unjudged: the agent was stopped (or failed) before the
 * session could pass it on, so it returns to the composer that sent it (`aside_handback` frame).
 * The `id` is the one the sending browser named the message with in `steerAside`; the frame can land
 * before that call answers (a Stop while the side turn starts), so the browser remembers the id first.
 */
export interface AsideHandBack {
	id: string;
	text: string;
	images?: ImageArg[];
}

// ---------------------------------------------------------------------------
// Settings panel (TUI /settings parity). The server builds the model from the
// shared settings-schema metadata; the client renders it verbatim.
// ---------------------------------------------------------------------------

export interface SettingsOption {
	value: string;
	label: string;
	description?: string;
}

export type SettingsItemType =
	| "boolean"
	| "enum"
	| "submenu"
	| "text"
	| "multiselect"
	| "providerLimits"
	| "record"
	| "list";

/** Bounds of a numeric row; an older client ignores it and edits the row as text. */
export interface SettingsRange {
	min: number;
	max: number;
	/** The lower bound itself is invalid. */
	minExclusive?: boolean;
	step: number;
	/** The value in effect while the row is unset. */
	placeholder: string;
}

/** How a record row of name to value strings is edited; an older client edits the row as JSON. */
export interface SettingsKeyedValues {
	keyLabel: string;
	/** Names worth suggesting (the SDK's bundled subagents); any other name can be typed. */
	keySuggestions: string[];
	valueLabel: string;
	valuePlaceholder: string;
	/** Quick choices for a value; any other non-empty text is accepted. */
	valueOptions: SettingsOption[];
}

export interface SettingsItem {
	view?: SettingView;
	path: string;
	label: string;
	description: string;
	/** Risk note from the SDK (amber callout on the row); absent when the setting carries none. */
	warning?: string;
	type: SettingsItemType;
	/** Raw current value (JSON-safe). */
	value: unknown;
	/** True when the value differs from the schema default (arrays elementwise). */
	changed: boolean;
	/** text type only */
	secret?: boolean;
	/** multiselect only */
	ordered?: boolean;
	/** enum type only */
	values?: string[];
	/** submenu + multiselect */
	options?: SettingsOption[];
	/** providerLimits only */
	providers?: string[];
	/** text rows holding a number in a bounded range: the web shows a stepper and refuses an out-of-range value */
	range?: SettingsRange;
	/** record rows of name to value strings: the web shows one row per entry instead of JSON */
	keyedValues?: SettingsKeyedValues;
}

export interface SettingsGroup {
	name: string;
	items: SettingsItem[];
}

export interface SettingsTab {
	id: string;
	label: string;
	groups: SettingsGroup[];
}

export interface SettingsModel {
	revision?: number;
	target?: "current-session" | "future-sessions";
	tabs: SettingsTab[];
}

/**
 * setSetting/unsetSetting answer when the caller passes the "revision" reply
 * option as the trailing argument. The full model then travels once, on the
 * settings_changed broadcast. Callers that omit the option keep receiving the
 * full SettingsModel.
 */
export interface SettingsRevisionAck {
	revision: number;
}

/**
 * getSettings answers this instead of the full model when the caller passes
 * `{ paths }` as its first argument (and `GET /ctl/settings?paths=a,b` does
 * the same on the fleet): just the effective value of each known path, so a
 * page can read the few settings it needs at attach without the whole model.
 * Unknown paths are omitted. An older session or control plane ignores the
 * option and answers the full SettingsModel, which carries the same values.
 */
export interface SettingValues {
	revision: number;
	target: "current-session" | "future-sessions";
	values: Record<string, unknown>;
}

/** Most paths one `getSettings({ paths })` call may name. */
export const MAX_SETTING_VALUE_PATHS = 128;

// ---------------------------------------------------------------------------
// Installed plugins (Integrations > Plugins). Backed by the SDK plugin manager
// (~/.omp/plugins/omp-plugins.lock.json): session RPCs when a session is
// attached, /ctl/plugins/* on the fleet otherwise. A secret setting never
// carries its value or default: only `set` says whether one is stored.
// ---------------------------------------------------------------------------

export type PluginSource = "npm" | "link";

export interface PluginSummary {
	name: string;
	/** Absent when the package declares no version; never rendered as "undefined". */
	version?: string;
	source: PluginSource;
	enabled: boolean;
	description?: string;
}

export interface PluginFeatureRow {
	name: string;
	description?: string;
	/** Effective state: explicit selection when one is stored, else the manifest default. */
	enabled: boolean;
	default: boolean;
}

export type PluginSettingValue = string | number | boolean;

export interface PluginSettingRow {
	key: string;
	type: "string" | "number" | "boolean" | "enum";
	description?: string;
	secret: boolean;
	/** Environment variable the plugin falls back to when no value is stored. */
	env?: string;
	/** enum only */
	values?: string[];
	/** number only */
	min?: number;
	max?: number;
	step?: number;
	/** Omitted for secrets. */
	default?: PluginSettingValue;
	/** Stored value; omitted for secrets and when nothing is stored. */
	value?: PluginSettingValue;
	/** A value is stored in the lock file (the only signal a secret exposes). */
	set: boolean;
}

export interface PluginDetail extends PluginSummary {
	features: PluginFeatureRow[];
	/** True when an explicit feature selection overrides the manifest defaults. */
	featuresCustomized: boolean;
	settings: PluginSettingRow[];
}

// Integrations sheet (MCP servers, skills). Secret values (env, header values,
// tokens) never leave the session: summaries carry key names only.

export type McpScope = "project" | "user";
export type McpTransport = "stdio" | "http" | "sse";
/** `disabled`: configured but switched off. The rest is live manager state. */
export type McpConnectionState = "connected" | "connecting" | "disconnected" | "disabled";

export interface McpServerSummary {
	name: string;
	transport: McpTransport;
	status: McpConnectionState;
	enabled: boolean;
	/** `discovered`: from a third-party config (Claude, Cursor, a plugin) that the web cannot write. */
	scope: McpScope | "discovered";
	/** True when mcpUpdate / mcpRemove can change it (declared in the user or project mcp.json). */
	writable: boolean;
	/** Discovered servers: provider label and file. */
	source?: string;
	command?: string;
	args?: string[];
	/** Names only. */
	envKeys?: string[];
	/** http/sse: origin plus path; query and userinfo stripped. */
	url?: string;
	/** Names only. */
	headerNames?: string[];
	auth: "none" | "oauth" | "token";
	toolCount?: number;
	/** Last connection failure. */
	error?: string;
	/** File mcpEnable / mcpDisable write: the config declaring the server, or the user mcp.json denylist. Absent from older sessions. */
	toggleFile?: string;
}

/**
 * A configured MCP server discovery left unconnected: a built-in transform replaces it
 * (`mcp.builtinTransforms`), or its `platforms` list omits this OS. mcpEnable connects it
 * anyway, as `/mcp enable <name>` does. The SDK's `/mcp list` reports both kinds.
 */
export interface McpReplacedServer {
	name: string;
	/**
	 * Why it is not running: `builtin` (a built-in does its job) or `platform` (its `platforms`
	 * omit this OS). Absent from older sessions, whose drops were all built-in replacements.
	 */
	kind?: "builtin" | "platform";
	/** Why it was dropped, e.g. "eval already runs JavaScript in a persistent kernel". */
	reason: string;
	/** The config file that declares it. */
	path: string;
	/** The tool that owns that file, e.g. "Codex". */
	provider: string;
}

export interface McpState {
	servers: McpServerSummary[];
	paths: { user: string; project: string };
	/** `mcp.enableProjectConfig`; false means project servers are not started. */
	projectConfigEnabled: boolean;
	/** Servers a built-in replaces or another platform's `platforms` list skips; one that a user or project mcp.json declares is also in `servers`, switched off. Absent from older sessions. */
	replaced?: McpReplacedServer[];
}

/**
 * One `@` completion row of the composer's integration mentions, as the SDK's
 * integration mention source lists them: the mentionable eval preludes
 * (`@computer`, `@browser`) and the connected MCP resources (`@int:`).
 * Accepting the row inserts {@link url} unchanged; the session parses that URL
 * on submit and switches the mentioned tool on for the session.
 */
export interface IntegrationMentionEntry {
	/** What accepting inserts: `help://eval/computer`, `help://eval/browser`, or `mcp://<resource-uri>`. */
	url: string;
	/** Row title: the prelude label or the MCP resource title/name. */
	label: string;
	/** Dim text beside the title: the prelude's description or the resource URI. */
	detail: string;
	/** SDK icon name (`computer`, `globe`, `mcp`), which the web maps to its own glyph. */
	icon: string;
	/** MCP server serving the resource; absent for the eval preludes. */
	server?: string;
}

/**
 * mcpAdd / mcpUpdate payload. On mcpUpdate, a `null` value inside `env` or
 * `headers` keeps that key's stored value; a key omitted from the object is removed.
 */
export interface McpServerInput {
	name: string;
	scope: McpScope;
	transport: McpTransport;
	command?: string;
	args?: string[];
	env?: Record<string, string | null>;
	url?: string;
	headers?: Record<string, string | null>;
	/** http/sse bearer token; when set, it replaces the Authorization header with `Bearer <token>`. */
	token?: string;
}

export interface McpActionResult {
	ok: boolean;
	detail: string;
}

export interface McpTestResult extends McpActionResult {
	tools: string[];
}

export interface McpToolParameter {
	name: string;
	/** JSON Schema type, e.g. "string" or "array". */
	type?: string;
	required: boolean;
	description?: string;
}

export interface McpInspection {
	/** Implementation the server reported at initialize. */
	server?: { name: string; version?: string };
	/** `parameters` is absent from older sessions. */
	tools: Array<{
		name: string;
		title?: string;
		description?: string;
		parameters?: McpToolParameter[];
	}>;
	resources: Array<{ uri: string; name?: string; description?: string }>;
	prompts: Array<{ name: string; description?: string }>;
}

export interface SkillSummary {
	name: string;
	description: string;
	/** Provider label, e.g. "Agents (user)" or "OMP (project)". */
	source: string;
	path: string;
	enabled: boolean;
	/** Loaded and invocable but left out of the system prompt listing. */
	hidden: boolean;
	/** `hidden` is (also) this session's `ctx.hideSkill` state, not just the skill's frontmatter. */
	hiddenByExtension?: boolean;
}

export interface SkillsState {
	skills: SkillSummary[];
	warnings: string[];
}

/** One auto-learned (managed) skill as `/skills learned` lists it. */
export interface ManagedSkillSummary {
	name: string;
	description: string;
	/** The managed SKILL.md path. */
	path: string;
	/** What wrote the skill and when; absent for a hand-placed or pre-provenance skill. */
	provenance?: {
		generator: "manage_skill" | "learn";
		created?: string;
		updated: string;
		sessions: string[];
		projects: string[];
	};
}

/** getManagedSkills answer, and what a forget returns: the managed skills on disk and their root. */
export interface ManagedSkillsState {
	/** The isolated directory auto-learn writes to (`~/.omp/agent/managed-skills`). */
	root: string;
	skills: ManagedSkillSummary[];
}

/** getSkillDetail answer: the summary plus what the TUI inspector shows. */
export interface SkillDetail extends SkillSummary {
	/** SKILL.md body, frontmatter stripped. Untrusted markdown. */
	body: string;
	alwaysApply: boolean;
	globs: string[];
}

// ---------------------------------------------------------------------------
// omp-session / omp-fleet contract (docs/src/content/docs/running.md). OMP_PROTO gates
// fleet↔omp-session drift (the collab COLLAB_PROTO pattern); bump on any
// breaking change to the transport or frame shapes.
//
// Transport: every client connection (a browser to the fleet edge, a direct
// client to a standalone omp-session) is ONE WebSocket on GET /ws, the browser socket
// (lib/wire/browser-socket.ts is the wire). Client → server commands are
// `{"cmd": ClientCommand}` messages, acked or nacked in band; server → client
// frames are `{"seq": N, "frame": ServerFrame}` messages. Auth is judged at
// the upgrade (R14): loopback exempt, off-loopback bearer via the Authorization
// header or the `token` query; a refusal is an upgrade followed by a typed
// close code (4401/4403/4426), not an HTTP status. hello_ok is the
// FIRST frame on every socket open (session identity), followed by the attach
// priming (attached → history → state → collab_status → available_commands →
// ready).
// ---------------------------------------------------------------------------

/** Bump on any breaking frame change.
 *  3: project/worktree redesign (remote enrollment, `RosterEntry.mode`,
 *  `list_projects`/`projects`, `add_worktree` removed).
 *  4: infra remediation (kata kfg5). Adds per-block streaming deltas,
 *  `roster_delta`, `getToolSchemas`, and a 32 MiB command cap. Removes the
 *  system prompt, tool schemas, and steering/follow-up/interrupt/inspect-image
 *  modes from `state`, the `subagent_event` frame, and uncalled methods
 *  (A27, `annotationUpdate`, `annotationReanchor`). Session events are
 *  slimmed (kata ns60, same unreleased 4): `tool_execution_update` carries the
 *  appended output (`WireToolExecutionUpdate`), `turn_end` is a bare marker,
 *  `agent_end` carries `lastAssistant` instead of `messages`, and tool-result
 *  `message_start`/`message_end` are not sent; see CHANGELOG.md
 *  "Infra remediation" and "Performance and efficiency".
 *  5: every client connection (browser to fleet, direct client to a
 *  standalone session) is one WebSocket on `GET /ws` (lib/wire/browser-socket.ts)
 *  instead of `GET /events` SSE + `POST /command`. Same unreleased 5: workspace
 *  labels are removed (`RosterEntry.labels`, `spawn.labels`).
 *  6: sense-A "daemon" renamed: process ids are workspaceId (attach, attach_result, fleet frames and commands), the edge's per-frame attachment stamp on session-scoped frames is `scope` (also `attached.scope`), DaemonEntry->RosterEntry, DaemonStatus->SessionStatus (never-produced "session" and "resolving" literals removed), daemon_status->session_status, daemon_activity->session_activity, daemon_sessions->workspace_sessions, list_daemon_sessions->list_workspace_sessions, roster.daemons->roster.entries, stream_reset reason session_resync. */
export const OMP_PROTO = 6;

// --- Client connection constants (browser socket, shared by the session and the fleet) ---

/** Keepalive interval: a server sends a ping on every idle client connection this often. */
export const CLIENT_KEEPALIVE_MS = 15_000;
/**
 * Clients treat this much total silence (no frame, no ping) as a dead
 * peer → close + reconnect. Generous vs CLIENT_KEEPALIVE_MS so one delayed
 * ping never trips it.
 */
export const CLIENT_SILENCE_DEADLINE_MS = 30_000;
/** Bounded replay ring of recent deltas, per session / per browser client. */
export const CLIENT_RING_CAP = 10_000;
/**
 * Byte budget for one replay ring (finding #5): a ring must be bounded in
 * BYTES, not only in entries. Multi-megabyte deltas (large bash chunks,
 * base64 image payloads) across thousands of entries would otherwise
 * balloon memory.
 * Sized at 2× CLIENT_BACKPRESSURE_BYTES so the ring comfortably holds the
 * post-drop replay window of a stream that was buffered up to the cap. The
 * entry cap (CLIENT_RING_CAP) remains a secondary bound for many-small-delta
 * bursts.
 */
export const CLIENT_RING_BYTES = 8 * 1024 * 1024;
/**
 * First seq assigned to post-priming deltas (a session-global counter).
 * Priming frames carry seqs 1..k (k < DELTA_SEQ_START) per connection, so a
 * resume point (`after`) below this value means "stale/empty client: priming
 * already carries full current state". The session replays ring deltas with
 * seq > max(after, snapshotSeq-1). The snapshot mark (the next delta
 * seq captured before the priming snapshot is built) bounds the overlap, so
 * a resume never re-delivers deltas whose effects are inside the fresh
 * priming (finding #2: no duplicated items after a resume).
 */
export const DELTA_SEQ_START = 1024;
/** Per-client send-buffer cap: beyond it the connection is closed (drop-and-resume). */
export const CLIENT_BACKPRESSURE_BYTES = 4 * 1024 * 1024;
/**
 * A client socket whose send buffer holds unread bytes and has not drained for
 * this long has stopped reading and is closed 4503 (resume via `after`).
 * Servers check it on their keepalive sweep.
 */
export const CLIENT_STALL_MS = 30_000;
/**
 * Command idempotency: how long an id is remembered, how many recorded
 * ANSWERS stay replayable, and the flood backstop on remembered ids.
 * Remembering an id is what makes a re-send safe (it is re-acked, never
 * re-dispatched), and a browser recovering a lost answer re-sends every 5s for
 * the whole window, so id memory has to cover a window of real traffic rather
 * than a handful of commands: evicting a live id early would let the replay
 * execute the command twice. Recorded answers are kept under a count cap AND a
 * byte budget: a browser re-sends after 5s, so an answer must survive that
 * replay window at the burst rate (a settings write answers with the whole
 * model, so a count alone evicts the answers the replays are waiting for). An
 * evicted answer degrades a replay to "acked, no answer" (the caller's
 * deadline settles it) and never to a re-execution.
 */
export const COMMAND_DEDUP_WINDOW_MS = 60_000;
export const COMMAND_DEDUP_ANSWER_CAP = 256;
export const COMMAND_DEDUP_ANSWER_BYTES = 32 * 1024 * 1024;
export const COMMAND_DEDUP_ID_CAP = 4_096;

/** Prefix of the `OMP_SESSION|` stdout contract lines (R6b). */
export const OMP_SESSION_PREFIX = "OMP_SESSION|";

/**
 * omp-session exit code when its session file is locked by another live
 * omp-session (e.g. the same session open in a second fleet). Deterministic:
 * a spawner must not retry it; the session's last stderr line names the file
 * and the holder. Same value as the fleet's own state-lock conflict exit.
 */
export const OMP_SESSION_EXIT_SESSION_LOCKED = 77;

/**
 * omp-session exit code when `--resume <file>` names a durable session the
 * session cannot restore (file missing, unreadable, or recorded under another
 * cwd). Deterministic: a spawner must not retry it, and the session never boots
 * a fresh session in its place; the last stderr line names the file and the
 * reason.
 */
export const OMP_SESSION_EXIT_RESUME_FAILED = 78;

/**
 * The `OMP_SESSION|` stdout contract line (R6b). A session that binds its
 * direct listener prints `listening` immediately after bind, before session
 * creation. A fleet-managed session (started with `--fleet-stdin`) binds no
 * listener and prints no listening line. The line is informational for whoever
 * launched the session (the terminal, a supervisor, or the session log); the
 * fleet does not parse it.
 */
export type StdoutContractLine = { event: "listening"; bind: string; port: number };

/** Session lifecycle as surfaced by omp-fleet (session_status frame). */
export type SessionStatus =
	| "spawning"
	| "connecting"
	| "ready"
	| "asleep"
	| "reconnecting"
	| "error";

// --- Clone workspace identity: workspace/session lifecycle facts the fleet
// edge surfaces on the roster (optional RosterEntry fields).

/** How a workspace's checkout was produced. */
export type WorkspaceKind = "worktree" | "clone" | "direct";

/** Fleet-side desired state of a workspace. */
export type DesiredState = "running" | "stopped";

/** Provider-managed workspace lifecycle: preparation → runtime → callback → ready; failed is terminal. */
export type LifecycleStage = "preparation" | "runtime" | "callback" | "ready" | "failed";

/**
 * Secret-free capability view of a fleet provider profile (frozen contract).
 * Safe to
 * cross trust boundaries: never carries the executable, image/namespace
 * details, or secret reference VALUES, only their names. Lifted from
 * apps/fleet/provider-profile.ts (which re-exports this type) so browser/CLI
 * consumers import the single wire source from lib/wire/protocol.ts.
 */
export interface PublicProviderProfile {
	/** Profile id (the config map key). */
	id: string;
	provider: ProviderKind;
	/**
	 * Who prepares a new clone's volume (the kind's `PROVIDER_CAPABILITIES`
	 * entry): `"fleet"` clones from a local path or a remote, `"provider"`
	 * prepares in place from a remote only, so the UI offers no local source.
	 */
	preparation: "fleet" | "provider";
	/** Declared resource limits, when any. */
	resources?: { cpu?: string; memory?: string };
	/** Sandbox network mode (bwrap): "host" | "isolated"; absent = isolated default. */
	network?: "host" | "isolated";
	/** Declared storage class name, when any. */
	storageClassName?: string;
	/** Secret reference names only; values never appear here. */
	secretRefNames?: string[];
}

/** One session in the omp-fleet roster (roster frame). */
export interface RosterEntry {
	workspaceId: string;
	name: string;
	cwd: string;
	project: string;
	worktreeOf?: string;
	/**
	 * The registered project this session belongs to (source: fleet edge
	 * roster). Absent only for a CLI spawn outside every registered project;
	 * the web sidebar does not show such rows.
	 */
	projectId?: string;
	/** Current git branch of the session cwd (source: fleet edge roster); absent when detached or unprobed. */
	branch?: string;
	/** Short commit of a detached HEAD (source: fleet edge roster); present only when detached. */
	detachedAt?: string;
	/** True when `git worktree lock` holds this linked worktree (source: fleet sync). */
	worktreeLocked?: boolean;
	/** git dirty-state file counts (source: fleet edge roster; older edges omit them). */
	git?: {
		added: number;
		modified: number;
		deleted: number;
		untracked: number;
		linesAdded?: number;
		linesDeleted?: number;
	};
	status: SessionStatus;
	lastSessionFile?: string;
	/** Title of the session's last session file (source: fleet edge roster, probed from the
	 *  lastSessionFile JSONL title slot). */
	sessionTitle?: string;
	/** True when the session's current/last session file has no messages (a new/empty
	 *  session); fleet-probed like sessionTitle. */
	sessionEmpty?: boolean;
	readyAt?: number;
	uptime?: number;
	pid?: number;
	error?: string;
	// --- Clone workspace identity (additive; older edges omit these) ---
	/** How the session's checkout was produced (source: fleet edge roster; absent for legacy entries). */
	workspaceKind?: WorkspaceKind;
	/** Fleet-side desired state of the session's workspace (source: fleet edge roster; absent = legacy). */
	desiredState?: DesiredState;
	/** Provider profile the session's workspace runs under (source: fleet edge roster; absent = unmanaged/legacy). */
	providerProfileId?: string;
	/** Provider lifecycle stage of the session's workspace (source: fleet edge roster; absent = legacy/local session). */
	lifecycleStage?: LifecycleStage;
	/** Last workspace lifecycle failure detail (source: fleet edge roster; present only after a failed stage). */
	lifecycleError?: string;
	/**
	 * True for a clone whose source is a path on the fleet host (source: fleet edge roster;
	 * absent for remote-source clones and every non-clone row). Gates the "Fetch into project"
	 * row action: only a clone whose volume the fleet can read has a branch to fetch.
	 */
	localSource?: true;
}

/** POST /ctl/clones/:workspaceId/fetch-into-project answer: the clone's branch now in the project's main repo. */
export interface CloneFetchResult {
	workspaceId: string;
	/** Short branch name fetched (the clone's own branch). */
	branch: string;
	/** Main checkout the branch was fetched into. */
	projectPath: string;
	/** created: the project had no such branch; updated: fast-forwarded; up-to-date: already the same commit. */
	outcome: "created" | "updated" | "up-to-date";
	/** The project branch's commit after the fetch. */
	commit: string;
	/** The project branch's commit before an `updated` fetch. */
	previousCommit?: string;
}

/** `savePasteFile` answer: the saved paste's reference in the session's `local://` store (`local://paste-<n>.md`). */
export interface SavePasteFileReply {
	url: string;
}

/** `predictNextMessage` answer: the predicted next messages of one billed request. */
export interface PredictNextMessageReply {
	/** The most likely message; null when none is ready (off, no model, streaming, compacting, skipped, superseded, timed out). */
	text: string | null;
	/**
	 * Every alternative, most likely first (`text` is the first). Present only when the request
	 * returned two or more, i.e. with `composer.predictionAlternatives` on; older clients read `text`.
	 */
	choices?: string[];
}

/** One local branch of a registered project, or one branch of a project remote (project_branches frame). */
export interface ProjectBranch {
	/** Short branch name (refs/heads/ stripped, or the remote's head name). */
	name: string;
	/** True when checked out in some local worktree; git refuses a second checkout. Always false for remote listings. */
	checkedOut: boolean;
	/** Where it is checked out (main checkout or linked worktree), when checkedOut. */
	worktreePath?: string;
}

/**
 * One first-class project registered with the fleet (registered_projects
 * frame). Projects are realpath-keyed, deduped on registration, and persist
 * in the fleet state file. A project is a git repo's main checkout (a picked
 * subdirectory or linked worktree resolves to it) or a plain directory with no
 * git repo above it; `path` is its realpath and `name` its basename. Local
 * sessions carry the matching `projectId` on the roster.
 */
export interface RegisteredProject {
	projectId: string;
	/** Realpath of the project directory (a git repo's main checkout, or a plain directory). */
	path: string;
	/** Basename of the realpath (display name). */
	name: string;
	/** Epoch ms of registration. */
	addedAt: number;
	/** True when the project directory is gone, or a git project's main checkout is bare or unreadable (fleet sync). Its rows cannot start. */
	missing?: boolean;
	/** `false` when the directory has no `.git` (fleet watcher, never persisted): no branch, stats, worktrees, or clones. Absent means a git repo. */
	git?: false;
}

/**
 * Allowlist of session methods reachable from the browser. The server owns a
 * dispatch table keyed by these names; adding a capability = one row there.
 */
export type WebMethodName =
	| "prompt"
	| "steer"
	// `steeringTarget: aside`: a message sent while the agent works, answered right away by a /btw side
	// turn. Args `[id, text, images?]` (`id`: the browser's name for the message, echoed by `aside_handback`);
	// answers `AsideAnswer`. A mutation (not read-only), readiness-gated.
	| "steerAside"
	| "followUp"
	// `input.continueShortcuts`: a submit that is exactly one configured shortcut
	// continues the agent without a message (`AgentSession.resume`), interrupting a
	// running turn. Args: `[text]`, the submitted shortcut (for the agent mesh).
	| "resumeAgent"
	| "getQueuedMessages"
	| "resumeQueue"
	| "takeQueued"
	| "runQueuedNow"
	| "queueCommand"
	| "queueCompaction"
	| "takeQueuedCommand"
	| "runQueuedCommandNow"
	| "popLastQueuedMessage"
	| "clearQueue"
	| "abort"
	| "newSession"
	| "retry"
	| "fork"
	| "freshSession"
	| "handoff"
	| "setSessionName"
	// Phase 9 (17.1.8): goal/plan modes are NOT ACP-intercepted; /goal and
	// /plan fall through to the model. Control relays via these SDK rows.
	| "setPlanModeState"
	// SDK 19.6.0: /precise runs headless through setPreciseModeState + appendModeChange("precise").
	| "setPreciseModeState"
	| "goalCreate"
	| "goalPause"
	| "goalResume"
	| "goalDrop"
	// `/guided-goal [rough objective]`: send the SDK's hidden interview kickoff as a
	// synthetic developer prompt; the agent interviews in chat and ends with goal mode.
	| "guidedGoal"
	| "formatSessionAsText"
	| "setModelRole"
	| "clearModelRole"
	| "setModelRoleHidden"
	| "setThinkingLevel"
	| "setAutoCompaction"
	| "setAutoRetry"
	| "setFastMode"
	// SDK 19.6.0: Ultrafast is its own OpenAI-family tier; sessions predating setUltrafastMode have no such call.
	| "setUltrafastMode"
	// Session-scoped /sampling overrides (SDK setSamplingOverride), never the saved settings.
	| "setSamplingOverride"
	| "getContextBreakdown"
	| "getToolSchemas"
	| "bash"
	| "abortBash"
	| "python"
	| "abortEval"
	// Composer ghost text: spelling.autocomplete word suffix and its feedback,
	// composer.predictions next-message prediction (SDK controller, same gates); answers a
	// PredictNextMessageReply.
	| "predictWord"
	| "predictWordFeedback"
	| "predictNextMessage"
	// `paste.autoFileThreshold`: a paste over the threshold saves straight to the session's
	// `local://` store. Args `[text]`; answers a `SavePasteFileReply`. Writes a file but changes
	// no session state, and stays a mutation so it keeps its attachment scope.
	| "savePasteFile"
	| "restoreComposerPrediction"
	| "predictionShown"
	| "predictionAccepted"
	// Extension autocomplete (`ctx.ui.addAutocompleteProvider`): `[text, cursor]`, answers an
	// ExtensionCompletionsReply. Asked only while the state frame carries `extensionAutocomplete`.
	| "extensionCompletions"
	| "getSessionStats"
	// Settings panel (TUI /settings parity)
	| "getSettings"
	| "setSetting"
	| "exportHtml"
	| "switchSession"
	| "branch"
	| "getBranchMessages"
	| "getLoginProviders"
	| "login"
	| "signOutProvider"
	| "getSubagents"
	| "getSubagentMessages"
	| "getSubagentImage"
	| "subagentSteer"
	| "subagentAbort"
	| "materializeSession"
	| "clearSession"
	| "deleteSession"
	| "unsetSetting"
	| "getSessionGraph"
	// Args `[]`; answers the session tree's branch split/end rows (graph-model-adapter's
	// `SessionBranchesPage`), current branch marked. Read-only: it never moves the leaf.
	| "getSessionBranches"
	| "navigateTree"
	| "reanswerAsk"
	| "resumeAfterAskReanswer"
	| "rewindTurn"
	| "findTurnEntry"
	| "getMcpState"
	| "mcpAdd"
	| "mcpUpdate"
	| "mcpRemove"
	| "mcpTest"
	| "mcpReconnect"
	| "mcpEnable"
	| "mcpDisable"
	| "mcpOAuthRevoke"
	| "mcpInspect"
	| "getSkillsState"
	| "setSkillEnabled"
	| "getSkillDetail"
	| "getManagedSkills"
	| "deleteManagedSkill"
	| "listPlugins"
	| "getPluginConfig"
	| "setPluginEnabled"
	| "setPluginFeatures"
	| "setPluginSetting"
	| "reloadIntegrations"
	| "gitStatus"
	| "gitStage"
	| "gitUnstage"
	| "gitStageHunks"
	| "gitCommit"
	| "gitFileDiff"
	| "gitUnstagedPatch"
	| "annotationList"
	| "annotationCreate"
	| "annotationRemove"
	| "annotationCompose"
	| "planGet"
	| "planDecide"
	| "planReopen"
	| "todoGet"
	| "todoApply"
	| "todoImport"
	| "todoExport"
	| "compactEx"
	| "compactionSnapshot"
	| "shake"
	| "dropImages"
	| "abortCompaction"
	| "cancelPendingColdCompaction"
	| "handoffPreview"
	| "switchModel"
	| "getModelBrowser"
	| "setTaskModel"
	| "getModelPresets"
	| "getModelMentions"
	| "getIntegrationMentions"
	| "saveModelPreset"
	| "applyModelPreset"
	| "deleteModelPreset"
	// Args none; leaves the session's model preset for the configured role models, and new
	// sessions start on none (`/modelpreset clear`). Answers `{ cleared: true, message, warning? }`.
	| "clearModelPreset"
	| "getResumeCapabilities"
	| "resumeResolve"
	| "resumeList"
	| "resumeRename"
	| "resumeDelete"
	| "btwList"
	| "btwSearch"
	| "btwPage"
	| "btwStart"
	| "btwFollowUp"
	| "btwCancel"
	| "btwInject"
	| "btwCopy"
	| "btwPromotePreview"
	| "btwPromote"
	| "workerList"
	| "workerPark"
	| "workerRevive"
	| "advisorGetStatus"
	| "advisorConfigure"
	| "advisorTranscript"
	| "goalReplace"
	| "goalBudget"
	| "loopPreview"
	| "loopPolicy"
	| "loopStart"
	| "loopPause"
	| "loopCancel"
	| "loopResume"
	| "vibeStatus"
	| "vibeSetMode"
	| "vibeSpawn"
	| "vibeSend"
	| "vibeWait"
	| "vibeKill"
	| "vibeKillAll"
	| "vibeRehydrate"
	| "downloadManifest"
	| "dumpSessionArchive"
	| "exportDownload"
	// Args none; answers `{ path, clientFilename }` for the saved /handoff --local brief,
	// staged under the download jail. The session names the file, never the browser.
	| "downloadHandoffBrief"
	| "getJobTree"
	| "getJobDetail"
	| "getPromptCacheStatus"
	| "cancelJob"
	| "getShellVisualization"
	// Scheduled prompts (`/schedule`) and named secrets (`/secrets`), the terminal UI's
	// session controls over the SDK's PromptScheduler and secret APIs.
	| "getScheduledPrompts"
	| "cancelScheduledPrompt"
	| "getSecrets"
	| "addNamedSecret"
	| "removeNamedSecret"
	// The terminal dock pane's PTY on the session host (see TERMINAL_METHODS).
	| "terminalOpen"
	| "terminalAttach"
	| "terminalInput"
	| "terminalResize"
	| "terminalClose";

/**
 * Methods that change no session state. The session skips the post-mutation
 * state broadcast for them, and the browser re-posts a parked one without its
 * attachment scope (a read wants the answer for the session attached now).
 * Everything else is a mutation and keeps the scope it was issued under.
 */
export const READ_ONLY_METHODS: Readonly<Partial<Record<WebMethodName, true>>> = {
	getSessionStats: true,
	getModelBrowser: true,
	getModelPresets: true,
	getSettings: true,
	getSkillsState: true,
	getSkillDetail: true,
	getManagedSkills: true,
	getMcpState: true,
	mcpTest: true,
	mcpInspect: true,
	listPlugins: true,
	getPluginConfig: true,
	getQueuedMessages: true,
	getLoginProviders: true,
	getSubagents: true,
	getSubagentMessages: true,
	getSubagentImage: true,
	formatSessionAsText: true,
	getContextBreakdown: true,
	annotationList: true,
	todoGet: true,
	todoExport: true,
	getSessionGraph: true,
	getSessionBranches: true,
	findTurnEntry: true,
	getModelMentions: true,
	getIntegrationMentions: true,
	compactionSnapshot: true,
	btwList: true,
	btwSearch: true,
	btwPage: true,
	btwCopy: true,
	btwPromotePreview: true,
	advisorGetStatus: true,
	advisorTranscript: true,
	loopPreview: true,
	loopPolicy: true,
	vibeStatus: true,
	downloadManifest: true,
	getResumeCapabilities: true,
	getJobTree: true,
	getJobDetail: true,
	getPromptCacheStatus: true,
	// Args `[{ toolCallId, subagentId?, cursor? }]`; answers `ShellVizDto` (an explicit `available: false` for an unknown call or one with no trace, never an error).
	getShellVisualization: true,
	// Args `{ arg }` (an id, id prefix, file name prefix or authorized session path). A unique answer's
	// candidate adds `continuedFrom: { id, sessionFile, copies }` when the conversation went on in a newer
	// file and that copy was opened instead (its id/sessionFile are the newer copy's).
	resumeResolve: true,
	// Args `{ query?, limit?, allProjects?, phase?: "preliminary" | "complete", openFamilies?: string[] }`
	// (additive `phase`; absent = "complete", the full scan; additive `openFamilies`: root session files of
	// automatic-fork families the picker opened, absent/empty = every family folded into one row).
	// "preliminary" answers at once with the rows history.db titles (candidates with `partial: true`: id,
	// sessionFile, title, createdMs, modifiedMs, size, pinned, scope; no cwd, firstMessage, messageCount,
	// status, model or family fields) and `complete: false`, while the scan keeps running; the "complete"
	// call that follows takes it over. Answers add `complete: boolean` (absent from a session started
	// before the field existed: the list is complete). Candidates add `model` (last reply's
	// `provider/model`), `forkTrigger`, `parentSessionFile`, `branchOf`, `continuationOf`,
	// `continuedInFile` (a newer file continues the conversation; resuming opens it), and, for automatic
	// fork families, `familyRoot`, `foldedCount` (older rewind/edit/retry copies the row stands for),
	// `familyOpen` and `familyDepth` (an opened family's copies). `total` counts the rows the picker can
	// show, so a folded family counts once.
	resumeList: true,
	gitStatus: true,
	gitFileDiff: true,
	getToolSchemas: true,
	predictWord: true,
	predictWordFeedback: true,
	// Restores the prediction the session journaled for the active branch after a resume, without a
	// side turn (the SDK controller's `restore()`); answers a `PredictNextMessageReply`. It changes no
	// session state, so no broadcast follows, and it is safe before the readiness gate clears (it
	// reads the journal and settings only).
	restoreComposerPrediction: true,
	// Prediction metrics feedback for the live `predictNextMessage` prediction; neither changes session
	// state, so neither broadcasts one. `predictionShown` takes no args (the composer painted the ghost or
	// the `⇥ N more` hint for the first time); `predictionAccepted` takes `[rank]`, a non-negative integer,
	// the alternative Tab, Right or the list inserted. Both answer `{}` and do nothing without a live
	// prediction; the prediction retires when the next turn or compaction starts, the session changes,
	// or a new `predictNextMessage` asks.
	predictionShown: true,
	predictionAccepted: true,
	// Runs the extensions' autocomplete providers over the composer text; the answer carries each
	// row's edit precomputed, and `onApplied` never runs, so nothing in the session changes.
	extensionCompletions: true,
	// The two `/schedule` and `/secrets` lists: reads answer the session's pending prompts and secret
	// references, so a parked one re-posts against the attached session.
	getScheduledPrompts: true,
	getSecrets: true,
};

/**
 * Methods that replace the attached session's identity (a new session id and
 * transcript). The SDK mints the new id partway through the call, so until the
 * call's answer lands the session's identity runs ahead of the `sessionScope`
 * every client last received: a call sent in that gap carries the old scope.
 * The server answers these only after the history and state resync; clients
 * hold their own sends while one is pending. `handoff` is not one: it compacts
 * in place under the same id, in the background while the live turn and new
 * messages keep going (SDK 19.0.0 `/compact handoff`).
 */
export const SESSION_REPLACING_METHODS = [
	"newSession",
	"switchSession",
	"branch",
	"fork",
	"clearSession",
	"deleteSession",
] as const satisfies readonly WebMethodName[];

/**
 * The terminal pane's process-scoped methods. They drive a PTY owned by the
 * session process (its cwd, inside a clone's sandbox), not session state: no
 * post-mutation `state` frame follows them, and the stale-scope check ignores
 * `sessionId` because a terminal outlives a newSession/switchSession in the
 * same process. They are not READ_ONLY: a parked call still waits for the
 * attachment's state frame like any other mutation.
 */
export const TERMINAL_METHODS: Readonly<Partial<Record<WebMethodName, true>>> = {
	terminalOpen: true,
	terminalAttach: true,
	terminalInput: true,
	terminalResize: true,
	terminalClose: true,
};

// Client → server (`{"cmd": ...}` messages on the browser socket; one command per message, acked).
// Routing is by STREAM ATTACHMENT: on omp-session a /ws socket is attached
// to the single live session from open (connect = attached), so call/
// login_code/ui_response implicitly target it. `attach` exists only at the
// fleet edge, where it selects the session to proxy.
// Every command carries a client-supplied `id` for idempotency: the
// server dedups within a window (COMMAND_DEDUP_WINDOW_MS), remembering ids up
// to COMMAND_DEDUP_ID_CAP and replayable answers up to COMMAND_DEDUP_ANSWER_CAP,
// and acks duplicates again; answers ride the socket as frames.
export type ClientCommand =
	| {
			type: "call";
			id: string;
			method: WebMethodName;
			args?: unknown[];
			streamId?: number;
			scope?: SessionScope;
	  }
	| { type: "login_code"; id: string; requestId: string; code: string }
	// Answer to a server "ui_request" frame (ExtensionUIContext dialogs).
	| { type: "ui_response"; id: string; result?: unknown; error?: string }
	// What the user has answered so far in the pending `formDialog` ui_request `requestId`, never
	// its answer (see UiFormGiven); additive. Sent only for a form whose params set `reportGiven`,
	// so a session that predates it never gets one. `id` is the command's own, unlike
	// ui_response's, so a report never takes the answer's dedup slot. Answered by no frame; a
	// report for a request that is gone, does not take reports, or carries another form's token
	// is dropped. The token (minted per form) is also why the edge does not refuse a replay across
	// a respawn like an answered forward: a replayed report reaching a new process names no form
	// that process opened, so it changes nothing there, and an edge refusal would only surface as
	// an error frame for a background report.
	| { type: "ui_given"; id: string; requestId: string; given: UiFormGiven }
	| { type: "list_sessions"; id: string }
	| { type: "list_files"; id: string; query: string; limit?: number }
	// Fleet edge only: attach this stream to the session with this id
	// (the edge proxies it through; a bare omp-session never receives attach).
	// `resume` (additive): the reconnect's re-attach to the session this client
	// was viewing. When the edge still holds the dropped socket's session channel
	// and its replay ring covers the dial's `after`, it answers `resumed` and
	// sends no priming; otherwise the attach is an ordinary one.
	| { type: "attach"; id: string; workspaceId: string; resume?: true }
	// Collab: start/stop the collab room for the stream's ATTACHED session.
	// relayUrl overrides collab.relayUrl for this room only (ShareSheet's explicit relay choice).
	| { type: "collab_start"; id: string; relayUrl?: string; access?: "view" | "control" }
	| { type: "collab_stop"; id: string }
	// Daemon web exposure: per-daemon logs/stop/restart, answered by unicast
	// daemon_logs_result / daemon_control_result frames.
	| {
			type: "daemon_logs";
			id: string;
			projectDir: string;
			name: string;
			lines: number;
			head?: boolean;
			grep?: string;
	  }
	| { type: "daemon_stop"; id: string; projectDir: string; name: string; timeoutMs?: number }
	| { type: "daemon_restart"; id: string; projectDir: string; name: string }
	// --- Fleet edge (browser → omp-fleet only; a bare omp-session rejects these) ---
	// Always adds a roster row (several rows may share one cwd: concurrent
	// sessions in one workspace). `sessionFile` resumes that exact session file
	// in the new row instead of starting a fresh session; the fleet edge
	// validates it against the cwd's session listing and refuses, never boots
	// fresh instead. Answered with a unicast `spawned` frame.
	| { type: "spawn"; id: string; cwd: string; template?: string; sessionFile?: string }
	// Resume this exact session file instead of the session's lastSessionFile;
	// omitted = resume the last session (today's behavior). The fleet edge
	// validates it against the session's worktree session listing.
	| { type: "spawn_resume"; id: string; workspaceId: string; sessionFile?: string }
	| { type: "stop"; id: string; workspaceId: string }
	// Fleet edge only: list sessions in a session's worktree (fleet-edge handled,
	// answered with a unicast `workspace_sessions` frame; a bare omp-session
	// rejects it like the other fleet-only commands). `limit` (integer) is the
	// row count: omitted = WORKSPACE_SESSIONS_DEFAULT_LIMIT, clamped to 1..WORKSPACE_SESSIONS_MAX_LIMIT.
	| { type: "list_workspace_sessions"; id: string; workspaceId: string; limit?: number }
	// Stop the session AND evict it from the roster (registry removal).
	| { type: "remove"; id: string; workspaceId: string }
	// Register a project. `path` may be a repo's main checkout, a linked
	// worktree, or a subdirectory: the fleet registers the main checkout. A
	// path with no `.git` at or above it registers as itself, a plain folder
	// (`git: false` on its registered_projects entry); bare repos are refused.
	// Registration never spawns; the fleet sync adds one asleep row per
	// checkout (one default row for a plain folder). Answered by
	// add_project_result.
	| { type: "add_project"; id: string; path: string }
	// Deregister a project and drop all of its rows (running sessions are
	// stopped, transcripts kept, disk untouched). Refused while a clone
	// workspace still belongs to it.
	| { type: "remove_project"; id: string; projectId: string }
	// Worktree creation (projectId from the registered_projects frame):
	// a new branch from baseRef, or an existing local branch. start:true also
	// spawns a session on the worktree; progress rides the roster/session_status
	// broadcasts. Answered by workspace_create_result.
	| {
			type: "create_worktree";
			id: string;
			projectId: string;
			name: string;
			baseRef?: string;
			existingBranch?: string;
			start?: boolean;
	  }
	// Clone workspace creation: an independent provider-managed clone of a
	// registered project. `source` carries at most one of local (fleet-host
	// path), remote (URL), or remoteName (a git remote of the project,
	// resolved fleet-side so URLs never reach the browser); omitted = the
	// project's own path for host-side providers, its `origin` URL for
	// kubernetes. `revision` is the clone pin vocabulary (worktrees keep
	// `baseRef`); the resolved commit persists as pinnedRevision. Answered
	// by workspace_create_result.
	| {
			type: "create_clone";
			id: string;
			projectId: string;
			name: string;
			profileId: string;
			source?: { local?: string; remote?: string; remoteName?: string };
			revision?: string;
			branch?: string;
			start?: boolean;
	  }
	// Stop the session, evict it from the roster, and remove the linked
	// worktree (clean only). deleteBranch names the branch to `git branch -d`;
	// it is deleted only when it is still the worktree's checked-out branch
	// and not protected (default/base branch, main checkout's branch).
	| { type: "delete_worktree"; id: string; workspaceId: string; deleteBranch?: string }
	// Guard evidence for the delete confirmation (linked/dirty/branch state);
	// answered by the unicast worktree_delete_info frame.
	| { type: "worktree_delete_info"; id: string; workspaceId: string }
	// Branch picker for the New workspace popover: local branches of a
	// registered project (remote omitted), or the branches of one of its git
	// remotes via `git ls-remote` (falls back to cached refs). Answered by
	// the unicast project_branches frame.
	| { type: "list_project_branches"; id: string; projectId: string; remote?: string }
	// Run one worktree/project sync pass now (tab focus, group expand).
	// Fire-and-forget; results ride the roster/registered_projects broadcasts.
	| { type: "sync_projects"; id: string };

// ---------------------------------------------------------------------------
// Collab (TUI-mux): per-session collab host status, pushed to attached
// sockets as collab_status frames (also sent during the attach priming).
// ---------------------------------------------------------------------------

/** Wire-safe participant roster entry (structurally identical to pi-wire's Participant). */
export type CollabParticipantInfo = { name: string; role: "host" | "guest"; readOnly?: boolean };

/**
 * The host's link to the relay, additive on a live status. `reconnecting`
 * means the socket dropped and is retrying while the room and its links stay
 * valid; `reconnected` is a short-lived notice after it came back. A host
 * that predates the field never sends it, which reads as `connected`.
 */
export type CollabRelayState = "connected" | "reconnecting" | "reconnected";

/** Collab host status as broadcast to web clients. */
export type CollabWireStatus =
	| { state: "off" }
	| { state: "starting" }
	| {
			state: "live";
			link: string;
			viewLink: string;
			access: "view" | "control";
			browserLink?: string;
			browserViewLink?: string;
			relayUrl: string;
			roomId: string;
			participants: CollabParticipantInfo[];
			maxGuests: number;
			relay?: CollabRelayState;
	  }
	| { state: "error"; error: string };

/** One timed shell invocation a subagent's bash call ran (the SDK's Work Tape highlight, `TspTapeCommand`). */
export interface WireTapeCommand {
	/** Epoch ms it began. */
	t0: number;
	/** Epoch ms it ended; absent while it runs. */
	t1?: number;
	state: "run" | "ok" | "err";
	/** The program its literal command word names (`rg`, `python3`); absent when that word expands at run time. */
	name?: string;
	/** Its source on one line: `rg -n 'fn main' src`. */
	label: string;
	/** How many times it ran, when more than once. */
	runs?: number;
}

/** The most recent finished tool call of a subagent (replaces the SDK's `recentTools` bulk). */
export interface SubagentLastTool {
	tool: string;
	args?: string;
	intent?: string;
	isError?: boolean;
	/** The long-running shell invocations the call started, for the Work Tape highlight. */
	commands?: WireTapeCommand[];
}

/**
 * The slice of the SDK's `AgentProgress` that rides the wire: status, the
 * current/last tool, per-agent metrics (U04 renders these), and the resolved
 * model. The SDK's bulk `recentOutput` / `recentTools` arrays never leave the
 * session; `lastTool` is the one entry the web reads.
 */
export interface SubagentProgressFields {
	id: string;
	status: "pending" | "running" | "completed" | "failed" | "aborted";
	description?: string;
	lastIntent?: string;
	currentTool?: string;
	currentToolArgs?: string;
	currentToolIntent?: string;
	currentToolStartMs?: number;
	/** The long-running shell invocations the current bash call has started so far. */
	currentToolCommands?: WireTapeCommand[];
	lastTool?: SubagentLastTool;
	/** Run time so far, ms. */
	durationMs?: number;
	toolCount?: number;
	requests?: number;
	/** Cumulative input + output + cacheWrite tokens (the SDK's definition; excludes cacheRead). */
	tokens?: number;
	contextTokens?: number;
	contextWindow?: number;
	/** Cumulative cost in USD. */
	cost?: number;
	completionPercent?: number;
	/** The agent's current step in its own words (one line), from its periodic completion probe. */
	stage?: string;
	resolvedModel?: string;
	resolvedModelIdentity?: string;
	resolvedThinkingLevel?: string;
	resolvedModelIsFallback?: boolean;
	advisor?: boolean;
}

/**
 * Cumulative usage of one subagent, read from its stored transcript. Rides the
 * `workerList` roster row of an agent that has no live progress snapshot (a finished
 * agent, or any agent after the session restarted); absent when the transcript carries
 * no usage. `tokens` uses the same definition as `SubagentProgressFields.tokens`.
 */
export interface SubagentUsageFields {
	tokens: number;
	requests: number;
	cost: number;
}

/**
 * `subagent_progress` payload. The session sends at most one per agent per
 * second. The first frame of an agent is full (`task`/`assignment` included);
 * every later frame has `delta: true` and `progress` carries `id` plus only the
 * fields that changed since the previous frame. An absent field is unchanged;
 * `null` means the field was cleared. A client merges deltas over the last
 * state it holds. The `getSubagents` rows carry the merged state as a baseline
 * for a client that attached mid-run.
 */
export type SubagentProgressDelta = { id: string } & {
	[K in Exclude<keyof SubagentProgressFields, "id">]?: SubagentProgressFields[K] | null;
};

export interface SubagentProgressFrame {
	index: number;
	agent: string;
	task?: string;
	assignment?: string;
	parentToolCallId?: string;
	sessionFile?: string;
	delta?: true;
	progress: SubagentProgressDelta;
}

/**
 * Streaming sub-event of a wire `message_update`: an append keyed by content
 * block. A text/thinking delta carries only its block index and the appended
 * text; every other sub-event (block start/end, done, error) is a bare marker.
 * The cumulative `partial` message, the settled block text and the tool call
 * payload never ride a per-token frame: the committed message arrives once, on
 * `message_end` (and in history for late joiners). A `thinking_end` marker also
 * carries the block's measured `duration` (ms), so the live header shows it
 * without waiting for `message_end`.
 *
 * Tool calls add two things the web draws a card from while the model is still
 * writing the arguments: `toolcall_start` names the call (`id`, `name`), and a
 * bash or ask call's `toolcall_delta`/`toolcall_end` carry its partial argument head
 * (`command` for bash, `html` for ask) as the text appended since the call's previous
 * frame (a replacement snapshot, with no `append`, when the head changed any other
 * way). Only the first {@link STREAMING_COMMAND_CAP} characters ride the wire, at most
 * one delta per {@link STREAMING_COMMAND_INTERVAL_MS}; `toolcall_end` flushes the rest
 * of that head. No other tool's arguments are sent: they can be file-sized and the
 * full args arrive on `tool_execution_start`.
 */
export type WireAssistantMessageEvent =
	| { type: "text_delta" | "thinking_delta"; contentIndex: number; delta: string }
	| { type: "thinking_end"; contentIndex: number; duration?: number }
	| { type: "toolcall_start"; contentIndex: number; id?: string; name?: string }
	| {
			type: "toolcall_delta" | "toolcall_end";
			contentIndex: number;
			command?: string;
			html?: string;
			append?: true;
	  }
	| {
			type: Exclude<
				AssistantMessageEvent["type"],
				| "text_delta"
				| "thinking_delta"
				| "thinking_end"
				| "toolcall_start"
				| "toolcall_delta"
				| "toolcall_end"
				| WireTurnMarker
			>;
			contentIndex: number;
	  }
	/**
	 * A `start` on the wire is a provider restarting the message mid-stream (a retry, a recovered
	 * stream; the first start goes out as `message_start`). `message` is the restart's partial, which
	 * replaces everything drawn so far; a session older than the field sends it bare (start over empty).
	 */
	| { type: "start"; message?: AssistantMessage }
	| { type: Exclude<WireTurnMarker, "start"> };

/** Characters of a streaming bash command the wire carries (the card shows a row-capped head). */
export const STREAMING_COMMAND_CAP = 4096;

/** Shortest gap between two partial-command frames of one call. */
export const STREAMING_COMMAND_INTERVAL_MS = 100;

/** Sub-events that belong to the whole message, not a content block. */
type WireTurnMarker = "start" | "done" | "error";

/** `message_update` as it crosses the wire (assistant messages only). */
export interface WireMessageUpdate {
	type: "message_update";
	assistantMessageEvent: WireAssistantMessageEvent;
}

/**
 * One eval status event on the wire (`EvalStatusEvent` slimmed): its scalar
 * fields only, strings clipped, never the helper's `preview` text. See `slimEvalLive`
 * (lib/wire/tool-live.ts).
 */
export type WireEvalStatusEvent = { op: string } & Record<string, string | number | boolean>;

/**
 * Live status of a running eval call: the newest status events (a `log()` loop,
 * `mcp_progress`, `agent()` snapshots) and how many older ones the card leaves
 * behind. Re-sent whole when it changes; settled calls carry the full log in
 * the result details instead.
 */
export interface WireEvalLive {
	kind: "eval";
	status: WireEvalStatusEvent[];
	/** Events older than `status`, dropped by the SDK's bounded log or by the newest-N cut. */
	elided?: number;
}

/** A running task agent's automatic provider retry (the SDK's `AgentProgress.retryState`, snapshot at the frame). */
export interface WireJobRetry {
	attempt: number;
	maxAttempts: number;
	/** Time left before the next attempt at the snapshot, ms; the receiver advances it. */
	remainingMs: number;
}

/** One watched job of a running `wait` call (the SDK's `JobSnapshot` without results or widget). */
export interface WireWaitJob {
	id: string;
	type: "bash" | "task" | "eval";
	status: "running" | "completed" | "failed" | "cancelled";
	label: string;
	/** What the model said the job is for (SDK 18.17.0 `JobSnapshot.intent`); rows show it in place of the label. */
	intent?: string;
	/** Run time when this frame was cut; a running job's clock is advanced by the receiver. */
	durationMs: number;
	/**
	 * Epoch ms the job settled (SDK 18.18.6 `JobSnapshot.settledAtMs`); absent while it runs
	 * and on sessions before 18.18.6. Compared with the wait call's start, it tells a job that
	 * finished during the wait from one that had already finished before it.
	 */
	settledAtMs?: number;
	exitCode?: number;
	/** A task agent's current step in its own words. */
	stage?: string;
	/** A task agent's self-estimated completion, 0-100. */
	completionPercent?: number;
	/** A running task agent sleeping between provider retries (SDK 19.4.7); absent otherwise. */
	retry?: WireJobRetry;
}

/** Live job tiles of a running `wait` call; re-sent when a job's status, label, stage or completion changes (not on every clock tick). */
export interface WireWaitLive {
	kind: "wait";
	jobs: WireWaitJob[];
}

/** The part of a running tool's partial `details` the card renders live; the settled `details` ride `tool_execution_end`. */
export type WireToolLive = WireEvalLive | WireWaitLive;

/** A background job's state as the SDK reports it in a backgrounded call's frames (`details.async.state`). */
export type WireAsyncState = "running" | "completed" | "failed" | "cancelled";

/**
 * The job frame of a backgrounded bash, eval or task call: a call that returned
 * with `details.async.state === "running"` keeps receiving updates as its job
 * runs, the last one carrying the job's terminal state. The partial `details`
 * never ship whole, so this is the only part of them the card needs.
 */
export interface WireAsyncFrame {
	state: WireAsyncState;
	/** Exit code of a failed command (`details.exitCode`), when the SDK reports one. */
	exitCode?: number;
}

/** One step of a watched GitHub Actions job (the SDK's `GhRunWatchStepDetails`). Statuses and conclusions are GitHub's own strings. */
export interface WireGithubStep {
	number: number;
	name: string;
	status?: string;
	conclusion?: string;
	/** Seconds the step ran when the SDK cut the snapshot; a running step's is the time so far at that moment. */
	durationSeconds?: number;
}

/** One job of a watched GitHub Actions run (the SDK's `GhRunWatchJobDetails`). */
export interface WireGithubJob {
	id: number;
	name: string;
	status?: string;
	conclusion?: string;
	durationSeconds?: number;
	url?: string;
	/** In GitHub's order; absent when the API reported none for the job. */
	steps?: WireGithubStep[];
}

/** One workflow run of a watch (the SDK's `GhRunWatchRunDetails`). */
export interface WireGithubRun {
	id: number;
	workflowName?: string;
	displayTitle?: string;
	status?: string;
	conclusion?: string;
	branch?: string;
	headSha?: string;
	url?: string;
	jobs: WireGithubJob[];
}

/** The captured log tail of a failed job (the SDK's `GhRunWatchFailedLogDetails`); present on the settled result. */
export interface WireGithubFailedLog {
	runId: number;
	workflowName?: string;
	jobName: string;
	conclusion?: string;
	tail?: string;
	available: boolean;
	unavailableReason?: string;
}

/**
 * The `details.watch` of a `github` `run_watch` call (the SDK's `GhRunWatchViewDetails`, without its
 * poll counter): one run (`mode: "run"`) or every run of a commit (`mode: "commit"`). Bounded by
 * `slimGithubWatch` (lib/wire/github-watch.ts); the session cuts it for each running update and the
 * web reads the settled `details` through the same cut.
 */
export interface WireGithubWatch {
	mode: "run" | "commit";
	state: "watching" | "completed";
	repo: string;
	branch?: string;
	headSha?: string;
	note?: string;
	run?: WireGithubRun;
	runs?: WireGithubRun[];
	failedLogs?: WireGithubFailedLog[];
}

/**
 * `tool_execution_update` as it crosses the wire: what a running tool's card
 * shows, not the SDK's partial result. The SDK repeats the whole accumulated
 * output (and the call's args and details) in every update; here a growing
 * output rides as the appended text only, and an update that changes nothing
 * the card shows is not sent. The settled output arrives on `tool_execution_end`;
 * a late joiner is primed with the accumulated output of every running call.
 */
export interface WireToolExecutionUpdate {
	type: "tool_execution_update";
	toolCallId: string;
	toolName: string;
	/**
	 * The partial's output text (`extractText` of the SDK partial result). With
	 * `append` it is only the text added after the call's previous update.
	 */
	output: string;
	/** `output` continues the card's text instead of replacing it. */
	append?: true;
	/** Images of the partial result, replacing the card's; omitted while unchanged. */
	images?: ImageArg[];
	/**
	 * Live status of an eval or wait call, replacing the card's; omitted while
	 * unchanged (an update whose only news is `live` carries `output: ""` with
	 * `append`). A late joiner is primed with the last one sent.
	 */
	live?: WireToolLive;
	/**
	 * The job frame of a call that returned while its background job keeps running
	 * (see `WireAsyncFrame`); omitted while unchanged. An update whose only news is
	 * the job's state carries `output: ""` with `append`. A late joiner is primed with the last one sent.
	 */
	async?: WireAsyncFrame;
	/**
	 * The Actions run watch of a `github` call so far (`details.watch` of a `run_watch` partial,
	 * see `WireGithubWatch`): the run's jobs and their steps. Always the whole snapshot, replacing
	 * the card's; omitted while unchanged. An update whose only news is a new snapshot carries
	 * `output: ""` with `append`. A late joiner is primed with the last one sent.
	 */
	watch?: WireGithubWatch;
}

/** `turn_end` as it crosses the wire: a bare marker (the assistant message and tool results already went out as their own events). */
export interface WireTurnEnd {
	type: "turn_end";
}

/**
 * The part of a turn's last assistant message the browser reads at `agent_end`
 * (desktop completion and error notifications). The two failure-layer flags
 * (SDK 19.2.0/19.4.10) label the notification: they only ever ride on an errored
 * outcome, so older edges and sessions that omit them read as a provider failure.
 */
export type WireTurnOutcome = Partial<Pick<AssistantMessage, "stopReason" | "errorMessage">> & {
	/** True when the run threw the error itself (a harness failure), not a provider request. */
	errorInternal?: boolean;
	/** True when the agent loop ended the turn itself, e.g. an unmet soft tool requirement. */
	errorFromAgentLoop?: boolean;
};

/**
 * `agent_end` as it crosses the wire: one per stopped model loop, as the SDK's RPC and collab
 * wires carry it (`session/loop-end-wire.ts`: the session's `agent_pause` and its run-ending
 * `agent_end` both arrive here, `isTerminal` false while the run goes on). The loop's
 * messages (every message and tool result, each already sent as its own event) are replaced
 * by the last assistant message's outcome.
 */
export type WireAgentEnd = Omit<SdkWireAgentEnd, "messages"> & {
	/** Absent when the loop produced no assistant message. */
	lastAssistant?: WireTurnOutcome;
};

/**
 * `advisor_catchup_start`: the primary run is parked at a turn boundary until its
 * advisors catch up on review. Additive frame event: a session older than SDK
 * 19.4.10 never sends it, so its absence is the normal idle state.
 */
export interface WireAdvisorCatchupStart {
	type: "advisor_catchup_start";
	/** Named advisors being waited on; the roster-less default advisor is not listed. */
	advisors: string[];
}

/** `advisor_catchup_end`: the wait announced by the matching `advisor_catchup_start` ended. */
export interface WireAdvisorCatchupEnd {
	type: "advisor_catchup_end";
}

/**
 * A file a notice offers as a download (`downloadHandoffBrief` names it; the
 * path stays in the session process, so a browser never sends one).
 */
export type WireNoticeDownload = "handoff-brief";

/**
 * `notice` as it crosses the wire: the SDK's level/message/source, the
 * forwarded command's name when one is running (CMD-09), and the additive
 * `download` a notice that saved a file adds.
 */
export interface WireNotice {
	type: "notice";
	level: "info" | "warning" | "error";
	message: string;
	/** The SDK's origin tag on its own notices; absent from the session's. */
	source?: string;
	/** A forwarded command's reply carries it (CMD-09); the SDK notice type lacks it. */
	command?: string;
	/** The session saved a file this notice names; the browser asks it for the file. */
	download?: WireNoticeDownload;
}

/**
 * SDK session event as shipped in an `event` frame: `message_update` slimmed to
 * a delta, `tool_execution_update` to the card's appended text, `turn_end` and
 * `agent_end` without their repeated messages (`agent_pause` rides as a flagged `agent_end`),
 * and the advisor catch-up markers carrying only their advisor names.
 * Tool-result `message_start` / `message_end` events are not shipped
 * (`tool_execution_end` carries the result); `notice` is the wire's own shape
 * above.
 */
export type WireSessionEvent = (
	| Exclude<
			AgentSessionEvent,
			{
				type:
					| "message_update"
					| "tool_execution_update"
					| "turn_end"
					| "agent_end"
					| "agent_pause"
					| "advisor_catchup_start"
					| "advisor_catchup_end"
					| "notice";
			}
	  >
	| WireMessageUpdate
	| WireToolExecutionUpdate
	| WireTurnEnd
	| WireAgentEnd
	| WireAdvisorCatchupStart
	| WireAdvisorCatchupEnd
	| WireNotice
) &
	WirePresented;

/**
 * How an extension transcript presenter (the SDK's `registerTranscriptPresenter`, gated by
 * `extensionRenderers.transcriptPresenters`) asked one transcript block to be drawn. Absent means
 * in full (omp's own card). `hidden` draws nothing; `compact` is one row from the web's own
 * summary; `{ compact }` replaces that row's text with `label` and adds one row per `rows` entry.
 * The SDK's TspText label and rows arrive as plain text. A block the user unfolds is drawn in full.
 */
export type WireTranscriptPresentation =
	| "hidden"
	| "compact"
	| { compact: { label?: string; rows?: string[] } };

/**
 * The additive `presentation` a session sets on the events of a presented block:
 * `tool_execution_start` and `tool_execution_end` (a tool call), `message_end` of a presented
 * session message (custom messages of the SDK's presented custom types, `!`/`$` runs) and
 * `todo_reminder`. Absent on every other event and whenever no presenter answered.
 */
export interface WirePresented {
	presentation?: WireTranscriptPresentation;
}

/** Key of a block in a history frame's `presentations`: a tool call by id, a message by its `timestamp`. */
export function presentationKey(
	block: { type: "toolCall"; toolCallId: string } | { type: "message"; timestamp: number },
): string {
	return block.type === "toolCall" ? `tool:${block.toolCallId}` : `msg:${block.timestamp}`;
}

/** Key of a step's caption in a history frame's `stepSummaries`: the step's assistant message `timestamp`. */
export function stepSummaryKey(timestamp: number): string {
	return String(timestamp);
}

/** One remembered-approval choice of an `approve` ui_request (mirrors the SDK's ExtensionApprovalGrant). */
export interface UiApprovalGrant {
	/** `folder`: the directory around the call; `target`: the exact file or URL. */
	scope: "folder" | "target";
	/** Label of the choice remembered for this session. */
	label: string;
	/** Label of the same choice remembered across sessions. */
	alwaysLabel: string;
}

/**
 * Params of the `approve` ui_request method (a tool-approval prompt). `full` is the
 * whole multi-line prompt, a title line then details with whitespace preserved.
 * `session` is the label of the approve-for-this-session choice, absent when the call
 * must be approved each time; `grants` are the always-ask-cached choices in display order.
 * `toolCallId` names the tool call the prompt gates and `parentToolCallId` the eval or bash
 * call that dispatched it, so the bar can scroll to that call's card (absent on a session
 * whose SDK does not name them).
 */
export interface UiApprovalParams {
	full: string;
	session?: string;
	grants?: UiApprovalGrant[];
	toolCallId?: string;
	parentToolCallId?: string;
}

/**
 * The ui_response `result` for an `approve` ui_request (mirrors the SDK's
 * ExtensionApprovalAnswer). A response without a result is a cancel, read as `deny`.
 */
export type UiApprovalAnswer =
	| "once"
	| "session"
	| "deny"
	| { grant: UiApprovalGrant["scope"]; always: boolean };

/** A saved /btw turn as the session answers it. Attached images never ride the wire; `imageCount` says how many the turn carries. */
export interface WireBtwTurn {
	question: string;
	answer: string;
	status: "running" | "complete" | "cancelled" | "error" | "interrupted";
	createdAt: number;
	updatedAt: number;
	error?: string;
	imageCount?: number;
	/** The turn's steering prompt (its closed `<inject>` block): `pending` can be sent, `sending` is in flight, `sent` was admitted by the main session. Absent when the turn offers none. */
	inject?: "pending" | "sending" | "sent";
}

/**
 * A saved /btw topic: its own fields are the first turn, `followUps[i]` is turn `i + 1`.
 * `leafId` is the session entry the question was asked at (null before any entry); `title`
 * heads a topic that a command (`/sitrep`) asked instead of its question.
 */
export interface WireBtwRecord extends WireBtwTurn {
	id: string;
	leafId: string | null;
	title?: string;
	followUps?: WireBtwTurn[];
}

/**
 * Session stats as the web consumes them: the SDK's {@link SessionStats} plus the spend the
 * session held when it was forked (`SessionManager.getForkBaseline`, SDK 19.4.0), which its
 * counters start from zero above. Additive over the SDK shape; absent on an unforked session.
 */
export type WebSessionStats = SessionStats & { forkBaseline?: SessionSpend };

/**
 * The session terminal's state as `terminalAttach` / `terminalOpen` answer:
 * `data` is base64 of the last bytes written to the PTY (the scrollback tail
 * the session keeps, at most `TERMINAL_SNAPSHOT_BYTES` raw), ending at byte
 * `offset` of the terminal's output stream, where the next `terminal_output`
 * frame continues.
 */
export interface TerminalSnapshot {
	alive: boolean;
	exitCode: number | null;
	cols: number;
	rows: number;
	data: string;
	offset: number;
}

/**
 * Session-scoped frames as the server composes them, before broadcastTo
 * stamps the session handle. A bare omp-session sends them unstamped; the
 * fleet edge adds the roster workspace id as `scope` when proxying.
 */
export type SessionScopedFrame =
	// History: a small transcript ships as ONE frame with no `final` field (the
	// original shape); a transcript over the client backpressure cap ships as
	// byte-bounded sequential frames (`final: false` … `final: true`) that the
	// client accumulates until the `final` chunk completes the series.
	// `presentations` (additive) covers the blocks of this frame's messages that an extension
	// transcript presenter draws other than in full, keyed by `presentationKey`.
	// `stepSummaries` (additive) holds the captions (`display.stepSummaries`) saved for the tool-calling
	// steps among this frame's messages, keyed by `stepSummaryKey`; a session with the setting off, or
	// that predates it, sends none.
	| {
			type: "history";
			messages: AgentMessage[];
			final?: boolean;
			presentations?: Record<string, WireTranscriptPresentation>;
			stepSummaries?: Record<string, string>;
	  }
	| { type: "state"; state: WebSessionState; stats?: WebSessionStats }
	| { type: "event"; event: WireSessionEvent }
	// Live output of an in-flight bash/python call (streamId = the client's
	// bash-item id); broadcast session-scoped so every tab stays consistent.
	| { type: "bash_chunk"; id: number; text: string }
	| { type: "python_chunk"; id: number; text: string }
	// Phase 11: live output of an in-flight /btw side question (id = the
	// client's btw streamId); broadcast session-scoped like bash_chunk. `recordId` (additive)
	// names the saved record the text belongs to, so a tab that did not ask can stream the
	// transcript note too; the saved record frame that opened the turn always precedes it.
	| { type: "ephemeral_delta"; id: number; text: string; recordId?: string }
	// A /btw record's latest saved state (additive): sent when a side turn is checkpointed
	// running, settles (complete, cancelled, error) or has its steering prompt sent. Every tab
	// upserts the transcript note of `record.id` from it; `streamId` (the asking call's stream
	// id) lets the asking tab tell its own record from another tab's. Ringed, idempotent.
	| { type: "btw_record"; record: WireBtwRecord; streamId?: number }
	// Messages the aside took (`steerAside`) that the stopped agent never got (additive): each tab
	// puts the ones whose `id` it named back in its composer. Ringed; a tab forgets an id it handled.
	| { type: "aside_handback"; messages: AsideHandBack[] }
	// A queued slash command starts running: its typed text is echoed into the transcript.
	| { type: "command_echo"; text: string }
	// Unicast answer to a "call" command.
	| { type: "call_result"; id: string; ok: boolean; data?: unknown; error?: string }
	| { type: "available_commands"; commands: AvailableSlashCommand[] }
	// Settings panel: fresh model after a setSetting mutation (TUI /settings parity).
	| { type: "settings_changed"; model: SettingsModel }
	// Skills panel: fresh skill inventory after `disabledExtensions` changed (web, TUI, or file edit).
	| { type: "skills_changed"; state: SkillsState }
	| { type: "subagent_lifecycle" | "subagent_progress"; payload: unknown }
	// Server-driven ExtensionUIContext dialog; the client answers with ui_response.
	// `method: "approve"` (UiApprovalParams / UiApprovalAnswer) is a tool-approval prompt.
	| { type: "ui_request"; id: string; method: string; params: unknown }
	// The dialog above settled (answered via ui_response, or rejected when its
	// last target stream closed / the session closed). Ringed like ui_request
	// so a resuming stream replays the end AFTER the stale request (finding
	// #16) and every other live tab dismisses the dialog. Mirrors the collab
	// host's ui-request-end. `answeredBy` names the collab participant whose
	// answer settled the dialog elsewhere (the host or a writable guest).
	| { type: "ui_request_end"; id: string; answeredBy?: string }
	// Collab host status for the attached session (start/stop/live/error/off); a
	// live status carries its additive relay phase so the share sheet can warn
	// through a transient reconnect.
	| { type: "collab_status"; status: CollabWireStatus }
	// The session's running background jobs, live: how many run (a subagent's task job counts with the
	// agents, not here) and the glances of their widgets (the SDK's job widgets), the whole current set as
	// an absolute snapshot, so applying one is idempotent and a later frame replaces an earlier one. Each
	// view is cut to glance size (`glanceJobWidgetView`, its stage to 80 characters); a job that settled drops out of
	// the next frame, and `running: 0` with no entries clears. Sent at most once a second, only on change
	// and only while a client is attached; ringed like `state`, and primed on attach while any job runs.
	| { type: "job_widgets"; running: number; entries: WireJobWidgetEntry[] }
	// The one-line caption of a tool-calling step (`display.stepSummaries`), written by the tiny model once
	// the step ended and so sent after its `turn_end`, possibly while a later step runs. `timestamp` is the
	// step's assistant message `timestamp` (the history frame's `stepSummaries` key, `stepSummaryKey`).
	// Ringed and idempotent: a later frame for the same step replaces the caption.
	| { type: "step_summary"; timestamp: number; summary: string }
	// Live PTY output of the session's terminal pane (`TERMINAL_METHODS`).
	// `data` is base64 of the raw bytes (a chunk may split a UTF-8 sequence);
	// `offset` is the byte offset of `data`'s first byte in the terminal's
	// monotonically numbered output stream, so a client spots a missed chunk
	// (a gap or a lost frame) and re-attaches for a fresh snapshot. An empty
	// `data` at a newer offset marks dropped output when nothing else follows.
	// Never ringed.
	| { type: "terminal_output"; data: string; offset: number }
	// The PTY's shell exited with `exitCode`. Never ringed; a re-attach
	// snapshot carries the same exit code.
	| { type: "terminal_exit"; exitCode: number };

/**
 * Session-scoped frame types (SessionScopedFrame's `type` values). The fleet
 * edge stamps `scope` (the attached roster workspace id) on exactly these (plus
 * `attached`, whose `scope` is REQUIRED), and a client's stale-frame guard
 * reads that stamp only on these types. Fleet-scoped frames (`session_status`,
 * `session_activity`, `workspace_sessions`, `worktree_removed`, ...) carry
 * `workspaceId` as PAYLOAD naming the row they describe; the stamp is a
 * different key precisely so it can never clobber that payload.
 */
export const SESSION_SCOPED_FRAME_LIST = [
	"history",
	"state",
	"event",
	"bash_chunk",
	"python_chunk",
	"ephemeral_delta",
	"btw_record",
	"aside_handback",
	"command_echo",
	"call_result",
	"available_commands",
	"settings_changed",
	"skills_changed",
	"subagent_lifecycle",
	"subagent_progress",
	"ui_request",
	// Finding #16: the dialog's settle marker rides the session scope like the
	// request, so a session switch guard applies the same way.
	"ui_request_end",
	"collab_status",
	"job_widgets",
	"step_summary",
	"terminal_output",
	"terminal_exit",
] as const satisfies readonly SessionScopedFrame["type"][];
// Exhaustiveness pin (finding #63): addition-direction guard; a session-scoped
// frame added to the union without a row above would otherwise be forwarded
// UNSTAMPED (no scope), which the client's stale-frame guard would let
// through on a session switch.
const _sessionScopedFrameListExhaustive: Record<
	Exclude<SessionScopedFrame["type"], (typeof SESSION_SCOPED_FRAME_LIST)[number]>,
	never
> = {};
void _sessionScopedFrameListExhaustive;
const SESSION_SCOPED_FRAME_TYPES: Record<string, true> = Object.fromEntries(
	SESSION_SCOPED_FRAME_LIST.map((type) => [type, true]),
);
/** Whether a frame `type` is session-scoped (the edge stamps it; the client guards on the stamp). */
export function isSessionScopedFrameType(type: string): boolean {
	return SESSION_SCOPED_FRAME_TYPES[type] === true;
}

/**
 * Frame types the replay rings keep (the session's per-stream ring and the
 * fleet edge's per-client ring): deltas a resume must re-deliver. Everything
 * else is priming (hello_ok, attached, history, available_commands), a
 * unicast answer (call_result) or per-stream lifecycle (stream_reset): it
 * consumes a seq but is re-derivable by re-attach priming or a re-sent
 * command, so a ring replay has deliberate gaps there. One table for both
 * rings, so they cannot drift; the web client records dedup seqs only for
 * these types, since only they are ever replayed.
 */
const RINGED_FRAME_TYPES: Record<string, true> = {
	state: true,
	event: true,
	bash_chunk: true,
	python_chunk: true,
	ephemeral_delta: true,
	btw_record: true,
	aside_handback: true,
	command_echo: true,
	settings_changed: true,
	skills_changed: true,
	subagent_lifecycle: true,
	subagent_progress: true,
	ui_request: true,
	// Finding #16: a settled dialog must invalidate the ringed ui_request it
	// answers, so a resume replays request → end (dismissed), never a stale
	// dialog whose ui_response would silently no-op.
	ui_request_end: true,
	collab_status: true,
	// Absolute snapshot of the running jobs' widget glances: a resumed or late client gets the latest one.
	job_widgets: true,
	// A caption names its step, so a resumed client re-applies it and a late joiner reads it from history.
	step_summary: true,
	ready: true,
	daemons: true,
	error: true,
};

/** Whether a frame `type` is a ringed delta (see RINGED_FRAME_TYPES). */
export function isRingedFrameType(type: string): boolean {
	return RINGED_FRAME_TYPES[type] === true;
}

/**
 * One OAuth provider as `getLoginProviders` lists it for the login dialog.
 * The optional fields are additive: an older session omits them, and the
 * dialog renders that provider flat, without a logo or sign-out action.
 */
export interface LoginProviderInfo {
	id: string;
	name: string;
	available: boolean;
	/** A credential serves the provider now (stored, env, config or runtime). */
	authenticated: boolean;
	/** Vendor group the provider's login methods share (SDK `loginGroup`). */
	loginGroup?: { title: string; label: string; order: number };
	/** Brand logo id the provider borrows (SDK `providerLogo`), e.g. `openai-codex`. */
	logo?: string;
	/** How a linked account is labelled (SDK `connected-name`), e.g. `Google AI Ultra plan`. */
	connectedName?: string;
	/** Stored login rows a `signOutProvider` call removes; 0 when auth is only env/config/runtime. */
	accountCount: number;
	/** The provider's own sign-out wording, when its auth policy declares a revoking hook. */
	signOut?: { label?: string; revokes: boolean };
}

/** `signOutProvider` answer: how many stored logins were removed and whether revocation was confirmed. */
export interface SignOutProviderResult {
	removed: number;
	/** The sign-out hook failed (the provider did not confirm revocation); logins are removed regardless. */
	signOutError?: string;
}

// Server → browser. Session-scoped frames on a bare omp-session carry NO
// `scope` (one live session; connect = attached). The fleet edge STAMPS
// `scope` (the roster workspace id) on them when proxying
// (SESSION_SCOPED_FRAME_LIST plus `attached`), so clients proxied through the
// edge can guard session switches. The stamp is ONLY meaningful on those
// types: fleet frames (`session_status`, `workspace_sessions`,
// `worktree_removed`, ...) carry `workspaceId` as payload naming the row they
// describe and are never stamp-guarded. The rest are global broadcasts or
// unicast answers (noted per variant).
export type ServerFrame =
	| (SessionScopedFrame & { scope?: string })
	// Unicast answer to list_sessions; `id` echoes the command's, so a late answer
	// to a superseded request never settles the newer one. Absent from sessions
	// started before it was added (the client then settles its latest request).
	| { type: "sessions"; id?: string; sessions: SessionListEntry[] }
	// Unicast answer to list_workspace_sessions (the fleet edge answers it directly;
	// NOT ringed; lost answers are re-sent like projects). `limit` echoes the
	// effective (clamped) row count so the client can route the answer to the
	// request that asked for that size.
	| { type: "workspace_sessions"; workspaceId: string; limit: number; sessions: SessionListEntry[] }
	// Unicast answer to spawn; `id` echoes the command's. Exactly one of
	// `workspaceId` (the row the spawn created, sent once the row exists, not
	// when it is ready) or `error` (the spawn was refused or failed) is set.
	// NOT ringed.
	| { type: "spawned"; id: string; workspaceId?: string; error?: string }
	// Unicast answer to list_files; `id` echoes the command's (see "sessions").
	| { type: "files"; id?: string; files: string[] }
	// Unicast: OAuth URL to open (during a login call).
	| { type: "login_url"; url: string; launchUrl?: string; instructions?: string }
	// Unicast: the provider asks the user something during a login call, before
	// or after login_url (a method menu, a field, the pasted code). `title` is the
	// provider's whole prompt, line breaks included. Optional flags, absent from
	// sessions that predate them (a browser that ignores them shows a text field):
	// `secret` asks for masked entry, `allowEmpty` accepts a blank answer, and
	// `riskAcknowledgement` marks the yes/no acceptance of a provider's login
	// warning, where only the answer "yes" continues and any other cancels.
	| {
			type: "login_code_request";
			requestId: string;
			title: string;
			placeholder?: string;
			secret?: boolean;
			allowEmpty?: boolean;
			riskAcknowledgement?: boolean;
	  }
	// Unicast: socket is now attached to this scope; history, state and
	// available_commands follow immediately (in that order). Through the fleet
	// edge `scope` is the attached roster workspace id; a standalone session
	// sends its BOOT_HANDLE, an opaque attachment token. The fleet
	// sidebar's state is signaled by the fleet edge's roster frame, never by
	// attached (the edge proxies the session's frame through unchanged).
	| { type: "attached"; scope: string }
	// Daemons roster: the named services (omp daemon `proc` units) in the session's project scope; global broadcast.
	| { type: "daemons"; daemons: DaemonInfo[] }
	// Unicast answer to daemon_logs.
	| {
			type: "daemon_logs_result";
			id: string;
			ok: boolean;
			text?: string;
			cursor?: number;
			state?: string;
			error?: string;
	  }
	// Unicast answer to daemon_stop / daemon_restart.
	| { type: "daemon_control_result"; id: string; ok: boolean; daemon?: DaemonInfo; error?: string }
	// Unicast answer to attach (fleet edge): settles the client's pending
	// attach by command id. Success carries the workspaceId;
	// failure carries the error. Added additively; an older edge
	// that ignores the attach id never sends this frame, and the client's
	// pending-map timeout backstops it. `resumed` (additive, only on ok): the
	// attach continued the client's previous attachment from the ring replay of
	// the dial's `after`: no hello_ok, attached, history or state follow, and the
	// client keeps its transcript, scope and readiness. Older edges never set it.
	| {
			type: "attach_result";
			id: string;
			ok: boolean;
			workspaceId?: string;
			resumed?: true;
			error?: string;
	  }
	// --- omp-session readiness (R8) ---
	// Broadcast once the SDK session is live AND provider/model/auth has
	// resolved. Before it, prompt-family calls fail with a not_ready error.
	| { type: "ready"; readyAt: number }
	// --- Session identity (omp-session → any /ws consumer) ---
	// FIRST frame on every /ws socket open (upgrade-time auth replaced the
	// hello handshake); the attach priming follows immediately.
	| {
			type: "hello_ok";
			proto: number;
			name: string;
			cwd: string;
			pid: number;
			version: string;
			sessionFile?: string;
	  }
	// --- Stream lifecycle (fleet edge → the one stream being re-primed) ---
	// Sent when a session's own outbound buffer dropped frames and the edge
	// mirrors its resync (`session_resync`): the stream is ALIVE and a fresh
	// snapshot follows, so consumers re-prime instead of treating a gap as a
	// dormant session. A browser socket that is itself too slow is closed with
	// the typed 4503 instead (resume via `after`). Per-stream only, never ringed.
	| { type: "stream_reset"; reason: string }
	// --- Fleet edge (omp-fleet → browser; a bare omp-session never sends these) ---
	// Global broadcast + unicast answer; the fleet sidebar's source.
	| { type: "roster"; entries: RosterEntry[] }
	// Row-level roster change from one registry mutation: changed rows (appended
	// when new, replaced in place otherwise) and removed workspaceIds. Ringed like
	// `roster`; the full roster still rides each stream's priming frame.
	| { type: "roster_delta"; upserted: RosterEntry[]; removed: string[] }
	| { type: "session_status"; workspaceId: string; status: SessionStatus; error?: string }
	// Edge-generated, fleet-scoped realtime activity for a ready session
	// (streaming / dialog-blocked). Derived by the fleet edge from the tapped
	// session frame stream and broadcast ONLY on change; primed once per known
	// session when a browser stream opens. Never carries the edge's attachment stamp (it is
	// per-session, not per-attachment), never persisted, and never carries
	// tokens/endpoints; sessions never send it, so the edge's pipe forwarder
	// strips it like `daemons` broker rosters.
	| {
			type: "session_activity";
			workspaceId: string;
			streaming: boolean;
			blocked: boolean;
			/**
			 * Additive: the outcome of the turn whose end flipped `streaming` to
			 * false, from the session's last yielded `agent_end` (`lastAssistant`;
			 * an empty object when the run produced no assistant message). Present
			 * only on that live broadcast; never primed, so a newly opened stream
			 * never re-reports an old turn. Absent on older edges and on flips not
			 * caused by an observed turn end (runtime gone, pair-up resync).
			 */
			endedTurn?: WireTurnOutcome;
	  }
	// Global broadcast: first-class registered projects. Sent when the
	// registry's project set changes (same trigger as the roster broadcast)
	// AND during new-stream priming (near the roster frame), so project
	// groups with zero sessions still render. Never carries tokens/endpoints.
	// `configPath` (additive, Phase 4) is the resolved fleet config path,
	// null when no config file exists (defaults apply); the roster's
	// first-run signal. Older edges omit it; clients treat it as null.
	| {
			type: "registered_projects";
			projects: RegisteredProject[];
			configPath?: string | null;
			/**
			 * Boot-static secret-free provider-profile catalog. Absent when
			 * the fleet has no profiles configured; clients treat that as an
			 * empty catalog. Never carries secret values or executable
			 * internals.
			 */
			providerProfiles?: PublicProviderProfile[];
	  }
	// Global broadcast: a poll-detected, on-disk worktree removal (the
	// session's cwd vanished between git-state poll ticks). Ringed so an
	// `after` resume within the reclaim window still delivers the
	// toast once (client-side ring dedup guards the replay). Fleet-edge-only
	// (a bare omp-session never sends it) and never carries tokens/endpoints,
	// just workspaceId + display name + the vanished path. Never sent for
	// UI-initiated delete_worktree/remove.
	| { type: "worktree_removed"; workspaceId: string; name: string; path: string }
	// Unicast answer to add_project. `existing`: the resolved project
	// directory was already registered (nothing changed).
	| {
			type: "add_project_result";
			id: string;
			ok: boolean;
			projectId?: string;
			existing?: boolean;
			error?: string;
	  }
	// Unicast answer to create_worktree / create_clone: the new row's id, or
	// the failure. Runtime progress rides the roster/session_status broadcasts.
	| {
			type: "workspace_create_result";
			id: string;
			ok: boolean;
			workspaceId?: string;
			error?: string;
	  }
	// Unicast answer to list_project_branches. `remotes` lists the project's
	// git remote names (origin first). `defaultBase` is the base a new branch
	// starts from (local: resolveBaseRef; remote: the remote's HEAD branch).
	// `cached`: ls-remote failed and the list comes from refs/remotes.
	| {
			type: "project_branches";
			projectId: string;
			remote?: string;
			branches: ProjectBranch[];
			remotes: string[];
			defaultBase?: string;
			cached?: boolean;
	  }
	// Unicast answer to worktree_delete_info: guard evidence for the delete
	// confirmation (linked identity, dirty counts, branch merge/push state).
	// Never carries tokens/endpoints. A failed git probe rides as
	// probeFailed (additive): the state is unproven, so deletion is refused.
	| {
			type: "worktree_delete_info";
			workspaceId: string;
			linked: boolean;
			dirty: boolean;
			probeFailed?: boolean;
			git?: {
				added: number;
				modified: number;
				deleted: number;
				untracked: number;
				linesAdded?: number;
				linesDeleted?: number;
			};
			branch?: string;
			merged?: boolean;
			unpushed?: boolean;
			hasUpstream?: boolean;
			/** Why branch deletion is unavailable (protected or detached); absent when allowed. */
			branchDeleteRefused?: string;
			files?: string[];
			reason?: string;
	  }
	| { type: "error"; error: string };

/** One named service supervised by the per-user omp daemon (a `proc` unit in a project scope), wire-safe. */
export type DaemonInfo = {
	name: string;
	id: string;
	projectDir: string;
	state: string;
	pid?: number;
	createdAt: number;
	startedAt: number;
	readyAt?: number;
	readyPort?: number;
	readyHost?: string;
	exitedAt?: number;
	exitCode?: number;
	restartCount: number;
	owner?: string;
	persist: boolean;
	detached: boolean;
	/**
	 * Fleet workspace ids whose session roster listed this process, stamped by the
	 * fleet edge's merge (daemons-aggregator.ts); a session's own roster frame
	 * omits it. The Activities Daemons section shows only entries the attached session reported.
	 */
	reportedBy?: string[];
};

/**
 * The daemon roster merge key: `${projectDir}${DAEMON_KEY_SEP}${name}`.
 * Daemon names are unique per projectDir and several omp-sessions can share
 * a projectDir, so the server's broker poll (refreshDaemons), the fleet
 * edge's aggregator (daemons-aggregator.ts) and the client (state.ts /
 * the Activities Daemons section) all key daemon entries by this composite. Single-sourced
 * here so the three layers cannot drift; the NUL separator cannot appear in
 * paths, which keeps the prefix-cleanup check in refreshDaemons unambiguous.
 */
export const DAEMON_KEY_SEP = "\u0000";
export function daemonsKey(info: { projectDir: string; name: string }): string {
	return `${info.projectDir}${DAEMON_KEY_SEP}${info.name}`;
}

/** `list_workspace_sessions` row count when the command carries no `limit`. */
export const WORKSPACE_SESSIONS_DEFAULT_LIMIT = 10;
/** Largest `list_workspace_sessions` row count; larger requests clamp to it. */
export const WORKSPACE_SESSIONS_MAX_LIMIT = 200;
/** The effective `list_workspace_sessions` row count for an optional requested `limit`. */
export function workspaceSessionsLimit(limit: number | undefined): number {
	if (limit === undefined) return WORKSPACE_SESSIONS_DEFAULT_LIMIT;
	return Math.min(WORKSPACE_SESSIONS_MAX_LIMIT, Math.max(1, limit));
}

export type SessionListEntry = {
	path: string;
	id: string;
	name?: string;
	cwd: string;
	modifiedAt: number;
	messageCount: number;
	/** First user prompt, capped at 500 chars (picker subtitle). Absent on older sessions. */
	firstMessage?: string;
	/** Session outcome for the picker status dot. Absent on older sessions. */
	status?: "complete" | "interrupted" | "aborted" | "error" | "pending" | "unknown";
};
// ---------------------------------------------------------------------------
// Shared additive contracts.
// Everything below is additive: optional fields, new method names gated by
// server-advertised Capability, new frames. No required shape, enum, ID, or
// seq semantics above changes. Consumers MUST gate on Capability.availability
// (never on version) and MUST treat absent fields as unavailable.
// ---------------------------------------------------------------------------

/**
 * C03: stable scope binding every mutation to a workspace/session/attachment
 * generation. IDs are opaque server strings; the browser never uses message
 * text, list index, or filename display strings as identity.
 */
export interface SessionScope {
	workspaceId: string;
	sessionId: string;
	generation: string;
}

/** C03: stable anchor to one transcript entry at a content revision. */
export interface EntryAnchor {
	sessionId: string;
	entryId: string;
	revision: string;
}

/**
 * Settings effective-value provenance. `layer` is the owning store layer;
 * `origin` names the source kind. Never carries environment credential values.
 */
export type SettingOrigin = "default" | "global" | "project" | "runtime" | "cli" | "env";

/** One setting's effective value plus provenance, unset eligibility, warnings, and effect timing. */
export interface SettingView {
	path: string;
	effective: unknown;
	source: SettingOrigin;
	explicit?: { value: unknown; layer: string };
	canUnset: boolean;
	warnings: string[];
	/**
	 * When an edit applies: `live` to the running session, `next-session` only to
	 * sessions started afterwards. `restart` is no longer produced; an older
	 * session may still send it, and clients treat it as `live`.
	 */
	effect: "live" | "next-session" | "restart";
}

/**
 * Durable review anchor discriminated union. Diff/file anchors carry commit
 * base/head plus side/range plus a contentHash so drift marks them stale
 * instead of silently moving them. Never posts to GitHub implicitly.
 */
export type ReviewAnchor =
	| { kind: "entry"; anchor: EntryAnchor }
	| {
			kind: "diff";
			repositoryId: string;
			base: string;
			head: string;
			path: string;
			side: "old" | "new";
			start: number;
			end: number;
			contentHash: string;
	  }
	| { kind: "file"; path: string; start: number; end: number; contentHash: string }
	| { kind: "text"; text: string; contentHash: string };

/**
 * C02: server-advertised capability map carried on the attach priming and state
 * frames. Only verdicts the session computes at runtime appear here. Absent map or
 * absent key means unavailable (never guess from version); unknown keys are ignored.
 */
export interface ServerCapabilities {
	git?: Capability;
}

// ---------------------------------------------------------------------------
// P3 review-surface DTOs (G02/Git, G05/plan, G06/annotations, G16/todos).
// Additive vocabulary for sibling-lane domain modules; server rows land with
// the P3 service factories and gate behind the keys above. Absent = unavailable.
// ---------------------------------------------------------------------------

/** One changed path in the session-bound repository adapter snapshot (G02). */
export interface GitPathEntry {
	path: string;
	origPath?: string;
	kind: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";
	additions?: number;
	deletions?: number;
}

/** Narrow repo snapshot: fingerprints gate every mutation against drift (G02). */
export interface GitStatusDto {
	available: boolean;
	reason?: string;
	cwd: string;
	branch: string | null;
	clean: boolean;
	indexFingerprint: string;
	worktreeFingerprint: string;
	eligible: { stage: boolean; commit: boolean; reason?: string };
	unstaged: GitPathEntry[];
	staged: GitPathEntry[];
	head: {
		sha: string;
		shortSha: string;
		subject: string;
		authorName: string;
		authorEmail: string;
		authorDate: string;
	} | null;
}

/** Versioned plan under review; stale version refuses, disconnect never approves (G05). */
export interface PlanReviewDto {
	reviewId: string;
	planFilePath: string;
	/** Plan markdown under review, so the sheet renders it without reading the file. */
	content?: string;
	title: string;
	contentHash: string;
	version: number;
	status: "waiting" | "approved" | "changes_requested" | "dismissed";
	annotations?: ReviewAnnotationDto[];
}

/** One durable anchored-feedback annotation; drift marks stale/orphaned, never moves silently (G06). */
export interface ReviewAnnotationDto {
	id: string;
	author: "operator" | "agent";
	source: "diff" | "file" | "message" | "reply" | "text" | "plan";
	anchor: ReviewAnchor;
	note: string;
	revision: number;
	status: "current" | "stale" | "orphaned";
	createdAt: number;
}

/** Todo board mirror: SDK TodoPhase verbatim plus a revision fingerprint (G16). */
export interface TodoBoardDto {
	phases: TodoPhase[];
	revision: string;
	selected?: { phase: number; task: number };
}

/** Lifecycle of an async background job (SDK `AsyncJob.status`). */
export type JobStatus = "running" | "completed" | "failed" | "cancelled";

/** Where a job widget's view stands (pi-tui `JobWidgetState`). */
export type WireJobWidgetState =
	/** The cheap model is writing the spec; the view holds the model-free fallback meanwhile. */
	| "authoring"
	/** The spec's rules drive the view. */
	| "live"
	/** No spec: the last line and rates only. */
	| "fallback";

/** pi-wire `TspTone`: the color family of a figure, bar, mark or cell. */
export type WireJobWidgetTone =
	| "neutral"
	| "accent"
	| "info"
	| "success"
	| "warning"
	| "error"
	| "pending"
	| "muted"
	| "user";

/** A formatted number with the direction it moved (`▲ 15%`); `success` is toward better, `error` away from it. */
export interface WireJobWidgetTrend {
	text: string;
	tone: "success" | "error" | "muted";
}

/** The one number a glance takes away (`186 tok/s`). */
export interface WireJobWidgetHeadline {
	/** Formatted value with its unit. */
	text: string;
	/** What the value is, when the title does not say it (`decode`, `p50`). */
	label?: string;
	trend?: WireJobWidgetTrend;
}

/** A time series, newest right, with optional reference lines. */
export interface WireJobWidgetSparkBlock {
	kind: "spark";
	label: string;
	/** Oldest first, at most 48. */
	values: number[];
	/** Domain of the chart. */
	min: number;
	max: number;
	/** Horizontal reference lines in value units (a target, a baseline). */
	marks?: { value: number; label: string; tone?: WireJobWidgetTone }[];
	/** Latest value, formatted (`186 tok/s`). */
	last: string;
	/** Per-point tooltip text, same length as `values`. */
	tips?: string[];
	tone?: WireJobWidgetTone;
}

/** One bar per key: a value against a common maximum. */
export interface WireJobWidgetBarsBlock {
	kind: "bars";
	label: string;
	items: { label: string; value: number; text: string; tone?: WireJobWidgetTone }[];
	/** The value a full bar stands for. */
	max: number;
}

/** Progress of a countable whole (`7/9 trials`). */
export interface WireJobWidgetMeterBlock {
	kind: "meter";
	label: string;
	/** 0 to 1. */
	value: number;
	text: string;
	tone?: WireJobWidgetTone;
}

/** A few labelled numbers on one line (`p50 41 ms · p99 212 ms`). */
export interface WireJobWidgetStatBlock {
	kind: "stat";
	items: {
		label: string;
		text: string;
		tone?: WireJobWidgetTone;
		trend?: WireJobWidgetTrend;
	}[];
}

/** One cell per key with its latest state (CI jobs, shards, workers). */
export interface WireJobWidgetGridBlock {
	kind: "grid";
	label: string;
	items: { label: string; text: string; tone: WireJobWidgetTone }[];
}

/** The latest line a rule captured (the test now running, the current phase). */
export interface WireJobWidgetTextBlock {
	kind: "text";
	text: string;
}

export type WireJobWidgetBlock =
	| WireJobWidgetSparkBlock
	| WireJobWidgetBarsBlock
	| WireJobWidgetMeterBlock
	| WireJobWidgetStatBlock
	| WireJobWidgetGridBlock
	| WireJobWidgetTextBlock;

/**
 * One job's widget as the SDK's `JobWidgetView` (pi-tui tools/job-widget.ts)
 * crosses the wire: plain JSON, a structural mirror the browser draws without
 * the SDK. Every text is one clean line (`parseJobWidgetView`, lib/wire/job-widget.ts,
 * cuts and sanitizes a view before it ships).
 */
export interface WireJobWidgetView {
	/** Short name of what is being watched (`verb-bench · 3 models`). */
	title: string;
	headline?: WireJobWidgetHeadline;
	/** What the job is doing now: a subagent's stage, or the last line of output. */
	stage?: string;
	/** Top to bottom; the first block is the primary one, and compact views show only it. */
	blocks: WireJobWidgetBlock[];
	state: WireJobWidgetState;
	/** Epoch ms of the newest data the view reflects. */
	updatedAt: number;
}

/** A running job's widget, as a list of live widgets names its job (pi-tui `JobWidgetEntry`). */
export interface WireJobWidgetEntry {
	id: string;
	/** SDK job kind ("bash", "task", "eval"). */
	type: string;
	view: WireJobWidgetView;
}

/** A subagent that owns listed jobs, or an ancestor linking one to the viewing agent. */
export interface JobAgentDto {
	id: string;
	parentId?: string;
}

/**
 * One background job of `getJobTree`: the SDK's snapshot item without the full
 * command line (`getJobDetail` carries it, so every poll stays small).
 */
export interface JobDto {
	id: string;
	/** SDK job kind ("bash", "task", "eval"); an unknown kind renders as a generic job. */
	type: string;
	status: JobStatus;
	/** Short description, cut to 120 characters by the SDK. */
	label: string;
	/** Why the model started the job (a bash or eval call's purpose); the Jobs surfaces name the job by it when present. */
	intent?: string;
	/** One line on what a long command does and when it ends, written by the `widget` model role; present only while `async.widgets` is on. */
	caption?: string;
	/** Epoch ms. */
	startTime: number;
	/** Epoch ms; set once the job settled. */
	endTime?: number;
	/** The subagent a task job runs. */
	agentId?: string;
	/** Registry id of the agent that registered the job. */
	ownerId?: string;
	/** A running task job's latest completion self-estimate (0-100), from the subagent completion probe (SDK 19.4.7). */
	completionPercent?: number;
	/** This session registered the job itself, so `cancelJob` may stop it; a subagent's job is watch-only. */
	own: boolean;
}

/** Where a `getJobTree` row sits (SDK `JobTreePlace`). */
export interface JobTreePlaceDto {
	/** 0 for the top level. */
	depth: number;
	/** Per enclosing level below the top, whether that level's rail continues past this row. */
	rails: boolean[];
	/** The row is the last of its siblings. */
	last: boolean;
	/** Rows nest under this one. */
	parent: boolean;
}

/**
 * A job row (a task job also heads its subagent), or a header for a subagent whose task job is no longer listed.
 * A running job's row carries its widget cut to a glance (`glanceJobWidgetView`): the headline, stage and state
 * plus the primary spark and meter, so a poll stays small; `getJobDetail` carries the whole view.
 */
export type JobTreeRowDto = JobTreePlaceDto &
	(
		| { kind: "job"; job: JobDto; agent?: JobAgentDto; widget?: WireJobWidgetView }
		| { kind: "agent"; agent: JobAgentDto }
	);

/**
 * `getJobTree`: the viewing agent's background jobs and every subagent's below
 * it, as rows in SDK display order (busiest branches first, depth first). The
 * method answers null when the session has no async job manager.
 */
export interface JobTreeDto {
	/** The agent the tree is for; its own jobs sit at the top level. */
	rootId?: string;
	rows: JobTreeRowDto[];
}

/**
 * A place a job's command writes besides its own output (SDK `ShellStream`): a pipe
 * between two stages, or a redirected file. `tail` is its newest text, cut for the
 * wire; absent for binary data or when the answer's tail budget was spent elsewhere.
 */
export interface JobStreamDto {
	/** Stable within the run (`pipe:1`, `file:2`). */
	id: string;
	kind: "pipe" | "file";
	/** Source text of the stage writing a pipe, or of the command whose redirection opened a file. */
	producer: string;
	/** Source text of the stage reading a pipe; a file's absolute path. */
	consumer: string;
	/** Node key of the command writing it, in the shell trace's key space; absent when unknown. */
	node?: string;
	/** Bytes written so far; a file's size. */
	bytes: number;
	/** Still being written. */
	open: boolean;
	/** Epoch ms of its last write (a pipe's open time before any; 0 when unknown). */
	modified: number;
	/** Its newest text, from a whole line on; absent for binary data or when not read. */
	tail?: string;
	/** The data is binary, so no text tail is offered. */
	binary?: true;
	/** Its tail was cut to the wire's character budget. */
	tailTruncated?: true;
}

/** `getJobDetail`: what the Activities job detail shows about one job beyond its row (SDK `AsyncJobInspection`; its widget view rides whole, absent while `async.widgets` is off or the job has none). */
export interface JobDetailDto {
	/** Full command line of a job that runs a process. */
	command?: string;
	/** Directory that command started in. */
	cwd?: string;
	/** Live pids the job's command spawned. */
	pids: number[];
	exitCode?: number;
	/** Output tail while running, the final result or error text once settled; cut to its last characters. */
	output?: string;
	/** `output` was cut from the front. */
	outputTruncated?: boolean;
	/** Epoch ms the command last wrote its own output (SDK `AsyncJobInspection.outputModified`); absent before it wrote. */
	outputModified?: number;
	/** Spill id of the full output when the SDK cut it (SDK `AsyncJobInspection.artifactId`): the session's `local://<id>.log` file. */
	artifactId?: string;
	/** The job's whole widget (SDK `AsyncJobInspection.widget`). */
	widget?: WireJobWidgetView;
	/** Pipes and redirected files the command writes, oldest first (SDK `AsyncJobInspection.streams`). */
	streams?: JobStreamDto[];
	/** Streams past the wire's cut, which the detail does not list. */
	streamsOmitted?: number;
	/** The command's shell trace rendered by the SDK's presentation engine (SDK `AsyncJobInspection.trace`); absent without a trace. */
	trace?: ShellVizDto;
}

/** `cancelJob` answer: false when the job settled before the cancel landed. */
export interface JobCancelResultDto {
	cancelled: boolean;
}

/** Why a cold prompt cache will be rewritten (SDK `PromptCacheColdReason`). */
export type PromptCacheColdReasonDto =
	| { kind: "expired"; at: number }
	| { kind: "refresh-missed" }
	| { kind: "model"; from: string; to: string }
	| { kind: "thinking"; from: string; to: string }
	| { kind: "tools" }
	| { kind: "system-prompt" }
	| { kind: "retention" }
	| { kind: "compaction" };

/** omp's cache warmer as it concerns the entry (SDK `PromptCacheWarming`). */
export interface PromptCacheWarmingDto {
	state: "scheduled" | "refreshing" | "inactive";
	/** Epoch ms the armed refresh decides. */
	nextWarmAt?: number;
	/** Epoch ms warming gives up. */
	stopsAt?: number;
	reason?: string;
}

/** What the next request finds in the prompt cache (SDK `PromptCacheStatus`, JSON-safe: absent fields are omitted). */
export interface PromptCacheStatusDto {
	state: "warm" | "cold";
	reason?: PromptCacheColdReasonDto;
	/** Read off a reopened session's transcript, not a response the process saw. */
	inferred: boolean;
	tier: "short" | "long";
	/** Epoch ms of the last request that read or wrote the entry. */
	touchedAt: number;
	/** Lifetime after the last touch; absent when the provider never expires the entry. */
	ttlMs?: number;
	/** Epoch ms the entry lapses: `touchedAt + ttlMs`, or later while a provider keepalive holds it. Absent with `ttlMs`. */
	expiresAt?: number;
	cachedTokens: number;
	nextTokens: number;
	warming?: PromptCacheWarmingDto;
}

/** One `label: value` row of the SDK's prompt-cache details; `warning` marks a cold state or its reason. */
export interface PromptCacheDetailRowDto {
	label: string;
	value: string;
	tone?: "warning";
}

/**
 * `getPromptCacheStatus` (read-only, no args): the attached session's prompt-cache state. `status` is null when
 * the session has nothing to report (no cache warmer, or no cached reply). `brief` (the hover card's two lines)
 * and `details` (the `/session` Prompt Cache rows) are the SDK helpers' text computed at answer time, so the
 * browser carries no copy of their wording; both are absent when `status` is null.
 */
export interface PromptCacheStatusReply {
	status: PromptCacheStatusDto | null;
	brief?: [string, string];
	details?: PromptCacheDetailRowDto[];
}

/**
 * One prompt the terminal UI scheduled with `/schedule`, as the browser lists it.
 * Scheduling itself stays terminal-only; the web lists pending prompts and cancels them.
 * `dueAt` follows the session's clock (`now` on {@link ScheduledPromptsDto}), not the browser's.
 */
export interface ScheduledPromptDto {
	/** Session-unique number `/schedule cancel` takes. */
	id: number;
	/** The prompt text, sent as a normal user turn when due. */
	text: string;
	/** Epoch ms the prompt is sent at. */
	dueAt: number;
	/** Epoch ms the prompt was scheduled at. */
	createdAt: number;
}

/** `getScheduledPrompts` (read-only, no args): the attached session's pending prompts, soonest first. */
export interface ScheduledPromptsDto {
	prompts: ScheduledPromptDto[];
	/** Epoch ms the answer was built, so a countdown starts from the session's clock. */
	now: number;
}

/** `cancelScheduledPrompt` args `[number | "all"]` answer: how many pending prompts were dropped, 0 when none matched. */
export interface ScheduledPromptCancelDto {
	cancelled: number;
}

/** One saved secret's metadata; its value never crosses the wire. */
export interface SavedSecretDto {
	/** Canonical `@s:` reference, without the prefix. */
	id: string;
	createdAt: number;
	updatedAt: number;
}

/** One session-only secret: shown as `#n`, removed as `rm #n`. Its value never crosses the wire. */
export interface SessionSecretDto {
	n: number;
}

/** `getSecrets` (read-only, no args): saved and session-only secret references, never values. */
export interface SecretsDto {
	saved: SavedSecretDto[];
	/** Numbered session-only secrets, in number order. */
	session: SessionSecretDto[];
	/** True when new writes are sealed with the OS keychain; false when stored in `agent.db` as it is. */
	encrypted: boolean;
	/** Whether `secrets.enabled` lets this session add a secret now (off disables entry, not listing). */
	canAdd: boolean;
}

/** `addNamedSecret` args `[name, value, { overwrite? }]`: saved, or refused until the caller confirms replacing a different value. */
export type AddNamedSecretResultDto =
	/** The value is saved and active in this session. */
	| { status: "saved"; id: string; active: true; encrypted: boolean }
	/** The value is saved but the session could not authorize it (the TUI's "saved, but not activated"). */
	| { status: "saved"; id: string; active: false; encrypted: boolean }
	/** A saved secret with this canonical id holds a different value; call again with `overwrite: true` to replace it. */
	| { status: "exists"; id: string };

/** `removeNamedSecret` args `[name | "#n"]` answer: which reference was removed; a miss is a nack with the reason. */
export interface RemoveNamedSecretResultDto {
	removed: "saved" | "session";
	/** Canonical `@s:` id for a saved secret. */
	id?: string;
	/** Number of a removed session-only secret. */
	n?: number;
}

/** Tone of a visualized shell token (the SDK's shell-viz style tokens mapped onto the TUI renderer's palette); a token with no tone is plain text. */
export type ShellVizTone =
	| "comment"
	| "keyword"
	| "variable"
	| "string"
	| "number"
	| "operator"
	| "command"
	| "accent";

/** One styled run of a visualized row. */
export interface ShellVizSegmentDto {
	text: string;
	tone?: ShellVizTone;
	/** The run is the first of its failed command in the row: a failure mark precedes it. */
	failed?: true;
	/** Not executing, or skipped: drawn faint. */
	dim?: true;
}

/** The latest value of a variable the row's statement last set. */
export interface ShellVizVariableDto {
	name: string;
	value: string;
	/** `value` is shorter than the variable's real value. */
	cut?: true;
}

/** One physical row of the Pseudo or Raw rendering (SDK `ShellVizRow`, without ANSI or node identity). */
export interface ShellVizRowDto {
	depth: number;
	segments: ShellVizSegmentDto[];
	/** `fail`: a failed statement the segments carry no mark for; `active`: the row is executing now. */
	gutter?: "fail" | "active";
	/** The row is not executing while the run is live: draw it faint. */
	dim?: true;
	/** The row's command failed: its `meta` reads as an error. */
	failed?: true;
	/** Effect glyphs (network, write, destructive, ...). */
	effects?: string;
	/** Runtime note, e.g. "exit 1 · 23ms". */
	meta?: string;
	variables?: ShellVizVariableDto[];
}

/**
 * One program (a binary, a native utility, a session tool command or a shell started by the script) a
 * bash call or job ran: a row of the SDK's Work Tape breakdown (`omp.tape.cmd`), listed in the order the
 * programs first ran. Builtins, functions and bare assignments are not programs.
 */
export interface ShellVizProgramDto {
	/** The program its literal command word names (`rg`, `python3`); absent when that word expands at run time (`$cmd`). */
	name?: string;
	/** Its source on one line: `rg -n 'fn main' src`. */
	label: string;
	/** How the shell resolved it: a program on PATH, a native utility, a tool command, a device, a nested shell, or nothing (command not found). */
	kind: "external" | "native" | "tool" | "device" | "shell" | "not_found";
	/** `run` while it executes, `err` when its last run exited non-zero (or it was not found). */
	state: "run" | "ok" | "err";
	/** Ms after the run began that it first ran (as far as the journal still holds it). */
	startMs: number;
	/** Ms it ran in total, summed over every run (a running program counts its open run so far). */
	ms: number;
	/** How many times it ran, when more than once (a loop body). */
	runs?: number;
	/** How many of its runs exited non-zero, when any did. */
	fails?: number;
	/** Exit status of its last finished run; absent while it runs. */
	status?: number;
}

/** The programs a bash call or job ran. */
export interface ShellVizProgramsDto {
	rows: ShellVizProgramDto[];
	/** Programs past the answer's row cap; present only when some were left out. */
	omitted?: number;
}

/** `getShellVisualization` answer reasons when no visualization is available. */
export type ShellVizUnavailableReason =
	/** No bash call with that id in the session or the named subagent's transcript. */
	| "unknown_call"
	/** The call carries no shell trace (a session from before SDK 18.17.0, or a run that did not use the embedded shell). */
	| "no_trace"
	/** The trace failed validation or the SDK's presentation engine could not render it. */
	| "invalid_trace";

/**
 * `getShellVisualization`: the SDK's own presentation of one bash call's shell trace, computed in the session
 * and cut to an answer that fits the callback envelope; the browser never receives the raw trace. A settled bash
 * result's `details.shellTrace === true` (in `tool_execution_end`, history frames and subagent transcript pages) says
 * the call has one to ask for; a running call's updates carry no `details`, so a running bash call may always be asked.
 * A call whose arguments the model is still writing (no trace yet) is answered from its partial `command` as a running call whose unfinished end is drawn as it will continue (SDK `streaming`); a started call never is.
 * Args `[{ toolCallId, subagentId?, cursor? }]`: `subagentId` names a subagent (absent: this session's own call),
 * `cursor` replays the first N records of the engine's replay journal, in `timeline` units (0..`timeline.length`; absent: the end).
 */
export type ShellVizDto =
	| { available: false; reason: ShellVizUnavailableReason }
	| {
			available: true;
			/** The call is still running: the answer is its latest snapshot. */
			running: boolean;
			/** The model is still writing the call's command: the rows are the script as it will most likely continue, from no trace. */
			streaming?: true;
			/** Exit status of the run; absent while it runs. */
			status?: number;
			/** Python-like rendering. */
			pseudo: ShellVizRowDto[];
			/** The script as written, with the same marks. */
			raw: ShellVizRowDto[];
			/** Replay clock: retained history records, the cursor applied, and run time in ns. */
			timeline: { length: number; cursor: number; elapsedNs: number; durationNs: number };
			/** The SDK dropped replay history or output beyond its retention limits. */
			historyTrimmed?: true;
			/** The SDK's note on the presentation, when it has one. */
			message?: string;
			/** Rows left out to fit the answer, per rendering; present only when some were. */
			omittedRows?: { pseudo: number; raw: number };
			/** The programs the run started (the Work Tape's breakdown); absent when it started none, and for a command still being written. */
			programs?: ShellVizProgramsDto;
	  };

/** omp CLI, provider-auth, and default-model probe (GET /ctl/omp-setup). */
export interface OmpSetupStatus {
	/** The omp CLI is on PATH or at the standard ~/.bun/bin location. */
	ompInstalled: boolean;
	/** Providers with usable auth (SDK view: storage, config keys, env). */
	providers: string[];
	/** The default-role model selector from settings, or null. */
	defaultModel: string | null;
	/** Probe failure detail (missing SDK, unreadable config), else null. */
	error: string | null;
}
