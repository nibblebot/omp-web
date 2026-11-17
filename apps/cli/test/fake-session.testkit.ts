/**
 * A stand-in for `omp-web session`, run as the fleet's spawn template
 * (`bun fake-session.testkit.ts --log <file> {fleet} {resume}`): it reads the
 * `--fleet-stdin` payload, dials the callback pair like a real session, primes
 * each browser stream the fleet opens, and answers `prompt` calls with an ok
 * `call_result` while appending the received text to the log file as JSON
 * lines. While `<log>.not-ready` exists, the next prompt is answered
 * `not_ready` once (the file is consumed), as a session still resolving its
 * model does. No SDK, no model. Named *.testkit.ts so test discovery skips it.
 */
import { appendFileSync, existsSync, unlinkSync } from "node:fs";
import { startCallbackSession } from "../../fleet/test/callback-session.testkit";

const logPath = process.argv[process.argv.indexOf("--log") + 1]!;
const stdin: { callback: { url: string; workspace: string; generation: number; token: string } } =
	JSON.parse(await Bun.stdin.text());
const { url, workspace, generation, token } = stdin.callback;
const session = startCallbackSession({ url, workspaceId: workspace, generation, token });
appendFileSync(logPath, `${JSON.stringify({ boot: workspace, generation })}\n`);

process.on("SIGTERM", () => process.exit(0));

let seen = 0;
setInterval(() => {
	const envelopes = session.received();
	for (; seen < envelopes.length; seen++) {
		const envelope = envelopes[seen]!;
		const payload = envelope.payload as Record<string, unknown> | null;
		if (payload === null || typeof payload !== "object") continue;
		if (envelope.kind === "control" && payload.type === "stream_open") {
			session.send(envelope.streamId, "frame", { type: "attached", scope: "boot" });
			session.send(envelope.streamId, "frame", { type: "history", messages: [], final: true });
			session.send(envelope.streamId, "frame", { type: "ready", readyAt: Date.now() });
		} else if (envelope.kind === "control" && payload.type === "shutdown") {
			process.exit(0);
		} else if (
			envelope.kind === "command" &&
			payload.type === "call" &&
			payload.method === "prompt"
		) {
			const notReady = `${logPath}.not-ready`;
			if (existsSync(notReady)) {
				unlinkSync(notReady);
				session.send(envelope.streamId, "frame", {
					type: "call_result",
					id: payload.id,
					ok: false,
					error: "not_ready",
				});
				continue;
			}
			const args = payload.args as unknown[];
			appendFileSync(logPath, `${JSON.stringify({ prompt: args[0], workspace })}\n`);
			session.send(envelope.streamId, "frame", { type: "call_result", id: payload.id, ok: true });
		}
	}
}, 20);
