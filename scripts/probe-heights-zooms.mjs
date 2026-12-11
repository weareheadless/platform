#!/usr/bin/env node
/* Offline probe of the heights archive: what geometry each zoom actually carries.
 *
 *   node scripts/probe-heights-zooms.mjs [archive]
 *
 * Reports, per zoom (12-15) over the Tulum window that a z13 camera sees, and over one
 * tile: features, mean/median height, byte size of the tile, and the built-up area the
 * footprints claim. This answers "do z12/z13 tiles carry enough geometry to extrude".
 */
import { PmTiles, archiveTile } from "/home/admin/costa-atlas-spikes/roofmesh/mesh-read.mjs";

const ARCHIVE = process.argv[2] ?? "/home/admin/costa-atlas-spikes/heights/out6/heights.pmtiles";
const pm = new PmTiles(ARCHIVE);
const TULUM = { lon: -87.4636, lat: 20.2116 };

const tileOf = (z, lon, lat) => {
	const n = 2 ** z;
	const x = Math.floor(((lon + 180) / 360) * n);
	const y = Math.floor(((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * n);
	return { x, y };
};

const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0);

// Metres per tile coordinate at this latitude, for a tile's area accounting.
const tileAreaM2 = (z, lat) => {
	const earth = 6378137;
	const w = (2 * Math.PI * earth * Math.cos((lat * Math.PI) / 180)) / 2 ** z;
	return w * w;
};

const rows = [];
for (let z = 12; z <= 15; z += 1) {
	const c = tileOf(z, TULUM.lon, TULUM.lat);
	// A 3x3 block around the centre tile is roughly a 1280x800 screen at that zoom.
	let features = 0, bytes = 0, heightSum = 0, heights = [], areaShare = 0, tiles = 0;
	const area = tileAreaM2(z, TULUM.lat);
	for (let dx = -1; dx <= 1; dx += 1) {
		for (let dy = -1; dy <= 1; dy += 1) {
			const raw = pm.tile(z, c.x + dx, c.y + dy);
			if (!raw) continue;
			tiles += 1;
			bytes += raw.length;
			const feats = archiveTile(pm, z, c.x + dx, c.y + dy);
			features += feats.length;
			let fp = 0;
			for (const f of feats) {
				const h = Number(f.props.height ?? 6);
				heights.push(h);
				heightSum += h;
				for (const ring of f.rings) {
					let s = 0;
					for (let i = 0; i < ring.length; i += 1) {
						const [x1, y1] = ring[i];
						const [x2, y2] = ring[(i + 1) % ring.length];
						s += x1 * y2 - x2 * y1;
					}
					fp += Math.abs(s / 2);
				}
			}
			areaShare += fp / 9; // tile-local area is in 1/4096 units of the tile, not degrees
		}
	}
	rows.push({
		zoom: z,
		tiles,
		features,
		bytes,
		kb: +(bytes / 1024).toFixed(1),
		meanHeight: +(heightSum / (features || 1)).toFixed(1),
		medianHeight: median(heights),
		// footprint area share of the 3x3 window, from the tile-local shoelace above
		footprintShare: +(areaShare / (9 * 4096 * 4096) / 9).toFixed(4),
	});
}
console.log(JSON.stringify(rows, null, 1));
