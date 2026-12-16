/**
 * SDK displayable queue transitions must resync the existing state snapshot
 * immediately, including dequeue, removal/restoration and follow-up changes.
 * Hidden agent-authored steers remain coalesced away by the SDK.
 */
import { describe, expect, test } from "bun:test";
import { type AgentSessionEvent, Settings } from "@oh-my-pi/pi-coding-agent";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import {
	stripImagesFromMessage,
	USER_INTERRUPT_LABEL,
} from "@oh-my-pi/pi-coding-agent/session/messages";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import type { SessionEntry } from "../session-entry";
import type { CollabHostStatus } from "../collab-host";
import { createCollabSession } from "../collab-session";

type Listener = (event: AgentSessionEvent) => void;

/** Minimal session stub: the subscribe surface and session manager wireSession touches. */
function fakeSession(): {
	session: AgentSession;
	sessionManager: SessionManager;
	fire: (event: AgentSessionEvent) => void;
} {
	const listeners: Listener[] = [];
	const sessionManager = SessionManager.inMemory("/tmp");
	return {
		session: {
			sessionManager,
			// The transcript presenter watch reads the session's settings.
			settings: Settings.isolated(),
			subscribe: (listener: Listener) => {
				listeners.push(listener);
				return () => {
					const i = listeners.indexOf(listener);
					if (i >= 0) listeners.splice(i, 1);
				};
			},
		} as unknown as AgentSession,
		sessionManager,
		fire: (event) => {
			for (const l of listeners) l(event);
		},
	};
}

/** Minimal broker stub: counts broadcastState calls (withStats flag included). */
function stubBroker() {
	const calls: { withStats: boolean }[] = [];
	return {
		broker: {
			buildStateSnapshot: () => ({}) as never,
			broadcastState: async (_entry: SessionEntry, withStats = false) => {
				calls.push({ withStats });
			},
			broadcastAvailableCommands: async () => {},
			daemonLogs: async () => ({}) as never,
			stopDaemon: async () => ({}) as never,
			restartDaemon: async () => ({}) as never,
			startDaemonPoll: () => {},
			stopDaemonPoll: () => {},
		},
		calls,
	};
}

/** A displayable queue snapshot after delivery or removal. */
function drainedQueue(): AgentSessionEvent {
	return { type: "queue_update", steering: [], followUp: [], liveSteered: 0 };
}

describe("wireSession queue-staleness regression", () => {
	test("a drained queue broadcasts state without waiting for a transcript event", () => {
		const { broker, calls } = stubBroker();
		const collab = createCollabSession({
			sessionLocks: { change: (_target, run) => run() },
			config: { idleTimeoutMs: 0 } as never,
			agentDir: "",
			authStorage: {} as never,
			modelRegistry: {} as never,
			settings: {} as never,
			broker,
		});
		const { session, fire } = fakeSession();
		collab.wireSession({
			handle: "s1",
			cwd: "/tmp",
			session,
			eventBus: { on: () => () => {} } as never,
		} as unknown as SessionEntry);

		// Queue mutations notify after changing the SDK queue, so the broker
		// reads the post-delivery count even when no message_start is emitted.
		fire(drainedQueue());

		expect(calls.length).toBe(1);
		expect(calls[0]).toEqual({ withStats: false });
	});

	test("message_start no longer duplicates queue_update state refreshes", () => {
		const { broker, calls } = stubBroker();
		const collab = createCollabSession({
			sessionLocks: { change: (_target, run) => run() },
			config: { idleTimeoutMs: 0 } as never,
			agentDir: "",
			authStorage: {} as never,
			modelRegistry: {} as never,
			settings: {} as never,
			broker,
		});
		const { session, fire } = fakeSession();
		collab.wireSession({
			handle: "s1",
			cwd: "/tmp",
			session,
			eventBus: { on: () => () => {} } as never,
		} as unknown as SessionEntry);

		// A normal user turn (Enter while idle / prompt) is not a steer: no
		// steering flag, no broadcast.
		fire({
			type: "message_start",
			message: { role: "user", content: "hello", timestamp: Date.now() },
		});
		fire({
			type: "message_start",
			message: {
				role: "user",
				content: "delivered steer",
				steering: true,
				attribution: "user",
				timestamp: Date.now(),
			},
		});
		expect(calls.length).toBe(0);
	});

	test("agent-authored queued messages (advisor/prewalk) never broadcast", () => {
		const { broker, calls } = stubBroker();
		const collab = createCollabSession({
			sessionLocks: { change: (_target, run) => run() },
			config: { idleTimeoutMs: 0 } as never,
			agentDir: "",
			authStorage: {} as never,
			modelRegistry: {} as never,
			settings: {} as never,
			broker,
		});
		const { session, fire } = fakeSession();
		collab.wireSession({
			handle: "s1",
			cwd: "/tmp",
			session,
			eventBus: { on: () => () => {} } as never,
		} as unknown as SessionEntry);

		// Hidden system steers carry attribution "agent"; they are not
		// user-restorable, never surface as chips, and must not broadcast.
		fire({
			type: "message_start",
			message: {
				role: "user",
				content: [{ type: "text", text: "prewalk nudge" }],
				steering: true,
				attribution: "agent",
				timestamp: Date.now(),
			},
		});
		expect(calls.length).toBe(0);
	});
});

