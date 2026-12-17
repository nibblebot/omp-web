import { spillUrl } from "@oh-my-pi/pi-utils/spill-url";
import { createMemo, createSignal, For, Index, Show, type Component } from "solid-js";
import type { JobDetailDto, JobDto, JobStreamDto } from "#lib/wire/protocol";
import { shellVizRowText, shellVizRows, type ShellVizView } from "../../chat/shell-viz";
import { JOB_STATUS_LABEL, jobElapsedMs, jobTitle } from "../../store/jobs";
import { formatDuration } from "../../subagents/format";
import { ShellPrograms } from "../chat/tools/ShellPrograms";
import { ConfirmButton } from "../ui/ConfirmButton";
import { JobWidget } from "./JobWidget";

/** Steps of a command's trace the detail lists before folding the rest. */
const TRACE_ROWS = 120;
/** Nesting levels drawn as indentation in the step list. */
const TRACE_INDENT = 8;

/** Bytes on a row: a few significant digits, never a long mantissa. */
function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** One choice of the output pane: the run's own output, or a pipe/file it writes. */
interface OutputSource {
	id: string;
	label: string;
	/** The stream's shape: kind, size and whether it is still written. */
	meta?: string;
	text?: string;
	binary?: boolean;
	truncated?: boolean;
}

function streamLabel(stream: JobStreamDto): string {
	return stream.kind === "file" ? stream.consumer : `${stream.producer} | ${stream.consumer}`;
}

/**
 * What the Activities panel shows about an open job beyond its row: its widget, facts, the full command, the
 * shell trace's steps, and its output. When the command also writes pipes or files, a source picker switches
 * the output pane to any of them (the SDK's jobs sheet follows where a command writes, and lets its output be
 * pinned); the own output stays the default. `onCancel` adds Cancel to the header for the session's own
 * running job (a row already carries it where the detail sits under the row).
 */
