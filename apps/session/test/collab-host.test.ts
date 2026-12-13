/**
 * Slice B tests: CollabHostAdapter against a minimal inline relay stub and a
 * FakePort. Guests are real CollabSocket clients driven with a REAL generated
 * link from the adapter (parseCollabLink + importRoomKey).
 *
 * The inline relay stub is intentionally self-contained (slices run in
 * parallel; Slice A's relay is not imported).
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { Server, ServerWebSocket } from "bun";
import type { ImageContent } from "@oh-my-pi/pi-ai";
import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import {
	TASK_SUBAGENT_LIFECYCLE_CHANNEL,
	TASK_SUBAGENT_PROGRESS_CHANNEL,
} from "@oh-my-pi/pi-coding-agent/task";
import type { BusChannel, TranscriptFileIdentity } from "@oh-my-pi/pi-wire";
import { importRoomKey } from "@oh-my-pi/pi-coding-agent/collab/crypto";
import {
	COLLAB_PROTO,
	ENVELOPE_HEADER_LENGTH,
	type CollabFrame,
	type CollabSessionState,
	parseCollabLink,
	rewriteEnvelopePeer,
} from "@oh-my-pi/pi-coding-agent/collab/protocol";
import { CollabSocket } from "@oh-my-pi/pi-coding-agent/collab/relay-client";
import { MAX_REPLICATED_PAYLOAD_BYTES } from "@oh-my-pi/pi-coding-agent/collab/replication-shrink";
import type {
	SessionEntry,
	SessionHeader,
} from "@oh-my-pi/pi-coding-agent/session/session-entries";
import {
	TRANSCRIPT_READ_CAP,
	CollabHostAdapter,
	type CollabHostStatus,
	type CollabSessionPort,
} from "../collab-host";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";

afterAll(cleanupTempDirs);

// ═══════════════════════════════════════════════════════════════════════════
// Minimal inline relay stub
// ═══════════════════════════════════════════════════════════════════════════

interface StubSocketData {
	roomId: string;
	role: "host" | "guest";
	peerId?: number;
}

interface StubRoom {
	host: ServerWebSocket<StubSocketData> | null;
	guests: Map<number, ServerWebSocket<StubSocketData>>;
	nextPeerId: number;
	ttl: Timer | null;
}

interface StubRelay {
	server: Server<StubSocketData>;
	/** Close every room's host socket (guests stay connected), as a dropped relay connection would. */
	dropHosts(): void;
	dispose(): void;
}

function createStubRelay(options: { maxGuests?: number; orphanTtlMs?: number } = {}): StubRelay {
	const maxGuests = options.maxGuests ?? 64;
	const orphanTtlMs = options.orphanTtlMs ?? 60_000;
	const rooms = new Map<string, StubRoom>();

	const safeSend = (
		ws: ServerWebSocket<StubSocketData> | null,
		data: string | Uint8Array,
	): void => {
		if (!ws) return;
		try {
			ws.send(data);
		} catch {
			// socket already closing/closed
		}
	};

	const server = Bun.serve<StubSocketData>({
		port: 0,
		fetch(req, srv) {
			const url = new URL(req.url);
			const match = /^\/r\/([A-Za-z0-9_-]{10,64})$/.exec(url.pathname);
			if (!match) return new Response("not found", { status: 404 });
			const role = url.searchParams.get("role");
			if (role !== "host" && role !== "guest") return new Response("bad role", { status: 400 });
			const upgraded = srv.upgrade(req, { data: { roomId: match[1]!, role } });
			return upgraded ? undefined : new Response("upgrade failed", { status: 500 });
		},
		websocket: {
			open(ws) {
				const roomId = ws.data.roomId;
				let room = rooms.get(roomId);
				if (!room) {
					room = { host: null, guests: new Map(), nextPeerId: 1, ttl: null };
					rooms.set(roomId, room);
				}
				if (ws.data.role === "host") {
					if (room.host) {
						ws.close(4009, "a host is already connected for this room");
						return;
					}
					room.host = ws;
					if (room.ttl) {
						clearTimeout(room.ttl);
						room.ttl = null;
					}
					return;
				}
				if (!room.host) {
					ws.close(4004, "no such room");
					return;
				}
				if (room.guests.size >= maxGuests) {
					ws.close(4029, "room is full");
					return;
				}
				const peerId = room.nextPeerId++;
				ws.data.peerId = peerId;
				room.guests.set(peerId, ws);
				safeSend(room.host, JSON.stringify({ t: "peer-joined", peer: peerId }));
			},
			message(ws, raw) {
				if (typeof raw === "string") return;
				const room = rooms.get(ws.data.roomId);
				if (!room || raw.byteLength < ENVELOPE_HEADER_LENGTH) return;
				const bytes = toStrictBytes(raw);
				if (ws.data.role === "guest") {
					const peerId = ws.data.peerId;
					if (peerId === undefined) return;
					rewriteEnvelopePeer(bytes, peerId);
					safeSend(room.host, bytes);
					return;
				}
				const target = new DataView(
					bytes.buffer,
					bytes.byteOffset,
					ENVELOPE_HEADER_LENGTH,
				).getUint32(0, false);
				if (target === 0) {
					for (const guest of room.guests.values()) safeSend(guest, bytes);
				} else {
					const guest = room.guests.get(target);
					if (guest) safeSend(guest, bytes);
				}
			},
			close(ws) {
				const room = rooms.get(ws.data.roomId);
				if (!room) return;
				if (ws.data.role === "guest") {
					const peerId = ws.data.peerId;
					if (peerId === undefined) return;
					room.guests.delete(peerId);
					safeSend(room.host, JSON.stringify({ t: "peer-left", peer: peerId }));
					return;
				}
				if (room.host !== ws) return;
				room.host = null;
				room.ttl = setTimeout(() => {
					const current = rooms.get(ws.data.roomId);
					if (!current) return;
					for (const guest of current.guests.values()) {
						try {
							guest.close(4001, "room closed");
						} catch {
							// already closing/closed
						}
					}
					rooms.delete(ws.data.roomId);
				}, orphanTtlMs);
			},
		},
	});

	return {
		server,
		dropHosts() {
			for (const room of rooms.values()) room.host?.close(1000, "test drop");
		},
		dispose() {
			// clearTimeout is a no-op for undefined handles.
			for (const room of rooms.values()) clearTimeout(room.ttl ?? undefined);
			rooms.clear();
			server.stop(true);
		},
	};
}

/** Bun's ws.send accepts BufferSource; give it a strict ArrayBuffer-backed view (no copy). */
function toStrictBytes(raw: Uint8Array): Uint8Array<ArrayBuffer> {
	return raw.buffer instanceof ArrayBuffer
		? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
		: new Uint8Array(raw);
}

// ═══════════════════════════════════════════════════════════════════════════
// FakePort
// ═══════════════════════════════════════════════════════════════════════════

const FAKE_HEADER: SessionHeader = {
	type: "session",
	id: "session-1",
	timestamp: "2026-08-06T00:00:00.000Z",
	cwd: "/fake/cwd",
};

function fakeEntry(id: string, thinkingLevel: string): SessionEntry {
	return {
		type: "thinking_level_change",
		id,
		parentId: null,
		timestamp: FAKE_HEADER.timestamp,
		thinkingLevel,
	};
}

class FakePort implements CollabSessionPort {
	sessionId = "session-1";
	streaming = false;
	compacting = false;
	retrying = false;
	continueShortcuts = ["."];
	notices: { level: "info" | "warning" | "error"; message: string; source?: string }[] = [];
	prompts: {
		text: string;
		images: ImageContent[] | undefined;
		fromName: string;
		followUp: boolean;
	}[] = [];
	agentCmds: { cmd: "chat" | "kill" | "revive"; agentId: string; text: string | undefined }[] = [];
	aborts = 0;
	resumes = 0;
	resumeError: Error | undefined;
	deliverQueueCalls = 0;
	/** What deliverQueue reports: whether a turn with queued input was interrupted. */
	deliverQueueInterrupts = true;
	transcriptFiles = new Map<string, string>();
	snapshotEntries: SessionEntry[] = [fakeEntry("e1", "medium"), fakeEntry("e2", "high")];
	entryAppendedCb: ((entry: SessionEntry) => void) | null = null;
	#eventCbs = new Set<(event: AgentSessionEvent) => void>();
	#busCbs = new Set<(channel: BusChannel, data: unknown) => void>();

