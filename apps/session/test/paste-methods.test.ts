import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveLocalRoot } from "@oh-my-pi/pi-coding-agent/internal-urls/local-root";
import { cleanupTempDirs, tempDir } from "#lib/testkit/temp-dir.testkit";
import { createPasteMethods } from "../paste-methods";
import type { SessionEntry } from "../session-entry";

afterAll(cleanupTempDirs);

function entryFor(artifactsDir: string | null, sessionId = "sess-1"): SessionEntry {
	return {
		session: {
			sessionManager: { getArtifactsDir: () => artifactsDir, getSessionId: () => sessionId },
		},
	} as unknown as SessionEntry;
}

const savePasteFile = createPasteMethods().savePasteFile;

describe("savePasteFile", () => {
	test("writes the text where the read tool's local:// resolver looks and answers the reference", async () => {
		const artifacts = tempDir("omp-paste-");
		const entry = entryFor(artifacts);
		const reply = await savePasteFile(entry, ["line 1\nline 2\n"]);
		expect(reply).toEqual({ url: "local://paste-1.md" });
		const root = resolveLocalRoot({
			getArtifactsDir: () => artifacts,
			getSessionId: () => "sess-1",
		});
		expect(readFileSync(join(root, "paste-1.md"), "utf8")).toBe("line 1\nline 2\n");
	});

	test("picks the next free name and never overwrites an earlier paste", async () => {
		const artifacts = tempDir("omp-paste-");
		const entry = entryFor(artifacts);
		expect(await savePasteFile(entry, ["first"])).toEqual({ url: "local://paste-1.md" });
		expect(await savePasteFile(entry, ["second"])).toEqual({ url: "local://paste-2.md" });
		const root = resolveLocalRoot({
			getArtifactsDir: () => artifacts,
			getSessionId: () => "sess-1",
		});
		expect(readFileSync(join(root, "paste-1.md"), "utf8")).toBe("first");
		expect(readFileSync(join(root, "paste-2.md"), "utf8")).toBe("second");
	});

	test("concurrent saves land in distinct files", async () => {
		const entry = entryFor(tempDir("omp-paste-"));
		const replies = (await Promise.all(
			["a", "b", "c", "d"].map((text) => savePasteFile(entry, [text])),
		)) as Array<{ url: string }>;
		expect(new Set(replies.map((reply) => reply.url)).size).toBe(4);
	});

	test("rejects a call without text and writes nothing", async () => {
		const artifacts = tempDir("omp-paste-");
		await expect(savePasteFile(entryFor(artifacts), [])).rejects.toThrow(
			"expected the pasted text",
		);
		await expect(savePasteFile(entryFor(artifacts), [""])).rejects.toThrow(
			"expected the pasted text",
		);
		const root = resolveLocalRoot({
			getArtifactsDir: () => artifacts,
			getSessionId: () => "sess-1",
		});
		expect(existsSync(join(root, "paste-1.md"))).toBe(false);
	});
});
