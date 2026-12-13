import { describe, expect, test } from "bun:test";
import type { ImageArg } from "#lib/wire/protocol";
import {
	createWireRefTable,
	inlineImageIndexes,
	observeWireRef,
	resolveWireRef,
	type WireRefEntry,
} from "../../chat/wire-refs";
import { splitWireRefText, wireRefChipLabel, wireRefChipTitle } from "../../text/wire-ref-chips";
import { userRichSegments } from "../../chat/user-rich-text";

function imageData(data: string, mimeType = "image/png"): ImageArg {
	return { type: "image", data, mimeType };
}

function user(over: Record<string, unknown>): Record<string, unknown> {
	return { role: "user", content: [], timestamp: 1000, ...over };
}

function attachedImage(index: number, ref?: number, path = `/tmp/shot-${index}.png`) {
	return {
		role: "custom",
		customType: "image-attachment",
		attribution: "user",
		display: false,
		details: { index, path, ...(ref !== undefined ? { ref } : {}) },
	};
}

describe("observeWireRef", () => {
	test("maps an authored image atom by its bound ref and its local index", () => {
		const table = createWireRefTable();
		observeWireRef(
			table,
			user({
				content: [{ type: "text", text: "" }, imageData("AAAA")],
				richText: [{ type: "image", n: 1, ref: 3, dims: { w: 640, h: 360 } }],
			}),
		);
		expect(resolveWireRef(table, "IMG", 3)).toMatchObject({
			kind: "IMG",
			n: 3,
			token: "$$IMG3$$",
			dims: { w: 640, h: 360 },
		});
		expect(resolveWireRef(table, "IMG", 3)?.image?.data).toBe("AAAA");
		// The SDK resolver also aliases the image's local index, for a prompt that embedded it no other way.
		expect(resolveWireRef(table, "IMG", 1)?.image?.data).toBe("AAAA");
	});

	test("maps a web prompt's image through its attachment notice details.ref", () => {
		const table = createWireRefTable();
		observeWireRef(table, attachedImage(1, 4));
		observeWireRef(
			table,
			user({
				content: [{ type: "text", text: "look" }, imageData("BBBB")],
			}),
		);
		const entry = resolveWireRef(table, "IMG", 4);
		expect(entry?.image?.data).toBe("BBBB");
		expect(entry?.path).toBe("/tmp/shot-1.png");
	});

	test("an assistant message ends the notice window", () => {
		const table = createWireRefTable();
		observeWireRef(table, attachedImage(1, 9));
		observeWireRef(table, { role: "assistant", content: [] });
		observeWireRef(
			table,
			user({
				content: [{ type: "text", text: "" }, imageData("CCCC")],
			}),
		);
		expect(resolveWireRef(table, "IMG", 9)).toBeUndefined();
		expect(resolveWireRef(table, "IMG", 1)?.image?.data).toBe("CCCC");
	});

	test("maps wrapped pastes and tagged models, and leaves unwrapped pastes as text", () => {
		const table = createWireRefTable();
		observeWireRef(
			table,
			user({
				content: "log line",
				richText: [
					"see ",
					{ type: "paste", n: 1, ref: 2, wrapped: true, content: ["line one\n", "line two"] },
					{ type: "paste", n: 2, ref: 3, wrapped: false, content: "inline text" },
					{
						type: "model",
						selector: "anthropic/claude-sonnet-4-5",
						name: "Sonnet",
						agent: "m1",
					},
				],
			}),
		);
		expect(resolveWireRef(table, "ATT", 2)?.paste).toEqual({
			text: "line one\nline two",
			lines: 2,
			truncated: false,
		});
		expect(resolveWireRef(table, "ATT", 3)).toBeUndefined();
		expect(resolveWireRef(table, "MDL", 1)?.model).toEqual({
			name: "Sonnet",
			selector: "anthropic/claude-sonnet-4-5",
			agent: "m1",
		});
	});

	test("maps a user skill prompt's args-rich text", () => {
		const table = createWireRefTable();
		observeWireRef(table, {
			role: "custom",
			customType: "skill-prompt",
			attribution: "user",
			content: "",
			details: {
				richText: [{ type: "image", n: 1, ref: 5, link: "/tmp/diagram.png" }],
			},
		});
		expect(resolveWireRef(table, "IMG", 5)?.path).toBe("/tmp/diagram.png");
	});

	test("a video notice numbers a video atom", () => {
		const table = createWireRefTable();
		observeWireRef(table, {
			role: "custom",
			customType: "video-attachment",
			details: { index: 1, ref: 2, path: "/tmp/clip.mp4" },
		});
		observeWireRef(
			table,
			user({
				content: [{ type: "text", text: "" }, imageData("VVVV")],
			}),
		);
		expect(resolveWireRef(table, "VID", 2)?.path).toBe("/tmp/clip.mp4");
		expect(resolveWireRef(table, "VID", 2)?.image?.data).toBe("VVVV");
	});
});

