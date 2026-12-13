/**
 * Another omp instance for agent-mesh.test.ts, run as its own process: the SDK keeps one mesh per
 * process and the daemon's room keys its members by pid. Binds the mesh for the project directory
 * in argv[2] with task.crossInstance on, prints `{"pid":N}`, then answers one JSON line per stdin
 * line until stdin closes:
 *   peers              the instances its mesh lists, with the state each published
 *   send <pid> <body>  the receipt of a message from its main agent to <pid>'s main agent
 * The mesh advertises a session's transcript; this instance's is an in-memory one that never
 * changes, so no session change ever fires.
 */
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { closeDaemonClient } from "@oh-my-pi/pi-coding-agent/daemon/client";
import { agentMesh, bindAgentMesh } from "@oh-my-pi/pi-coding-agent/irc/mesh";
import { MAIN_AGENT_ID } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";

const projectDir = process.argv[2];
if (!projectDir) throw new Error("usage: mesh-peer.testkit.ts <project dir>");

const session = {
	sessionManager: SessionManager.inMemory(projectDir),
	registerSessionChangeCallback: () => () => {},
} as unknown as AgentSession;
const unbind = bindAgentMesh(
	projectDir,
	Settings.isolated({ "task.crossInstance": true }),
	session,
);
const reply = (value: unknown): void => {
	process.stdout.write(`${JSON.stringify(value)}\n`);
};

reply({ pid: process.pid });
for await (const line of console) {
	const [command, pid, ...body] = line.trim().split(" ");
	if (command === "peers") reply(agentMesh()?.peers() ?? []);
	else if (command === "send") {
		const mesh = agentMesh();
		reply(
			mesh
				? await mesh.send({ pid: Number(pid) }, MAIN_AGENT_ID, body.join(" "))
				: { outcome: "failed", error: "no mesh" },
		);
	} else reply({ error: `unknown command: ${line}` });
}
unbind();
await closeDaemonClient();
process.exit(0);
