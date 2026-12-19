/**
 * Staged asset serving (docs/STAGED-ASSETS.md, step 10b), used by the composed site Worker.
 *
 * The installed broadsheet is the site's own release record in its R2 bucket at
 * `assets-releases/<FRONT_VERSION>.json`; its blake3-raw entries are the only blobs a visitor
 * can see. Staging is invisible: a blob in R2 that no installed manifest references is 404 on
 * /_assets, front paths and the EmDash media routes. The engine checks references, never the
 * existence of an object in R2.
 */

export const RELEASE_PREFIX = "assets-releases/";
export const BLOB_PREFIX = "assets/";
const BLAKE3_RAW_ID = /^[0-9a-f]{64}$/;

const manifestCache = new Map();

/** Drop the per-isolate manifest cache (tests; a redeploy gets a fresh isolate anyway). */
export function clearStagedManifestCache() {
	manifestCache.clear();
}

function parseRecord(record) {
	if (!record || typeof record !== "object" || Array.isArray(record)) return null;
	const rawEntries = record.manifest && typeof record.manifest === "object" ? record.manifest.entries : record.entries;
	if (!Array.isArray(rawEntries)) return null;
	const byPath = new Map();
	const byId = new Map();
	for (const entry of rawEntries) {
		if (!entry || typeof entry !== "object" || entry.scheme !== "blake3-raw") continue;
		if (typeof entry.id !== "string" || !BLAKE3_RAW_ID.test(entry.id)) continue;
		if (typeof entry.path !== "string" || !entry.path.startsWith("/_front/")) continue;
		if (typeof entry.size !== "number" || !Number.isFinite(entry.size) || entry.size < 0) continue;
		if (typeof entry.contentType !== "string" || !entry.contentType) continue;
		const clean = {
			path: entry.path,
			id: entry.id,
			size: entry.size,
			contentType: entry.contentType,
			...(typeof entry.contentEncoding === "string" && entry.contentEncoding ? { contentEncoding: entry.contentEncoding } : {}),
		};
		byPath.set(clean.path, clean);
		if (!byId.has(clean.id)) byId.set(clean.id, clean);
	}
	return { byPath, byId };
}

/** Read the installed release's staged manifest from the site's own R2 bucket. */
export async function loadStagedManifest(env) {
	const bucket = env.MEDIA;
	const version = typeof env.FRONT_VERSION === "string" ? env.FRONT_VERSION : "";
	if (!bucket || typeof bucket.get !== "function" || !version) return null;
	const key = `${env.SITE_ID ?? ""}:${version}`;
	if (manifestCache.has(key)) return manifestCache.get(key);
	let record = null;
	let missing = false;
	try {
		const object = await bucket.get(`${RELEASE_PREFIX}${version}.json`);
		if (object) {
			const parsed = JSON.parse(await object.text());
			if (!parsed || typeof parsed !== "object" || (typeof parsed.version === "string" && parsed.version !== version)) {
				manifestCache.set(key, null);
				return null;
			}
			record = parseRecord(parsed);
		} else {
			missing = true;
		}
	} catch {
		record = null;
	}
	// A 404 for this exact version is stable: the dashboard writes the release record before
	// uploading the Worker that carries this FRONT_VERSION, so caching it avoids an R2 round trip
	// on every request to a site with inline fronts. A read error is not cached.
	if (record) manifestCache.set(key, record);
	else if (missing) manifestCache.set(key, null);
	return record;
}

/** A plain object entry for tests/inspection. */
export function stagedEntryForPath(manifest, pathname) {
	return manifest?.byPath?.get(pathname) ?? null;
}

/** Parse `Range: bytes=start-end` against the stored (encoded) size. */
export function parseByteRange(header, size) {
	if (typeof header !== "string") return null;
	const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
	if (!match) return "invalid";
	const [, startText, endText] = match;
	if (startText === "" && endText === "") return "invalid";
	if (startText === "") {
		const suffix = Number(endText);
		if (!Number.isInteger(suffix) || suffix <= 0) return "invalid";
		const length = Math.min(suffix, size);
		if (length <= 0) return "invalid";
		return { offset: size - length, length };
	}
	const start = Number(startText);
	if (!Number.isInteger(start) || start < 0 || start >= size) return "invalid";
	if (endText === "") return { offset: start, length: size - start };
	const end = Number(endText);
	if (!Number.isInteger(end) || end < start) return "invalid";
	const length = Math.min(end, size - 1) - start + 1;
	return { offset: start, length };
}

function assetHeaders(entry, options) {
	const headers = {
		"content-type": entry.contentType,
		"cache-control": options.immutable ? "public, max-age=31536000, immutable" : "public, max-age=3600",
		"accept-ranges": "bytes",
		etag: `"${entry.id}"`,
		"x-content-type-options": "nosniff",
	};
	if (entry.contentEncoding && entry.contentEncoding !== "identity") headers["content-encoding"] = entry.contentEncoding;
	return headers;
}

