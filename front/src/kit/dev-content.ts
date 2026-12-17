/**
 * Development-only content integration.
 *
 * The front reads content through the one contract it declares in package.json
 * (`contentContract`, copied into every build) and nothing else (src/kit/engine.ts).
 * In the composed Worker the engine is attached in process. In a workspace's development
 * sandbox there is no engine and no database, so the review's content arrives instead as a
 * read-only JSON snapshot supplied by the workspace, outside Git, and this integration turns it
 * into the server-only virtual module `virtual:wh-review-content` that `engineFor()` falls back
 * to in development.
 *
 * Two transports, both development-only:
 *
 *  - WH_REVIEW_SNAPSHOT, the absolute path of the review's JSON snapshot (the Wix workspace
 *    preview). It is read in Node each time the module is loaded and inlined into the dev module
 *    graph, so the dev runtime (workerd or Node, depending on the adapter) never touches the
 *    filesystem and nothing is reachable over HTTP. The module is served to the browser by Vite's
 *    module URL, so the dev server refuses that URL; without that, the whole snapshot would be
 *    one request away.
 *  - WH_PLATFORM_CONTENT_URL, the platform content route to ask (with WH_PLATFORM_SITE_ID and
 *    WH_PLATFORM_SITE_REPO). The platform company's dev server renders against the site's own
 *    EmDash content through the tenant gateway, which asserts the tenant and site; the container
 *    holds no CMS token. Each content call is forwarded over HTTP, so edits in the CMS show on
 *    the next reload.
 *
 * A platform URL wins when both are set: its server renders the live site's own published content.
 *
 * The workspace starts this server and freezes the review's content afterwards, so the snapshot
 * usually arrives late: the path is watched, and a snapshot that appears or changes is read on
 * the next request instead of only at start-up.
 *
 * A production build never imports this file: astro.config.mjs registers it, it no-ops unless
 * `astro dev` is the command, and no snapshot means no fixture, no reader and no fallback.
 * Imported only by astro.config.mjs; never by page, layout, component or kit code.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import type { AstroIntegration } from "astro";

const VIRTUAL = "virtual:wh-review-content";
const RESOLVED = `\0${VIRTUAL}`;

/**
 * The answers of the contract this front declares (package.json `contentContract`; served by
 * site/src/pages/wh-content-v1.ts): `site` (settings and the
 * requested menus, "all" being every menu), `entry` (one entry of a collection by slug),
 * `entries` (a collection, optionally limited and ordered by published_at), and 400 for anything
 * else. Response shapes are the contract's: { settings, menus }, { entry }, { entries }.
 */
const READER = `
const json = (body, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const plain = (entry) => (entry ? { id: entry.id, data: JSON.parse(JSON.stringify(entry.data)) } : null);
export default async function engine(request) {
	const call = await request.json();
	switch (call.fn) {
		case "site": {
			const wanted = call.args?.menus ?? [];
			const menus = fixture.menus ?? {};
			const names = wanted === "all" ? Object.keys(menus) : wanted;
			return json({ settings: JSON.parse(JSON.stringify(fixture.settings ?? {})), menus: Object.fromEntries(names.map((name) => [name, menus[name] ?? null])) });
		}
		case "entry": {
			const entries = fixture.entries?.[call.args.collection] ?? [];
			return json({ entry: plain(entries.find((entry) => entry?.data?.slug === call.args.slug) ?? null) });
		}
		case "entries": {
			const list = [...(fixture.entries?.[call.args.collection] ?? [])];
			const order = call.args.order ?? call.args.orderBy?.published_at ?? "desc";
			list.sort((a, b) => String(a?.data?.published_at ?? "").localeCompare(String(b?.data?.published_at ?? "")) * (order === "asc" ? 1 : -1));
			return json({ entries: list.slice(0, call.args.limit ?? list.length).map(plain) });
		}
		default:
			return json({ error: "unknown function" }, 400);
	}
}
`;

/** A dev server with no snapshot still boots; its first content read says why it cannot answer. */
const UNCONFIGURED = `
export default async function engine() {
	throw new Error("The development content reader has no content source: set WH_REVIEW_SNAPSHOT to the review's JSON snapshot or WH_PLATFORM_CONTENT_URL to the platform content route before starting the dev server.");
}
`;

