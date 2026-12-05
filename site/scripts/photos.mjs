#!/usr/bin/env node
/**
 * Photos for a design's starter pack (pack.json), from Unsplash.
 *
 *   node scripts/photos.mjs search "<query>" [count] [--landscape|--portrait|--squarish]
 *       prints id, size, description and a small preview URL for each result. Look at the
 *       previews (download one and open it) and choose by what the photo shows.
 *   node scripts/photos.mjs value <id> "<alt text>"
 *       prints the image field value to paste into pack.json (shown from Unsplash, credited).
 *
 * Needs UNSPLASH_ACCESS_KEY (the demo key allows 50 requests an hour, shared with live
 * sites: search once per slot, then use "value").
 */
const KEY = process.env.UNSPLASH_ACCESS_KEY;
if (!KEY) throw new Error("UNSPLASH_ACCESS_KEY is required");
const [command, ...args] = process.argv.slice(2);
// Search results carry everything a value needs, so "value" reads them from this cache and
// costs no request (the demo key allows 50 an hour).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const CACHE = new URL("../.photo-cache.json", import.meta.url);
const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};
const api = async (path) => {
	const response = await fetch(`https://api.unsplash.com${path}`, { headers: { authorization: `Client-ID ${KEY}`, "accept-version": "v1" } });
	if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
	return response.json();
};

if (command === "search") {
	const [query, count = "8", shape] = args;
	const orientation = shape?.replace(/^--/, "");
	const found = await api(`/search/photos?query=${encodeURIComponent(query)}&per_page=${count}&content_filter=high${orientation ? `&orientation=${orientation}` : ""}`);
	for (const photo of found.results) cache[photo.id] = photo;
	writeFileSync(CACHE, JSON.stringify(cache));
	for (const photo of found.results) {
		console.log(`${photo.id}  ${photo.width}x${photo.height}  ${photo.alt_description ?? photo.description ?? ""}\n    ${photo.urls.raw}&w=480&q=60&auto=format`);
	}
} else if (command === "value") {
	const [id, alt = ""] = args;
	const photo = cache[id] ?? (await api(`/photos/${id}`));
	const separator = photo.urls.raw.includes("?") ? "&" : "?";
	console.log(
		JSON.stringify(
			{
				provider: "unsplash",
				id: photo.id,
				previewUrl: `${photo.urls.raw}${separator}w=400&q=60&auto=format&fit=max`,
				filename: `unsplash-${photo.id}.jpg`,
				mimeType: "image/jpeg",
				width: photo.width,
				height: photo.height,
				alt,
				caption: `Photo by ${photo.user.name} on Unsplash`,
				dominantColor: photo.color ?? undefined,
				meta: { raw: photo.urls.raw, photographer: photo.user.name, photographerUrl: photo.user.links.html, photoUrl: photo.links.html },
			},
			null,
			"\t",
		),
	);
} else {
	console.error('usage: photos.mjs search "<query>" [count] [--landscape|--portrait|--squarish] | value <id> "<alt>"');
	process.exit(2);
}
