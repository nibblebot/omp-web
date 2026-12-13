import { createSignal, For, onMount, Show, type Component } from "solid-js";
import type { McpReplacedServer, McpServerSummary } from "#lib/wire/protocol";
import {
	connectReplacedMcpServer,
	extensionBusy,
	extensionsSelected,
	mcpError,
	mcpLoading,
	mcpPaths,
	mcpProjectConfigEnabled,
	mcpReplaced,
	mcpServers,
	mcpSourceLabel,
	refreshMcp,
	replacedMcpServer,
	selectedMcpServer,
	selectExtension,
	setMcpServerEnabled,
	showExtensionDetail,
	visibleMcpReplaced,
	visibleMcpServers,
} from "../../../store/integrations";
import { ExtensionRow } from "./ExtensionRow";
import { ExtensionsLayout } from "./ExtensionsLayout";
import { McpServerDetailPanel } from "./McpServerDetailPanel";
import { McpServerForm } from "./McpServerForm";
import { EMPTY_MCP_FORM, formFromServer, type McpFormValues } from "./mcp-form";

interface FormState {
	mode: "add" | "edit";
	initial: McpFormValues;
}

/** A server a built-in replaces or another platform's list skips: why, the file, and Connect anyway. */
const ReplacedServerRow: Component<{ server: McpReplacedServer }> = (props) => (
	<li class="extension-row mcp-replaced-row" data-enabled="false">
		<div class="extension-row-main">
			<span class="extension-row-name">{props.server.name}</span>
			<span class="extension-row-meta">
				<span class="integrations-dot" aria-hidden="true" />
				<span>{props.server.kind === "platform" ? "skipped on this platform" : "replaced"}</span>
				<span aria-hidden="true">·</span>
				<span>{props.server.provider}</span>
			</span>
			<span class="integrations-hint">{props.server.reason}</span>
			<code class="integrations-hint integrations-target">{props.server.path}</code>
		</div>
		<button
			type="button"
			class="settings-control-btn"
			disabled={extensionBusy("mcp", props.server.name)}
			onClick={() => connectReplacedMcpServer(props.server.name)}
		>
			{extensionBusy("mcp", props.server.name) ? "Connecting…" : "Connect anyway"}
		</button>
	</li>
);

/**
 * MCP servers, searchable, with a switch per row and the selected one's detail beside the list.
 * Servers a built-in replaces follow, each with Connect anyway. Add server and Edit put the
 * server form where the detail goes.
 */
export const McpTab: Component = () => {
	const [form, setForm] = createSignal<FormState | null>(null);
	onMount(refreshMcp);

	const select = (name: string) => {
		setForm(null);
		selectExtension({ kind: "mcp", name });
	};
	const openAdd = () => {
		setForm({ mode: "add", initial: { ...EMPTY_MCP_FORM } });
		showExtensionDetail();
	};
	const openEdit = (server: McpServerSummary) => {
		setForm({ mode: "edit", initial: formFromServer(server) });
		showExtensionDetail();
	};

	return (
		<ExtensionsLayout
			search="Search MCP servers"
			actions={
				<button type="button" class="settings-control-btn" onClick={openAdd}>
					Add server
				</button>
			}
			onBack={() => setForm(null)}
			list={
				<>
					<Show when={mcpError()}>
						{(msg) => (
							<div class="msg-notice" role="alert">
								{msg()}
							</div>
						)}
					</Show>
					<Show when={mcpPaths()}>
						{(paths) => (
							<p class="integrations-hint">
								User config <code>{paths().user}</code>. Project config{" "}
								<code>{paths().project}</code>
								{mcpProjectConfigEnabled()
									? ""
									: ". Project servers are off (mcp.enableProjectConfig)"}
								.
							</p>
						)}
					</Show>
					<Show when={mcpLoading() && mcpServers().length === 0 && mcpReplaced().length === 0}>
						<div class="tool-collapsed-note">Loading MCP servers…</div>
					</Show>
					<Show when={visibleMcpServers().length > 0}>
						<ul class="extensions-list" aria-label="MCP servers">
							<For each={visibleMcpServers()}>
								{(server) => {
									const drop = replacedMcpServer(server.name);
									return (
										<ExtensionRow
											name={server.name}
											source={mcpSourceLabel(server)}
											status={server.status}
											badge={drop?.kind === "platform" ? "skipped" : drop ? "replaced" : undefined}
											enabled={server.enabled}
											selected={
												extensionsSelected()?.kind === "mcp" &&
												extensionsSelected()?.name === server.name
											}
											busy={extensionBusy("mcp", server.name)}
											onSelect={() => select(server.name)}
											onToggle={(enabled) => setMcpServerEnabled(server.name, enabled)}
										/>
									);
								}}
							</For>
						</ul>
					</Show>
					<Show when={visibleMcpReplaced().some((server) => server.kind !== "platform")}>
						<section class="extension-section" aria-label="Replaced by built-ins">
							<h4 class="extension-section-title">Replaced by built-ins</h4>
							<p class="integrations-hint">
								omp's own tools do these servers' jobs, so they are not started. Connect anyway
								starts one and keeps it on, as <code>/mcp enable</code> does.
							</p>
							<ul class="extensions-list" aria-label="MCP servers replaced by built-ins">
								<For each={visibleMcpReplaced().filter((server) => server.kind !== "platform")}>
									{(server) => <ReplacedServerRow server={server} />}
								</For>
							</ul>
						</section>
					</Show>
					<Show when={visibleMcpReplaced().some((server) => server.kind === "platform")}>
						<section class="extension-section" aria-label="Skipped on this platform">
							<h4 class="extension-section-title">Skipped on this platform</h4>
							<p class="integrations-hint">
								Their config lists other platforms than this one, so they are not started here.
								Connect anyway starts one and keeps it on, as <code>/mcp enable</code> does.
							</p>
							<ul class="extensions-list" aria-label="MCP servers skipped on this platform">
								<For each={visibleMcpReplaced().filter((server) => server.kind === "platform")}>
									{(server) => <ReplacedServerRow server={server} />}
								</For>
							</ul>
						</section>
					</Show>
					<Show when={!mcpLoading() && mcpServers().length === 0 && mcpReplaced().length === 0}>
						<div class="tool-collapsed-note">
							No MCP servers configured. Add one to give the agent its tools.
						</div>
					</Show>
					<Show
						when={
							mcpServers().length + mcpReplaced().length > 0 &&
							visibleMcpServers().length + visibleMcpReplaced().length === 0
						}
					>
						<div class="tool-collapsed-note">Nothing matches the search.</div>
					</Show>
				</>
			}
			detail={
				<Show
					when={form()}
					keyed
					fallback={
						<Show
							when={selectedMcpServer()}
							fallback={
								<div class="tool-collapsed-note">Select an MCP server to see its details.</div>
							}
						>
							{(server) => <McpServerDetailPanel server={server()} onEdit={openEdit} />}
						</Show>
					}
				>
					{(state) => (
						<McpServerForm mode={state.mode} initial={state.initial} onDone={() => setForm(null)} />
					)}
				</Show>
			}
		/>
	);
};
