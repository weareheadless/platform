/**
 * Shared by release.mjs (engine) and release-front.mjs (front): read an Astro Cloudflare build
 * and store objects in the releases bucket.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { createBLAKE3 } from "hash-wasm";

import { cloudflare, CloudflareError } from "../src/cloudflare.ts";
import { r2RestStore, RELEASES_BUCKET } from "../src/release.ts";

export const walk = (dir) => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? walk(join(dir, name)) : [join(dir, name)]));
const TYPES = { ".js": "application/javascript", ".mjs": "application/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".avif": "image/avif", ".gif": "image/gif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".txt": "text/plain", ".xml": "application/xml", ".wasm": "application/wasm" };

export function account() {
	const value = { accountId: process.env.CLOUDFLARE_ACCOUNT_ID, apiToken: process.env.CLOUDFLARE_API_TOKEN };
	if (!value.accountId || !value.apiToken) throw new Error("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required");
	return value;
}

/** The Worker modules of a build's server directory, keyed `<prefix><path>`. Source maps are left out. */
export function readModules(serverDir, prefix = "") {
	return Object.fromEntries(
		walk(serverDir)
			.filter((file) => file.endsWith(".mjs") || file.endsWith(".js"))
			.map((file) => [`${prefix}${relative(serverDir, file)}`, readFileSync(file, "utf8")]),
	);
}

/** Static files under clientDir, keyed by URL path; `only` keeps paths starting with it. */
export async function readAssets(clientDir, only = "/") {
	const blake3 = await createBLAKE3();
	return Object.fromEntries(
		walk(clientDir)
			.map((file) => [`/${relative(clientDir, file)}`, file])
			.filter(([path]) => path.startsWith(only) && !["/_headers", "/_redirects", "/.assetsignore"].includes(path))
			.map(([path, file]) => {
				const bytes = readFileSync(file);
				const hash = blake3.init().update(bytes.toString("base64")).update(extname(file).slice(1)).digest("hex").slice(0, 32);
				return [path, { hash, size: bytes.length, contentType: TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", file }];
			}),
	);
}

export const withoutFiles = (assets) => Object.fromEntries(Object.entries(assets).map(([path, { file: _file, ...entry }]) => [path, entry]));

export function bucket(acct) {
	const cf = cloudflare(acct);
	const store = r2RestStore(acct);
	const put = (key, body, type) => cf.call("PUT", `/r2/buckets/${RELEASES_BUCKET}/objects/${key}`, body, { "content-type": type });
	return {
		cf,
		store,
		put,
		async ensure() {
			try {
				await cf.call("POST", "/r2/buckets", { name: RELEASES_BUCKET });
			} catch (error) {
				if (!(error instanceof CloudflareError && error.status === 409)) throw error;
			}
		},
		/** Upload the assets the bucket does not have yet (content-addressed, shared by every release). */
		async putAssets(assets) {
			const queue = Object.values(assets);
			await Promise.all(
				Array.from({ length: 8 }, async () => {
					for (let asset = queue.shift(); asset; asset = queue.shift()) {
						if (await store.get(`assets/${asset.hash}`)) continue;
						await put(`assets/${asset.hash}`, readFileSync(asset.file), asset.contentType);
					}
				}),
			);
		},
		async current() {
			const bytes = await store.get("current.json");
			return bytes ? JSON.parse(new TextDecoder().decode(bytes)) : {};
		},
	};
}
