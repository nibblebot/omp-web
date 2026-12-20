/**
 * Settings sheet layout manifest: checked-in data. Generated once from the web
 * inventory against @oh-my-pi/pi-coding-agent 19.8.6 (544 settings host rows).
 * buildSettingsModel applies it over the SDK's own metadata; nothing here is read
 * from disk at runtime. Rows in HIDDEN_SETTING_PATHS never appear on the web; rows in
 * ADVANCED_SETTING_PATHS go to the Advanced group; every other host row shows in its SDK
 * tab when its gate holds (the SDK's condition and any WEB_DEPENDENT_SETTINGS gates).
 */

/** SDK tab id to section names, in the order the sheet shows them. */
export const TAB_SECTION_ORDER: Readonly<Record<string, readonly string[]>> = {
	appearance: ["Display", "Images"],
	model: ["Thinking", "Sampling", "Prompt", "Retry & Fallback", "Advisor", "Prewalk", "Vision"],
	interaction: [
		"Input",
		"Approvals",
		"Notifications",
		"Collab",
		"Magic Keywords",
		"Power",
		"Agent",
		"Git",
		"Skills",
	],
	context: ["General", "Compaction", "Rules (TTSR)", "Experimental"],
	memory: ["General", "Auto-Learn", "Sharpshooter"],
	files: ["Editing", "Reading", "Read Summaries", "LSP"],
	shell: ["Bash", "Eval & Runtimes"],
	tools: [
		"Available Tools",
		"Todos",
		"Grep & Browser",
		"Find",
		"Computer",
		"IDA Pro",
		"Ghidra",
		"Binary Ninja",
		"GitHub",
		"Output Limits",
		"Execution",
		"Discovery & MCP",
		"Extensions",
		"Developer",
	],
	tasks: ["Modes", "Subagents", "Isolation", "Commands & Skills"],
	providers: ["Services", "Fireworks", "Tiny Model", "Protocol", "Timeouts", "Privacy"],
};

/** Name of the group that holds a tab's Advanced rows; always the last group of its tab. */
export const ADVANCED_GROUP = "Advanced";

/**
 * Rows that never appear on the web (101): terminal-only rows and rows for a feature the web has
 * no counterpart for yet. A comment gives the reason where the path does not.
 */
export const HIDDEN_SETTING_PATHS: Readonly<Record<string, true>> = {
	"theme.dark": true,
	"theme.light": true,
	symbolPreset: true,
	colorBlindMode: true,
	"composer.providerIcon": true,
	"composer.shape": true,
	"composer.tokenRate": true,
	"statusLine.preset": true,
	"statusLine.separator": true,
	"statusLine.contextLine": true,
	"statusLine.sessionAccent": true,
	"statusLine.transparent": true,
	"statusLine.compactThinkingLevel": true,
	"statusLine.showHookStatus": true,
	"tui.resizeScrollback": true,
	"tui.screen": true,
	"tui.copyOnSelect": true,
	"tui.wheelLines": true,
	"tui.fullscreenMouse": true,
	"tui.exitTranscript": true,
	"tui.scrollbar": true,
	"tui.codeFrame": true,
	"tui.titlePrefix": true,
	"tui.showLinkUrl": true,
	"terminal.showProgress": true,
	"terminal.programStatus": true,
	"tui.textSizing": true,
	"tui.titleState": true,
	"tui.titleSpinner": true,
	"tui.hyperlinks": true,
	"tui.mouse": true,
	"tui.tight": true,
	showHardwareCursor: true,
	"tui.imeSafeCursor": true,
	"tui.vimMode": true,
	"tui.vimShowCommand": true,
	"tui.vimYankToClipboard": true,
	"tui.vimStartMode": true,
	"composer.recallClearedDrafts": true,
	doubleEscapeAction: true,
	"input.bareExitOnEmptySession": true,
	"input.confirmExit": true,
	"input.confirmClear": true,
	"input.confirmInterrupt": true,
	"tools.approvalKeys": true,
	// The console overlay of an interactive `pty` command is the TUI's; the web draws none.
	"pty.notify": true,
	"stt.enabled": true,
	"stt.submitTrigger": true,
	"stream.serverUrl": true,
	autoResume: true,
	"startup.quiet": true,
	"startup.showSplash": true,
	"startup.setupWizard": true,
	"startup.checkUpdate": true,
	"update.channel": true,
	"marketplace.autoUpdate": true,
	"startup.changelogMode": true,
	"startup.modelScopeNotice": true,
	"browser.cmux": true,
	"browser.tern": true,
	// Read only by the `omp browser-relay` CLI.
	"browser.relayBrowser": true,
	"goal.statusInFooter": true,
	"worktree.cleanSource": true,
	"worktree.onStart": true,
	"worktree.onExit": true,
	"live.voice": true,
	"live.endpoint": true,
	"live.apiKey": true,
	"live.sleepPrevention": true,
	"live.provider": true,
	"live.inputDevice": true,
	"live.outputDevice": true,
	"live.echoCancellation": true,
	"live.noiseSuppression": true,
	"live.autoGain": true,
	"live.idleStopMinutes": true,
	// The terminal composer bar's items; the web composer has its own layout.
	"composer.bar": true,
	// The terminal's stalled-request status line.
	"display.requestStatusDelaySeconds": true,
	// Read only by the terminal input controller (aside steering through /btw).
	steeringTarget: true,
	// Read only by the terminal input controller (large pastes saved straight to local://).
	"paste.autoFileThreshold": true,
	"speech.enabled": true,
	"speech.mode": true,
	"speech.enhanced": true,
	"speech.voice": true,
	"speech.speed": true,
	"speech.cloud": true,
	"tui.vimModeDisplay": true,
	"spelling.typoDetection": true,
	"spelling.autocorrect": true,
	"stream.redactPatterns": true,
	"display.advisorCollapsedLines": true,
	"session.worktreeScope": true,
	"async.printWake": true,
	"extensionRenderers.assistantText": true,
	"extensionHandlers.modeControl": true,
	"tui.colorfulMarkdown": true,
	"tui.spinnerInterval": true,
	"tui.maxFps": true,
	"tui.motion": true,
	"update.auto": true,
	// omp-session declares no worker host entry, so the SDK never moves subagents to worker threads.
	"task.workerThreads": true,
};

