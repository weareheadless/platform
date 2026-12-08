/**
 * The shared Atlas map and plate sets, served by the site's own Worker.
 *
 * A design that draws a map reads its library, basemap, building heights, glyphs and sprites
 * from one content-addressed base, `/atlas-map/<set-hash>/`, and a town's points of interest
 * from `/atlas-map/poi/<town>.json`. Those bytes are the same for every page and every site
 * using the design, so they are not part of any site's build (a front is built once and
 * uploaded to every site, and 28 MB multiplied by every site is wrong): one copy lives in the
 * bucket bound as ATLAS_MAP. The plates are the same arrangement in ATLAS_PLATES.
 *
 * This is the site's Worker, not the shared front door. A design's assets are the design's
 * business: the route ships in the engine release that a site is updated to, so a platform
 * deploy of the dispatcher can neither add nor drop it, and every tenant gets it the same way.
 * The binding is shell configuration — one bucket, the same path, no per-site flag.
 *
 * The hashed set is immutable — a changed file is a new hash, so a cached page can never mix
 * two versions of it — and PMTiles are range-served. A POI layer is a site's own data, so it
 * is cached briefly and looked up per site first (`poi/<site>/<town>.json`) before the shared
 * catalogue (`poi/<town>.json`).
 */

const MAP = "/atlas-map/";
const PLATES = "/atlas-plates/";
/** A set hash is 12 hex characters (front/scripts/atlas-map/manifest.mjs); accept a range. */
const SET = /^[0-9a-f]{8,64}$/;

const TYPES = {
	avif: "image/avif",
	css: "text/css; charset=utf-8",
	gif: "image/gif",
	jpeg: "image/jpeg",
	jpg: "image/jpeg",
	js: "text/javascript; charset=utf-8",
	json: "application/json; charset=utf-8",
	mjs: "text/javascript; charset=utf-8",
	pbf: "application/x-protobuf",
	png: "image/png",
	pmtiles: "application/octet-stream",
	svg: "image/svg+xml",
	webp: "image/webp",
	woff2: "font/woff2",
};

const CORS = {
	"access-control-allow-origin": "*",
	"access-control-expose-headers": "accept-ranges, content-length, content-range, etag",
};

function type(key) {
	const name = key.slice(key.lastIndexOf("/") + 1);
	const dot = name.lastIndexOf(".");
	return (dot > 0 && TYPES[name.slice(dot + 1).toLowerCase()]) || "application/octet-stream";
}

function missing(key, prefix = MAP, message = "no such map asset") {
	return new Response(JSON.stringify({ error: message, path: `${prefix}${key}` }), {
		status: 404,
		headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS },
	});
}

function unbound(prefix) {
	return new Response(JSON.stringify({ error: "this site's Worker has no shared map binding", path: prefix }), {
		status: 503,
		headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS },
	});
}

