#!/usr/bin/env node
/**
 * Does a site actually serve the map set its front names?
 *
 * A front is built and released from disk, so it can name a content-addressed set that was
 * never uploaded to the shared bucket — dev serves the set from the local directory and never
 * notices. The site then answers 404 for every map asset and the map never boots. This reads
 * `map-assets.json` (the set hash and its 18 files) and asks the site itself for each one.
 *
 *   node front/scripts/atlas-map/verify-published.mjs <origin>
 *   node front/scripts/atlas-map/verify-published.mjs https://wh-test-adapter-emdash.weareheadless.site
 *
 * Exit 0 only when every file answers 200. Run it after a front release, before telling anyone
 * the site is live. Needs no credentials: it is the public read, the same one a page makes.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const origin = (process.argv[2] ?? "").replace(/\/$/, "");
if (!/^https?:\/\//.test(origin)) {
	console.error("usage: node front/scripts/atlas-map/verify-published.mjs <origin>");
	process.exit(2);
}

const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../../src/designs/atlas/map-assets.json", import.meta.url)), "utf8"));
const base = `${origin}${manifest.base}${manifest.hash}/`;

const rows = [];
for (const name of Object.keys(manifest.files)) {
	let status = 0;
	let size = 0;
	let detail = "";
	try {
		const response = await fetch(`${base}${name}`, { method: "HEAD", redirect: "follow" });
		status = response.status;
		size = Number(response.headers.get("content-length") ?? 0);
	} catch (error) {
		detail = String(error).slice(0, 120);
	}
	rows.push({ name, status, size, want: manifest.files[name].size, detail });
}

let failed = 0;
for (const row of rows) {
	const ok = row.status === 200;
	if (!ok) failed += 1;
	const size = row.size ? ` ${row.size} B` : "";
	console.log(`${ok ? "PASS" : "FAIL"}  ${row.status || "----"}  ${row.name}${size}${row.detail ? `  ${row.detail}` : ""}`);
}
console.log(`\n${rows.length - failed}/${rows.length} files served from ${base}`);
process.exit(failed ? 1 : 0);