/** Rows absent from the inventory, shown in the Advanced group of their tab (97). Gated rows keep their condition. */
export const ADVANCED_SETTING_PATHS: Readonly<Record<string, true>> = {
	"model.toolCallLoopGuard.threshold": true,
	"model.toolCallLoopGuard.exemptTools": true,
	"retry.maxDelayMs": true,
	"providers.anthropic.cacheKeepalive": true,
	"prewalk.escalateTimeoutMs": true,
	"images.urls.ttlHours": true,
	"images.urls.sshRemotePort": true,
	"composer.predictionTimeoutMs": true,
	"workspace.additionalDirectories": true,
	"compaction.handoffTimeoutSeconds": true,
	"compaction.spotlightTargetTokens": true,
	"ttsr.disabledRules": true,
	"read.summarize.minBodyLines": true,
	"read.summarize.minCommentLines": true,
	"read.summarize.minTotalLines": true,
	"read.summarize.unfoldUntil": true,
	"read.summarize.unfoldLimit": true,
	"bash.patterns": true,
	"bash.direnvLoadTimeoutMs": true,
	"computer.maxWidth": true,
	"computer.maxHeight": true,
	"find.timeoutMs": true,
	"wait.idleTimeout": true,
	"ssh.multiplexing": true,
	"github.cache.softTtlSec": true,
	"github.cache.hardTtlSec": true,
	"tools.commandInline": true,
	"extensionHandlers.toolCallTimeoutMs": true,
	"disassembler.maxOpen": true,
	"disassembler.idleCloseSec": true,
	"mcp.startupTimeoutMs": true,
	"mcp.notificationDebounceMs": true,
	"mcp.builtinTransforms": true,
	"mcp.namespaceThreshold": true,
	"images.evictionStep": true,
	"spotlight.model": true,
	"task.promptCacheFanout": true,
	"providers.deltaTunnel": true,
	"mcp.shared": true,
	"mcp.idleStopMinutes": true,
	"dev.perfSampling": true,
	"task.agentIdleTtlMs": true,
	"task.maxIdleAgents": true,
	"goal.continuationModes": true,
	"providers.ollama-cloud.maxConcurrency": true,
	"codexResets.minBlockedMinutes": true,
	"codexResets.keepCredits": true,
	"codexResets.salvageHorizonHours": true,
	"claudeResets.minBlockedMinutes": true,
	"claudeResets.keepCredits": true,
	"claudeResets.salvageHorizonHours": true,
	"exa.searchDelayMs": true,
	"providers.anthropic.dumpRefusals": true,
	"retry.usageReservePct": true,
	"retry.usageReservePolicy": true,
	"providers.autoThinkingMaxEffort": true,
	"lsp.requestTimeout": true,
	"autolearn.autoContinue": true,
	"mnemopi.dbPath": true,
	"mnemopi.bank": true,
	"mnemopi.scoping": true,
	"mnemopi.embeddingVariant": true,
	"mnemopi.autoRecall": true,
	"mnemopi.autoRetain": true,
	"mnemopi.polyphonicRecall": true,
	"mnemopi.enhancedRecall": true,
	"mnemopi.proactiveLinking": true,
	"mnemopi.noEmbeddings": true,
	"mnemopi.embeddingModel": true,
	"mnemopi.embeddingApiUrl": true,
	"mnemopi.embeddingApiKey": true,
	"mnemopi.embeddingQueryPrefix": true,
	"mnemopi.embeddingInputType": true,
	"mnemopi.recallRelevance": true,
	"mnemopi.llmMode": true,
	"mnemopi.llmBaseUrl": true,
	"mnemopi.llmApiKey": true,
	"mnemopi.llmModel": true,
	"hindsight.apiUrl": true,
	"hindsight.apiToken": true,
	"hindsight.bankId": true,
	"hindsight.scoping": true,
	"hindsight.autoRecall": true,
	"hindsight.autoRetain": true,
	"hindsight.retainMode": true,
	"hindsight.mentalModelsEnabled": true,
	"hindsight.mentalModelAutoSeed": true,
	"hindsight.globalScope": true,
	"plan.defaultOnStartup": true,
	"plan.autosave": true,
	"plan.autosaveDir": true,
	"retry.rateLimitWalksChain": true,
	"spotlight.experiment.enabled": true,
	"ovnfs.path": true,
	"providers.cacheWarmingStrategy": true,
	"providers.cacheWarmingCompactPercent": true,
	"providers.cacheWarmingCompactTokens": true,
};