describe("turn-end state broadcasts", () => {
	test("an idle turn end broadcasts one state frame, not a second from an empty command drain", async () => {
		const { broker, calls } = stubBroker();
		const collab = createCollabSession({
			sessionLocks: { change: (_target, run) => run() },
			config: { idleTimeoutMs: 0 } as never,
			agentDir: "",
			authStorage: {} as never,
			modelRegistry: {} as never,
			settings: {} as never,
			broker,
		});
		const { session, fire } = fakeSession();
		collab.wireSession({
			handle: "s1",
			cwd: "/tmp",
			session,
			eventBus: { on: () => () => {} } as never,
			queuedCommands: { commands: [], paused: false, draining: false },
		} as unknown as SessionEntry);

		fire({ type: "agent_end", messages: [] } as unknown as AgentSessionEvent);
		// The command drain is a promise chain with no timer: flush its microtasks.
		for (let i = 0; i < 10; i++) await Promise.resolve();

		expect(calls).toEqual([{ withStats: true }]);
	});

	test("a loop that pauses inside a run broadcasts state too (tokens and cost change per loop)", async () => {
		const { broker, calls } = stubBroker();
		const collab = createCollabSession({
			sessionLocks: { change: (_target, run) => run() },
			config: { idleTimeoutMs: 0 } as never,
			agentDir: "",
			authStorage: {} as never,
			modelRegistry: {} as never,
			settings: {} as never,
			broker,
		});
		const { session, fire } = fakeSession();
		collab.wireSession({
			handle: "s1",
			cwd: "/tmp",
			session,
			eventBus: { on: () => () => {} } as never,
			queuedCommands: { commands: [], paused: false, draining: false },
		} as unknown as SessionEntry);

		fire({
			type: "agent_pause",
			messages: [],
			yielded: true,
			awaiting: false,
		} as unknown as AgentSessionEvent);
		for (let i = 0; i < 10; i++) await Promise.resolve();

		expect(calls).toEqual([{ withStats: true }]);
	});
});

describe("wireSession title propagation", () => {
	test("an SDK auto-title broadcasts state so the main pane title follows", async () => {
		const { broker, calls } = stubBroker();
		const collab = createCollabSession({
			sessionLocks: { change: (_target, run) => run() },
			config: { idleTimeoutMs: 0 } as never,
			agentDir: "",
			authStorage: {} as never,
			modelRegistry: {} as never,
			settings: {} as never,
			broker,
		});
		const { session, sessionManager } = fakeSession();
		collab.wireSession({
			handle: "s1",
			cwd: "/tmp",
			session,
			eventBus: { on: () => () => {} } as never,
		} as unknown as SessionEntry);

		// The SDK's first-message auto-title calls setSessionName directly, with
		// no session event and no slash-runtime notifyTitleChanged.
		expect(await sessionManager.setSessionName("Generated title", "auto")).toBe(true);

		expect(calls).toEqual([{ withStats: false }]);
	});
});