	getSessionId(): string {
		return this.sessionId;
	}

	getCwd(): string {
		return FAKE_HEADER.cwd;
	}

	getSessionName(): string | undefined {
		return "Fake Session";
	}

	isStreaming(): boolean {
		return this.streaming;
	}

	isAborting(): boolean {
		return false;
	}

	isCompacting(): boolean {
		return this.compacting;
	}

	isRetrying(): boolean {
		return this.retrying;
	}

	queuedMessageCount(): number {
		return 0;
	}

	getModel() {
		return undefined;
	}

	getThinkingLevel(): string | undefined {
		return undefined;
	}

	getContextUsage() {
		return undefined;
	}

	getContinueShortcuts(): string[] {
		return this.continueShortcuts;
	}

	snapshot(): { header: SessionHeader; entries: SessionEntry[] } {
		return { header: FAKE_HEADER, entries: this.snapshotEntries };
	}

	/** The snapshot holds every entry, including those guests never receive (as the SDK's does). */
	getEntry(id: string): SessionEntry | undefined {
		return this.snapshotEntries.find((entry) => entry.id === id);
	}

	subscribe(cb: (event: AgentSessionEvent) => void): () => void {
		this.#eventCbs.add(cb);
		return () => this.#eventCbs.delete(cb);
	}

	onEntryAppended(cb: (entry: SessionEntry) => void): void {
		this.entryAppendedCb = cb;
	}

	subscribeBus(cb: (channel: BusChannel, data: unknown) => void): () => void {
		this.#busCbs.add(cb);
		return () => this.#busCbs.delete(cb);
	}

	subscribeAgents(): () => void {
		return () => {};
	}

	emitNotice(level: "info" | "warning" | "error", message: string, source?: string): void {
		this.notices.push({ level, message, source });
	}

	async promptFromGuest(
		text: string,
		images: ImageContent[] | undefined,
		fromName: string,
		followUp: boolean,
	): Promise<void> {
		this.prompts.push({ text, images, fromName, followUp });
	}

	async abort(): Promise<void> {
		this.aborts++;
	}

	async resume(): Promise<void> {
		this.resumes++;
		if (this.resumeError) throw this.resumeError;
	}

	async deliverQueue(): Promise<boolean> {
		this.deliverQueueCalls++;
		return this.deliverQueueInterrupts;
	}

	listAgents() {
		return [
			{
				id: "main",
				kind: "main" as const,
				displayName: "Main",
				status: "idle" as const,
				hasSessionFile: false,
				createdAt: 0,
				lastActivity: 0,
			},
			{
				id: "sub-1",
				kind: "sub" as const,
				displayName: "Sub One",
				status: "running" as const,
				parentId: "tool-1",
				hasSessionFile: false,
				createdAt: 0,
				lastActivity: 0,
			},
		];
	}

	async agentCmd(
		cmd: "chat" | "kill" | "revive",
		agentId: string,
		text: string | undefined,
	): Promise<void> {
		this.agentCmds.push({ cmd, agentId, text });
	}

	resolveTranscriptFile(agentId: string): string | null {
		return this.transcriptFiles.get(agentId) ?? null;
	}

