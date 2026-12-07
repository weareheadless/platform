/**
 * A town/coordinate audit for the Atlas catalogue.
 *
 *   WH_DEV_SITE=https://<site> WH_DEV_TOKEN=/path/to/pipeline-token \
 *     node scripts/check-towns.mjs
 *
 * The page names a listing's town from `town_slug`; the map frames the listing's `lat`/`lng`.
 * If the nearest published town centroid is a different town, the page and the map disagree.
 * This script lists every such listing (slug, stated town, coordinate town, distances) so the
 * pipeline can fix the data. It never changes a listing: the front must not guess a town.
 *
 * The nearest centroid is the only town reference the catalogue publishes; a place's `bounds`
 * are built from its own listings, so they cannot be used to check those same listings.
 */
import { readFileSync } from "node:fs";

const site = process.env.WH_DEV_SITE;
const tokenFile = process.env.WH_DEV_TOKEN;
if (!site || !tokenFile) {
	console.error("WH_DEV_SITE and WH_DEV_TOKEN (a token file) are required");
	process.exit(2);
}
const token = readFileSync(tokenFile, "utf8").trim();
const base = `${site.replace(/\/$/, "")}/_emdash/api/content`;

async function all(collection) {
	const rows = [];
	let cursor = null;
	for (let page = 0; page < 10; page += 1) {
		const url = `${base}/${collection}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
		const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
		if (!response.ok) throw new Error(`${collection}: ${response.status} ${await response.text()}`);
		const body = await response.json();
		const data = body.data ?? body;
		rows.push(...(data.items ?? []));
		cursor = data.nextCursor;
		if (!cursor) break;
	}
	return rows;
}

const distanceMeters = (a, b) => {
	const radius = 6371000;
	const rad = (value) => (value * Math.PI) / 180;
	const dLat = rad(b.lat - a.lat);
	const dLng = rad(b.lng - a.lng);
	const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
	return 2 * radius * Math.asin(Math.sqrt(h));
};

const [listingRows, placeRows] = await Promise.all([all("listings"), all("places")]);
const places = placeRows
	.map((row) => ({
		slug: row.data?.town_slug ?? row.slug,
		name: row.data?.town ?? row.data?.title ?? row.data?.town_slug,
		centroid: row.data?.facts?.centroid ?? null,
	}))
	.filter((place) => place.slug && place.centroid && Number.isFinite(place.centroid.lat) && Number.isFinite(place.centroid.lng));

let audited = 0;
let noCoordinates = 0;
const disagreements = [];
const remote = [];

for (const row of listingRows) {
	const data = row.data ?? row;
	const lat = data.lat;
	const lng = data.lng;
	if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
		noCoordinates += 1;
		continue;
	}
	audited += 1;
	const point = { lat, lng };
	const stated = data.town_slug ?? null;
	const ranked = places
		.map((place) => ({ place, meters: distanceMeters(point, place.centroid) }))
		.sort((a, b) => a.meters - b.meters);
	const nearest = ranked[0];
	if (!nearest) continue;
	const statedPlace = ranked.find((row_) => row_.place.slug === stated) ?? null;
	if (nearest.place.slug !== stated) {
		disagreements.push({
			slug: row.slug ?? data.slug ?? data.title,
			title: data.title,
			stated,
			coordinateTown: nearest.place.slug,
			coordinateName: nearest.place.name,
			coordinateKm: Math.round(nearest.meters / 100) / 10,
			statedKm: statedPlace ? Math.round(statedPlace.meters / 100) / 10 : null,
			lat,
			lng,
		});
	}
	if (nearest.meters > 25_000) {
		remote.push({ slug: row.slug ?? data.slug ?? data.title, title: data.title, stated, coordinateTown: nearest.place.slug, coordinateKm: Math.round(nearest.meters / 100) / 10, lat, lng });
	}
}

console.log(`towns: ${places.length} published centroids`);
console.log(`listings audited: ${audited} with coordinates, ${noCoordinates} without`);
console.log(`disagreements: ${disagreements.length}`);
for (const row of disagreements) {
	console.log(
		`  ${row.slug} | ${row.title} | stated ${row.stated} | coordinates in ${row.coordinateTown} (${row.coordinateName}) | ${row.coordinateKm} km to ${row.coordinateTown}${row.statedKm === null ? "" : `, ${row.statedKm} km to ${row.stated}`} | ${row.lat.toFixed(4)}, ${row.lng.toFixed(4)}`,
	);
}
if (remote.length) {
	console.log(`remote (>25 km from any town centroid): ${remote.length}`);
	for (const row of remote) console.log(`  ${row.slug} | stated ${row.stated} | ${row.coordinateKm} km to ${row.coordinateTown} | ${row.lat.toFixed(4)}, ${row.lng.toFixed(4)}`);
}
console.log("No listing was changed: this is a data report, not a front rule.");
process.exit(0);
