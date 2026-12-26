/**
 * Dev-only Vite plugin for previewing the Atlas design locally (`astro dev --config
 * scripts/atlas-dev/atlas.dev.config.mjs`).
 *
 * Three jobs, none of them part of a build:
 *  1. put the engine shim in process, so the front's content contract calls answer;
 *  2. proxy the engine's own routes the front references (/_image, media files) to the
 *     deployed site the shim reads;
 *  3. serve the map assets (self-hosted MapLibre, Protomaps basemap, heights, glyphs,
 *     sprites) from a local directory at /atlas-map/, with Range support for PMTiles.
 */
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { createGzip } from "node:zlib";

const TYPES = {
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".pmtiles": "application/octet-stream",
	".pbf": "application/x-protobuf",
	".png": "image/png",
	".svg": "image/svg+xml",
	".jpg": "image/jpeg",
	".webp": "image/webp",
};
const COMPRESSIBLE = new Set([".js", ".mjs", ".css", ".json", ".svg", ".pbf"]);

export function atlasDev({ site, tokenFile, assetsDir, packFile, poiDir }) {
	const token = readFileSync(tokenFile, "utf8").trim();
	const pack = JSON.parse(readFileSync(packFile, "utf8"));
	const poiLayers = [];
	if (poiDir && existsSync(poiDir)) {
		for (const file of readdirSync(poiDir)) {
			if (!file.endsWith(".json")) continue;
			try {
				poiLayers.push(JSON.parse(readFileSync(join(poiDir, file), "utf8")));
			} catch {
				// a layer being written while the build reads it is skipped
			}
		}
	}
	const manifest = JSON.parse(readFileSync(new URL("../../src/designs/atlas/map-assets.json", import.meta.url), "utf8"));
	const shimFile = new URL("./engine-shim.mjs", import.meta.url).pathname;
	const marineFile = new URL("../../src/designs/atlas/fixtures/marine.json", import.meta.url).pathname;
	const marineFixture = existsSync(marineFile) ? JSON.parse(readFileSync(marineFile, "utf8")) : null;
	// Mock research is content in the local preview only, never bundled into a release.
	const updatesFile = new URL("../../../seed/atlas-local-updates.json", import.meta.url);
	const localUpdatesFixture = existsSync(updatesFile) ? JSON.parse(readFileSync(updatesFile, "utf8")) : null;
	const virtual = "\0virtual:atlas-dev-engine";
	const shimSource = `import { createShim, installShim } from ${JSON.stringify(shimFile)};
const shim = createShim(${JSON.stringify({ site, token, pack, poiLayers, marineFixture, localUpdatesFixture, title: process.env.WH_DEV_TITLE, tagline: process.env.WH_DEV_TAGLINE, logo: process.env.WH_DEV_LOGO, favicon: process.env.WH_DEV_FAVICON, staging: process.env.WH_DEV_STAGING !== "0" })});
installShim(shim);
export default shim;`;

	return {
		name: "atlas-dev",
		resolveId(id) {
			return id === "virtual:atlas-dev-engine" ? virtual : null;
		},
		load(id) {
			return id === virtual ? shimSource : null;
		},
		transform(code, id) {
			// The shim has to live in the same module runner the pages run in, not in the
			// Vite server process: import it from the two modules that read the engine handle.
			if (/\/src\/kit\/(engine|content-v2)\.ts$/.test(id)) {
				return { code: `import "virtual:atlas-dev-engine";\n${code}`, map: null };
			}
			return null;
		},
		configureServer(server) {
			server.config.logger.info(`[atlas-dev] content from ${site}, map assets from ${assetsDir}`);

			server.middlewares.use(async (req, res, next) => {
				const url = new URL(req.url ?? "/", "http://localhost");
				try {
					if (url.pathname === "/_image") return await proxyImage(req, res, url, site);
					if (url.pathname.startsWith("/_emdash/api/media/file/")) return await proxyMedia(req, res, url, site);
					if (url.pathname === "/atlas-world-preview/block.json") return await servePreviewFixture(req, res);
					if (url.pathname === "/_front/front-routes.json") return await serveFrontRoutes(req, res);
					if (url.pathname.startsWith("/atlas-map/")) return await serveAsset(req, res, url, assetsDir, manifest);
				} catch (error) {
					res.statusCode = 502;
					res.end(`dev proxy: ${error?.message ?? error}`);
					return;
				}
				next();
			});
		},
	};
}

async function serveFrontRoutes(req, res) {
	const file = new URL("../../front-routes.json", import.meta.url);
	if (!existsSync(file)) {
		res.statusCode = 404;
		res.end("not found");
		return;
	}
	const body = readFileSync(file);
	res.setHeader("content-type", "application/json; charset=utf-8");
	res.setHeader("cache-control", "no-cache");
	res.setHeader("content-length", String(body.length));
	if (req.method === "HEAD") return res.end();
	res.end(body);
}