	/** Test hook: push an event through the subscribed taps. */
	emitEvent(event: AgentSessionEvent): void {
		for (const cb of this.#eventCbs) cb(event);
	}

	/**
	 * Test hook: emit on a task channel. Mirrors the real port contract
	 * (apps/session/index.ts): a single subscribeBus call delivers BOTH task
	 * channels, so every registered callback sees every channel.
	 */
	emitBus(channel: BusChannel, data: unknown): void {
		for (const cb of this.#busCbs) cb(channel, data);
	}

	/** Test hook: fire the registered onEntryAppended slot. */
	fireEntryAppended(entry: SessionEntry): void {
		this.entryAppendedCb?.(entry);
	}
}

// ═══════════════════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════════════════

// Integration-style wait: real WebSocket I/O cannot be driven by fake timers,
// so poll for the observed condition (a frame arriving) instead of sleeping a
// fixed duration. The probe is re-evaluated every 10 ms until it yields or the
// deadline passes.
async function waitFor<T>(probe: () => T | undefined, timeoutMs = 5000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = probe();
		if (value !== undefined) return value;
		if (Date.now() >= deadline) throw new Error("waitFor timed out");
		const { promise, resolve } = Promise.withResolvers<void>();
		setTimeout(resolve, 10);
		await promise;
	}
}

/**
 * Guest-bye grace for stop() flows. The host's bye is preferred but
 * best-effort: CollabSocket seals sends on an internal async chain
 * (`await seal(...)`), and stop()'s teardown socket.close() drops a still-
 * pending seal, so under load the bye can lose the race to the close
 * (documented in collab-host.ts stop() and collab-integration.test.ts;
 * production has no guaranteed teardown on this path: the session does not
 * close rooms on the relay, so a dropped bye falls back to the relay's orphan TTL.
 * The race is decided at stop() time:
 * the bye either lands within a few macrotasks or never does, so a short
 * bounded wait cleanly separates the cases instead of burning the full
 * waitFor budget on the drop path.
 */
const BYE_GRACE_MS = 1000;

function parseLink(link: string) {
	const parsed = parseCollabLink(link);
	if ("error" in parsed) throw new Error(parsed.error);
	return parsed;
}

/** Say hello as a guest of `link`, with its write token when the link carries one. */
function sendHello(socket: CollabSocket, link: string, name: string): void {
	const writeToken = parseLink(link).writeToken;
	socket.send({
		t: "hello",
		proto: COLLAB_PROTO,
		name,
		writeToken: writeToken ? Buffer.from(writeToken).toString("base64url") : undefined,
	});
}

async function connectGuest(
	link: string,
	name: string,
): Promise<{ frames: CollabFrame[]; socket: CollabSocket }> {
	const parsed = parseLink(link);
	const key = await importRoomKey(parsed.key);
	const socket = new CollabSocket({ wsUrl: parsed.wsUrl, role: "guest", key });
	const frames: CollabFrame[] = [];
	socket.onFrame = (frame) => {
		frames.push(frame);
	};
	socket.onOpen = () => sendHello(socket, link, name);
	socket.connect();
	return { frames, socket };
}

/** The error a guest gets when the host no longer counts it as joined. */
const RESYNC_ERROR = {
	t: "error",
	message: "the host discarded your backlog; rejoin to resync",
	resync: true,
} as const;

function resyncError(guest: { frames: CollabFrame[] }) {
	return waitFor(() => guest.frames.find((f) => f.t === "error" && f.resync === true));
}

/**
 * Queue more targeted frames for every writable guest except `spare` than one
 * guest's share of the host's send queue holds, all in one task, so the socket
 * sheds those guests instead of ending the room.
 */
function overloadWriters(adapter: CollabHostAdapter, spare?: number): void {
	for (let i = 0; i < 64; i++) adapter.announceDialogAnswered("Flood", spare);
}

async function waitForWelcome(guest: { frames: CollabFrame[] }) {
	const welcome = await waitFor(() => guest.frames.find((f) => f.t === "welcome"));
	if (welcome.t !== "welcome") throw new Error("expected welcome frame");
	return welcome;
}

// ═══════════════════════════════════════════════════════════════════════════
// Suite
// ═══════════════════════════════════════════════════════════════════════════

describe("CollabHostAdapter", () => {
	let relay: StubRelay;
	let port: FakePort;
	let adapter: CollabHostAdapter;
	let statuses: (CollabHostStatus | null)[];
	const guestSockets: CollabSocket[] = [];

	beforeEach(async () => {
		relay = createStubRelay();
		port = new FakePort();
		statuses = [];
		adapter = new CollabHostAdapter(port, {
			hostName: "TestHost",
			onStatusChange: (status) => statuses.push(status),
		});
		await adapter.start(`ws://127.0.0.1:${relay.server.port}`);
	});

	afterEach(async () => {
		await adapter.stop("test teardown");
		for (const socket of guestSockets) socket.close();
		guestSockets.length = 0;
		relay.dispose();
	});

	test("start → live status with parseable links and host-only participants", () => {
		expect(adapter.isLive).toBe(true);
		const status = adapter.status;
		expect(status).not.toBeNull();
		if (!status) throw new Error("status null after start");
		expect(status.state).toBe("live");
		expect(status.relayUrl).toBe(`ws://127.0.0.1:${relay.server.port}`);
		expect(status.roomId).toMatch(/^[A-Za-z0-9_-]{10,64}$/);

		const parsed = parseLink(status.link);
		expect(parsed.roomId).toBe(status.roomId);
		expect(parsed.writeToken).toBeDefined();

		const view = parseLink(status.viewLink);
		expect(view.roomId).toBe(status.roomId);
		expect(view.writeToken).toBeUndefined();

		expect(status.participants).toEqual([{ name: "TestHost", role: "host" }]);
		expect(status.relay).toBe("connected");
		expect(statuses.at(-1)).toEqual(status);
		expect(adapter.participantCount).toBe(1);
		expect(adapter.writableGuestCount).toBe(0);
	});

	test("a transient relay drop reports reconnecting, then reconnected, then settles back to connected", async () => {
		relay.dropHosts();
		await waitFor(() => (statuses.some((s) => s?.relay === "reconnecting") ? true : undefined));
		// The room and its links survive the drop; only the relay phase changes.
		const dropped = statuses.findLast((s) => s?.relay === "reconnecting");
		expect(dropped?.state).toBe("live");
		expect(dropped?.link).toBe(statuses[0]?.link);
		expect(dropped?.roomId).toBe(statuses[0]?.roomId);

		await waitFor(() => (statuses.at(-1)?.relay === "reconnected" ? true : undefined), 10_000);
		expect(adapter.status?.relay).toBe("reconnected");
		expect(statuses).not.toContain(null);

		// The confirmation is transient: the sheet returns to its plain live state.
		await waitFor(() => (statuses.at(-1)?.relay === "connected" ? true : undefined), 10_000);
		expect(adapter.status?.relay).toBe("connected");
	}, 15_000);

	test("guest hello → welcome (proto 3, entryCount 2) + snapshot chunks ending final:true", async () => {
		const guest = await connectGuest(adapter.status!.link, "Alice");
		guestSockets.push(guest.socket);

		const welcome = await waitForWelcome(guest);
		expect(welcome.proto).toBe(COLLAB_PROTO);
		expect(welcome.entryCount).toBe(2);
		expect(welcome.readOnly).toBeUndefined();
		expect(welcome.state.participants).toEqual([
			{ name: "TestHost", role: "host" },
			{ name: "Alice", role: "guest" },
		]);
		expect(welcome.agents.map((a) => a.kind)).toEqual(["main", "sub"]);

		const chunks = await waitFor(() => {
			const all = guest.frames.filter((f) => f.t === "snapshot-chunk");
			return all.length > 0 && all.at(-1)!.final ? all : undefined;
		});
		expect(chunks.at(-1)!.final).toBe(true);
		const entries = chunks.flatMap((c) => (c.t === "snapshot-chunk" ? c.entries : []));
		expect(entries.map((e) => e.id)).toEqual(["e1", "e2"]);
		expect(entries.map((e) => e.type)).toEqual(["thinking_level_change", "thinking_level_change"]);

		expect(port.notices.some((n) => n.message.includes("Alice joined the collab session"))).toBe(
			true,
		);
		expect(adapter.participantCount).toBe(2);
		expect(adapter.writableGuestCount).toBe(1);
		expect(adapter.status?.participants).toEqual([
			{ name: "TestHost", role: "host" },
			{ name: "Alice", role: "guest" },
		]);
	});

	test("a repeated hello from a joined peer is a rejoin: a fresh welcome and snapshot, same participant", async () => {
		const link = adapter.status!.link;
		const guest = await connectGuest(link, "Alice");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);
		await waitFor(() => guest.frames.some((f) => f.t === "snapshot-chunk" && f.final));
		const joinsBefore = port.notices.filter((n) =>
			n.message.includes("Alice joined the collab session"),
		).length;

		sendHello(guest.socket, link, "Alice");
		await waitFor(() =>
			guest.frames.filter((f) => f.t === "snapshot-chunk" && f.final).length === 2
				? true
				: undefined,
		);

		const welcomes = guest.frames.filter((f) => f.t === "welcome");
		expect(welcomes).toHaveLength(2);
		const rejoin = welcomes[1];
		if (rejoin?.t !== "welcome") throw new Error("expected a second welcome");
		expect(rejoin.entryCount).toBe(2);
		expect(rejoin.readOnly).toBeUndefined();
		expect(guest.frames.some((f) => f.t === "error")).toBe(false);
		expect(
			port.notices.filter((n) => n.message.includes("Alice joined the collab session")),
		).toHaveLength(joinsBefore + 1);
		expect(adapter.participants).toEqual([
			{ name: "TestHost", role: "host" },
			{ name: "Alice", role: "guest" },
		]);
		expect(adapter.writableGuestCount).toBe(1);
	});

	test("a snapshot needing more frames than one guest's share of the send queue still joins", async () => {
		// 300 KB entries: two never fit one 512 KB chunk, so 40 entries need 40
		// chunks plus the welcome, past the 32 entries one guest may hold.
		const content = "x".repeat(300 * 1024);
		port.snapshotEntries = Array.from({ length: 40 }, (_, i) => ({
			type: "custom_message" as const,
			id: `big-${i}`,
			parentId: null,
			timestamp: FAKE_HEADER.timestamp,
			customType: "test",
			content,
			display: true,
		}));
		const guest = await connectGuest(adapter.status!.link, "Big");
		guestSockets.push(guest.socket);

		const welcome = await waitForWelcome(guest);
		expect(welcome.entryCount).toBe(40);
		const chunks = await waitFor(() => {
			const all = guest.frames.filter((f) => f.t === "snapshot-chunk");
			return all.at(-1)?.final ? all : undefined;
		}, 20_000);
		expect(chunks.length).toBeGreaterThan(32);
		const ids = chunks.flatMap((c) => (c.t === "snapshot-chunk" ? c.entries.map((e) => e.id) : []));
		expect(ids).toEqual(port.snapshotEntries.map((e) => e.id));
		expect(guest.frames.some((f) => f.t === "error")).toBe(false);
		expect(port.notices.filter((n) => n.level === "warning")).toEqual([]);
		expect(adapter.participants.map((p) => p.name)).toEqual(["TestHost", "Big"]);
	}, 30_000);

	test("a shed guest leaves the participants, is told to resync and rejoins while the room and other guests keep working", async () => {
		const link = adapter.status!.link;
		const writer = await connectGuest(link, "Writer");
		const viewer = await connectGuest(adapter.status!.viewLink, "Viewer");
		guestSockets.push(writer.socket, viewer.socket);
		await waitForWelcome(writer);
		await waitForWelcome(viewer);
		await waitFor(() => (adapter.participantCount === 3 ? true : undefined));

		overloadWriters(adapter);
		expect(await resyncError(writer)).toEqual(RESYNC_ERROR);
		await waitFor(() => (adapter.participantCount === 2 ? true : undefined));
		expect(adapter.participants).toEqual([
			{ name: "TestHost", role: "host" },
			{ name: "Viewer", role: "guest", readOnly: true },
		]);
		expect(
			port.notices.filter((n) => n.message.includes("fell too far behind")).map((n) => n.level),
		).toEqual(["warning"]);
		expect(port.notices.find((n) => n.message.includes("fell too far behind"))?.message).toBe(
			"Writer fell too far behind and was dropped; they can rejoin",
		);

		// The room and the other guest carry on.
		expect(adapter.isLive).toBe(true);
		port.emitEvent({ type: "notice", level: "info", message: "still here" });
		await waitFor(() =>
			viewer.frames.find(
				(f) => f.t === "event" && f.event.type === "notice" && f.event.message === "still here",
			),
		);

		// Until it rejoins, the shed guest's frames are answered with another resync.
		writer.frames.length = 0;
		writer.socket.send({ t: "prompt", text: "before rejoining" });
		expect(await resyncError(writer)).toEqual(RESYNC_ERROR);
		expect(port.prompts).toHaveLength(0);

		writer.frames.length = 0;
		sendHello(writer.socket, link, "Writer");
		const welcome = await waitForWelcome(writer);
		expect(welcome.readOnly).toBeUndefined();
		await waitFor(() => writer.frames.find((f) => f.t === "snapshot-chunk" && f.final));
		await waitFor(() => (adapter.participantCount === 3 ? true : undefined));
		expect(adapter.writableGuestCount).toBe(1);
		writer.socket.send({ t: "prompt", text: "after rejoining" });
		await waitFor(() => port.prompts[0]);
		expect(port.prompts[0]).toMatchObject({ text: "after rejoining", fromName: "Writer" });
	});

	test("a question no writer was admitted for settles unavailable at once", async () => {
		const guest = await connectGuest(adapter.status!.link, "Uli");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		// The writer is still listed but its share of the queue is gone, so the
		// question cannot reach it and nobody could ever answer it.
		overloadWriters(adapter);
		const promise = adapter.requestGuestUi({ kind: "select", title: "Pick", options: ["A"] });
		if (!promise) throw new Error("expected the question to be posted");
		expect(await promise).toEqual({ kind: "unavailable" });
		expect(await resyncError(guest)).toEqual(RESYNC_ERROR);
		expect(guest.frames.some((f) => f.t === "ui-request")).toBe(false);
	});

	test("a question survives one of its two recipients being shed", async () => {
		const shed = await connectGuest(adapter.status!.link, "Shed");
		const stayer = await connectGuest(adapter.status!.link, "Stayer");
		guestSockets.push(shed.socket, stayer.socket);
		await waitForWelcome(shed);
		await waitForWelcome(stayer);
		await waitFor(() => (adapter.writableGuestCount === 2 ? true : undefined));

		// Learn the stayer's peer id from an answer it gives.
		const probe = adapter.requestGuestUi({ kind: "select", title: "Probe", options: ["A"] });
		const probeReq = await waitFor(() => stayer.frames.find((f) => f.t === "ui-request"));
		if (probeReq.t !== "ui-request") throw new Error("expected ui-request frame");
		stayer.socket.send({ t: "ui-response", reqId: probeReq.request.reqId, value: "A" });
		const probed = await probe!;
		if (probed.kind !== "answered") throw new Error("expected an answer");

		const promise = adapter.requestGuestUi({ kind: "select", title: "Pick", options: ["A", "B"] });
		if (!promise) throw new Error("expected a pending question");
		let settled: unknown;
		void promise.then((result) => {
			settled = result;
		});
		const req = await waitFor(() =>
			stayer.frames.find((f) => f.t === "ui-request" && f.request.title === "Pick"),
		);
		if (req.t !== "ui-request") throw new Error("expected ui-request frame");

		overloadWriters(adapter, probed.peer);
		await resyncError(shed);
		await waitFor(() => (adapter.writableGuestCount === 1 ? true : undefined));
		expect(settled).toBeUndefined();
		expect(stayer.frames.some((f) => f.t === "error" && f.resync === true)).toBe(false);

		stayer.socket.send({ t: "ui-response", reqId: req.request.reqId, value: "B" });
		expect(await promise).toMatchObject({ kind: "answered", value: "B", by: "Stayer" });
	});

	test("guest prompt routes to port.promptFromGuest with (text, images, name, followUp)", async () => {
		const guest = await connectGuest(adapter.status!.link, "Bob");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		guest.socket.send({ t: "prompt", text: "hello from collab" });
		await waitFor(() => port.prompts[0]);
		expect(port.prompts[0]).toEqual({
			text: "hello from collab",
			images: undefined,
			fromName: "Bob",
			followUp: false,
		});

		const image: ImageContent = { type: "image", data: "AAAA", mimeType: "image/png" };
		guest.socket.send({ t: "prompt", text: "with image", images: [image] });
		await waitFor(() => port.prompts[1]);
		expect(port.prompts[1]).toEqual({
			text: "with image",
			images: [image],
			fromName: "Bob",
			followUp: false,
		});

		// The guest's follow-up key waits for the running turn instead of steering it.
		guest.socket.send({ t: "prompt", text: "after this turn", followUp: true });
		await waitFor(() => port.prompts[2]);
		expect(port.prompts[2]).toEqual({
			text: "after this turn",
			images: undefined,
			fromName: "Bob",
			followUp: true,
		});
	});

	test("a guest's continue shortcut resumes the agent; a failed resume reaches only that guest", async () => {
		const guest = await connectGuest(adapter.status!.link, "Bob");
		const other = await connectGuest(adapter.status!.link, "Other");
		guestSockets.push(guest.socket, other.socket);
		await waitForWelcome(guest);
		await waitForWelcome(other);

		guest.socket.send({ t: "resume" });
		await waitFor(() => (port.resumes === 1 ? true : undefined));

		port.resumeError = new Error("Nothing to resume");
		guest.socket.send({ t: "resume" });
		const err = await waitFor(() => guest.frames.find((f) => f.t === "error"));
		expect(err).toEqual({ t: "error", message: "Nothing to resume" });
		expect(port.resumes).toBe(2);
		expect(other.frames.some((f) => f.t === "error")).toBe(false);
	});

	test("a guest's empty Enter delivers queued input, announcing only a real interrupt", async () => {
		const guest = await connectGuest(adapter.status!.link, "Bob");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		guest.socket.send({ t: "deliver-queue" });
		await waitFor(() =>
			port.notices.find((n) => n.message === "Bob interrupted" && n.source === "collab"),
		);
		expect(port.deliverQueueCalls).toBe(1);

		// Nothing queued behind a running turn: no interrupt, so no notice.
		port.deliverQueueInterrupts = false;
		guest.socket.send({ t: "deliver-queue" });
		await waitFor(() => (port.deliverQueueCalls === 2 ? true : undefined));
		// A later frame on the same FIFO is the barrier: the second delivery has settled before it lands.
		guest.socket.send({ t: "resume" });
		await waitFor(() => (port.resumes === 1 ? true : undefined));
		expect(port.notices.filter((n) => n.message === "Bob interrupted")).toHaveLength(1);
	});

	test("a read-only guest cannot resume or deliver the queue", async () => {
		const viewer = await connectGuest(adapter.status!.viewLink, "Viewer");
		guestSockets.push(viewer.socket);
		await waitForWelcome(viewer);

		viewer.socket.send({ t: "resume" });
		viewer.socket.send({ t: "deliver-queue" });
		const errors = await waitFor(() => {
			const found = viewer.frames.filter((f) => f.t === "error");
			return found.length === 2 ? found : undefined;
		});
		expect(errors).toEqual([
			{ t: "error", message: "resuming is disabled on a read-only link" },
			{ t: "error", message: "interrupting is disabled on a read-only link" },
		]);
		expect(port.resumes).toBe(0);
		expect(port.deliverQueueCalls).toBe(0);
	});

	test("view-link guest is read-only: welcome.readOnly + targeted prompt rejection", async () => {
		const guest = await connectGuest(adapter.status!.viewLink, "Viewer");
		guestSockets.push(guest.socket);

		const welcome = await waitForWelcome(guest);
		expect(welcome.readOnly).toBe(true);
		expect(
			port.notices.some((n) => n.message.includes("Viewer joined the collab session (read-only)")),
		).toBe(true);
		expect(adapter.writableGuestCount).toBe(0);

		guest.socket.send({ t: "prompt", text: "nope" });
		const err = await waitFor(() => guest.frames.find((f) => f.t === "error"));
		if (err.t !== "error") throw new Error("expected error frame");
		expect(err.message).toBe("prompting is disabled on a read-only link");
		expect(port.prompts).toHaveLength(0);

		// No writable peers → ui requests are declined up front.
		expect(adapter.requestGuestUi({ kind: "select", title: "t", options: ["x"] })).toBeNull();
	});

	test("AgentSessionEvent through port.subscribe reaches the guest as an event frame", async () => {
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		port.emitEvent({ type: "notice", level: "info", message: "hi from the host" });
		const ev = await waitFor(() => guest.frames.find((f) => f.t === "event"));
		if (ev.t !== "event") throw new Error("expected event frame");
		expect(ev.event.type).toBe("notice");
	});

	test("advisor footer changes resync collab state without replicating unsupported event kinds", async () => {
		const guest = await connectGuest(adapter.status!.link, "Advisor observer");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);
		// Wait for the join snapshot before isolating the advisor transition.
		await waitFor(() => guest.frames.find((frame) => frame.t === "state"));
		guest.frames.length = 0;
		port.streaming = true;
		port.emitEvent({ type: "advisor_cost_changed" });
		const snapshot = await waitFor(() => guest.frames.find((frame) => frame.t === "state"));
		expect(snapshot.t).toBe("state");
		if (snapshot.t === "state") expect(snapshot.state.isStreaming).toBe(true);
		expect(guest.frames.some((frame) => frame.t === "event")).toBe(false);
	});