describe("collab port snapshot", () => {
	test("welcome image stripping never reaches the live session entries", () => {
		const { broker } = stubBroker();
		const collab = createCollabSession({
			sessionLocks: { change: (_target, run) => run() },
			config: { idleTimeoutMs: 0 } as never,
			agentDir: "",
			authStorage: {} as never,
			modelRegistry: {} as never,
			settings: {} as never,
			broker,
		});
		const sessionManager = SessionManager.inMemory("/tmp");
		sessionManager.appendMessage({
			role: "user",
			content: [
				{ type: "text", text: "look" },
				{ type: "image", data: "aGVsbG8=", mimeType: "image/png" },
			],
			timestamp: Date.now(),
		});
		const port = collab.buildCollabPort({
			handle: "s1",
			cwd: "/tmp",
			session: { sessionManager } as unknown as AgentSession,
			eventBus: { on: () => () => {} } as never,
		} as unknown as SessionEntry);

		// The host strips images in place from the snapshot it is handed once a
		// welcome exceeds its size threshold.
		for (const entry of port.snapshot().entries) {
			if (entry.type === "message") stripImagesFromMessage(entry.message);
		}

		const live = sessionManager.getEntries().find((entry) => entry.type === "message");
		expect(
			live?.type === "message" && live.message.role === "user" && live.message.content,
		).toContainEqual({
			type: "image",
			data: "aGVsbG8=",
			mimeType: "image/png",
		});
	});
});

describe("collab_status frame relay lifecycle", () => {
	const { broker } = stubBroker();
	const collab = createCollabSession({
		sessionLocks: { change: (_target, run) => run() },
		config: { idleTimeoutMs: 0, collabMaxGuests: 4 } as never,
		agentDir: "",
		authStorage: {} as never,
		modelRegistry: {} as never,
		settings: {} as never,
		broker,
	});
	const liveStatus = {
		state: "live",
		access: "control",
		link: "wss://relay.example/r/room#control",
		viewLink: "wss://relay.example/r/room#view",
		relayUrl: "wss://relay.example",
		roomId: "room",
		participants: [{ name: "host", role: "host" }],
		relay: "connected",
	} satisfies CollabHostStatus;

	test("the live frame carries reconnecting so browsers can warn, with the room intact", () => {
		const wire = collab.toWireStatus({ ...liveStatus, relay: "reconnecting" });
		expect(wire).toMatchObject({
			state: "live",
			relay: "reconnecting",
			relayUrl: "wss://relay.example",
			roomId: "room",
			link: liveStatus.link,
			maxGuests: 4,
		});
	});

	test("the transient reconnected notice reaches the wire and connected is the settled state", () => {
		expect(collab.toWireStatus({ ...liveStatus, relay: "reconnected" })).toMatchObject({
			state: "live",
			relay: "reconnected",
		});
		expect(collab.toWireStatus({ ...liveStatus, relay: "connected" })).toMatchObject({
			state: "live",
			relay: "connected",
		});
	});

	test("off and error frames carry no relay phase", () => {
		expect(collab.toWireStatus(null)).toEqual({ state: "off" });
		expect(
			collab.toWireStatus({
				...liveStatus,
				state: "error",
				error: "refused",
				relay: "reconnecting",
			}),
		).toEqual({
			state: "error",
			error: "refused",
		});
	});
});