/**
 * Terminal capability gates forced true for the web client. A headless session has no
 * terminal, so these probes can be false there (verified with an empty environment).
 * Keyed by row path, valued by the SDK condition name it overrides.
 */
export const WEB_TRUE_CONDITIONS: Readonly<Record<string, string>> = {
	"terminal.showImages": "hasImageProtocol",
	expandThinkingBlocks: "nativeRendering",
};

/**
 * One condition under which a dependent row has an effect: the setting `on` holds one of
 * `values`, or, with `anyEntry`, some entry of the record or list `on` does (a text entry
 * trimmed and lowercased first, so `values` are written lowercase).
 */
export interface SettingGate {
	on: string;
	values: readonly (string | boolean)[];
	anyEntry?: true;
}

const whenOn = (on: string): readonly SettingGate[] => [{ on, values: [true] }];

/**
 * Rows that have no effect at all unless another setting allows them, the way the SDK gates the
 * `advisor.*` rows behind Enable Advisor: path -> the gates, any one of which shows the row. A
 * gate holds only while its controller's own gates hold, so a chain hides together. The model
 * leaves a row out while no gate holds, and the write that flips the controller pushes the new
 * model. A row is listed only when it belongs to its controller's feature: with the controller
 * off the SDK reads it nowhere but that feature's own manual command (`/prewalk` still reads the
 * planning model and target), never from another feature, so hiding it never hides a setting
 * that still matters elsewhere. A path the web also reads outside the sheet (its
 * BOOT_SETTING_PATHS) loses its value there while hidden once the model loads, so such a reader
 * checks the controller first, as the composer checks Magic Keywords before a keyword.
 */
