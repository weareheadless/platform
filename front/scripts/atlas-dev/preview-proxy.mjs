/**
 * A local front for the built Atlas preview: the app comes from `astro preview` (the real
 * production build), and the two routes the engine owns in production — `/_image` and media
 * files — are proxied to the deployed site the shim reads. Map assets are served from the
 * local map directory, with Range support for PMTiles. The plate sets are front assets
 * (`/_front/atlas-plates/<set>/`), emitted from front/vendor/atlas-plates/ and served by the
 * app itself; set `WH_DEV_PLATES` (a directory holding `<set-hash>/`, the raw render tree) to
 * serve a set that has not been packaged yet.
 *
 *   WH_DEV_SITE=https://<site> [WH_DEV_PLATES=<dir>] \
 *     node scripts/atlas-dev/preview-proxy.mjs [--app http://127.0.0.1:4340] [--port 4341]
 *
 * Dev-only; never part of a build or a deploy.
 */
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { extname, join, normalize } from "node:path";
import { createGzip, gzipSync } from "node:zlib";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
	const index = args.indexOf(`--${name}`);
	return index >= 0 ? args[index + 1] : fallback;
};
const app = new URL(arg("app", "http://127.0.0.1:4340"));
const port = Number(arg("port", "4341"));
const site = process.env.WH_DEV_SITE;
const assetsDir = process.env.WH_DEV_ASSETS ?? new URL("../../.map-assets", import.meta.url).pathname;
const platesDir = process.env.WH_DEV_PLATES ?? null;
const manifest = JSON.parse(readFileSync(new URL("../../src/designs/atlas/map-assets.json", import.meta.url), "utf8"));
if (!site) throw new Error("WH_DEV_SITE is required");

const TYPES = {
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".pmtiles": "application/octet-stream",
	".pbf": "application/x-protobuf",
	".png": "image/png",
	".jpg": "image/jpeg",
	".webp": "image/webp",
	".avif": "image/avif",
	".svg": "image/svg+xml",
	".woff2": "font/woff2",
};
const COMPRESSIBLE = new Set([".js", ".mjs", ".css", ".json", ".svg", ".pbf"]);

const server = createServer(async (req, res) => {
	const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
	try {
		if (url.pathname === "/_image") return await proxyImage(req, res, url);
		if (url.pathname.startsWith("/_emdash/api/media/file/")) return await proxyMedia(req, res, url);
		if (url.pathname.startsWith("/atlas-map/")) return await serveAsset(req, res, url);
		if (platesDir && url.pathname.startsWith("/_front/atlas-plates/")) return await servePlate(req, res, url);
	} catch (error) {
		res.statusCode = 502;
		res.end(`preview proxy: ${error?.message ?? error}`);
		return;
	}
	const upstream = httpRequest(
		{ hostname: app.hostname, port: app.port, path: req.url, method: req.method, headers: { ...req.headers, host: app.host } },
		(upstreamResponse) => {
			const type = String(upstreamResponse.headers["content-type"] ?? "");
			const alreadyEncoded = Boolean(upstreamResponse.headers["content-encoding"]);
			const compress = !alreadyEncoded && /text\/html|text\/css|javascript|application\/json/.test(type) && /gzip/.test(req.headers["accept-encoding"] ?? "");
			if (!compress) {
				res.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
				upstreamResponse.pipe(res);
				return;
			}
			const chunks = [];
			upstreamResponse.on("data", (chunk) => chunks.push(chunk));
			upstreamResponse.on("end", () => {
				const body = gzipSync(Buffer.concat(chunks), { level: 6 });
				const headers = { ...upstreamResponse.headers };
				delete headers["content-length"];
				headers["content-encoding"] = "gzip";
				headers["vary"] = "accept-encoding";
				headers["content-length"] = String(body.length);
				res.writeHead(upstreamResponse.statusCode ?? 502, headers);
				res.end(body);
			});
		},
	);
	upstream.on("error", (error) => {
		res.statusCode = 502;
		res.end(`preview proxy: ${error.message}`);
	});
	req.pipe(upstream);
});

async function proxyImage(req, res, url) {
	const href = url.searchParams.get("href");
	if (!href) {
		res.statusCode = 400;
		res.end("href required");
		return;
	}
	const target = new URL(href, `${site}/`);
	target.protocol = "https:";
	target.host = new URL(site).host;
	const upstream = new URL(`${site}/_image`);
	for (const [key, value] of url.searchParams) upstream.searchParams.set(key, key === "href" ? target.href : value);
	const response = await fetch(upstream, { headers: { accept: req.headers.accept ?? "image/*", "user-agent": "Mozilla/5.0 atlas-preview" } });
	res.statusCode = response.status;
	for (const header of ["content-type", "cache-control", "etag", "content-length"]) {
		const value = response.headers.get(header);
		if (value) res.setHeader(header, value);
	}
	res.setHeader("access-control-allow-origin", "*");
	res.end(Buffer.from(await response.arrayBuffer()));
}