export const JobDetail: Component<{
	job: JobDto;
	/** Undefined while the inspection loads, null once the session no longer lists the job. */
	detail: JobDetailDto | null | undefined;
	/** Epoch ms a running job counts its run time up to. */
	now: number;
	/** Cancel for this job is in flight. */
	cancelling?: boolean;
	onCancel?: (jobId: string) => void;
}> = (props) => {
	const [sourceId, setSourceId] = createSignal("output");
	const sources = createMemo((): OutputSource[] => {
		const detail = props.detail;
		const own: OutputSource = {
			id: "output",
			label: "Output",
			text: detail?.output,
			truncated: detail?.outputTruncated === true,
		};
		const streams = (detail?.streams ?? []).map((stream): OutputSource => ({
			id: stream.id,
			label: streamLabel(stream),
			meta: `${stream.kind} · ${formatBytes(stream.bytes)} · ${stream.open ? "writing" : "closed"}`,
			text: stream.tail,
			binary: stream.binary === true,
			truncated: stream.tailTruncated === true,
		}));
		return [own, ...streams];
	});
	const selectedSource = () => sources().find((source) => source.id === sourceId()) ?? sources()[0];
	const trace = (): ShellVizView | undefined => {
		const value = props.detail?.trace;
		return value !== undefined && value.available ? value : undefined;
	};
	const traceRows = createMemo(() => {
		const view = trace();
		return view === undefined ? [] : shellVizRows(view, "raw");
	});
	const facts = (): Array<[string, string]> => {
		const elapsed = jobElapsedMs(props.job, props.now);
		const modified = props.detail?.outputModified;
		const rows: Array<[string, string | undefined]> = [
			["id", props.job.id],
			["type", props.job.type],
			["owner", props.job.ownerId],
			["runs", props.job.agentId],
			["run time", elapsed === undefined ? undefined : formatDuration(elapsed)],
			[
				"completion",
				props.job.completionPercent === undefined
					? undefined
					: `~${Math.round(props.job.completionPercent)}%`,
			],
			["directory", props.detail?.cwd],
			["pids", props.detail?.pids.length ? props.detail.pids.join(", ") : undefined],
			[
				"exit code",
				props.detail?.exitCode === undefined ? undefined : String(props.detail.exitCode),
			],
			[
				"updated",
				modified === undefined
					? undefined
					: `${formatDuration(Math.max(0, props.now - modified))} ago`,
			],
			// The SDK's own reference to the spill, as its jobs sheet shows it: `local://<id>.log`.
			["full output", props.detail?.artifactId ? spillUrl(props.detail.artifactId) : undefined],
		];
		return rows.filter((row): row is [string, string] => row[1] !== undefined);
	};
	return (
		<section class="job-detail" aria-label={`Details of ${jobTitle(props.job)}`}>
			<header class="job-detail-head">
				<span class="job-status" data-status={props.job.status}>
					{JOB_STATUS_LABEL[props.job.status]}
				</span>
				<h3 class="job-detail-title" title={jobTitle(props.job)}>
					{jobTitle(props.job)}
				</h3>
				<Show when={props.onCancel && props.job.own && props.job.status === "running"}>
					<ConfirmButton
						class="job-cancel"
						label="Cancel"
						confirmLabel="Confirm"
						title={`Cancel ${jobTitle(props.job)}`}
						disabled={props.cancelling === true}
						onConfirm={() => props.onCancel?.(props.job.id)}
					/>
				</Show>
			</header>
			<Show
				when={props.detail !== undefined}
				fallback={<p class="job-detail-note">loading details…</p>}
			>
				<Show
					when={props.detail}
					fallback={<p class="job-detail-note">This job is no longer listed.</p>}
				>
					{(detail) => (
						<>
							<Show when={detail().widget}>
								{(view) => (
									<div class="job-detail-widget">
										<JobWidget view={view()} />
									</div>
								)}
							</Show>
							<dl class="job-facts">
								{/* Index keys rows by position, so the 1 s tick and polls update the text nodes in place and a selection inside a fact survives. */}
								<Index each={facts()}>
									{(fact) => (
										<div class="job-fact">
											<dt>{fact()[0]}</dt>
											<dd title={fact()[1]}>{fact()[1]}</dd>
										</div>
									)}
								</Index>
							</dl>
							<Show when={props.job.intent || props.job.caption}>
								<div class="job-detail-purpose">
									<Show when={props.job.intent}>
										{(intent) => <p class="job-detail-intent">{intent()}</p>}
									</Show>
									<Show when={props.job.caption}>
										{(caption) => <p class="job-detail-caption">{caption()}</p>}
									</Show>
								</div>
							</Show>
							<Show when={detail().command}>
								{(command) => (
									<>
										<h4 class="job-detail-section">Command</h4>
										<pre class="job-command">{command()}</pre>
									</>
								)}
							</Show>
							<Show when={traceRows().length > 0}>
								<details class="job-trace">
									<summary>Command steps</summary>
									<pre class="job-trace-steps">
										<For each={traceRows().slice(0, TRACE_ROWS)}>
											{(row) =>
												`${row.gutter === "fail" ? "× " : row.gutter === "active" ? "▶ " : "  "}${"  ".repeat(Math.min(row.depth, TRACE_INDENT))}${shellVizRowText(row)}\n`
											}
										</For>
										<Show when={traceRows().length > TRACE_ROWS}>
											{`… ${traceRows().length - TRACE_ROWS} more steps`}
										</Show>
									</pre>
								</details>
							</Show>
							<Show when={trace()}>
								{(view) => <ShellPrograms view={view()} open={view().running} />}
							</Show>
							<Show when={detail().streamsOmitted}>
								{(omitted) => (
									<p class="job-detail-note">{omitted()} more output streams are not listed.</p>
								)}
							</Show>
							<Show when={sources().length > 1 || selectedSource()?.text}>
								<h4 class="job-detail-section">
									{props.job.status === "running" ? "Output so far" : "Result"}
								</h4>
								<Show when={sources().length > 1}>
									<label class="job-output-source">
										<span>Source</span>
										<select
											value={sourceId()}
											onChange={(event) => setSourceId(event.currentTarget.value)}
										>
											<For each={sources()}>
												{(source) => <option value={source.id}>{source.label}</option>}
											</For>
										</select>
									</label>
									<Show when={selectedSource()?.meta}>
										{(meta) => <p class="job-detail-note">{meta()}</p>}
									</Show>
								</Show>
								<Show when={selectedSource()?.binary}>
									<p class="job-detail-note">This stream carries binary data.</p>
								</Show>
								<Show when={selectedSource()?.truncated}>
									<p class="job-detail-note">
										Showing the end of the {selectedSource()?.id === "output" ? "output" : "stream"}
										.
									</p>
								</Show>
								<Show
									when={selectedSource()?.text}
									fallback={
										<Show when={!selectedSource()?.binary}>
											<p class="job-detail-note">No output yet.</p>
										</Show>
									}
								>
									{(output) => <pre class="job-output">{output()}</pre>}
								</Show>
							</Show>
						</>
					)}
				</Show>
			</Show>
		</section>
	);
};
