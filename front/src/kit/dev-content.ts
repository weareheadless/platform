/**
 * Development-only content integration.
 *
 * The front reads content through the one contract it declares in package.json
 * (`contentContract`, copied into every build) and nothing else (src/kit/engine.ts).
 * In the composed Worker the engine is attached in process. In a workspace's development
 * sandbox there is no engine and no database, so the dev runtime gets a transport supplied by
 * the workspace, outside Git, and this integration turns it into the server-only virtual module
 * `virtual:wh-dev-content` that `engineFor()` falls back to in development.
 *
 * The transport is WH_PLATFORM_CONTENT_URL, the platform content route to ask (with
 * WH_PLATFORM_SITE_ID and WH_PLATFORM_SITE_REPO). The workspace's dev server and a held review's production
 *    build render against the site's own EmDash content through the tenant gateway, which
 *    asserts the tenant and site; the container holds no CMS token. Each content call is
 *    forwarded over HTTP with the front's declared `contract` (`content-v1` or `content-v2`),
 *    so edits in the CMS show on the next reload. Nothing is frozen or restored for a preview.
 *
 * A production build never imports this file: astro.config.mjs registers it, it no-ops unless
 * `astro dev` is the command, so no build contains a reader.
 * Imported only by astro.config.mjs; never by page, layout, component or kit code.
 */
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import type { AstroIntegration } from "astro";

const VIRTUAL = "virtual:wh-dev-content";
const RESOLVED = `\0${VIRTUAL}`;

/** A dev server with no content route still boots; its first content read says why it cannot answer. */
const UNCONFIGURED = `
export default async function engine() {
	throw new Error("The development content reader has no content source: set WH_PLATFORM_CONTENT_URL to the platform content route before starting the dev server.");
}
`;

/**
 * The development reader that asks the platform content route for each call of the front's
 * declared contract.
 *
 * The route is reached through the tenant gateway, which asserts this tenant and the site; the
 * module carries only the non-secret site id, repository and contract the request is pinned to.
 * Nothing is cached here: the route reads the site's live published EmDash content, so a CMS edit
 * or a fresh reload is answered on the next call.
 */
export function platformSource(input: { url: string; siteId: string; repository: string; contract?: string }): string {
	const contract = input.contract ?? "content-v1";
	return `/* WH_DEV_PLATFORM_MARKER */
const url = ${JSON.stringify(input.url)};
const siteId = ${JSON.stringify(input.siteId)};
const repository = ${JSON.stringify(input.repository)};
const contract = ${JSON.stringify(contract)};
export default async function engine(request) {
	const call = await request.json();
	const response = await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json" },
		body: JSON.stringify({ siteId, repository, contract, fn: call?.fn, args: call?.args ?? {} }),
	});
	if (!response.ok) {
		const detail = (await response.text().catch(() => "")).slice(0, 300);
		throw new Error(\`\${contract} \${call?.fn ?? "?"}: \${response.status} \${detail}\`);
	}
	return response;
}
`;
}

/** A reader that cannot be configured still boots and says why in one sentence on first read. */
const FAILURE = (message: string) => `
const message = ${JSON.stringify(message)};
export default async function engine() {
	const error = new Error(message);
	error.stack = message;
	throw error;
}
`;

/**
 * The paths a development server refuses before anything else can answer them.
 *
 * Vite serves a file under its root by URL when it is asked for one, and nothing in its defaults
 * treats a dot directory as private. So the dev server is the one process standing between the
 * checkout's private files (`.env`, `.git`, bookkeeping) and any HTTP client that can reach the
 * port, and this is where that process says no: a request for one is a request for a file, never
 * for a page.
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
				const platformUrl = process.env.WH_PLATFORM_CONTENT_URL;
				const platformSiteId = process.env.WH_PLATFORM_SITE_ID ?? "";
				const platformRepository = process.env.WH_PLATFORM_SITE_REPO ?? "";
				logger.info(
					platformUrl
						? `development content (${contract}) from ${platformUrl}`
						: `development content (${contract}): WH_PLATFORM_CONTENT_URL is not set`,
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
									if (platformUrl) {
										if (!platformSiteId || !platformRepository) {
											return FAILURE(
												"The platform development content reader has no site id or repository: WH_PLATFORM_SITE_ID and WH_PLATFORM_SITE_REPO must be set.",
											);
										}
										return platformSource({ url: platformUrl, siteId: platformSiteId, repository: platformRepository, contract });
									}
									return UNCONFIGURED;
								},
							},
							{
								/* Vite serves a file under its root by URL when asked for one, so a
								   checkout's own private files (`.env`, `.git`, bookkeeping) are one HTTP
								   request away from any client that can reach this port. Nothing on a page is ever a dot-led segment, a `node_modules` segment or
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
								// (`/@id/__x00__virtual:wh-dev-content` answers 200 with the module
								// source). The development reader must never be browser-visible,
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