async function proxyImage(req, res, url, site) {
	const href = url.searchParams.get("href");
	if (!href) {
		res.statusCode = 400;
		res.end("href required");
		return;
	}
	const target = new URL(href, `${site}/`);
	// The front builds href from its own origin; the pixels live on the deployed site.
	target.protocol = "https:";
	target.host = new URL(site).host;
	const upstream = new URL(`${site}/_image`);
	for (const [key, value] of url.searchParams) {
		upstream.searchParams.set(key, key === "href" ? target.href : value);
	}
	const response = await fetch(upstream, { headers: { accept: req.headers.accept ?? "image/*", "user-agent": "Mozilla/5.0 atlas-preview" } });
	res.statusCode = response.status;
	for (const header of ["content-type", "cache-control", "etag", "content-length"]) {
		const value = response.headers.get(header);
		if (value) res.setHeader(header, value);
	}
	res.setHeader("access-control-allow-origin", "*");
	res.end(Buffer.from(await response.arrayBuffer()));
}

async function proxyMedia(req, res, url, site) {
	const response = await fetch(`${site}${url.pathname}`, { headers: { accept: req.headers.accept ?? "*/*", "user-agent": "Mozilla/5.0 atlas-preview" } });
	res.statusCode = response.status;
	for (const header of ["content-type", "cache-control", "etag", "content-length", "content-disposition"]) {
		const value = response.headers.get(header);
		if (value) res.setHeader(header, value);
	}
	res.end(Buffer.from(await response.arrayBuffer()));
}