describe("collab port guest controls", () => {
	function portFor(session: object) {
		const { broker } = stubBroker();
		const collab = createCollabSession({
			sessionLocks: { change: (_target, run) => run() },
			config: { idleTimeoutMs: 0 } as never,
			agentDir: "",
			authStorage: {} as never,
			modelRegistry: {} as never,
			settings: {} as never,
			broker,
		});
		return collab.buildCollabPort({
			handle: "s1",
			cwd: "/tmp",
			session,
			eventBus: { on: () => () => {} },
		} as unknown as SessionEntry);
	}

	test("a guest follow-up waits for the running turn; a plain guest prompt steers it", async () => {
		const options: unknown[] = [];
		const port = portFor({
			promptCustomMessage: async (_message: unknown, promptOptions: unknown) => {
				options.push(promptOptions);
				return true;
			},
		});
		await port.promptFromGuest("after this", undefined, "Bob", true);
		await port.promptFromGuest("right now", undefined, "Bob", false);
		expect(options).toEqual([
			{ streamingBehavior: "followUp", queueChipText: "after this" },
			{ streamingBehavior: "steer", queueChipText: "right now" },
		]);
	});

	test("queue delivery interrupts only a running turn with queued input, detaching tools", async () => {
		const aborts: unknown[] = [];
		const session = {
			isStreaming: true,
			hasInterruptibleInput: false,
			abort: async (options: unknown) => {
				aborts.push(options);
			},
		};
		const port = portFor(session);
		expect(await port.deliverQueue()).toBe(false);
		session.isStreaming = false;
		session.hasInterruptibleInput = true;
		expect(await port.deliverQueue()).toBe(false);
		expect(aborts).toEqual([]);

		session.isStreaming = true;
		expect(await port.deliverQueue()).toBe(true);
		expect(aborts).toEqual([
			{ reason: USER_INTERRUPT_LABEL, deliverQueuedMessages: true, detachTools: true },
		]);
	});

	test("a guest's plain abort interrupts without detaching tools", async () => {
		const aborts: unknown[] = [];
		const port = portFor({
			abort: async (options: unknown) => {
				aborts.push(options);
			},
		});
		await port.abort();
		// Stop is a real stop: no detachTools, so a running bash/eval call is killed.
		expect(aborts).toEqual([{ reason: USER_INTERRUPT_LABEL }]);
	});

	test("a guest resume runs the session's own resume", async () => {
		let resumes = 0;
		const port = portFor({
			resume: async () => {
				resumes++;
			},
		});
		await port.resume();
		expect(resumes).toBe(1);
	});

	test("guest state reads the host's continue shortcuts and compaction/retry flags", () => {
		const port = portFor({
			settings: Settings.isolated({ "input.continueShortcuts": ["c"] }),
			isCompacting: true,
			isRetrying: false,
		});
		expect(port.getContinueShortcuts()).toEqual(["c"]);
		expect(port.isCompacting()).toBe(true);
		expect(port.isRetrying()).toBe(false);
	});

	test("getEntry reads the session tree, including entries guests never receive", () => {
		const sessionManager = SessionManager.inMemory("/tmp");
		const id = sessionManager.appendModeChange("plan");
		const port = portFor({ sessionManager });
		expect(port.getEntry(id)).toMatchObject({ type: "mode_change", id, mode: "plan" });
		expect(port.getEntry("nope")).toBeUndefined();
	});
});

describe("slash runtime MCP reauth wiring", () => {
	function slashRuntimeFor(entry: Partial<SessionEntry>) {
		const { broker } = stubBroker();
		const collab = createCollabSession({
			sessionLocks: { change: (_target, run) => run() },
			config: { idleTimeoutMs: 0 } as never,
			agentDir: "",
			authStorage: {} as never,
			modelRegistry: {} as never,
			settings: {} as never,
			broker,
		});
		return collab.buildSlashRuntime(entry as SessionEntry);
	}

	test("reconnects the live manager entry and rebinds its tools after a reauth", async () => {
		const calls: string[] = [];
		const tools = [{ name: "mcp_demo_tool" }];
		const config = {
			type: "http",
			url: "https://mcp.example/api",
			headers: { Authorization: "stale" },
		};
		const mcpManager = {
			getServerConfig: () => config,
			updateServerConfig: (_name: string, next: { headers?: Record<string, string> }) => {
				calls.push(`update:${JSON.stringify(next.headers)}`);
				return undefined;
			},
			// The SDK reads success from the attempt's own connection, not from the link status alone.
			reconnectServer: async (name: string, options: { manual?: boolean }) => {
				calls.push(`reconnect:${name}:${options.manual}`);
				return { name };
			},
			getConnectionStatus: () => "connected" as const,
			getTools: () => tools,
		};
		const refreshed: unknown[] = [];
		const runtime = slashRuntimeFor({
			session: {
				sessionManager: SessionManager.inMemory("/tmp"),
				settings: {},
				refreshMCPTools: async (next: unknown) => {
					refreshed.push(next);
				},
			} as unknown as AgentSession,
			mcpManager: mcpManager as never,
		});

		expect(runtime.mcpManager).toBe(mcpManager as never);
		const state = await runtime.reconnectMcpServer?.("demo", {
			type: "http",
			url: "https://mcp.example/api",
		});

		expect(state).toBe("connected");
		expect(calls).toEqual(["update:{}", "reconnect:demo:true"]);
		expect(refreshed).toEqual([tools]);
	});
});