	test("bus events: exactly one frame per guest per event, both task channels delivered", async () => {
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		// Regression: start() used to subscribeBus once per channel while the
		// port contract delivers BOTH task channels per call, so every bus
		// frame was broadcast to each guest twice.
		const lifecycleData = { id: "sub-1", agent: "Sub One", status: "running" };
		port.emitBus(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycleData);
		// The progress event doubles as an ordering barrier: broadcast is a
		// FIFO send and the relay forwards per connection in order, so once
		// the progress frame arrives every lifecycle frame (duplicates from
		// the old bug included) has already reached the guest. No timers.
		const progressData = { index: 0, agent: "Sub One", status: "running" };
		port.emitBus(TASK_SUBAGENT_PROGRESS_CHANNEL, progressData);

		const progress = await waitFor(() =>
			guest.frames.find((f) => f.t === "bus" && f.channel === TASK_SUBAGENT_PROGRESS_CHANNEL),
		);
		if (progress.t !== "bus") throw new Error("expected bus frame");
		expect(progress.data).toEqual(progressData);
		expect(
			guest.frames.filter((f) => f.t === "bus" && f.channel === TASK_SUBAGENT_PROGRESS_CHANNEL),
		).toHaveLength(1);

		const lifecycle = guest.frames.find(
			(f) => f.t === "bus" && f.channel === TASK_SUBAGENT_LIFECYCLE_CHANNEL,
		);
		if (!lifecycle || lifecycle.t !== "bus") throw new Error("expected lifecycle bus frame");
		expect(lifecycle.data).toEqual(lifecycleData);
		expect(
			guest.frames.filter((f) => f.t === "bus" && f.channel === TASK_SUBAGENT_LIFECYCLE_CHANNEL),
		).toHaveLength(1);
	});