export const WEB_DEPENDENT_SETTINGS: Readonly<Record<string, readonly SettingGate[]>> = {
	// Model. Auto Prewalk stays: the SDK runs it independent of Enable Prewalk.
	"prewalk.into": whenOn("prewalk.enabled"),
	// Escalate plans on this model too.
	"prewalk.from": [
		{ on: "prewalk.enabled", values: [true] },
		{ on: "prewalk.auto", values: ["escalate"] },
	],
	"prewalk.autoTarget": [
		{ on: "prewalk.auto", values: ["on", "escalate"] },
		// A per-subagent judge set to on (the SDK also reads "true") hands off to this target too.
		{ on: "task.agentPrewalkAuto", values: ["on", "true"], anyEntry: true },
	],
	"prewalk.escalateTimeoutMs": [{ on: "prewalk.auto", values: ["escalate"] }],
	"images.urls.backends": whenOn("images.urls.enabled"),
	"images.urls.command": whenOn("images.urls.enabled"),
	"images.urls.publicBaseUrl": whenOn("images.urls.enabled"),
	"images.urls.ttlHours": whenOn("images.urls.enabled"),
	"images.urls.bindHost": whenOn("images.urls.enabled"),
	"images.urls.sshTarget": whenOn("images.urls.enabled"),
	"images.urls.sshRemotePort": whenOn("images.urls.enabled"),
	"model.loopGuard.checkAssistantContent": whenOn("model.loopGuard.enabled"),
	"model.loopGuard.toolCallReminder": whenOn("model.loopGuard.enabled"),
	"model.toolCallLoopGuard.threshold": whenOn("model.toolCallLoopGuard.enabled"),
	"model.toolCallLoopGuard.exemptTools": whenOn("model.toolCallLoopGuard.enabled"),
	// Interaction
	"recap.idleSeconds": whenOn("recap.enabled"),
	"magicKeywords.ultrathink": whenOn("magicKeywords.enabled"),
	"magicKeywords.chillax": whenOn("magicKeywords.enabled"),
	"magicKeywords.orchestrate": whenOn("magicKeywords.enabled"),
	"magicKeywords.workflow": whenOn("magicKeywords.enabled"),
	"magicKeywords.jevify": whenOn("magicKeywords.enabled"),
	// Context. Manual /compact and idle compaction ignore Auto-Compact, so only these two follow it.
	"compaction.midTurnEnabled": whenOn("compaction.enabled"),
	"compaction.asyncEnabled": whenOn("compaction.enabled"),
	"compaction.idleMethodOrder": whenOn("compaction.idleEnabled"),
	"compaction.idleThresholdTokens": whenOn("compaction.idleEnabled"),
	"compaction.idleTimeoutSeconds": whenOn("compaction.idleEnabled"),
	// The judge and the rule lists also serve /omfg and the always-apply rules.
	"ttsr.contextMode": whenOn("ttsr.enabled"),
	"ttsr.interruptMode": whenOn("ttsr.enabled"),
	"ttsr.repeatMode": whenOn("ttsr.enabled"),
	"ttsr.repeatGap": whenOn("ttsr.enabled"),
	// Memory. The SDK already gates autoContinue; the chain needs it here too.
	"autolearn.autoContinue": whenOn("autolearn.enabled"),
	"autolearn.maxTurns": whenOn("autolearn.autoContinue"),
	"sharpshooter.model": [{ on: "memory.backend", values: ["sharpshooter"] }],
	// Files
	"read.summarize.prose": whenOn("read.summarize.enabled"),
	"read.summarize.minBodyLines": whenOn("read.summarize.enabled"),
	"read.summarize.minCommentLines": whenOn("read.summarize.enabled"),
	"read.summarize.minTotalLines": whenOn("read.summarize.enabled"),
	"read.summarize.unfoldUntil": whenOn("read.summarize.enabled"),
	"read.summarize.unfoldLimit": whenOn("read.summarize.enabled"),
	"lsp.lazy": whenOn("lsp.enabled"),
	"lsp.shared": whenOn("lsp.enabled"),
	"lsp.projectConfig": whenOn("lsp.enabled"),
	"lsp.localBinaries": whenOn("lsp.enabled"),
	"lsp.workspaceDiagnostics": whenOn("lsp.enabled"),
	"lsp.formatOnWrite": whenOn("lsp.enabled"),
	"lsp.diagnosticsOnWrite": whenOn("lsp.enabled"),
	"lsp.diagnosticsOnEdit": whenOn("lsp.enabled"),
	"lsp.diagnosticsDeduplicate": whenOn("lsp.enabled"),
	"lsp.requestTimeout": whenOn("lsp.enabled"),
	// Shell. The bash.* rows stay: eval's shell, user ! commands and edit.mode none still use them.
	"shellMinimizer.sourceOutlineLevel": whenOn("shellMinimizer.enabled"),
	// Tools. Grep context, the GitHub cache and Ask's rows serve other tools and URLs too.
	"todo.reminders": whenOn("todo.enabled"),
	"todo.remindersMax": whenOn("todo.reminders"),
	"todo.midRunNudges": whenOn("todo.reminders"),
	"todo.eager": whenOn("todo.enabled"),
	"launch.ownerNotifications": whenOn("launch.enabled"),
	"computer.display": whenOn("computer.enabled"),
	"computer.takeover": whenOn("computer.enabled"),
	"computer.maxWidth": whenOn("computer.enabled"),
	"computer.maxHeight": whenOn("computer.enabled"),
	"computer.agentCursor": whenOn("computer.enabled"),
	"github.cache.softTtlSec": whenOn("github.cache.enabled"),
	// Freeze and idle close also settle tabs a session opened before the browser was turned off.
	"browser.cdpUrl": whenOn("browser.enabled"),
	"browser.relay": whenOn("browser.enabled"),
	"browser.relayUrl": whenOn("browser.enabled"),
	"browser.headless": whenOn("browser.enabled"),
	"browser.webkit": whenOn("browser.enabled"),
	"browser.webkitPath": whenOn("browser.enabled"),
	"browser.screenshotDir": whenOn("browser.enabled"),
	// Tasks
	"goal.continuationModes": whenOn("goal.enabled"),
	"task.isolation.apply": whenOn("task.isolation.enabled"),
	"task.isolation.merge": whenOn("task.isolation.enabled"),
	"task.isolation.commits": whenOn("task.isolation.enabled"),
	// Providers
	"exa.searchMode": whenOn("exa.enabled"),
	"exa.searchDelayMs": whenOn("exa.enabled"),
};