async function proxyMedia(req, res, url) {
	const response = await fetch(`${site}${url.pathname}`, { headers: { accept: req.headers.accept ?? "*/*", "user-agent": "Mozilla/5.0 atlas-preview" } });
	res.statusCode = response.status;
	for (const header of ["content-type", "cache-control", "etag", "content-length"]) {
		const value = response.headers.get(header);
		if (value) res.setHeader(header, value);
	}
	res.end(Buffer.from(await response.arrayBuffer()));
}

/** `/_front/atlas-plates/<set>/...`: a raw set, served as the packaged front assets are. */
async function servePlate(req, res, url) {
	const relative = decodeURIComponent(url.pathname.slice("/_front/atlas-plates/".length));
	const file = normalize(join(platesDir, relative));
	if (!relative || !file.startsWith(normalize(platesDir)) || !existsSync(file) || !statSync(file).isFile()) {
		res.statusCode = 404;
		res.end("not found");
		return;
	}
	const type = TYPES[extname(file)] ?? "application/octet-stream";
	res.setHeader("content-type", type);
	res.setHeader("cache-control", "public, max-age=31536000, immutable");
	res.setHeader("access-control-allow-origin", "*");
	res.setHeader("content-length", String(statSync(file).size));
	if (req.method === "HEAD") return res.end();
	createReadStream(file).pipe(res);
}

async function serveAsset(req, res, url) {
	// `/atlas-map/<set-hash>/...` is the shared immutable set; `/atlas-map/poi/...` is the
	// site's own POI data and stays outside it. Anything else (an old set hash) is a 404.
	const rest = decodeURIComponent(url.pathname.slice("/atlas-map/".length));
	const [first, ...tail] = rest.split("/");
	const immutable = first === manifest.hash;
	// A second content-addressed prefix (the baked light) is its own asset, not part of the
	// set: `/atlas-map/<fingerprint>/...` resolves under `<assetsDir>/<fingerprint>/...`.
	const separate = !immutable && /^[0-9a-f]{12}$/.test(first) && tail.length > 0;
	let relative = immutable ? tail.join("/") : separate ? `${first}/${tail.join("/")}` : first === "poi" ? rest : "";
	if (!relative) {
		res.statusCode = 404;
		res.setHeader("cache-control", "no-store");
		res.end(first === "poi" ? "not found" : `map asset set ${manifest.hash} is current; this path is not part of it`);
		return;
	}
	// Glyphs arrive as glyphs/<fontstack>/<range>.pbf. Keep the stack when the asset tree
	// carries it; fall back to a flat `glyphs/<range>.pbf` tree for older local sets.
	let file = normalize(join(assetsDir, relative));
	if (relative.startsWith("glyphs/") && (!existsSync(file) || !statSync(file).isFile())) {
		file = normalize(join(assetsDir, "glyphs", relative.split("/").pop()));
	}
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
	const lastModified = new Date(stat.mtimeMs).toUTCString();
	const range = req.headers.range;
	const wantsGzip = COMPRESSIBLE.has(extname(file)) && /gzip/.test(req.headers["accept-encoding"] ?? "");
	res.setHeader("content-type", type);
	// A fingerprint is immutable whether it names the set or a separate asset (the bake).
	res.setHeader("cache-control", immutable || separate ? "public, max-age=31536000, immutable" : "no-cache");
	res.setHeader("access-control-allow-origin", "*");
	res.setHeader("accept-ranges", "bytes");
	res.setHeader("etag", wantsGzip ? `W/${etag.replace(/^W\//, "")}-gzip` : etag);
	res.setHeader("last-modified", lastModified);
	if (wantsGzip) res.setHeader("vary", "accept-encoding");
	if (!range && req.headers["if-none-match"]?.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag.replace(/^W\//, ""))) {
		res.statusCode = 304;
		res.end();
		return;
	}
	if (range) {
		const match = /^bytes=(\d*)-(\d*)$/.exec(range);
		if (!match) {
			res.statusCode = 416;
			res.setHeader("content-range", `bytes */${size}`);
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

server.listen(port, "127.0.0.1", () => console.log(`atlas preview proxy on http://127.0.0.1:${port} -> ${app.href}`));