/**
 * The development reader that asks the platform content route for each content-v1 call.
 *
 * The route is reached through the tenant gateway, which asserts this tenant and the site; the
 * module carries only the non-secret site id and repository the request is pinned to. Nothing is
 * cached here: the route reads the site's published EmDash content, so a CMS edit or a fresh
 * reload is answered on the next call.
 */
export function platformSource(input: { url: string; siteId: string; repository: string }): string {
	return `/* WH_DEV_PLATFORM_MARKER */
const url = ${JSON.stringify(input.url)};
const siteId = ${JSON.stringify(input.siteId)};
const repository = ${JSON.stringify(input.repository)};
export default async function engine(request) {
	const call = await request.json();
	const response = await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json" },
		body: JSON.stringify({ siteId, repository, fn: call?.fn, args: call?.args ?? {} }),
	});
	if (!response.ok) {
		const detail = (await response.text().catch(() => "")).slice(0, 300);
		throw new Error(\`content v1 \${call?.fn ?? "?"}: \${response.status} \${detail}\`);
	}
	return response;
}
`;
}

/**
 * A snapshot that cannot be read yet (the workspace writes content after it starts the server)
 * still has to boot and still has to say why in one sentence, so the reader is served with the
 * sentence rather than the module load failing: a request sees the reason, not a stack trace.
 */
const FAILURE = (message: string) => `
const message = ${JSON.stringify(message)};
export default async function engine() {
	const error = new Error(message);
	error.stack = message;
	throw error;
}
`;

/** Read and parse the review's snapshot, naming the path in the one sentence a failure shows. */
function readSnapshot(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
		const reason = code === "ENOENT" ? "the file does not exist yet (ENOENT: no such file or directory)" : error instanceof Error ? error.message : String(error);
		throw new Error(`The development content reader cannot read the review snapshot at ${path}: ${reason}`);
	}
}

function fixtureSource(snapshot: unknown): string {
	return `/* WH_DEV_FIXTURE_MARKER */\nconst fixture = ${JSON.stringify(snapshot)};\n${READER}`;
}

/**
 * The paths a development server refuses before anything else can answer them.
 *
 * A review is drawn by an `astro dev` whose root *is* the revision's own snapshot, and the review's
 * content is written to `.review/content.json` inside that root. Vite serves a file under its root
 * by URL when it is asked for one, and nothing in its defaults treats a dot directory as private.
 * So the dev server is the one process standing between the snapshot on disk and any HTTP client
 * that can reach the port, and this is where that process says no: the review is the owner's
 * unpublished words, and a request for it is a request for a file, never for a page.
 *
 * The rule is by *segment*, because `/blog/.env` is the same leak as `/.env`; on every decoded form
 * of the path, because `/%2e%65nv` is the same request as `/.env`; and it covers `node_modules`
 * (dependency source and manifests, which never belong to a rendered page) and a Windows-style
 * path (`\` separators, a drive letter), which no route serves and some clients send.
 *
 * One `node_modules` path is not refused: Vite's pre-bundled dependency output,
 * `/node_modules/.vite/deps/…`. The browser is *meant* to fetch it — `src/designs/_shared/
 * motion-kit.ts` imports `gsap` and `lenis` and Vite rewrites those imports to those URLs — and it
 * is generated code, not the snapshot's own files. Refusing it took the animation off a review of a
 * design that uses motion (measured). The allowance is exactly that prefix: `node_modules` anywhere
 * else, a `.vite` path outside `deps`, and the `deps` directory itself are all still refused.
 *
 * It lives in this file rather than beside it because `astro.config.mjs` imports this one, and a
 * second local module in the config's own graph makes Astro load the config through Vite's module
 * runner — which is closed by the time `astro:build:done` runs, so the content-contract hook's
 * `import("node:fs/promises")` then fails and the build exits non-zero. It imports nothing, so the
 * unit test beside the check script holds the same predicate the server applies, not a copy.
 */

/** Every form of a URL path, decoded as far as it will go: an encoded dot is still a dot. */
function forms(path: string): string[] | null {
	const seen = [path];
	let current = path;
	for (let round = 0; round < 3; round += 1) {
		let next: string;
		try {
			next = decodeURIComponent(current);
		} catch {
			// A path that cannot be decoded cannot be shown to be safe, and is refused as such.
			return null;
		}
		if (seen.includes(next)) break;
		seen.push(next);
		current = next;
	}
	return seen;
}