/** One object from the shared bucket with the headers the pack expects; null when absent. */
async function object(request, bucket, key, immutable) {
	const headers = new Headers({
		"content-type": type(key),
		"cache-control": immutable ? "public, max-age=31536000, immutable" : "public, max-age=300",
		"accept-ranges": "bytes",
		...CORS,
	});
	const ifNoneMatch = request.headers.get("if-none-match");
	if (request.method === "HEAD") {
		const head = await bucket.head(key);
		if (!head) return null;
		headers.set("etag", head.httpEtag);
		headers.set("content-length", String(head.size));
		if (ifNoneMatch === head.httpEtag) return new Response(null, { status: 304, headers });
		return new Response(null, { status: 200, headers });
	}
	let file;
	try {
		file = await bucket.get(key, request.headers.has("range") ? { range: request.headers } : undefined);
	} catch {
		// An unsatisfiable range throws; answer 416 with the object's real size.
		const head = await bucket.head(key).catch(() => null);
		if (!head) return null;
		headers.set("content-range", `bytes */${head.size}`);
		return new Response(null, { status: 416, headers });
	}
	if (!file) return null;
	headers.set("etag", file.httpEtag);
	if (ifNoneMatch === file.httpEtag) return new Response(null, { status: 304, headers });
	const range = file.range;
	const asked = request.headers.get("range");
	const partial = Boolean(range) && (range.offset !== 0 || range.length !== file.size);
	// R2 answers a range only when the request asked for one; a full GET must be a 200.
	if (asked && partial) {
		const start = range.offset ?? 0;
		const end = Math.min(start + (range.length ?? file.size) - 1, file.size - 1);
		headers.set("content-range", `bytes ${start}-${end}/${file.size}`);
		return new Response(file.body, { status: 206, headers });
	}
	if (asked) {
		// A range past the end: the whole object came back, which is only a valid answer to
		// `bytes=0-`. Say so with a 416 instead of serving 28 MB to a client expecting a slice.
		const first = Number((/^bytes=(\d+)/.exec(asked) ?? [])[1]);
		if (Number.isFinite(first) && first >= file.size) {
			headers.set("content-range", `bytes */${file.size}`);
			return new Response(null, { status: 416, headers });
		}
	}
	return new Response(file.body, { status: 200, headers });
}

function preflight() {
	return new Response(null, {
		status: 204,
		headers: {
			...CORS,
			"access-control-allow-methods": "GET, HEAD, OPTIONS",
			"access-control-allow-headers": "range, if-none-match, if-modified-since",
			"access-control-max-age": "86400",
			"cache-control": "public, max-age=86400",
		},
	});
}

function notAllowed() {
	return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD, OPTIONS", "cache-control": "no-store", ...CORS } });
}

/** The key a request names under `prefix`, or null when it is not that prefix, or "" when unsafe. */
function keyOf(url, prefix) {
	if (!url.pathname.startsWith(prefix)) return null;
	const key = url.pathname.slice(prefix.length);
	if (!key || key.startsWith("/") || key.includes("..") || key.includes("//")) return "";
	return key;
}

/** `/atlas-map/*`, or null when the request is not for the shared map. */
async function map(request, env, url) {
	const key = keyOf(url, MAP);
	if (key === null) return null;
	if (request.method === "OPTIONS") return preflight();
	if (request.method !== "GET" && request.method !== "HEAD") return notAllowed();
	if (!env.ATLAS_MAP) return unbound(MAP);
	if (!key) return missing("");
	const [first, ...rest] = key.split("/");
	if (!rest.length) return missing(key);
	if (SET.test(first)) return (await object(request, env.ATLAS_MAP, key, true)) ?? missing(key);
	if (first === "poi") {
		// The site's own layer first (isolation without configuration), then the shared one.
		const site = env.SITE_ID;
		for (const candidate of site ? [`poi/${site}/${rest.join("/")}`, key] : [key]) {
			const found = await object(request, env.ATLAS_MAP, candidate, false);
			if (found) return found;
		}
		return missing(key);
	}
	return missing(key);
}

/** `/atlas-plates/*`, or null when the request is not for the shared plates. */
async function plates(request, env, url) {
	const key = keyOf(url, PLATES);
	if (key === null) return null;
	if (request.method === "OPTIONS") return preflight();
	if (request.method !== "GET" && request.method !== "HEAD") return notAllowed();
	if (!env.ATLAS_PLATES) return unbound(PLATES);
	if (!key) return missing("", PLATES, "no such plate");
	const [first, ...rest] = key.split("/");
	if (!rest.length || !SET.test(first)) return missing(key, PLATES, "no such plate");
	return (await object(request, env.ATLAS_PLATES, key, true)) ?? missing(key, PLATES, "no such plate");
}

/** The shared design assets for this request, or null when it is not one of them. */
export async function atlasAssets(request, env) {
	const url = new URL(request.url);
	return (await map(request, env, url)) ?? (await plates(request, env, url));
}