	test("one subagent's progress frames supersede each other instead of filling the send backlog", async () => {
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		// Emitted synchronously, faster than the socket can seal and write: each frame is the
		// subagent's whole progress so far, so only the newest still queued matters.
		for (let i = 0; i < 400; i++) {
			port.emitBus(TASK_SUBAGENT_PROGRESS_CHANNEL, {
				index: 0,
				progress: { id: "sub-1", step: i },
			});
		}
		// Lifecycle frames are never superseded and queue behind the newest progress frame.
		port.emitBus(TASK_SUBAGENT_LIFECYCLE_CHANNEL, { id: "sub-1", status: "completed" });
		await waitFor(() =>
			guest.frames.find((f) => f.t === "bus" && f.channel === TASK_SUBAGENT_LIFECYCLE_CHANNEL),
		);
		const progress = guest.frames.flatMap((f) =>
			f.t === "bus" && f.channel === TASK_SUBAGENT_PROGRESS_CHANNEL ? [f.data] : [],
		);
		expect(progress.length).toBeLessThan(400);
		expect(progress.at(-1)).toEqual({ index: 0, progress: { id: "sub-1", step: 399 } });
		expect(adapter.isLive).toBe(true);
	});

	test("onEntryAppended fires → guest receives an entry frame", async () => {
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		port.fireEntryAppended({
			type: "custom_message",
			id: "e3",
			parentId: null,
			timestamp: FAKE_HEADER.timestamp,
			customType: "test",
			content: "hello entry",
			display: true,
		});
		const entry = await waitFor(() => guest.frames.find((f) => f.t === "entry"));
		if (entry.t !== "entry") throw new Error("expected entry frame");
		expect(entry.entry.type).toBe("custom_message");
		expect(entry.entry.id).toBe("e3");
	});

	test("entries guests receive link past entries they never get, in the join snapshot and live", async () => {
		const at = FAKE_HEADER.timestamp;
		port.snapshotEntries = [
			fakeEntry("e1", "medium"),
			{ type: "label", id: "h1", parentId: "e1", timestamp: at, targetId: "e1", label: "x" },
			{ ...fakeEntry("e2", "high"), parentId: "h1" },
			// The host's context starts after a /clear boundary; guests never receive it.
			{ type: "reset_boundary", id: "r1", parentId: "e2", timestamp: at },
			{ type: "label", id: "h2", parentId: "r1", timestamp: at, targetId: "e2", label: undefined },
			{ ...fakeEntry("e3", "low"), parentId: "h2" },
		];
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		const welcome = await waitForWelcome(guest);
		expect(welcome.entryCount).toBe(3);
		const chunks = await waitFor(() => {
			const all = guest.frames.filter((f) => f.t === "snapshot-chunk");
			return all.at(-1)?.final ? all : undefined;
		});
		const entries = chunks.flatMap((c) => (c.t === "snapshot-chunk" ? c.entries : []));
		expect(entries.map((e) => [e.id, e.parentId])).toEqual([
			["e1", null],
			["e2", "e1"],
			["e3", null],
		]);

		// Live: an `activeLeafId` naming a hidden entry follows it too, and the host's entry stays as written.
		port.snapshotEntries.push({
			type: "label",
			id: "h3",
			parentId: "e3",
			timestamp: at,
			targetId: "e3",
			label: "y",
		});
		const appended: SessionEntry = {
			...fakeEntry("e4", "high"),
			parentId: "h3",
			activeLeafId: "h3",
		};
		port.fireEntryAppended(appended);
		const frame = await waitFor(() => guest.frames.find((f) => f.t === "entry"));
		if (frame.t !== "entry") throw new Error("expected entry frame");
		expect(frame.entry).toMatchObject({ id: "e4", parentId: "e3", activeLeafId: "e3" });
		expect(appended).toMatchObject({ parentId: "h3", activeLeafId: "h3" });
	});

	test("agent_end event → debounced state frame including the guest participant", async () => {
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		// The hello itself schedules a state broadcast; absorb it first.
		await waitFor(() => guest.frames.find((f) => f.t === "state"));
		const stateCount = guest.frames.filter((f) => f.t === "state").length;

		// Change port state so the agent_end broadcast is not JSON-deduped.
		port.streaming = true;
		port.emitEvent({ type: "agent_end", messages: [] });
		await waitFor(() => {
			const states = guest.frames.filter((f) => f.t === "state");
			return states.length > stateCount ? states : undefined;
		});
		const state = guest.frames.filter((f) => f.t === "state").at(-1);
		if (!state || state.t !== "state") throw new Error("expected state frame");
		expect(state.state.participants).toEqual([
			{ name: "TestHost", role: "host" },
			{ name: "Eve", role: "guest" },
		]);
		expect(state.state.isStreaming).toBe(true);
		expect(state.state.sessionName).toBe("Fake Session");
		expect(state.state.cwd).toBe("/fake/cwd");
	});

	/** The newest `state` frame the guest holds, once `match` accepts it. */
	function latestState(
		guest: { frames: CollabFrame[] },
		match: (state: CollabSessionState) => boolean,
	): Promise<CollabSessionState> {
		return waitFor(() => {
			const last = guest.frames.findLast((f) => f.t === "state");
			return last?.t === "state" && match(last.state) ? last.state : undefined;
		});
	}

	test("state carries the host's continue shortcuts, and compaction and retry edges refresh it", async () => {
		port.continueShortcuts = ["c"];
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		const welcome = await waitForWelcome(guest);
		expect(welcome.state).toMatchObject({
			continueShortcuts: ["c"],
			isCompacting: false,
			isRetrying: false,
		});
		await waitFor(() => guest.frames.find((f) => f.t === "state"));

		port.compacting = true;
		port.emitEvent({ type: "manual_compaction_start" });
		await latestState(guest, (state) => state.isCompacting === true);
		port.compacting = false;
		port.emitEvent({ type: "manual_compaction_end", aborted: false });
		await latestState(guest, (state) => state.isCompacting === false);

		port.retrying = true;
		port.emitEvent({
			type: "auto_retry_start",
			attempt: 1,
			maxAttempts: 3,
			delayMs: 1000,
			errorMessage: "overloaded",
		});
		await latestState(guest, (state) => state.isRetrying === true);
		port.retrying = false;
		port.emitEvent({ type: "auto_retry_end", success: true, attempt: 1 });
		const settled = await latestState(guest, (state) => state.isRetrying === false);
		expect(settled.continueShortcuts).toEqual(["c"]);
	});