/**
 * A path's segments, with Vite's pre-bundled dependency output taken out: the one dot-led
 * `node_modules` path the browser is meant to fetch, and the reason this rule cannot simply refuse
 * every dot-led segment. A `node_modules` segment must be followed by `.vite`, then `deps`, then a
 * file for that to apply; anything else keeps its segments and is refused below.
 */
function segmentsOutsideViteDeps(form: string): string[] {
	/* `public/.well-known/` is a path a site really serves — `security.txt`, the app-association
	   files a phone reads — so a leading `.well-known` is a route, not one of the snapshot's own
	   dotfiles. Only the leading one, and only that name: a dot-led segment anywhere else is still
	   the review, the clone or an environment file. */
	const route = form.replace(/^\/?\.well-known(?=\/|$)/, "");
	const segments = route.split("/");
	const kept: string[] = [];
	for (let index = 0; index < segments.length; index += 1) {
		const bundled =
			segments[index] === "node_modules" && segments[index + 1] === ".vite" && segments[index + 2] === "deps" && (segments[index + 3] ?? "") !== "";
		if (bundled) {
			index += 2;
			continue;
		}
		kept.push(segments[index]!);
	}
	return kept;
}

/**
 * One filesystem root a `/@fs/` module URL may name, and which bookkeeping rules apply inside it.
 *
 * `snapshot` is the revision snapshot (or the working checkout); `deps_node_modules` is the
 * snapshot's resolved dependency tree; `deps_root` is the tenant's `agent-node-modules` directory
 * when the dependency tree is a sibling of the snapshots. These mirror the workspace's own preview
 * boundary (`_allowed_fs_roots` / `_dependency_relative_refused`): the browser needs Vite's module
 * graph through `/@fs/`, and a review's own `.review`, `.git` or dependency bookkeeping must stay
 * refused even when it lives beneath an allowed root.
 */
export type PreviewRoot = { path: string; kind: "snapshot" | "deps_root" | "deps_node_modules" };

const BOOKKEEPING_NAMES = new Set([".review", ".git", ".astro", ".wix", ".wrangler", ".cache", "_live", "revision.json"]);

function reservedSegment(segment: string): boolean {
	return BOOKKEEPING_NAMES.has(segment) || segment.startsWith(".env") || segment.endsWith(".log");
}

/** The roots this dev server may serve `/@fs/` URLs from, derived from its own working tree. */
export function devPreviewRoots(base: string = process.cwd()): PreviewRoot[] {
	const roots: PreviewRoot[] = [];
	const seen = new Set<string>();
	const add = (path: string, kind: PreviewRoot["kind"]) => {
		const normalized = resolve(path).replace(/\/+$/, "");
		if (!normalized || normalized === "/" || seen.has(normalized)) return;
		seen.add(normalized);
		roots.push({ path: normalized, kind });
	};
	add(base, "snapshot");
	try {
		add(realpathSync(base), "snapshot");
	} catch {
		// A base that does not exist has no resolved spelling; the lexical root still applies.
	}
	const modules = resolve(base, "node_modules");
	if (existsSync(modules)) {
		let real = modules;
		try {
			real = realpathSync(modules);
		} catch {
			// Keep the lexical path if the link cannot be resolved.
		}
		add(modules, "deps_node_modules");
		if (real !== modules) add(real, "deps_node_modules");
		/* The tenant's dependency directory is a sibling of `agent-revisions`, never an arbitrary
		   parent such as a home directory: only that named directory is added as a root. */
		const parent = dirname(real);
		if (basename(parent) === "agent-node-modules" && parent !== "/" && !parent.startsWith(resolve(base) + "/")) {
			add(parent, "deps_root");
			try {
				add(realpathSync(parent), "deps_root");
			} catch {
				// The real node_modules path above already grants the dependency files.
			}
		}
	}
	return roots.sort((left, right) => right.path.length - left.path.length);
}

function insideRoot(path: string, root: string): boolean {
	return path === root || path.startsWith(`${root}/`);
}