async function serveAsset(req, res, url, assetsDir, manifest) {
	// `/atlas-map/<set-hash>/...` is the shared immutable set; `/atlas-map/poi/...` is the
	// site's own POI data and stays outside it. Anything else (an old set hash) is a 404.
	const rest = decodeURIComponent(url.pathname.slice("/atlas-map/".length));
	const [first, ...tail] = rest.split("/");
	const immutable = first === manifest.hash;
	// A second content-addressed prefix (the baked light: `/atlas-map/<fingerprint>/...`) is
	// its own asset, not part of the set. Dev serves it from `<assetsDir>/<fingerprint>/...`
	// so the style's real URL works locally; production serves the same prefix from the bucket.
	const separate = !immutable && /^[0-9a-f]{12}$/.test(first) && tail.length > 0;
	let relative = immutable ? tail.join("/") : separate ? `${first}/${tail.join("/")}` : first === "poi" ? rest : "";
	if (!relative) {
		res.statusCode = 404;
		res.setHeader("cache-control", "no-store");
		res.end(first === "poi" ? "not found" : `map asset set ${manifest.hash} is current; this path is not part of it`);
		return;
	}
	// The set keys glyphs by font stack (glyphs/<fontstack>/<range>.pbf), exactly as the style
	// asks for them; no rewrite.
	const file = normalize(join(assetsDir, relative));
	if (!file.startsWith(normalize(assetsDir)) || !existsSync(file) || !statSync(file).isFile()) {
		res.statusCode = 404;
		res.end("not found");
		return;
	}
	const entry = immutable ? manifest.files[relative] : null;
	const type = entry?.contentType ?? TYPES[extname(file)] ?? "application/octet-stream";
	const stat = statSync(file);
	const size = stat.size;
	const etag = entry ? `"${entry.sha256}"` : `W/"${size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
	const range = req.headers.range;
	const wantsGzip = COMPRESSIBLE.has(extname(file)) && /gzip/.test(req.headers["accept-encoding"] ?? "");

	res.setHeader("content-type", type);
	// A fingerprint is immutable whether it names the set or a separate asset (the bake).
	res.setHeader("cache-control", immutable || separate ? "public, max-age=31536000, immutable" : "no-cache");
	res.setHeader("access-control-allow-origin", "*");
	res.setHeader("accept-ranges", "bytes");
	res.setHeader("etag", wantsGzip ? `W/${etag.replace(/^W\//, "")}-gzip` : etag);
	res.setHeader("last-modified", new Date(stat.mtimeMs).toUTCString());
	if (wantsGzip) res.setHeader("vary", "accept-encoding");

	if (range) {
		const match = /^bytes=(\d*)-(\d*)$/.exec(range);
		if (!match) {
			res.statusCode = 416;
			res.end();
			return;
		}
		const start = match[1] ? Number(match[1]) : 0;
		const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
		if (start > end) {
			res.statusCode = 416;
			res.setHeader("content-range", `bytes */${size}`);
			res.end();
			return;
		}
		res.statusCode = 206;
		res.setHeader("content-range", `bytes ${start}-${end}/${size}`);
		res.setHeader("content-length", String(end - start + 1));
		if (req.method === "HEAD") return res.end();
		createReadStream(file, { start, end }).pipe(res);
		return;
	}

	if (wantsGzip) {
		res.setHeader("content-encoding", "gzip");
		if (req.method === "HEAD") return res.end();
		createReadStream(file).pipe(createGzip({ level: 6 })).pipe(res);
		return;
	}
	res.setHeader("content-length", String(size));
	if (req.method === "HEAD") return res.end();
	createReadStream(file).pipe(res);
}


/** Dev-only P06d native world block fixture: served straight from the frozen P06 evidence,
 *  never copied into the production public tree. Only a local dev preview requests it. */
const previewFixtureDir = new URL("../../../docs/evidence/atlas-world-focus/P06/geometry/fixtures/", import.meta.url).pathname;
const previewFixtureFiles = ["seam-block-real.json", "courtyard.json", "multipart.json", "gable.json"];
let previewFixtureCache = null;
function loadPreviewFixture() {
	if (previewFixtureCache) return previewFixtureCache;
	const seam = new URL("../../../docs/evidence/atlas-world-focus/P06/geometry/fixtures/seam-block-real.json", import.meta.url).pathname;
	if (!existsSync(seam)) return null;
	const docs = previewFixtureFiles.map((name) => {
		const file = join(previewFixtureDir, name);
		if (!existsSync(file)) throw new Error(`preview fixture missing: ${name}`);
		return JSON.parse(readFileSync(file, "utf8"));
	});
	const [base, ...extras] = docs;
	// P07c deterministic preview union: the frozen real seam block plus the existing frozen
	// courtyard/multipart/gable fixtures, read straight from P06 evidence. No geometry is
	// hardcoded here and no P06 evidence file is modified.
	let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
	const includeBounds = (b) => {
		if (!Array.isArray(b) || b.length < 4) return;
		minLon = Math.min(minLon, Number(b[0])); minLat = Math.min(minLat, Number(b[1]));
		maxLon = Math.max(maxLon, Number(b[2])); maxLat = Math.max(maxLat, Number(b[3]));
	};
	for (const doc of docs) {
		includeBounds(doc.boundsLonLat);
		for (const feat of doc.features ?? []) {
			for (const ring of feat.ringsLonLat ?? []) for (const pt of ring) {
				minLon = Math.min(minLon, Number(pt[0])); minLat = Math.min(minLat, Number(pt[1]));
				maxLon = Math.max(maxLon, Number(pt[0])); maxLat = Math.max(maxLat, Number(pt[1]));
			}
			for (const poly of feat.polygons ?? []) for (const ring of [poly.exterior, ...(poly.holes ?? [])]) for (const pt of ring ?? []) {
				minLon = Math.min(minLon, Number(pt[0])); minLat = Math.min(minLat, Number(pt[1]));
				maxLon = Math.max(maxLon, Number(pt[0])); maxLat = Math.max(maxLat, Number(pt[1]));
			}
		}
	}
	const eps = 1e-9;
	previewFixtureCache = {
		...base,
		fixtureId: "p07c-seam-block-preview",
		description: `${base.description} P07c preview union adds the frozen P06 courtyard, multipart and gable fixtures for recess/prop diagnostics (synthetic features stay explicitly labelled synthetic).`,
		boundsLonLat: [minLon - eps, minLat - eps, maxLon + eps, maxLat + eps],
		blockBoundsLonLat: base.boundsLonLat,
		features: [...base.features, ...extras.flatMap((doc) => doc.features ?? [])],
		p07cFixtureSources: previewFixtureFiles,
	};
	return previewFixtureCache;
}

async function servePreviewFixture(req, res) {
	let fixture = null;
	try { fixture = loadPreviewFixture(); } catch { fixture = null; }
	if (!fixture) {
		res.statusCode = 404;
		res.end("preview fixture missing");
		return;
	}
	res.setHeader("content-type", "application/json; charset=utf-8");
	res.setHeader("cache-control", "no-store");
	if (req.method === "HEAD") {
		res.end();
		return;
	}
	res.end(JSON.stringify(fixture));
}

/** Dev-only P06d native world block fixture: served straight from the frozen P06 evidence,
 *  never copied into the production public tree. Only a local dev preview requests it. */
async function servePreviewFixtureLegacy(req, res) {
	const file = new URL("../../../docs/evidence/atlas-world-focus/P06/geometry/fixtures/seam-block-real.json", import.meta.url).pathname;
	if (!existsSync(file)) {
		res.statusCode = 404;
		res.end("preview fixture missing");
		return;
	}
	res.setHeader("content-type", "application/json; charset=utf-8");
	res.setHeader("cache-control", "no-store");
	if (req.method === "HEAD") {
		res.end();
		return;
	}
	res.end(readFileSync(file));
}