	test("a compaction that starts and ends inside one debounce window still sends a settled state", async () => {
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);
		await waitFor(() => guest.frames.find((f) => f.t === "state"));
		const before = guest.frames.filter((f) => f.t === "state").length;

		// The snapshot never changes, but the guest saw the mirrored start event and
		// has only a settled state frame to clear its compaction row.
		port.emitEvent({ type: "auto_compaction_start", reason: "threshold", action: "context-full" });
		port.emitEvent({
			type: "auto_compaction_end",
			action: "context-full",
			result: undefined,
			aborted: false,
			willRetry: false,
		});
		const states = await waitFor(() => {
			const all = guest.frames.filter((f) => f.t === "state");
			return all.length > before ? all : undefined;
		});
		expect(states.at(-1)).toMatchObject({ t: "state", state: { isCompacting: false } });
	});

	test("a retry end that precedes its flag falling is followed by the settled state", async () => {
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);
		await waitFor(() => guest.frames.find((f) => f.t === "state"));

		port.retrying = true;
		port.emitEvent({ type: "auto_retry_end", success: true, attempt: 1 });
		await latestState(guest, (state) => state.isRetrying === true);
		// No further event: the host polls until the flag falls.
		port.retrying = false;
		await latestState(guest, (state) => state.isRetrying === false);
	});

	test("agent_pause and the run's agent_end reach guests as flagged agent_end events", async () => {
		const guest = await connectGuest(adapter.status!.link, "Pia");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		port.emitEvent({ type: "agent_pause", messages: [], yielded: true, awaiting: true });
		port.emitEvent({ type: "agent_end", messages: [] });
		const ends = await waitFor(() => {
			const found = guest.frames.filter((f) => f.t === "event" && f.event.type === "agent_end");
			return found.length === 2 ? found : undefined;
		});
		expect(ends.map((f) => (f.t === "event" ? f.event : null)) as unknown[]).toEqual([
			{
				type: "agent_end",
				messages: [],
				isTerminal: false,
				yielded: true,
				awaitingAsyncWork: true,
			},
			{ type: "agent_end", messages: [], isTerminal: true, yielded: true },
		]);
	});

	test("requestGuestUi → ui-request to guest; ui-response settles; ui-request-end sent", async () => {
		const guest = await connectGuest(adapter.status!.link, "Uli");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		const promise = adapter.requestGuestUi({ kind: "select", title: "Pick", options: ["A", "B"] });
		expect(promise).not.toBeNull();
		const req = await waitFor(() => guest.frames.find((f) => f.t === "ui-request"));
		if (req.t !== "ui-request") throw new Error("expected ui-request frame");
		expect(req.request.kind).toBe("select");
		expect(req.request.title).toBe("Pick");
		expect(typeof req.request.reqId).toBe("number");

		guest.socket.send({ t: "ui-response", reqId: req.request.reqId, value: "B" });
		const result = await promise!;
		expect(result).toEqual({ kind: "answered", value: "B", by: "Uli", peer: expect.any(Number) });
		await waitFor(() =>
			guest.frames.find((f) => f.t === "ui-request-end" && f.reqId === req.request.reqId),
		);
	});

	test("an aborted requestGuestUi ends the guest's dialog and settles unavailable", async () => {
		const guest = await connectGuest(adapter.status!.link, "Uli");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		const controller = new AbortController();
		const promise = adapter.requestGuestUi(
			{ kind: "select", title: "Pick", options: ["A", "B"] },
			controller.signal,
		);
		const req = await waitFor(() => guest.frames.find((f) => f.t === "ui-request"));
		if (req.t !== "ui-request") throw new Error("expected ui-request frame");

		controller.abort();
		expect(await promise!).toEqual({ kind: "unavailable" });
		await waitFor(() =>
			guest.frames.find((f) => f.t === "ui-request-end" && f.reqId === req.request.reqId),
		);
	});

	test("the last writable guest leaving settles a pending dialog unavailable", async () => {
		const guest = await connectGuest(adapter.status!.link, "Uli");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		const promise = adapter.requestGuestUi({ kind: "select", title: "Pick", options: ["A", "B"] });
		await waitFor(() => guest.frames.find((f) => f.t === "ui-request"));
		guest.socket.close();
		expect(await promise!).toEqual({ kind: "unavailable" });
	});

	test("a pending dialog survives one of two writable guests leaving", async () => {
		const leaver = await connectGuest(adapter.status!.link, "Leaver");
		const stayer = await connectGuest(adapter.status!.link, "Stayer");
		guestSockets.push(leaver.socket, stayer.socket);
		await waitForWelcome(leaver);
		await waitForWelcome(stayer);

		const promise = adapter.requestGuestUi({ kind: "select", title: "Pick", options: ["A", "B"] });
		await waitFor(() => leaver.frames.find((f) => f.t === "ui-request"));
		const req = await waitFor(() => stayer.frames.find((f) => f.t === "ui-request"));
		if (req.t !== "ui-request") throw new Error("expected ui-request frame");
		leaver.socket.close();
		await waitFor(() => (adapter.writableGuestCount === 1 ? true : undefined));

		stayer.socket.send({ t: "ui-response", reqId: req.request.reqId, value: "A" });
		expect(await promise!).toMatchObject({ kind: "answered", value: "A", by: "Stayer" });
	});

	test("announceDialogAnswered tells every writable guest except the answerer", async () => {
		const answerer = await connectGuest(adapter.status!.link, "Answerer");
		const other = await connectGuest(adapter.status!.link, "Other");
		guestSockets.push(answerer.socket, other.socket);
		await waitForWelcome(answerer);
		await waitForWelcome(other);

		const promise = adapter.requestGuestUi({ kind: "select", title: "Pick", options: ["A"] });
		const req = await waitFor(() => answerer.frames.find((f) => f.t === "ui-request"));
		if (req.t !== "ui-request") throw new Error("expected ui-request frame");
		answerer.socket.send({ t: "ui-response", reqId: req.request.reqId, value: "A" });
		const result = await promise!;
		if (result.kind !== "answered") throw new Error("expected an answer");

		adapter.announceDialogAnswered(result.by, result.peer);
		const told = await waitFor(() => other.frames.find((f) => f.t === "error"));
		expect(told).toEqual({ t: "error", message: "Question answered by Answerer" });
		expect(answerer.frames.some((f) => f.t === "error")).toBe(false);
	});

	test("stop sends bye then clears status", async () => {
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		await adapter.stop("bye now");
		// The bye is best-effort (see BYE_GRACE_MS): the adapter contract is
		// the cleared state below, and the reason is asserted when the bye
		// arrives.
		const bye = await waitFor(() => guest.frames.find((f) => f.t === "bye"), BYE_GRACE_MS).catch(
			() => undefined,
		);
		if (bye && bye.t === "bye") expect(bye.reason).toBe("bye now");

		expect(adapter.status).toBeNull();
		expect(adapter.isLive).toBe(false);
		expect(statuses.at(-1)).toBeNull();
		// Teardown cleared the single onEntryAppended slot.
		expect(port.entryAppendedCb).toBeNull();
	});

	test("session switched: changed sessionId stops the adapter with bye 'session switched'", async () => {
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		port.sessionId = "session-2";
		// The next broadcast hits the session-switch guard.
		port.emitEvent({ type: "notice", level: "info", message: "nudge" });
		// Same best-effort bye as stop() (see BYE_GRACE_MS); the guarantees
		// are the notice and the cleared status below.
		const bye = await waitFor(() => guest.frames.find((f) => f.t === "bye"), BYE_GRACE_MS).catch(
			() => undefined,
		);
		if (bye && bye.t === "bye") expect(bye.reason).toBe("session switched");
		expect(
			port.notices.some(
				(n) => n.message === "Collab ended: session switched" && n.level === "warning",
			),
		).toBe(true);
		expect(adapter.status).toBeNull();
	});

	test("fetch-transcript: missing file, incremental read, trim-to-newline, and oversized entry", async () => {
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		// Unknown agent → terminal "no transcript available".
		guest.socket.send({ t: "fetch-transcript", reqId: 1, agentId: "none", fromByte: 0 });
		const missing = await waitFor(() =>
			guest.frames.find((f) => f.t === "transcript" && f.reqId === 1),
		);
		if (missing.t !== "transcript") throw new Error("expected transcript frame");
		expect(missing.error).toBe("no transcript available");
		expect(missing.newSize).toBe(0);

		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "collab-host-test-"));
		try {
			// Small file: full text, newSize = size; re-fetch at EOF returns empty.
			const small = path.join(dir, "small.jsonl");
			await fs.writeFile(small, "line1\nline2\n");
			port.transcriptFiles.set("main", small);
			guest.socket.send({ t: "fetch-transcript", reqId: 2, agentId: "main", fromByte: 0 });
			const full = await waitFor(() =>
				guest.frames.find((f) => f.t === "transcript" && f.reqId === 2),
			);
			if (full.t !== "transcript") throw new Error("expected transcript frame");
			expect(full.text).toBe("line1\nline2\n");
			expect(full.newSize).toBe(12);
			expect(full.error).toBeUndefined();
			guest.socket.send({ t: "fetch-transcript", reqId: 3, agentId: "main", fromByte: 12 });
			const eof = await waitFor(() =>
				guest.frames.find((f) => f.t === "transcript" && f.reqId === 3),
			);
			if (eof.t !== "transcript") throw new Error("expected transcript frame");
			expect(eof.text).toBe("");
			expect(eof.newSize).toBe(12);

			// File larger than the read cap with a complete first line: reply is
			// trimmed to the last newline and newSize advances by the trimmed bytes.
			const trimmed = path.join(dir, "trimmed.jsonl");
			await fs.writeFile(trimmed, `line1\n${"y".repeat(TRANSCRIPT_READ_CAP)}`);
			port.transcriptFiles.set("trim", trimmed);
			guest.socket.send({ t: "fetch-transcript", reqId: 4, agentId: "trim", fromByte: 0 });
			const tr = await waitFor(() =>
				guest.frames.find((f) => f.t === "transcript" && f.reqId === 4),
			);
			if (tr.t !== "transcript") throw new Error("expected transcript frame");
			expect(tr.text).toBe("line1\n");
			expect(tr.newSize).toBe(6);
			expect(tr.error).toBeUndefined();

			// Single line larger than the cap with no newline in the read window:
			// terminal TRANSCRIPT_ENTRY_TOO_LARGE_ERROR.
			const huge = path.join(dir, "huge.jsonl");
			await fs.writeFile(huge, `${"x".repeat(TRANSCRIPT_READ_CAP + 100)}\n`);
			port.transcriptFiles.set("huge", huge);
			guest.socket.send({ t: "fetch-transcript", reqId: 5, agentId: "huge", fromByte: 0 });
			const over = await waitFor(() =>
				guest.frames.find((f) => f.t === "transcript" && f.reqId === 5),
			);
			if (over.t !== "transcript") throw new Error("expected transcript frame");
			expect(over.error).toBe(
				`transcript entry exceeds transcript fetch cap (${TRANSCRIPT_READ_CAP} bytes)`,
			);
			expect(over.text).toBe("");
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	test("fetch-transcript names the file it read and restarts a guest whose transcript was rewritten", async () => {
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);
		const fetchTranscript = async (
			reqId: number,
			fromByte: number,
			cursor: { atRecordStart?: true; file?: TranscriptFileIdentity } = {},
		) => {
			guest.socket.send({ t: "fetch-transcript", reqId, agentId: "main", fromByte, ...cursor });
			const reply = await waitFor(() =>
				guest.frames.find((f) => f.t === "transcript" && f.reqId === reqId),
			);
			if (reply.t !== "transcript") throw new Error("expected transcript frame");
			return reply;
		};
		const file = path.join(tempDir("collab-host-transcript-"), "main.jsonl");
		await fs.writeFile(file, "line1\nline2\n");
		port.transcriptFiles.set("main", file);

		const first = await fetchTranscript(1, 0);
		expect(first).toMatchObject({ text: "line1\nline2\n", newSize: 12 });
		const identity = first.file;
		expect(identity?.ino).toBeDefined();

		// An append keeps the file, and a record still ends at the cursor.
		await fs.appendFile(file, "line3\n");
		const appended = await fetchTranscript(2, 12, { atRecordStart: true, file: identity });
		expect(appended).toMatchObject({ text: "line3\n", newSize: 18, file: identity });

		// Rewritten in place: no record ends at the cursor any more, so the guest starts over.
		await fs.writeFile(file, "rewritten-record\n");
		const misaligned = await fetchTranscript(3, 6, { atRecordStart: true, file: identity });
		expect(misaligned).toMatchObject({ text: "", newSize: 0 });
		expect(misaligned.file).toBeUndefined();

		// Replaced by a rename: another file, so the guest starts over even where a record ends at its cursor.
		const replacement = `${file}.next`;
		await fs.writeFile(replacement, "line1\nother\n");
		await fs.rename(replacement, file);
		const replaced = await fetchTranscript(4, 6, { atRecordStart: true, file: identity });
		expect(replaced).toMatchObject({ text: "", newSize: 0 });
		expect(replaced.file).toBeUndefined();

		const restarted = await fetchTranscript(5, 0);
		expect(restarted.text).toBe("line1\nother\n");
		expect(restarted.file).toBeDefined();
		expect(restarted.file).not.toEqual(identity);
	});

	test("a dialog too large to share stays local with a warning, and guests never see it", async () => {
		const guest = await connectGuest(adapter.status!.link, "Uli");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		const huge = "x".repeat(MAX_REPLICATED_PAYLOAD_BYTES);
		expect(
			adapter.requestGuestUi({ kind: "select", title: `${huge}x`, options: ["A"] }),
		).toBeNull();
		// Measured on the encoded frame: a short title with oversized options is refused too.
		expect(adapter.requestGuestUi({ kind: "select", title: "Pick", options: [huge] })).toBeNull();
		expect(
			port.notices.filter(
				(n) =>
					n.level === "warning" &&
					n.message === "Prompt too large to share with collab guests; answer it here.",
			),
		).toHaveLength(2);

		const promise = adapter.requestGuestUi({ kind: "select", title: "Small", options: ["A"] });
		const req = await waitFor(() => guest.frames.find((f) => f.t === "ui-request"));
		if (req.t !== "ui-request") throw new Error("expected ui-request frame");
		expect(req.request.title).toBe("Small");
		expect(guest.frames.filter((f) => f.t === "ui-request")).toHaveLength(1);
		guest.socket.send({ t: "ui-response", reqId: req.request.reqId, value: "A" });
		expect(await promise!).toMatchObject({ kind: "answered", value: "A" });
	});

	test("agent-cmd routes to the port; read-only peers are rejected", async () => {
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		guest.socket.send({ t: "agent-cmd", cmd: "chat", agentId: "sub-1", text: "hello sub" });
		await waitFor(() => port.agentCmds[0]);
		expect(port.agentCmds[0]).toEqual({ cmd: "chat", agentId: "sub-1", text: "hello sub" });

		guest.socket.send({ t: "agent-cmd", cmd: "kill", agentId: "main" });
		await waitFor(() => port.agentCmds[1]);
		expect(port.agentCmds[1]).toEqual({ cmd: "kill", agentId: "main", text: undefined });

		const viewer = await connectGuest(adapter.status!.viewLink, "Viewer");
		guestSockets.push(viewer.socket);
		await waitForWelcome(viewer);
		viewer.socket.send({ t: "agent-cmd", cmd: "revive", agentId: "sub-1" });
		const err = await waitFor(() => viewer.frames.find((f) => f.t === "error"));
		if (err.t !== "error") throw new Error("expected error frame");
		expect(err.message).toBe("agent control is disabled on a read-only link");
		expect(port.agentCmds).toHaveLength(2);
	});

	/** Assistant message carrying `text` so far, in the shape the host replicates for a streaming update. */
	function assistantMessage(text: string) {
		return { role: "assistant", content: [{ type: "text", text }], timestamp: 0 };
	}

	function streamEvent(type: "message_start" | "message_update" | "message_end", text: string) {
		return { type, message: assistantMessage(text) } as unknown as AgentSessionEvent;
	}

	function streamedTexts(frames: CollabFrame[]): string[] {
		const texts: string[] = [];
		for (const frame of frames) {
			if (frame.t !== "event" || frame.event.type !== "message_update") continue;
			const message = frame.event.message as unknown as { content: { text: string }[] };
			texts.push(message.content[0]!.text);
		}
		return texts;
	}

	test("a long streamed answer coalesces message_update frames instead of overflowing the send backlog", async () => {
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		// Emitted synchronously, faster than the socket can seal and write: without
		// coalescing the queue passes its cap and the room ends for every guest.
		port.emitEvent(streamEvent("message_start", ""));
		for (let i = 0; i < 400; i++) port.emitEvent(streamEvent("message_update", `A ${i}`));
		port.emitEvent(streamEvent("message_start", ""));
		for (let i = 0; i < 400; i++) port.emitEvent(streamEvent("message_update", `B ${i}`));
		port.emitEvent(streamEvent("message_end", "B 399"));

		// message_end is never coalesced, so it arrives after every surviving update.
		await waitFor(() =>
			guest.frames.find((f) => f.t === "event" && f.event.type === "message_end"),
		);
		expect(adapter.isLive).toBe(true);
		expect(port.notices.filter((n) => n.level === "warning")).toEqual([]);
		const texts = streamedTexts(guest.frames);
		expect(texts.length).toBeLessThan(800);
		// The newest state of each message survives; one message's last update is
		// never superseded by the next message's.
		expect(texts).toContain("A 399");
		expect(texts.at(-1)).toBe("B 399");
	});

	test("a frame from a guest after the session moved on ends the room instead of acting on the new session", async () => {
		const guest = await connectGuest(adapter.status!.link, "Eve");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		port.sessionId = "session-2";
		guest.socket.send({ t: "prompt", text: "meant for the old session" });
		await waitFor(() => (adapter.status === null ? true : undefined));
		expect(port.prompts).toHaveLength(0);
		expect(
			port.notices.some(
				(n) => n.message === "Collab ended: session switched" && n.level === "warning",
			),
		).toBe(true);
	});

	test("a retained dialog survives a relay reconnect; the writer rejoins, answers, and a late answer is acknowledged", async () => {
		const guest = await connectGuest(adapter.status!.link, "Uli");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		const promise = adapter.requestGuestUi(
			{ kind: "select", title: "Pick", options: ["A", "B"] },
			undefined,
			{ retainOnReconnect: true },
		);
		if (!promise) throw new Error("expected a pending dialog");
		let settled: unknown;
		void promise.then((result) => {
			settled = result;
		});
		const req = await waitFor(() => guest.frames.find((f) => f.t === "ui-request"));
		if (req.t !== "ui-request") throw new Error("expected ui-request frame");

		relay.dropHosts();
		// The reconnect lands in a new room: every old peer id is forgotten.
		await waitFor(() => (adapter.participantCount === 1 ? true : undefined), 10_000);
		expect(settled).toBeUndefined();

		// The writer comes back, is welcomed, and is handed the still-open dialog.
		const writeToken = parseLink(adapter.status!.link).writeToken;
		guest.frames.length = 0;
		guest.socket.send({
			t: "hello",
			proto: COLLAB_PROTO,
			name: "Uli",
			writeToken: writeToken ? Buffer.from(writeToken).toString("base64url") : undefined,
		});
		const replayed = await waitFor(() => guest.frames.find((f) => f.t === "ui-request"));
		if (replayed.t !== "ui-request") throw new Error("expected replayed ui-request frame");
		expect(replayed.request.reqId).toBe(req.request.reqId);

		guest.socket.send({ t: "ui-response", reqId: req.request.reqId, value: "B" });
		expect(await promise).toEqual({
			kind: "answered",
			value: "B",
			by: "Uli",
			peer: expect.any(Number),
		});
		await waitFor(() =>
			guest.frames.find((f) => f.t === "ui-request-end" && f.reqId === req.request.reqId),
		);

		// A writer that reconnected after the end resends its answer; it must not wait forever.
		guest.frames.length = 0;
		guest.socket.send({ t: "ui-response", reqId: req.request.reqId, value: "A" });
		await waitFor(() =>
			guest.frames.find((f) => f.t === "ui-request-end" && f.reqId === req.request.reqId),
		);
	});

	test("a dialog that does not opt in settles unavailable on a relay reconnect, and old peer ids lose their permissions", async () => {
		const guest = await connectGuest(adapter.status!.link, "Uli");
		guestSockets.push(guest.socket);
		await waitForWelcome(guest);

		const promise = adapter.requestGuestUi({ kind: "select", title: "Pick", options: ["A", "B"] });
		if (!promise) throw new Error("expected a pending dialog");
		await waitFor(() => guest.frames.find((f) => f.t === "ui-request"));

		relay.dropHosts();
		expect(await promise).toEqual({ kind: "unavailable" });

		// The relay reissues peer ids; the guest's old id must not keep its write
		// permission. The host no longer counts it as joined, so it is told to rejoin.
		guest.socket.send({ t: "prompt", text: "from a stale identity" });
		expect(await resyncError(guest)).toEqual(RESYNC_ERROR);
		expect(port.prompts).toHaveLength(0);
	});
});