/** Whether the relative path inside an allowed root is still a refused bookkeeping/dot path. */
function refusesRootRelative(relative: string, kind: PreviewRoot["kind"]): boolean {
	const parts = relative ? relative.split("/") : [];
	let index = 0;
	let inDependencies = kind === "deps_node_modules";
	if (kind === "snapshot") {
		if (parts[0] === "node_modules") {
			inDependencies = true;
			index = 1;
		}
	} else if (kind === "deps_root") {
		if (parts[0] === "node_modules" || parts[0] === ".vite") {
			inDependencies = true;
			index = 1;
		} else {
			return true;
		}
	}
	for (let at = index; at < parts.length; at += 1) {
		const segment = parts[at]!;
		if (segment === "." || segment === ".." || segment === "") return true;
		if (reservedSegment(segment)) return true;
		if (segment === "node_modules") {
			if (!inDependencies) return true;
			continue;
		}
		if (segment === ".vite") {
			if (!inDependencies) return true;
			continue;
		}
		if (segment.startsWith(".")) {
			if (kind === "snapshot" && at === 0 && !inDependencies && segment === ".well-known") continue;
			return true;
		}
	}
	return false;
}

/** Whether an `/@fs/` request target is outside every root or inside refused bookkeeping. */
function refusesFsPath(form: string, roots: readonly PreviewRoot[]): boolean {
	if (!form.startsWith("/@fs/")) return true;
	const target = form.slice("/@fs".length);
	if (!target.startsWith("/") || target.startsWith("//") || target.includes("//")) return true;
	const segments = target.split("/").filter(Boolean);
	if (segments.length === 0 || segments.some((segment) => segment === "." || segment === "..")) return true;
	const normalized = `/${segments.join("/")}`;
	let matched: { root: PreviewRoot; relative: string } | null = null;
	for (const root of roots) {
		if (!insideRoot(normalized, root.path)) continue;
		matched = { root, relative: normalized.slice(root.path.length).replace(/^\/+/, "") };
		break;
	}
	if (!matched || refusesRootRelative(matched.relative, matched.root.kind)) return true;
	/* On disk, a symlink inside an allowed root must not lead back out of every allowed root. */
	if (existsSync(normalized)) {
		let real: string;
		try {
			real = realpathSync(normalized);
		} catch {
			return true;
		}
		if (!roots.some((root) => insideRoot(real, root.path))) return true;
	}
	return false;
}

