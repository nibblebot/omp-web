import { basename, join } from "node:path";
import { isInteractiveDesktop, openBrowser } from "#lib/platform/open-browser";
import { inlineDownloadHeaders, inlineEtag, inlineRefusal } from "../fleet/download-inline";
import { bundleConfig, PREVIEW_PAGE, root, type ViewName, VIEWS } from "./bundle";

/**
 * Design system server for one standalone page, picked by the first argument:
 * `stories` (component stories, `bun run design`) or `demo` (the App view,
 * `bun run demo`). It bundles that page's entry with Bun.build (`bundle.ts`, in
 * memory, nothing written to disk) and serves it with Bun.serve. Components come
 * straight from apps/web; only the page chrome lives here. The bundle is rebuilt
 * on every top-level page load so a refresh shows current sources. Inspector
 * frames (`?embed=`) reuse the current bundle instead. The server answers no
 * fetches beyond the page, its two bundle files and the font files the
 * stylesheet references (`/assets/`), plus the session file route the embed stories load their image and page from
 * (`/ctl/sessions/<id>/download?inline=1`, answered from `fixtures/embeds/`) and the page the demo
 * terminal's dev server address opens in the URL preview pane (`/preview/`): other fixture routes and the fake
 * session run in the page (session.ts), exactly as in the static demo build
 * (`build.ts`). Startup opens the page in the default browser only from an
 * interactive local terminal with a display and no agent/CI marker
 * (`isInteractiveDesktop`), matching `bun run dev` and `omp-web`.
 */
const embedFixtureDir = join(import.meta.dir, "fixtures", "embeds");
const arg = process.argv[2];
if (arg !== "stories" && arg !== "demo") {
	console.error("usage: bun apps/design-system/server.ts <stories|demo>");
	process.exit(2);
}
const viewName: ViewName = arg;
const view = VIEWS[viewName];
const port = Number(process.env[view.portEnv] ?? view.port);

interface Bundle {
	js: Blob;
	css: Blob | null;
	/** Emitted assets (fonts too large for Bun to inline in the CSS), by URL path. */
	assets: Map<string, Blob>;
}

async function build(): Promise<Bundle> {
	const result = await Bun.build(bundleConfig(viewName, "dev"));
	if (!result.success) {
		throw new Error(result.logs.map((log) => String(log)).join("\n") || "bundle failed");
	}
	const js = result.outputs.find((o) => o.kind === "entry-point");
	if (!js) throw new Error("bundle has no entry point output");
	const css = result.outputs.find((o) => o.path.endsWith(".css")) ?? null;
	const assets = new Map<string, Blob>();
	for (const o of result.outputs) {
		if (o.kind === "asset") assets.set(`/assets/${basename(o.path)}`, o);
	}
	return { js, css, assets };
}

let bundle: Promise<Bundle> | null = null;

const server = Bun.serve({
	port,
	async fetch(req) {
		const url = new URL(req.url);
		const { pathname } = url;
		if (pathname === "/") {
			// A top-level page load starts a fresh build; its assets await the same
			// promise. Inspector frames (`?embed=`) reuse the current bundle.
			if (!url.searchParams.has("embed") || bundle === null) {
				bundle = build();
				bundle.catch(() => undefined);
			}
			return new Response(Bun.file(join(root, "index.html")), {
				headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
			});
		}
		if (pathname === "/main.js" || pathname === "/main.css") {
			try {
				bundle ??= build();
				const out = await bundle;
				const blob = pathname === "/main.js" ? out.js : out.css;
				if (!blob) return new Response("not found", { status: 404 });
				return new Response(blob, {
					headers: {
						"content-type":
							pathname === "/main.js"
								? "text/javascript; charset=utf-8"
								: "text/css; charset=utf-8",
						"cache-control": "no-store",
					},
				});
			} catch (err) {
				bundle = null;
				const message = err instanceof Error ? err.message : String(err);
				console.error(message);
				return new Response(message, { status: 500 });
			}
		}
		const embedFile = /^\/ctl\/sessions\/[^/]+\/download$/.test(pathname)
			? url.searchParams.get("path")
			: null;
		if (embedFile !== null) {
			// The fleet's session file route for the embed stories, answered from fixtures with the fleet's own headers and refusals.
			const inline = url.searchParams.get("inline") === "1";
			const refusal = inline ? inlineRefusal(embedFile, req.headers) : null;
			if (refusal !== null)
				return Response.json({ error: refusal.error }, { status: refusal.status });
			const file = Bun.file(join(embedFixtureDir, basename(embedFile)));
			if (!(await file.exists())) return new Response("not found", { status: 404 });
			if (!inline) {
				return new Response(file, {
					headers: {
						"content-type": "application/octet-stream",
						"content-disposition": `attachment; filename="${basename(embedFile)}"`,
					},
				});
			}
			const bytes = new Uint8Array(await file.arrayBuffer());
			const etag = inlineEtag([bytes], bytes.length);
			return new Response(bytes, {
				headers: inlineDownloadHeaders(embedFile, bytes.length, etag) ?? {},
			});
		}
		if (pathname === "/preview/") {
			return new Response(Bun.file(PREVIEW_PAGE), {
				headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
			});
		}
		if (pathname.startsWith("/assets/")) {
			const blob =
				bundle === null ? undefined : (await bundle.catch(() => undefined))?.assets.get(pathname);
			if (!blob) return new Response("not found", { status: 404 });
			return new Response(blob, {
				headers: { "content-type": blob.type, "cache-control": "no-store" },
			});
		}
		return new Response("not found", { status: 404 });
	},
});

const url = `http://localhost:${server.port}/`;
console.log(`design ${viewName}: ${url}`);
if (isInteractiveDesktop()) openBrowser(url, `design ${viewName}`);