describe("CollabHostAdapter access, browser links, and guest names", () => {
	let relay: StubRelay;
	let port: FakePort;
	let adapter: CollabHostAdapter | undefined;
	const guestSockets: CollabSocket[] = [];

	beforeEach(() => {
		relay = createStubRelay();
		port = new FakePort();
	});

	afterEach(async () => {
		if (adapter) await adapter.stop("test teardown");
		adapter = undefined;
		for (const socket of guestSockets) socket.close();
		guestSockets.length = 0;
		relay.dispose();
	});

	test("view access mints no write token: the read link is the only link", async () => {
		adapter = new CollabHostAdapter(port, { hostName: "TestHost" });
		await adapter.start(`ws://127.0.0.1:${relay.server.port}`, "view");
		const status = adapter.status;
		if (!status) throw new Error("status null after start");
		expect(status.access).toBe("view");
		expect(status.link).toBe(status.viewLink);
		expect(parseLink(status.link).writeToken).toBeUndefined();
	});

	test("control access keeps a distinct write link", async () => {
		adapter = new CollabHostAdapter(port, { hostName: "TestHost" });
		await adapter.start(`ws://127.0.0.1:${relay.server.port}`, "control");
		const status = adapter.status;
		if (!status) throw new Error("status null after start");
		expect(status.access).toBe("control");
		expect(status.link).not.toBe(status.viewLink);
		expect(parseLink(status.link).writeToken).toBeDefined();
	});

	test("browser links appear only when the adapter has a webUrl", async () => {
		adapter = new CollabHostAdapter(port, { hostName: "TestHost" });
		await adapter.start(`ws://127.0.0.1:${relay.server.port}`);
		expect(adapter.status?.browserLink).toBeUndefined();
		expect(adapter.status?.browserViewLink).toBeUndefined();
		await adapter.stop("no webUrl");
		adapter = undefined;

		adapter = new CollabHostAdapter(port, {
			hostName: "TestHost",
			webUrl: "https://web.example.com",
		});
		await adapter.start(`ws://127.0.0.1:${relay.server.port}`, "control");
		const status = adapter.status;
		if (!status) throw new Error("status null after start");
		expect(status.browserLink?.startsWith("https://web.example.com")).toBe(true);
		expect(status.browserViewLink?.startsWith("https://web.example.com")).toBe(true);
		expect(status.browserViewLink).not.toBe(status.browserLink);
	});

	test("a repeated guest name gets a numeric suffix, and a guest named like the host is suffixed too", async () => {
		adapter = new CollabHostAdapter(port, { hostName: "TestHost" });
		await adapter.start(`ws://127.0.0.1:${relay.server.port}`);
		const link = adapter.status!.link;
		const first = await connectGuest(link, "Ann");
		const second = await connectGuest(link, "Ann");
		const host = await connectGuest(link, "TestHost");
		guestSockets.push(first.socket, second.socket, host.socket);
		await waitForWelcome(first);
		await waitForWelcome(second);
		await waitForWelcome(host);
		await waitFor(() => (adapter!.participantCount === 4 ? true : undefined));
		expect(adapter.participants.map((p) => p.name).sort()).toEqual(
			["Ann", "Ann (2)", "TestHost", "TestHost (2)"].sort(),
		);
	});
});
