#!/usr/bin/env node
/* What one cold descent fetches, from the archive itself.
 *
 *   node scripts/probe-descent-bytes.mjs [archive]
 *
 * The browser cannot report PMTiles bytes: the protocol reads through `fetch` inside the map's
 * worker, which is not in the window's resource timing (measured: the capture's per-step tile
 * accounting is empty for every step). So this counts what a cold descent *can* fetch, offline:
 * for each camera zoom from 10 to 16.5, the tiles that cover a 1440x900 viewport at the
 * archive's own tile zoom, with no cache reuse. It is an upper bound on bytes and an exact count
 * of tile requests.
 *
 * The "before" figure is the same descent with the source floored at z14, as the shipped style
 * declared it.
 */
import { PmTiles } from "/home/admin/costa-atlas-spikes/roofmesh/mesh-read.mjs";

const ARCHIVE = process.argv[2] ?? "/home/admin/costa-atlas-spikes/heights/out6/heights.pmtiles";
const pm = new PmTiles(ARCHIVE);
const W = 1440, H = 900, LAT = 20.2116;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Web-mercator tile coordinates of the viewport at a camera zoom and pitch 50.
const LON = -87.4636;
const MERC = {
	x: (LON + 180) / 360,
	y: (1 - Math.log(Math.tan((LAT * Math.PI) / 180) + 1 / Math.cos((LAT * Math.PI) / 180)) / Math.PI) / 2,
};
const tileRange = (cameraZoom, pitchDeg) => {
	const z = Math.floor(clamp(cameraZoom, 12, 15));
	const worldPx = 512 * 2 ** cameraZoom; // screen pixels across the whole mercator world
	const tileZoom = 2 ** z;
	const px = W / 2, py = H / 2;
	// A pitched view covers more ground vertically; 1/cos(pitch) approximates the ground span.
	const spanY = (H * 1.9) / Math.cos((pitchDeg * Math.PI) / 180);
	const toTile = (dx, dy) => ({ x: Math.floor((MERC.x + dx / worldPx) * tileZoom), y: Math.floor((MERC.y + dy / worldPx) * tileZoom) });
	const a = toTile(-px, -spanY / 2);
	const b = toTile(px, spanY / 2);
	return { z, x0: clamp(a.x, 0, tileZoom - 1), x1: clamp(b.x, 0, tileZoom - 1), y0: clamp(a.y, 0, tileZoom - 1), y1: clamp(b.y, 0, tileZoom - 1) };
};

const descent = (floor) => {
	const seen = new Set();
	let requests = 0, bytes = 0, misses = 0;
	for (let zoom = 10; zoom <= 16.5 + 1e-9; zoom += 0.25) {
		const { z, x0, x1, y0, y1 } = tileRange(zoom, 50);
		if (z < floor) continue;
		for (let x = x0; x <= x1; x += 1) {
			for (let y = y0; y <= y1; y += 1) {
				const key = `${z}/${x}/${y}`;
				if (seen.has(key)) continue;
				seen.add(key);
				const raw = pm.tile(z, x, y);
				requests += 1;
				if (!raw) { misses += 1; continue; }
				bytes += raw.length;
			}
		}
	}
	return { floor, tiles: requests, served: requests - misses, missing: misses, kb: +(bytes / 1024).toFixed(1) };
};

console.log(JSON.stringify({ after: descent(12), before: descent(14) }, null, 1));
