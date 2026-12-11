#!/usr/bin/env node
/* What a custom WebGL building layer would cost at z13, from the archive's own geometry.
 *
 *   node scripts/probe-custom-layer-cost.mjs [archive]
 *
 * The same arithmetic the roofmesh spike used for its cost gate, applied to the extrusion a
 * custom layer would draw: one prism per footprint (2 triangles per ring edge for the walls,
 * n-2 for the roof), one draw call per visible tile, and no per-feature paint.
 *
 * It is a count, not a frame time. Software GL on this box cannot price either.
 */
import { PmTiles, archiveTile, tileBounds } from "/home/admin/costa-atlas-spikes/roofmesh/mesh-read.mjs";

const ARCHIVE = process.argv[2] ?? "/home/admin/costa-atlas-spikes/heights/out6/heights.pmtiles";
const pm = new PmTiles(ARCHIVE);
const TULUM = { lon: -87.4636, lat: 20.2116 };
const tileOf = (z, lon, lat) => {
	const n = 2 ** z;
	return {
		x: Math.floor(((lon + 180) / 360) * n),
		y: Math.floor(((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * n),
	};
};

// A 1440x900 view at pitch 50 and bearing 0 covers more than one tile at every zoom; three by
// three is the standard estimate the style's own draw-call count sits on.
const rows = [];
for (const z of [12, 13, 14, 15]) {
	const c = tileOf(z, TULUM.lon, TULUM.lat);
	let footprints = 0, vertices = 0, tris = 0, bytes = 0, tiles = 0, minZoomUsed = z;

	for (let dx = -1; dx <= 1; dx += 1) {
		for (let dy = -1; dy <= 1; dy += 1) {
			const raw = pm.tile(z, c.x + dx, c.y + dy);
			if (!raw) continue;
			tiles += 1;
			bytes += raw.length;
			for (const feature of archiveTile(pm, z, c.x + dx, c.y + dy)) {
				for (const ring of feature.rings) {
					const n = ring.length;
					if (n < 3) continue;
					footprints += 1;
					vertices += n * 2; // wall base + wall top; a real layer would share the cap ring
					tris += 2 * n + (n - 2) * 2; // walls, roof plane, floor plane
				}
			}
		}
	}
	rows.push({ zoom: z, tiles, footprints, vertices, triangles: tris, kb: +(bytes / 1024).toFixed(1), drawCalls: tiles });
}
console.log(JSON.stringify(rows, null, 1));