/** Serve one referenced blob from the site's R2 with immutable cache, Range/206 and encoding. */
export async function serveStagedBlob(request, env, entry, options = {}) {
	const method = request.method.toUpperCase();
	if (method !== "GET" && method !== "HEAD") {
		return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
	}
	const bucket = env.MEDIA;
	if (!bucket) return new Response("Not found", { status: 404 });
	const key = `${BLOB_PREFIX}${entry.id}`;
	const headers = assetHeaders(entry, { immutable: options.immutable === true });
	// Staged bytes are stored exactly as served. Cloudflare Workers' default automatic response
	// encoding would gzip them again when Content-Encoding is declared, so every response here
	// is manual-encoded: raw bytes and the declared header pass through untouched.
	const init = (status, extra = {}) => ({ status, headers: { ...headers, ...extra }, encodeBody: "manual" });
	if ((request.headers.get("if-none-match") ?? "").trim() === headers.etag) {
		return new Response(null, init(304));
	}
	const rangeHeader = request.headers.get("range");
	const range = parseByteRange(rangeHeader, entry.size);
	if (range === "invalid") {
		return new Response(null, init(416, { "content-range": `bytes */${entry.size}` }));
	}
	if (method === "HEAD") {
		const head = typeof bucket.head === "function" ? await bucket.head(key) : await bucket.get(key);
		if (!head) return new Response("Not found", { status: 404 });
		const headHeaders = { ...headers, "content-length": String(range ? range.length : entry.size) };
		if (range) headHeaders["content-range"] = `bytes ${range.offset}-${range.offset + range.length - 1}/${entry.size}`;
		return new Response(null, init(range ? 206 : 200, headHeaders));
	}
	let object;
	if (range) {
		object = await bucket.get(key, { range: { offset: range.offset, length: range.length } });
	} else {
		object = await bucket.get(key);
	}
	if (!object || !object.body) return new Response("Not found", { status: 404 });
	const bodyHeaders = { ...headers, "content-length": String(range ? range.length : entry.size) };
	if (range) bodyHeaders["content-range"] = `bytes ${range.offset}-${range.offset + range.length - 1}/${entry.size}`;
	return new Response(object.body, init(range ? 206 : 200, bodyHeaders));
}

/**
 * The EmDash public media routes (`/_emdash/api/media/*`, `/media/*`) never serve a blob:
 * `assets/` (and the platform metadata prefixes) are not media keys, at any decoding layer.
 */
export function isRefusedMediaPath(pathname) {
	let key = null;
	if (pathname.startsWith("/_emdash/api/media/file/")) key = pathname.slice("/_emdash/api/media/file/".length);
	else if (pathname.startsWith("/media/")) key = pathname.slice("/media/".length);
	else return false;
	let candidate = key;
	for (let layer = 0; layer <= 3; layer += 1) {
		const normalized = candidate.replace(/\\/g, "/").replace(/^\/+/, "");
		const first = normalized.split("/")[0].toLowerCase();
		if (first === "assets" || first.startsWith("assets-")) return true;
		let decoded;
		try {
			decoded = decodeURIComponent(candidate);
		} catch {
			return true;
		}
		if (decoded === candidate) break;
		candidate = decoded;
	}
	return false;
}

/**
 * Answer a staged-asset request, or null to let the rest of the Worker handle it.
 * `/_assets/<blake3>` and `/_assets/<blake3>.<ext>` and manifest-mapped front paths are served
 * only when the installed release references the blob.
 */
export async function handleStagedServing(request, env) {
	const url = new URL(request.url);
	const { pathname } = url;
	if (isRefusedMediaPath(pathname)) {
		return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
	}
	const isAssetPath = pathname.startsWith("/_assets/");
	if (!isAssetPath && !pathname.startsWith("/_front/")) return null;
	const manifest = await loadStagedManifest(env);
	if (!manifest) return isAssetPath ? new Response("Not found", { status: 404 }) : null;
	if (isAssetPath) {
		const rest = pathname.slice("/_assets/".length);
		if (!rest || rest.includes("/")) return new Response("Not found", { status: 404 });
		const match = /^([0-9a-f]{64})(?:\.[A-Za-z0-9_-]{1,16})?$/.exec(rest);
		if (!match) return new Response("Not found", { status: 404 });
		const entry = manifest.byId.get(match[1]);
		if (!entry) return new Response("Not found", { status: 404 });
		return serveStagedBlob(request, env, entry, { immutable: true });
	}
	const entry = manifest.byPath.get(pathname);
	if (!entry) return null;
	return serveStagedBlob(request, env, entry, { immutable: false });
}