/** Whether a request URL names a path the development server must refuse (404, no body). */
export function refusesDevRequest(rawUrl: string | undefined | null, roots: readonly PreviewRoot[] = []): boolean {
	if (!rawUrl) return false;
	// Only the path is the question: a dot-led *segment* after `?` or `#` is a query value.
	const path = rawUrl.split(/[?#]/)[0] ?? "";
	const decoded = forms(path);
	if (!decoded) return true;
	return decoded.some((form) => {
		// A backslash separates path segments for a Windows client and is never part of a URL path.
		if (form.includes("\\")) return true;
		// `C:/srv/site/.env` is a filesystem path, not a route.
		if (/^\/?[A-Za-z]:(\/|\\|$)/.test(form)) return true;
		if (form === "/@fs" || form.startsWith("/@fs/")) return refusesFsPath(form, roots);
		return segmentsOutsideViteDeps(form).some((segment) => segment.startsWith(".") || segment === "node_modules");
	});
}

export default function devContent(contract: string): AstroIntegration {
	return {
		name: "wh-dev-content",
		hooks: {
			"astro:config:setup": ({ command, updateConfig, logger }) => {
				// The only condition: a build has the engine attached and must have no reader at all.
				if (command !== "dev") return;
				const snapshot = process.env.WH_REVIEW_SNAPSHOT;
				const platformUrl = process.env.WH_PLATFORM_CONTENT_URL;
				const platformSiteId = process.env.WH_PLATFORM_SITE_ID ?? "";
				const platformRepository = process.env.WH_PLATFORM_SITE_REPO ?? "";
				logger.info(
					platformUrl
						? `development content (${contract}) from ${platformUrl}`
						: snapshot
							? `development content (${contract}) from ${snapshot}`
							: `development content (${contract}): WH_REVIEW_SNAPSHOT is not set`,
				);
				updateConfig({
					vite: {
						plugins: [
							{
								name: "wh-dev-content:virtual",
								resolveId(id) {
									return id === VIRTUAL ? RESOLVED : undefined;
								},
								load(id) {
									if (id !== RESOLVED) return undefined;
									// Read on every module load, so an invalidated module gets the snapshot as it
									// is now: the file can appear, or change, long after this server started.
									if (platformUrl) {
										if (!platformSiteId || !platformRepository) {
											return FAILURE(
												"The platform development content reader has no site id or repository: WH_PLATFORM_SITE_ID and WH_PLATFORM_SITE_REPO must be set.",
											);
										}
										return platformSource({ url: platformUrl, siteId: platformSiteId, repository: platformRepository });
									}
									if (!snapshot) return UNCONFIGURED;
									try {
										return fixtureSource(readSnapshot(snapshot));
									} catch (error) {
										return FAILURE(error instanceof Error ? error.message : String(error));
									}
								},
							},
							{
								// The snapshot is written outside the project and usually after this server
								// starts, so nothing would ever re-run `load`. Watch it and, on a change of
								// that exact path, invalidate the module and reload the page: the workspace
								// freezes a review's content while the dev server is already running.
								name: "wh-dev-content:watch-snapshot",
								configureServer(server) {
									if (!snapshot || platformUrl) return;
									const file = resolve(snapshot);
									/* chokidar never reports a path it was pointed at before it existed, and it
									   cannot watch a directory that is not there. The snapshot usually arrives late,
									   and its parent can arrive late with it (a `.review` directory a fresh
									   checkout does not have yet), so watch the nearest ancestor that exists now
									   and the file itself once it exists. The exact-path filter in `reload` is what
									   keeps everything else that ancestor reports out. */
									const watched = new Set<string>();
									const watch = (path: string) => {
										if (watched.has(path)) return;
										watched.add(path);
										server.watcher.add(path);
									};
									const arm = () => {
										let directory = dirname(file);
										for (;;) {
											if (existsSync(directory)) {
												watch(directory);
												break;
											}
											const parent = dirname(directory);
											if (parent === directory) break;
											directory = parent;
										}
										if (existsSync(file)) watch(file);
									};
									arm();
									const reload = (changed: string) => {
										if (resolve(changed) !== file) return;
										// The file (or the last missing directory) exists from this event on: watch it
										// itself too, so later changes are seen even if the ancestor stops reporting.
										arm();
										// A hard invalidation drops the transform result and the SSR module, so
										// the next request re-runs `load` above and reads the file again.
										for (const environment of Object.values(server.environments)) {
											const stale = environment.moduleGraph.getModuleById(RESOLVED);
											if (stale) environment.moduleGraph.invalidateModule(stale);
										}
										server.ws.send({ type: "full-reload" });
										logger.info(`development content: ${file} changed, reloaded`);
									};
									server.watcher.on("add", reload);
									server.watcher.on("change", reload);
									server.httpServer?.once("close", () => {
										server.watcher.off("add", reload);
										server.watcher.off("change", reload);
									});
								},
							},
							{
								/* A review's root is the revision snapshot, and the review's content is
								   written *inside* it (`.review/content.json`): the owner's unpublished
								   words, one HTTP request away from any client that can reach this port,
								   because Vite serves a file under its root by URL when asked for one.
								   Nothing on a page is ever a dot-led segment, a `node_modules` segment or
								   a Windows path — except Vite's pre-bundled dependency output, which is
								   generated code the browser must be able to fetch — so this refuses
								   those before Vite's own static and file serving can answer, with 404
								   and no body — not a directory listing, not a file, and not a sentence
								   that confirms the path exists. `enforce: "pre"` keeps this ahead of the
								   server's own middlewares, which are installed after every
								   configureServer hook returns. */
								name: "wh-dev-content:deny-files",
								enforce: "pre",
								configureServer(server) {
									const roots = devPreviewRoots();
									server.middlewares.use((req, res, next) => {
										if (!refusesDevRequest(req.url, roots)) return next();
										res.statusCode = 404;
										res.end();
									});
								},
							},
							{
								// Vite serves any resolved module source by URL
								// (`/@id/__x00__virtual:wh-review-content` answers 200 with the whole
								// snapshot in it). The development reader must never be browser-visible,
								// so the dev server refuses its own module id before Vite's middlewares.
								name: "wh-dev-content:deny-source",
								configureServer(server) {
									server.middlewares.use((req, res, next) => {
										const url = decodeURIComponent(req.url ?? "");
										if (url.includes(VIRTUAL)) {
											res.statusCode = 404;
											res.end("Not found");
											return;
										}
										next();
									});
								},
							},
						],
					},
				});
			},
		},
	};
}