describe("splitWireRefText", () => {
	test("splits text and citations in order", () => {
		expect(splitWireRefText("a $$IMG1$$ b $$ATT2$$")).toEqual([
			{ type: "text", text: "a " },
			{ type: "ref", reference: "IMG", n: 1, token: "$$IMG1$$" },
			{ type: "text", text: " b " },
			{ type: "ref", reference: "ATT", n: 2, token: "$$ATT2$$" },
		]);
	});

	test("adjacent citations and edge tokens split without empty text runs", () => {
		expect(splitWireRefText("$$MDL12$$$$ATT3$$")).toEqual([
			{ type: "ref", reference: "MDL", n: 12, token: "$$MDL12$$" },
			{ type: "ref", reference: "ATT", n: 3, token: "$$ATT3$$" },
		]);
		expect(splitWireRefText("$$IMG1$$ tail")).toEqual([
			{ type: "ref", reference: "IMG", n: 1, token: "$$IMG1$$" },
			{ type: "text", text: " tail" },
		]);
	});

	test("malformed and secret placeholders stay ordinary text", () => {
		const text = "$$IMG0$$ $$SEC1$$ $$img1$$ $$ATT01$$ $$VID$$";
		expect(splitWireRefText(text)).toEqual([{ type: "text", text }]);
	});
});

describe("chip labels", () => {
	test("name the kind and number, and carry the path and size in the title", () => {
		const entry: WireRefEntry = {
			kind: "IMG",
			n: 2,
			token: "$$IMG2$$",
			path: "/tmp/shot 2.png",
			dims: { w: 640, h: 360 },
		};
		expect(wireRefChipLabel(entry)).toBe("image #2");
		expect(wireRefChipTitle(entry)).toBe("image #2 · /tmp/shot 2.png · 640x360");
	});

	test("a model chip uses its display name and selector", () => {
		const entry: WireRefEntry = {
			kind: "MDL",
			n: 1,
			token: "$$MDL1$$",
			model: { name: "Sonnet", selector: "anthropic/claude-sonnet-4-5" },
		};
		expect(wireRefChipLabel(entry)).toBe("Sonnet");
		expect(wireRefChipTitle(entry)).toBe("Sonnet · anthropic/claude-sonnet-4-5");
	});

	test("markup in a path stays literal text", () => {
		const entry: WireRefEntry = {
			kind: "IMG",
			n: 1,
			token: "$$IMG1$$",
			path: `<img src=x onerror="alert(1)">`,
		};
		expect(wireRefChipTitle(entry)).toBe(`image #1 · <img src=x onerror="alert(1)">`);
	});
});

describe("userRichSegments", () => {
	test("keeps authored order, merges text and expands unwrapped pastes", () => {
		expect(
			userRichSegments([
				"open ",
				{ type: "md", data: "**bold**" },
				{ type: "paste", n: 1, wrapped: false, content: "one\ntwo" },
				{ type: "image", n: 1, ref: 2 },
				" close",
			]),
		).toEqual([
			{ type: "text", text: "open **bold**one\ntwo" },
			{ type: "atom", atom: { type: "image", n: 1, ref: 2 } },
			{ type: "text", text: " close" },
		]);
	});

	test("keeps a wrapped paste as its own chip", () => {
		const segments = userRichSegments([
			{ type: "paste", n: 1, ref: 1, wrapped: true, content: "kept" },
		]);
		expect(segments).toHaveLength(1);
		expect(segments[0]).toMatchObject({ type: "atom", atom: { type: "paste", n: 1 } });
	});
});

describe("inlineImageIndexes", () => {
	test("covers inline images and unwrapped paste contents, not a closed paste's", () => {
		const indexes = inlineImageIndexes([
			{ type: "image", n: 1 },
			{ type: "video", n: 2 },
			{ type: "paste", n: 1, wrapped: false, content: [{ type: "image", n: 3 }] },
			{
				type: "paste",
				n: 2,
				ref: 1,
				wrapped: true,
				content: [{ type: "image", n: 4 }],
			},
		]);
		expect([...indexes].sort()).toEqual([1, 2, 3]);
	});
});

describe("citation token helpers keep the SDK spelling", () => {
	test("a resolved entry carries the exact token the reply wrote", () => {
		const table = createWireRefTable();
		observeWireRef(
			table,
			user({
				content: "",
				richText: [{ type: "paste", n: 1, ref: 7, wrapped: true, content: "x" }],
			}),
		);
		expect(resolveWireRef(table, "ATT", 7)?.token).toBe("$$ATT7$$");
		expect(resolveWireRef(undefined, "ATT", 7)).toBeUndefined();
	});
});
