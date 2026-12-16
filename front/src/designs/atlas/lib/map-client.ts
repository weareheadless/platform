/**
 * The live map: the same ground as the still (Protomaps vector tiles drawn as an editorial
 * relief), with the catalogue as native MapLibre layers — clustered dots at the coast, one dot
 * per development up close, the selected one in coral.
 *
 * It is loaded only when the visitor asks for it (`activateMap`), never on page load. Once it
 * is up, MapLibre renders on demand: there is no tour, no per-frame overlay and no animation
 * loop, so an idle map costs nothing.
 */
import { MAP_BASE, mapAsset } from "./map-assets";
import { initPoiOverlay } from "./poi-overlay";
import { createJourneyPins, type PinView } from "./journey-pins";
import { createReveal, type Reveal } from "./reveal";
import { createBeaconLayer, beaconMetrics } from "./beacon-layer.mjs";
import { flightPlan, sampleFlight, redirectFlight, DESKTOP_FLIGHT, PHONE_FLIGHT, type FlightKnot } from "./arrival";
import { createRoofMeshLayer, COAST_LIGHT } from "./roofmesh-layer.mjs";
import { createTreesLayer } from "./trees-layer.mjs";
import { createShadowLayer } from "./shadow-layer.mjs";
import { createSeaLayer } from "./sea-layer.mjs";
import { resolveMoment, celestialLight } from "./sun.mjs";
import { clockPalette, shadeStrength, type ClockPalette } from "./clock.mjs";
import { WALK_MAX_PITCH } from "./journey";
import { REGION_VIEW } from "./region";
import { createBloomLayer } from "./bloom-layer.mjs";
import { createMiniatureLayer, createAmbientDriver } from "./miniature-layer.mjs";
import { parseEnhance, choosePixelRatio, BLOOM, GRAIN, type Enhance, type RatioPick } from "./enhance";
import { MATERIAL_KIT } from "./materials-manifest";
import { parseMaterialsFlag, MATERIAL_PATTERN_PIXEL_RATIO } from "./material-kit.mjs";
import { parseAtmosphereFlag, parseWorldFlag } from "./skysea.mjs";
import { selectSkySeaAssets } from "./skysea-assets.mjs";

type Town = { name: string; lng: number; lat: number; n: number };

type MapPayload = {
	id: string;
	locale: "en" | "es";
	mode: "home" | "listings" | "town" | "listing";
	variant?: "dots" | "coast";
	hoods?: { name: string; key?: string; lng: number; lat: number; n: number }[];
	center: [number, number] | null;
	bounds?: [[number, number], [number, number]] | null;
	zoom: number | null;
	pitch: number | null;
	points: [number, number, number | null, string, string, string, string, number, string][];
	photos?: Record<string, string>;
	/**
	 * The workspace's reveal card data, by slug: what the card says and the photograph it asks
	 * for at 2×. Only the workspace sends it; no other map variant has a reveal.
	 */
	reveal?: Record<string, { price: string; beds: string | null; area: string | null; href: string; hood: string | null; photo: { src: string; width: number; height: number } | null }>;
	towns: Town[];
	homeTown: Town | null;
	poiUrl: string | null;
	attribution: string;
	explorer: {
		city: { slug: string; center: [number, number] | null; bounds: [[number, number], [number, number]] | null } | null;
		dev: [number, number] | null;
		devSlug: string | null;
		pois: { lng: number; lat: number; label: string }[];
	} | null;
	nearby: {
		dev: [number, number];
		name: string;
		pois: { lng: number; lat: number; name: string | null; category: string; meters: number; distance: string; label: string }[];
	} | null;
};

const PALETTE = {
	ivory: "#f6f1e7",
	earth: "#f4ecdd",
	// `vegetation` is the dot field's own ground colour; the three greens below are the coast's
	// split under its canopy. Keeping both is deliberate: the dot tile is a picture of the
	// ground, not a wash over it, and aliasing `vegetation` to `vegMid` would recolour `/`.
	vegetation: "#cfe0c2",
	vegDark: "#7f9c72",
	vegMid: "#a9c08d",
	vegPark: "#c2d5a5",
	water: "#b9ded9",
	beach: "#ecd9b8",
	urban: "rgba(20,20,19,0.10)",
	roadCasing: "rgba(110,86,60,0.38)",
	roadMinor: "#cdb99b",
	roadMajor: "#bfa37f",
	edge: "rgba(115,90,65,0.34)",
	ink: "#141413",
	coral: "#d97757",
};

/**
 * The workspace's ground. The editorial dot matrix belongs to the reading pages; a tool needs
 * water that reads as water, vegetation that reads as jungle, and a city that does not look
 * like a beige photocopy. Same tiles, same geometry, different argument.
 */
const COAST = {
	background: "#f3ddc8",
	// The ground is a real classification, not a wash: `landcover.pmtiles` paints ESA
	// WorldCover's 10 m classes (tree, shrub, grass, built, bare, wetland, mangrove, water).
	// `land` is only the fallback outside that raster's corridor, so it matches its tree class.
	land: "#42604a",
	// The Caribbean is turquoise over sand, not a pale grey-blue. This is a stated stylistic
	// choice, not bathymetry: one flat sea colour plus the existing shallow line, no depth map.
	water: "#17727f",
	shallow: "#7fd0cc",
	beach: "#f2e6c8",
	// The three greens the workspace's vector vegetation draws under the canopy. The coast
	// keeps its cooler family; `land` is the fallback outside the WorldCover corridor and
	// matches the middle green so the split does not band at its edge.
	vegDark: "#2f4a37",
	vegMid: "#42604a",
	vegPark: "#57705a",
	// The town's built fabric at city scale. OSM's own residential polygons, painted warm:
	// a settlement is the one thing on this map that must not be the same colour as the
	// jungle beside it. It is a wash, not a roof, so it stays translucent and hands over to
	// the real roofs by z14.
	fabric: "#cf9068",
	// The workspace's own ink, not the reading pages' warm brown: the same structure, the
	// cooler argument. A tint is shade, so it stays under a fifth; 0.17 is what gives the
	// blocks mass at the landing without turning the streets black.
	urban: "rgba(18,49,59,0.17)",
	// The casing is the darker edge, the carriageway the lighter line inside it. R4: one warm
	// sand for every carriageway class — the teal ink that used to draw the streets read as a
	// grey band over the jungle and as a second surface beside the roofs. The casing keeps its
	// colour but only exists below z14 by day; after dark it is the street light's pool (R9).
	roadCasing: "rgba(18,49,59,0.30)",
	roadMinor: "#e0cda9",
	roadMajor: "#e0cda9",
	// The surfaces behind the streets. A walking street is paving, not carriageway: it is lighter
	// than a road and wider than an alley, so it reads as the band the town is actually used on.
	// A promenade is paving, so it is the palest surface on the map and lighter than the
	// carriageway beside it: the band a town is actually used on.
	roadWalk: "#f4ecda",
	roadWalkEdge: "rgba(18,49,59,0.26)",
	roadService: "#e0cda9",
	// Landuse the map never drew: a mown pitch, a playground's sand, a cemetery's grey-green, bare
	// rock, a pier's planking. These are OSM's own kinds in the shipped basemap, not new data.
	pitch: "#8aa06b",
	playground: "#e9d6b2",
	cemetery: "#7d9479",
	rock: "#d6d0c2",
	pier: "#d7c9b0",
	// Street trees. WorldCover paints the canopy areas; a mapped tree is the one standing on a
	// street, so it is a canopy blob with its own ground shadow, never a pin.
	treeDot: "#2f4a37",
	edge: "rgba(18,49,59,0.34)",
	ink: "#12313b",
	coral: "#e0644a",
};

const color01 = (hex: string): [number, number, number] => {
	const n = parseInt(hex.slice(1), 16);
	return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

/** A zoom ramp: a sorted list of `[zoom, value]` stops, clamped outside the ends. */
type Ramp = [number, number][];

/** The value of a ramp at `z` (MapLibre clamps outside the stop range; so does this). */
function rampAt(stops: Ramp, z: number): number {
	if (z <= stops[0][0]) return stops[0][1];
	for (let i = 1; i < stops.length; i++) {
		if (z <= stops[i][0]) {
			const [z0, v0] = stops[i - 1];
			const [z1, v1] = stops[i];
			return z0 === z1 ? v1 : v0 + ((v1 - v0) * (z - z0)) / (z1 - z0);
		}
	}
	return stops[stops.length - 1][1];
}

/** A ramp as one *top-level* zoom interpolate, every value multiplied by `scale`.
 *
 *  The style validator rejects a `zoom` expression nested inside any other expression ("may only
 *  be used as input to a top-level step or interpolate"), and a rejected `setPaintProperty` is
 *  silent apart from a console `map error`. So anything that is a product of a zoom ramp and
 *  another factor is folded numerically here instead. */
function rampPaint(stops: Ramp, scale = 1): any {
	const flat: number[] = [];
	for (const [z, v] of stops) flat.push(z, +(v * scale).toFixed(4));
	return ["interpolate", ["linear"], ["zoom"], ...flat];
}

/** The ground's two raster levels and their one handover (R6b).
 *
 *  The coarse z9 pass paints the first frame within a couple of requests; the z13 level is the
 *  real 10 m classification and is what the coast pose (z13.2) needs — at 13.2 a z9 tile is
 *  18x overzoomed, which is a flat surface, while z13 is only 1.15x. The handover is half a zoom
 *  at z12, short enough that the join is one blend, long enough that it is not a step. Both
 *  levels take the same identity clock group, so only sharpness changes across it, not colour.
 *
 *  The coarse is *held at its full opacity* while the detail fades in over it, and is cut at
 *  12.3 where the detail reaches 1 — a stacked crossfade. Fading both ends toward each other
 *  (coarse 1->0 while detail 0->1) would leave ~24% of the `earth` fill unpainted at the
 *  midpoint, which is a pale sage band across the jungle: a colour shift, not a handover. */
const LANDCOVER_LEVELS = {
	coarse: { stops: [[11.8, 1], [12.3, 1]] as Ramp, maxzoom: 12.3 },
	// The layer exists from 12 (a little under the first stop) but its source starts at z13, so
	// MapLibre overzooms a z13 tile 2x through the crossfade and 1.15x at the coast pose.
	detail: { stops: [[11.8, 0], [12.3, 1]] as Ramp, minzoom: 12 },
};

/** Above z13.9 a road has a casing by day; by 14.4 it has none, and after dark the casing is the
 *  street light's pool at every zoom (R4). */
const CASING_DAY: Ramp = [[13.9, 1], [14.4, 0]];

/**
 * The model-material prototype, now on the clock.
 *
 * The first model pass is the night state: ink ground, black glass sea, a bone town and warm
 * windows. The second pass is the day state: pale sky, slate ground, the same bone volumes.
 * They are two samples of one material system in `clock.mjs`, sampled by the sun's elevation,
 * not two skins. The map's light, the roof mesh and the sea are driven from the same celestial
 * light in `applyClockLight`, so the sun (and after sunset the moon) lights every material.
 *
 * The landscape look does not call this function; its first-light stills are unchanged.
 */
function applyModelLook(map: any, clock: ClockPalette, shade: number, grain: any = null, coast = false) {
	const set = (id: string, property: string, value: any) => {
		if (!map.getLayer(id)) return;
		try {
			map.setPaintProperty(id, property, value);
		} catch (error) {
			console.warn("[atlas] model paint skipped", id, property, String(error).slice(0, 80));
		}
	};
	// The reading pages' dot matrix is a fill pattern, so a fill-color alone would leave the
	// ivory landscape dots on top of the clock's slate. Rebuild the same four tiles in the
	// hour's colours; the pattern stays the reading pages' texture, only its palette moves.
	// A new image name per colour, not `updateImage`: the pattern texture is cached by layer,
	// so re-pointing the paint is what makes the new hour visible. The coast workspace has no
	// dots image and must keep its plain classified ground.
	const dotLook = map.hasImage("dots-land");
	const dots = (layer: string, background: string, dot: string, size: number, radius: number) => {
		if (!dotLook || !map.getLayer(layer)) return;
		const image = `model-${layer}-${background.slice(1)}`;
		if (!map.hasImage(image)) map.addImage(image, dotPattern(background, dot, size, radius));
		map.setPaintProperty(layer, "fill-pattern", image);
	};
	dots("earth", clock.earth, "rgba(255,255,255,0.16)", 12, 0.9);
	dots("water", clock.water, "rgba(255,255,255,0.16)", 8, 1.1);
	dots("vegetation", clock.vegetation.dark, "rgba(255,255,255,0.12)", 9, 1.0);
	dots("beach", clock.beach, "rgba(10,15,18,0.14)", 6, 0.9);
	set("bg", "background-color", clock.bg);
	set("earth", "fill-color", dotLook ? clock.earth : clock.land);
	// Ground: the classified raster is kept but graded to the hour's slate/ink. At night it is
	// held back rather than switched off, so the base still has detail under the roads.
	//
	// R6: the archive carries the ground's own colours (`docs/LAND_COVER.md`), so the day key is
	// the identity map here — the same class colour at the z9 entry, on the descent and at the
	// area view. R6b: the two levels hand over once, at z12 (see `LANDCOVER_LEVELS`); the hour's
	// opacity scales both, folded into the stops because a product with a zoom expression is
	// rejected by the style validator.
	const lc = clock.landcover;
	set("landcover-coarse", "raster-opacity", rampPaint(LANDCOVER_LEVELS.coarse.stops, lc.opacity));
	set("landcover", "raster-opacity", rampPaint(LANDCOVER_LEVELS.detail.stops, lc.opacity));
	for (const id of ["landcover-coarse", "landcover"]) {
		set(id, "raster-brightness-min", lc.min);
		set(id, "raster-brightness-max", lc.max);
		set(id, "raster-contrast", lc.contrast);
		set(id, "raster-saturation", lc.saturation);
	}
	// The landscape's canopy images are daylight greens and outrank `fill-color`; each state
	// gets its own tiny mottled tile in the hour's vegetation colour. The name carries the
	// colour, so a focus-return repaint reuses it instead of stacking a new image.
	//
	// R4: the vector greens are a wash *over* the classified raster, and at the shipped day they
	// lighten it toward mint. They stay for the region entry (the reviewed z9 frame) and fade
	// out over the same window the raster is re-keyed in, so from the area view up the ground is
	// one material — the classification — with the canopy's own layers on top of it.
	const vegOpacity = ["interpolate", ["linear"], ["zoom"], 12.2, clock.vegetation.opacity, 12.9, 0];
	const modelCanopies: [string, string, string][] = [
		["vegetation-dark", "model-clock-canopy-dark", clock.vegetation.dark],
		["vegetation-mid", "model-clock-canopy-mid", clock.vegetation.mid],
		["vegetation-park", "model-clock-canopy-park", clock.vegetation.park],
	];
	for (const [layer, prefix, background] of modelCanopies) {
		const image = `${prefix}-${background.slice(1)}`;
		if (!map.hasImage(image)) map.addImage(image, canopyPattern(background));
		set(layer, "fill-color", background);
		// R6: the wash is the region entry's, and it must be gone by the area view — the ground
		// from 12.9 up is the archive alone, so a dark olive wash is not lifted by a pale one.
		// One top-level interpolate: the previous product with a zoom expression was rejected by
		// the style validator, so the wash never actually faded.
		set(layer, "fill-opacity", vegOpacity);
		set(layer, "fill-pattern", image);
	}
	// The tree-only mottle (`canopy-grain.pmtiles`) is a shade between crowns by day and by
	// night: identity levels, the hour's opacity. It now carries a lit side as well as shade,
	// because below the crowns' z14.5 floor the classified raster is the whole canopy.
	//
	// R6 drew the z14-only archive at the coast pose and the numbers did not pay (9 px local
	// L* sd 6.42 with no layer, 6.49 / 6.61 / 6.90 at opacity 0.23 / 0.55 / 1.0). The reason
	// was not the mottle but its range: a 256 px raster source is asked for zoom
	// round(mapZoom + 1), so the 13.2 coast camera draws z14 tiles minified, and an archive
	// with no z13 tiles cannot paint the band above them at all. The archive now carries z13
	// and z14, and both tones at both zooms; the coast pose's ground texture reads 5.93 -> 7.09
	// (still short of the reference's 10.38; the fill-crown lane owns the rest).
	set("canopy-grain", "raster-opacity", grain ?? clock.canopy.opacity);
	set("canopy-grain", "raster-brightness-min", clock.canopy.min);
	set("canopy-grain", "raster-brightness-max", clock.canopy.max);
	set("canopy-grain", "raster-contrast", clock.canopy.contrast);
	// R10 material prototype: the textured canopy layer exists only with ?materials=on. Day is
	// the full foliage sheet; at night it is dimmed and desaturated so R9's dark town is kept.
	if (map.getLayer("atlas-canopy-mat")) {
		const nightF = clock.night;
		set("atlas-canopy-mat", "raster-opacity", 0.94 - 0.58 * nightF);
		set("atlas-canopy-mat", "raster-brightness-min", 0.02);
		set("atlas-canopy-mat", "raster-brightness-max", 1.0 - 0.66 * nightF);
		set("atlas-canopy-mat", "raster-contrast", 0.16 + 0.02 * nightF);
		set("atlas-canopy-mat", "raster-saturation", -0.16 - 0.37 * nightF);
	}
	// The wall and roof pattern overlays follow the clock too: full in daylight, held back
	// after dark so the warm window light stays the only bright thing in the night frame.
	for (const id of ["atlas-mat-walls", "atlas-mat-roofs"]) {
		if (map.getLayer(id)) set(id, "fill-extrusion-opacity", 1.0 - 0.7 * clock.night);
	}
	for (const id of ["landuse-pitch", "landuse-playground", "landuse-cemetery", "landuse-rock"]) {
		set(id, "fill-color", clock.vegetation.park);
		set(id, "fill-opacity", 0.35);
	}
	set("beach", "fill-color", clock.beach);
	set("water", "fill-color", clock.water);
	set("shallow", "line-color", clock.shallow);
	set("sand-band", "line-color", clock.sand);
	set("surf", "line-color", clock.surf);
	set("surf", "line-opacity", 0.5);
	set("coast", "line-color", clock.coast);
	set("coast", "line-opacity", 0.35);
	// Roads: the casings disappear into the hour's field; the carriageways stay thin sand
	// lines. R4: above the city frame a road has no casing by day. After dark the casing is the
	// pool of street light under the road line: the same existing line, blurred wider, not a
	// new pass, and it is what R9's street lights read — so the clock brings it back at every
	// zoom while `windows` is high.
	//
	// R6b: the opacity is `base(z) * (day(z) * (1 - glow) + glow)`. That product cannot be
	// written as an expression — a zoom ramp inside a product is rejected outright, which is why
	// no casing opacity had ever applied and the day drop above z14 did not exist. The product is
	// folded here instead: base and the day factor are sampled at the union of their stops and
	// emitted as one top-level interpolate. At night the day factor is 1 at every zoom, so the
	// base ramp is emitted as it stands.
	const glow = clock.windows;
	const casingAt = (base: Ramp, atGlow: number = glow) => {
		if (atGlow >= 0.99) return rampPaint(base);
		const stops = [...new Set([...base.map(([z]) => z), ...CASING_DAY.map(([z]) => z)])].sort((a, b) => a - b);
		const folded: number[] = [];
		for (const z of stops) folded.push(z, +(rampAt(base, z) * (rampAt(CASING_DAY, z) * (1 - atGlow) + atGlow)).toFixed(4));
		return ["interpolate", ["linear"], ["zoom"], ...folded];
	};
	// Coast-only jungle fade: below the detailed town scale a carriageway sits closer to the
	// ground so the canopy reads over it; by z14.5 the shipped paint is back. This is folded
	// here, not in the style, because the style's own opacity for these layers is replaced by
	// the hour's paint on every clock tick (this function is the last writer). A zoom ramp is
	// always one top-level interpolate — MapLibre rejects a zoom expression nested inside a
	// product, and a rejected paint is silent apart from a console `map error`.
	const COAST_ROAD_FADE: Ramp = [[11.9, 1], [12.4, 0.14], [13, 0.2], [14, 0.58], [14.5, 1]];
	const faded = (base: Ramp): Ramp => {
		if (!coast) return base;
		const stops = [...new Set([...base.map(([z]) => z), ...COAST_ROAD_FADE.map(([z]) => z)])].sort((a, b) => a - b);
		return stops.map((z) => [z, rampAt(base, z) * rampAt(COAST_ROAD_FADE, z)] as [number, number]);
	};
	// The road group is split at z14: above it the `--merged` copies read the rebuilt source, and
	// those are the layers a casing is actually drawn from at the close pose. A casing and its
	// twin are one material, so both take the same paint.
	const withMerged = (ids: string[]) => ids.flatMap((id) => [id, `${id}--merged`]);
	for (const id of withMerged(["road-casing-service", "road-casing-minor", "road-casing-major", "road-casing-path"])) {
		set(id, "line-color", clock.casing);
		set(id, "line-blur", 4 * glow);
	}
	for (const id of withMerged(["road-casing-service"])) set(id, "line-opacity", casingAt(faded([[13, 0], [14, 0.7]])));
	for (const id of withMerged(["road-casing-minor", "road-casing-major"])) {
		set(id, "line-opacity", casingAt(faded([[8, 0.3], [10.5, 1]])));
	}
	for (const id of withMerged(["road-casing-path"])) set(id, "line-opacity", casingAt(faded([[0, 1]])));
	// R9: the `--merged` twins above z14 are the layers actually drawn at the close pose, so they
	// take the hour's paint too. Without them the night kept the shipped daylight sand on every
	// street the camera was close enough to read.
	for (const id of withMerged(["roads-service", "roads-minor", "roads-major"])) {
		set(id, "line-color", clock.road);
		set(id, "line-opacity", coast ? rampPaint(COAST_ROAD_FADE, 0.7 + 0.25 * glow) : 0.7 + 0.25 * glow);
	}
	// A footpath or a dirt track through the jungle is not a carriageway: same sand, half the
	// presence, so the blocks read as one network rather than as a web of pale scratches.
	for (const id of withMerged(["roads-path", "roads-cycleway", "roads-track"])) {
		set(id, "line-color", clock.road);
		set(id, "line-opacity", coast ? rampPaint(COAST_ROAD_FADE, 0.45 + 0.35 * glow) : 0.45 + 0.35 * glow);
	}
	// The strings of lamps along every street after dark; 0 by day, and no draw is issued for a
	// fully transparent layer. Their colour is the opening's own amber, one step warmer than the
	// carriageway they sit on.
	// R9: the pool under the lamps. The street is the town's lit surface after dark, so the glow
	// is a wide, soft, pale-warm halo over the carriageway's own dark paint; the lamps are points
	// sitting in it. Saturating it (#ff9d4d at 0.45) read as lava on every street, and the same
	// glow at a deeper hue is what the reference's lit driveways are not.
	for (const id of withMerged(["road-glow"])) {
		set(id, "line-color", "#f2d1a4");
		set(id, "line-opacity", 0.62 * glow);
		set(id, "line-blur", 8);
		set(id, "line-width", 8);
	}
	// R9: the lamps are the street's own light: warm points with a short halo, not white dashes.
	for (const id of withMerged(["road-lamps"])) {
		set(id, "line-color", "#ffb458");
		set(id, "line-opacity", 0.95 * glow);
		set(id, "line-blur", 1.1);
		set(id, "line-width", 2.6);
	}
	for (const id of ["road-walk", "road-walk--merged"]) set(id, "line-color", clock.walk);
	// The kerb keeps its own behaviour: 0.3 by day below z13.9, gone above z14.4, and no night
	// return (unchanged — it is not the street light's pool). Folded with the glow term at 0.
	for (const id of ["road-walk-edge", "road-walk-edge--merged"]) {
		set(id, "line-color", clock.walkEdge);
		set(id, "line-opacity", casingAt([[0, 0.3]], 0));
	}
	// No warm footprint line: the existing edge layer would cost draws and is not a line in the
	// mesh shader, so the silhouette is left to the bone-against-ink contrast.
	if (map.getLayer("buildings-edge")) map.setLayoutProperty("buildings-edge", "visibility", "none");
	// The walls are the hour's stucco families (R5), chosen per house by the stable `wall` value;
	// the bevel band above them is the same family, darker. The style light and the mesh light
	// are set together by `applyClockLight`; the openings become warm windows after dark.
	if (clock.roofs) {
		// R9: the hour's roof ramp. Same stops and the same near-neutral values as the day's, just
		// at the night's L*: the reference's roofs sit around L* 25-40 with the lamp's warmth.
		const nightRoof = ["case", ["==", ["get", "roof"], 255], clock.roofTerracotta, ramp(["get", "roof"], ROOF_STOPS, clock.roofs)];
		for (const id of ["buildings", "roof-step"]) set(id, "fill-extrusion-color", nightRoof);
		set("roof-rim", "fill-extrusion-color", ["case", ["==", ["get", "roof"], 255], clock.roofTerracotta, ramp(["get", "roof"], ROOF_STOPS, clock.roofRim)]);
		set("roof-ridge", "fill-extrusion-color", ["case", ["==", ["get", "roof"], 255], clock.roofTerracotta, ramp(["get", "roof"], ROOF_STOPS, clock.roofRidge)]);
		set("roof-gear", "fill-extrusion-color", ["match", ["get", "kind"], "tinaco", clock.roofGear.tinaco, "bulkhead", clock.roofGear.bulkhead, "ac", clock.roofGear.ac, clock.roofGear.bulkhead]);
	}
	set("buildings-wall", "fill-extrusion-color", stepColor(["get", "wall"], WALL_STOPS, clock.walls));
	set("buildings-bevel", "fill-extrusion-color", stepColor(["get", "wall"], WALL_STOPS, clock.walls.map((hex) => mixHex(hex, BEVEL_TINT, 0.42))));
	set("buildings-flat", "fill-color", clock.flat);
	// The openings are the town's real city lighting. Amber windows, a dimmer door tone; the
	// data expression is one paint, not a second layer. After dark the slab is grown upward.
	// R9: no translate. The archive already builds every opening 0.30 m proud of its own wall,
	// so it wins the depth test as it stands; the prototype's 4.4 m northward translate moved
	// south- and east-facing windows *into* the building (invisible) and floated the north ones
	// off the wall as gold posts, which is why the lit area read a third of the reference.
	const openingColor = ["match", ["get", "kind"], "window", clock.openings.color, "door", clock.openings.door, clock.openings.color];
	set("roof-openings", "fill-extrusion-color", openingColor);
	set("roof-openings", "fill-extrusion-opacity", clock.openings.opacity);
	// R9: the lit window is the night's light source: each slab keeps its own sill-to-head box
	// and grows by 0.8 m so a warm rectangle reads at 16.3 rather than a fleck.
	set("roof-openings", "fill-extrusion-height", ["+", ["/", ["get", "t"], 100], (0.8 + 0.3 * glow) * clock.windows]);
	set("roof-openings", "fill-extrusion-translate", [0, 0]);
	// The sun bake is only honest near its own sun; otherwise no cast shade this hour. The
	// layer is hidden, not merely transparent, when the bake has no strength: an opacity of 0
	// still asks the source for tiles, and the prototype archive is 2.3 MB.
	if (map.getLayer("first-light-shade")) {
		map.setLayoutProperty("first-light-shade", "visibility", shade > 0.02 ? "visible" : "none");
	}
	set("first-light-shade", "raster-opacity", shade);
	// Labels: the map's own type flips to warm light at night; the HTML UI stays ivory.
	const nightType = clock.night > 0.5;
	for (const id of ["places", "hood-name", "listing-price", "poi-label"]) {
		set(id, "text-color", clock.labels.text);
		set(id, "text-halo-color", clock.labels.halo);
		// A thick dark halo turns 10 px light type into a dark blob at night; thin it.
		set(id, "text-halo-width", nightType ? 0.9 : 1.7);
	}
	set("road-names", "text-color", clock.labels.roadText);
	set("road-names", "text-halo-color", clock.labels.roadHalo);
	set("road-names", "text-halo-width", nightType ? 1.1 : 1.5);
	for (const id of ["listing-name", "poi-selected-label"]) {
		set(id, "text-halo-color", clock.labels.halo);
		set(id, "text-halo-width", nightType ? 1.2 : 1.8);
	}
	map.setSky?.({
		"sky-color": clock.sky.skyColor,
		"horizon-color": clock.sky.horizonColor,
		"fog-color": clock.sky.fogColor,
		"sky-horizon-blend": clock.sky.skyHorizonBlend,
		"horizon-fog-blend": clock.sky.horizonFogBlend,
		"atmosphere-blend": clock.sky.atmosphereBlend,
	});
}

/**
 * The one celestial light: sun by day, moon after sunset, a dim overhead ambient when the moon
 * is down or new. The same azimuth, elevation, colour and intensity go to MapLibre's light
 * block, the roof mesh and the sea path — one light, four materials. The cast ground shadows are
 * the fourth: `shadow-layer.mjs` projects the published z16 hulls along this same azimuth and
 * elevation, so the ground's shade turns with the one light the rest of the frame obeys.
 */
function applyClockLight(map: any, clock: ClockPalette, celestial: any, mesh: any, sea: any, trees: any = null, shadows: any = null) {
	const source = celestial.source;
	const isMoon = source === "moon";
	const isAmbient = source === "ambient";
	const az = isAmbient ? 0 : celestial.azimuth;
	const el = isAmbient ? 72 : celestial.elevation;
	// Moonlight is dim silver-blue: the colour does the dimming, because MapLibre's intensity
	// mostly controls contrast, not brightness. A near-new moon falls back to a dim overhead.
	// At night the fill-extrusion walls take a warm overhead ambient so they hold the same bone
	// value as the self-lit roofs. The moon is a rim on the roof mesh only (MapLibre has one
	// light and no ambient colour); the sea path is its other visible trace.
	const night = isMoon || isAmbient;
	// R9: the fill-extruded roofs are lit by the same dim silver as the mesh. 0.32 warm is what
	// kept the caps at daylight cream while the walls went dark.
	// R9: the windows are painted bright and the shader multiplies them by the light, so the
	// intensity is what decides whether a lit window clears L* 60. The wall paint is dark, so a
	// stronger light brightens the windows without washing the town: it is the paint, not the
	// light, that keeps the façades down.
	const wallColor = night ? "#ffe0bc" : clock.light.color;
	const wallIntensity = night ? 0.46 : clock.light.intensity;
	const wallPosition = night ? [1.3, 0, 18] : [1.3, az, Math.min(90, Math.max(4, 90 - el))];
	const wallLight = { anchor: "map", color: wallColor, intensity: wallIntensity, position: wallPosition };
	// R9: after sunset the town is not lit by a warm overhead lamp. The ambient mesh light is
	// dim moonlight-silver, so the tan walls fall to a dark warm grey and the near-neutral roofs
	// keep their value order; the warm in the frame comes from the windows and the street lamps.
	const meshColor = isMoon ? "#b9cbe8" : isAmbient ? "#e8c9a4" : clock.light.color;
	const meshIntensity = isMoon
		? 0.05 + 0.10 * celestial.moon.fraction
		: isAmbient
			? 0.30
			: clock.light.intensity;
	const meshLight = { anchor: "map", color: meshColor, intensity: meshIntensity, position: [1.3, az, Math.min(90, Math.max(4, 90 - el))] };
	try {
		map.setLight(wallLight);
	} catch (error) {
		console.warn("[atlas] clock light not applied", String(error).slice(0, 80));
	}
	mesh?.setLight?.(meshLight);
	mesh?.setSky?.({ color: clock.mesh.skyColor, fill: clock.mesh.skyFill });
	mesh?.setDesat?.(clock.mesh.desat);
	mesh?.setEmissive?.(clock.emissive || 0, clock.emissiveColor || "#ffd9b0");
	// The canopy receives the same sun/moon vector as the roofs, the same sky fill, and the
	// clock's own leaf palette. Three triggers inside one frame coalesce into one repaint.
	trees?.setLight?.(meshLight);
	trees?.setSky?.({ color: clock.mesh.skyColor, fill: clock.mesh.skyFill });
	trees?.setPalette?.(clock.trees);
	// The ground's cast shadows follow the same light the walls and the crowns do, projected along
	// the arc, with the clock's own shadow key as their only colour and alpha.
	shadows?.setSun?.(az, el);
	shadows?.setPalette?.(clock.shadow);
	if (sea) {
		const moonPath = isMoon ? 0.06 + 0.34 * celestial.moon.fraction : 0;
		sea.setPalette({ ...clock.sea, pathGain: isAmbient ? 0 : isMoon ? moonPath : clock.sea.pathGain });
		if (typeof sea.setSun === "function") sea.setSun(az, el);
		else sea.setSunAzimuth(az);
	}
	(window as any).__atlasClock = {
		label: celestial.label,
		state: clock.name,
		sun: { azimuth: +celestial.sun.azimuth.toFixed(2), elevation: +celestial.sun.elevation.toFixed(2) },
		moon: {
			azimuth: +celestial.moon.azimuth.toFixed(2),
			elevation: +celestial.moon.elevation.toFixed(2),
			fraction: +celestial.moon.fraction.toFixed(4),
		},
		source,
		light: { color: wallColor, intensity: +wallIntensity.toFixed(3), azimuth: +az.toFixed(2), elevation: +el.toFixed(2) },
		meshLight: { color: meshColor, intensity: +meshIntensity.toFixed(3), azimuth: +az.toFixed(2), elevation: +el.toFixed(2) },
	};
}

/**
 * The baked light: the shade the footprints cast and the shade their lanes hold, computed from
 * the same archive the volumes are drawn from (`docs/BAKED_LIGHT.md`). It is its own
 * content-addressed asset, not a member of the map asset set, so its URL moves only when the
 * bake is republished. This round rebakes it for the look C sun: azimuth 140° (unchanged),
 * **35° above the horizon**, so the shadow is `h / tan 35° = 1.43 h` and reads at area and home
 * zoom. The old 60° bake (`b9a7388bf6a8`) is untouched; this is a new fingerprint.
 */
const BAKED_LIGHT = {
	url: "/atlas-map/a8a6f97f1fe5/baked-light.pmtiles",
	attribution:
		"Shadow and street shade computed from OpenStreetMap, Overture, Google Open Buildings and Microsoft ML Buildings",
	strength: 1,
};

/**
 * Canopy grain: a mottle drawn only on ESA WorldCover class 10 (tree), built from the same
 * classification `landcover.pmtiles` paints (`docs/canopy-grain.md`). It is a separate
 * content-addressed raster, not a member of the map asset set: the set hash does not move for
 * it. Zero alpha on every other class means grass, sand, road, roof and sea can never receive
 * it; it is not a hand-painted wash over the jungle.
 */
// R10 material prototype (`?materials=on`): a textured canopy material generated from the AI
// foliage sheet and masked to ESA WorldCover tree cover, as its own content-addressed raster
// (not a member of the map asset set). Only named in the style when the prototype is on.
const CANOPY_MAT = {
	url: "/atlas-map/9a6eb0770083/canopy-mat.pmtiles",
	attribution: "AI-generated tileable canopy material applied to ESA WorldCover 2021 v200 tree class (CC BY 4.0)",
};

const CANOPY_GRAIN = {
	url: "/atlas-map/3fd0afa88174/canopy-grain.pmtiles",
	attribution: "Canopy texture derived from ESA WorldCover 2021 v200 tree cover (CC BY 4.0)",
	opacity: 0.95,
};

/**
 * The real tree inventory: `trees.bin` + `trees.index.json`, its own content-addressed pair
 * (`docs/CANOPY_TREES.md`), not a member of the map asset set. The renderer is
 * `trees-layer.mjs`; a 404 leaves the map exactly as it was, so this prefix can be deployed
 * before the files exist.
 */
const TREES = {
	url: "/atlas-map/a462a1a40b5c/trees.bin",
	indexUrl: "/atlas-map/a462a1a40b5c/trees.index.json",
	attribution: "High Resolution Canopy Height Maps by WRI and Meta (CC BY 4.0); source imagery for CHM © 2016 Maxar",
};

/**
 * One roof value per house, and a wall that is never the roof's colour.
 *
 * The archive carries two per-footprint keys now (`roof` and `wall`, 0-255, hashed from the
 * footprint's own centroid; `docs/BUILDING_FOOTPRINTS.md`). These are drawn as a value ramp,
 * not as families: a town is not a patchwork of blocks, it is a distribution of roofs, and each
 * house takes its own point on it. The stops follow the measured shares from
 * `docs/ROOF_PALETTE.md` — 29% white, 28% pale stucco, 18% light grey, 16% mid grey, 7% shade —
 * as cumulative positions on `roof / 255`, so the ramp draws the measurement and not an
 * assignment of families. Six stops span the measured L* range.
 *
 * The hexes are **cooler than the rendered result on purpose**: the extrusion is lit by
 * #fff6ea, so a neutral hex renders warm. They were solved by measuring the engine: every stop
 * was painted flat, the roof pixels sampled, and the hex corrected until the rendered top was
 * neutral (|a*| ≤ 0.5, |b*| 1.2-3.2 across the six stops). The acceptance run in
 * `docs/evidence/atlas-options/` measures the pixels, not these strings.
 *
 * Look C's 35° sun has a ceiling: with the paint forced to #ffffff the top face measures
 * L* 86.8, not the palette's 93, so the top stop renders L 84.6 and the ramp spans 84.6 → 59.8.
 * The flat fill still draws 93 → 60 because it is unlit. The look keeps the long shadows and
 * this states the shortfall; the measurement is in the evidence.
 *
 * `roof == 255` is the measured 0.4% terracotta tail, drawn as its own case rather than as a
 * stop (1/256 is 0.39%, and it must not consume a share of the ramp).
 *
 * Walls are a separate fill-extrusion in a warm stucco family — cream, sand, ochre, clay. They
 * are not a height grade of the roof any more: the grade existed only because walls had no
 * colour of their own. A wall's side face takes the stucco and the roof cap takes the roof, so
 * no house has a wall the colour of its roof.
 */
const ROOF_STOPS = [0, 0.294, 0.577, 0.76, 0.924, 1];
// R5: the ramp is still a value ramp (the measured L* range), but the hexes are warm-neutral
// instead of cool. Two reasons, both measured: the reference's roofs are warm white and cream,
// and a roof whose b* is under 4 counts as the near-neutral grey V.6 measures — the close pose
// carried 5.05% grey, almost all of it roofs. The values are untouched (the light still owns
// them); only the chroma moves, which is the anchor R5 keeps: roofs neutral in VALUE, walls warm.
const ROOF_HEX = ["#fbfaf4", "#f2ece0", "#e2dbc9", "#cfc8b6", "#bcb5a3", "#a9a291"];
// The flat fill is unlit, so it takes the palette's own values without the light compensation:
// the measured 93 down to 60.
const ROOF_FLAT_HEX = ["#f3f1ea", "#e4ded2", "#d2ccbc", "#bfb9a8", "#aca596", "#999383"];
// A light rim on the roof edge (`roof-rim`, the parapet ring): the reference's houses have a
// pale line where the roof meets the sky. Four to six L* over the cap and the same warm chroma.
const RIM_HEX = ["#ffffff", "#fbf6ea", "#ece5d3", "#d9d2c0", "#c6bfad", "#b3ac9a"];
// A town's stucco is mostly light: warm white and cream hold the first 65% of the distribution,
// then sand, terracotta and a brick tail — the shares R5 names (35/30/15/15/5). The stops are
// cumulative shares of the stable `wall` hash, drawn as a step (a family, not a gradient).
const WALL_STOPS = [0, 0.35, 0.65, 0.8, 0.95];
const WALL_HEX = ["#f5eedd", "#ecd9b5", "#dcc094", "#bf7c4c", "#99552f"];
const TERRACOTTA = { volume: "#dd7448", flat: "#c4643c" };

const ramp = (value: any, stops: number[], hexes: string[]) => [
	"interpolate",
	["linear"],
	["/", value, 255],
	...stops.flatMap((at, index) => [at, hexes[index]]),
];
/** A family choice by the stable `wall` value: a step, because a town's walls are five families
 *  in shared proportions, not a gradient between two. */
const stepColor = (value: any, stops: number[], hexes: string[]) => [
	"step",
	["/", value, 255],
	hexes[0],
	...stops.slice(1).flatMap((at, index) => [at, hexes[index + 1]]),
];
const mixHex = (a: string, b: string, t: number) => {
	const A = color01(a).map((v) => v * 255);
	const B = color01(b).map((v) => v * 255);
	const C = A.map((v, i) => Math.round(v + (B[i] - v) * t));
	return `#${C.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
};
const roofColor = ["case", ["==", ["get", "roof"], 255], TERRACOTTA.volume, ramp(["get", "roof"], ROOF_STOPS, ROOF_HEX)];
const roofFlatColor = ["case", ["==", ["get", "roof"], 255], TERRACOTTA.flat, ramp(["get", "roof"], ROOF_STOPS, ROOF_FLAT_HEX)];
const rimColor = ["case", ["==", ["get", "roof"], 255], "#e58a5c", ramp(["get", "roof"], ROOF_STOPS, RIM_HEX)];
const wallColor = stepColor(["get", "wall"], WALL_STOPS, WALL_HEX);
// R5's darker band at the top of the wall: each family, 42% toward a deep warm brown. It is its
// own stacked extrusion (see the style), so the band meets the wall only at one horizontal plane
// and no face is coplanar with another — a second extrusion over the same span would z-fight.
const BEVEL_TINT = "#4a3324";
const wallBevelColor = stepColor(["get", "wall"], WALL_STOPS, WALL_HEX.map((hex) => mixHex(hex, BEVEL_TINT, 0.42)));

/**
 * The roof-detail archive (`roofs.pmtiles`, built by `front/scripts/atlas-roofs/build_roofs.py`).
 *
 * Five layers sit on top of the volumes: a parapet ring, a stepped upper volume, a ridge line,
 * roof gear and the wall openings. Every feature carries its building's own `roof`/`wall` value,
 * so the detail is the colour of the cap or the wall it belongs to — no new palette.
 *
 * Heights. `roofs.pmtiles` stores, per feature, `b` and `t` in centimetres: for the rim, the
 * step, the ridge and the gear they are relative to the building's wall top `W = max(height, 3)`
 * as drawn at this zoom, and for the openings they are metres above the building's floor. So a
 * rim is `wallTopAtZoom + b/100`, which keeps it on the cap at every zoom the workspace scales
 * through, and a door is 0 → 2.05 m above the ground, which keeps it a door while the massing
 * grows. Both are written out per stop of the same `RISE` table the volumes use, because `zoom`
 * may only be the input of a top-level `interpolate`.
 *
 * Not on a pitched roof. A building whose roof the mesh draws as sloping planes is built with no
 * rim, no ridge, no step and no gear (the builder reads that from `roofmesh.bin` itself), so the
 * two never fight: the mesh owns the roof there, and this archive owns the wall.
 */
const RIDGE_HEX = ["#a8a9aa", "#a2a3a4", "#9b9c9d", "#939495", "#8b8c8d", "#828384"];
const RIDGE_TERRACOTTA = "#a8593a";
// Roof gear is neutral by kind (the tank, the stair bulkhead, the condenser), openings are one
// dark warm grey: windows lighter than doors, both far from the stucco they sit in.
const GEAR_COLOR = ["match", ["get", "kind"], "tinaco", "#c6c5c1", "bulkhead", "#adaba8", "ac", "#8f8d8a", "#adaba8"];
const OPENING_COLOR = ["match", ["get", "kind"], "window", "#5b564d", "door", "#46423b", "#5b564d"];

const POI_COLORS = ["#d97757", "#b98a5e", "#8a6a9a", "#d9b36a", "#4f8f8a", "#7d8f5a", "#b05a5a", "#8a5a5a", "#6a7f9a", "#5f7f6a", "#7a7a7a", "#9a8a5a"];

/** The five detail layers of `roofs.pmtiles`, in draw order. */
const ROOF_DETAIL_LAYERS = ["roof-rim", "roof-step", "roof-ridge", "roof-gear", "roof-openings"];

let maplibrePromise: Promise<any> | null = null;

function loadMapLibre(): Promise<any> {
	if ((window as any).maplibregl) return Promise.resolve((window as any).maplibregl);
	if (maplibrePromise) return maplibrePromise;
	performance.mark("atlas:engine-start");
	maplibrePromise = new Promise((resolve, reject) => {
		if (!document.querySelector("link[data-atlas-maplibre]")) {
			const link = document.createElement("link");
			link.rel = "stylesheet";
			link.href = `${MAP_BASE}maplibre-atlas.css`;
			link.dataset.atlasMaplibre = "1";
			document.head.append(link);
		}
		const script = document.createElement("script");
		script.src = `${MAP_BASE}maplibre-atlas.js`;
		script.async = true;
		script.onload = () => {
			performance.mark("atlas:engine-loaded");
			document.dispatchEvent(new CustomEvent("atlas:engine-ready"));
			resolve((window as any).maplibregl);
		};
		script.onerror = () => reject(new Error("maplibre failed"));
		document.head.append(script);
	});
	return maplibrePromise;
}

/**
 * Start the engine download without building a map. The regional opening calls this on the
 * city intent, beside the city fragment's own request, so engine and data arrive together.
 * `activateMap` reuses this exact promise: intent never creates a second engine.
 */
export function preloadMapEngine(): Promise<any> {
	return loadMapLibre().catch(() => null);
}

/**
 * A tile of the field's own colour with a darker dot: the dots are texture on the sea,
 * jungle and land, never a grey veil over a transparent fill.
 */
function dotPattern(background: string, dot: string, size: number, radius: number): ImageData {
	const canvas = document.createElement("canvas");
	canvas.width = size;
	canvas.height = size;
	const context = canvas.getContext("2d")!;
	context.fillStyle = background;
	context.fillRect(0, 0, size, size);
	context.fillStyle = dot;
	for (const ox of [-size, 0, size]) {
		for (const oy of [-size, 0, size]) {
			context.beginPath();
			context.arc(size / 2 + ox, size / 2 + oy, radius, 0, Math.PI * 2);
			context.fill();
		}
	}
	return context.getImageData(0, 0, size, size);
}

/**
 * The canopy tile: the class's own green with a staggered field of dark dots, generated at
 * runtime so the asset set and its hash are untouched. The jitter is seeded, not random, so
 * every run and every plate sees the same forest.
 */
function canopyPattern(background: string, size = 64): ImageData {
	const canvas = document.createElement("canvas");
	canvas.width = size;
	canvas.height = size;
	const context = canvas.getContext("2d")!;
	context.fillStyle = background;
	context.fillRect(0, 0, size, size);
	context.fillStyle = "rgba(74,100,70,175)";
	let seed = 0x1a2b3c4d;
	const rand = () => {
		seed ^= seed << 13;
		seed ^= seed >>> 17;
		seed ^= seed << 5;
		return (seed >>> 0) / 0xffffffff;
	};
	// The brief's 6 px staggered grid was tried first; at the city camera it read as a woven
	// lattice (see after-*-grid.jpg). A fixed-seed scatter of 90 dots reads as canopy at both
	// scales and is still deterministic, so plates stay pixel-identical across renders.
	for (let i = 0; i < 90; i += 1) {
		const cx = rand() * size;
		const cy = rand() * size;
		const radius = 0.8 + rand() * 1.0;
		for (const ox of [-size, 0, size]) {
			for (const oy of [-size, 0, size]) {
				context.beginPath();
				context.arc(cx + ox, cy + oy, radius, 0, Math.PI * 2);
				context.fill();
			}
		}
	}
	return context.getImageData(0, 0, size, size);
}

/**
 * The coast volumes' shared zoom/height expressions. These live outside `styleFor` because the
 * experimental material overlays (`?materials=on`) duplicate the wall and roof-cap geometry with
 * the same heights; nothing about the shipped style changes.
 */
const FLOOR = 13.4;
const FULL = 14;
const RISE: [number, number][] = [
	[FLOOR, 0],
	[13.6, 0.3],
	[13.8, 0.95],
	[FULL, 2.6],
	[15.5, 1.9],
	[16.6, 1.3],
	[17.4, 1],
];
const volumeHeight = [
	"interpolate",
	["linear"],
	["zoom"],
	...RISE.flatMap(([at, factor]) => [at, ["*", ["max", ["coalesce", ["get", "height"], 6], 3], factor]]),
];
const BEVEL = 0.5;
const wallBodyHeight = [
	"interpolate",
	["linear"],
	["zoom"],
	...RISE.flatMap(([at, factor]) => [at, ["max", 0, ["-", ["*", ["max", ["coalesce", ["get", "height"], 6], 3], factor], BEVEL]]]),
];
const roofCapHeight = [
	"interpolate",
	["linear"],
	["zoom"],
	...RISE.flatMap(([at, factor]) => [at, ["+", ["*", ["max", ["coalesce", ["get", "height"], 6], 3], factor], 0.25]]),
];

function styleFor(payload: MapPayload, phone: boolean, firstLightShade = false, materials = false) {
	const mono = ["costa-mono"];
	const coast = payload.variant === "coast";
	// R4's road width is the workspace's, not the reading pages': their stills are a shipped
	// surface this round did not review, so `RW` carries the −40% on the coast and the shipped
	// value everywhere else (0.6 of it is its own value).
	const RW = (coastWidth: number) => (coast ? coastWidth : coastWidth / 0.6);
	const waterFilter = ["in", ["get", "kind"], ["literal", ["water", "ocean", "lake", "river", "stream", "strait", "bay", "lagoon"]]];
	const coastFilter = ["in", ["get", "kind"], ["literal", ["ocean", "bay", "strait", "lagoon"]]];
	// The union is the plate's VEGETATION_KINDS, split into canopy, pasture and park. Every
	// kind the single fill carried stays in exactly one group; dropping one un-greens it.
	const vegetationDark = ["in", ["get", "kind"], ["literal", ["forest", "wood", "scrub", "nature_reserve", "national_park", "wetland", "marsh", "swamp"]]];
	const vegetationMid = ["in", ["get", "kind"], ["literal", ["grassland", "grass", "golf_course", "meadow", "garden"]]];
	const vegetationPark = ["in", ["get", "kind"], ["literal", ["park", "recreation_ground"]]];
	// The workspace draws volumes taller than measured, so a 5.6 m house is not a smear at the
	// scale the camera settles on; it is an illustration of massing, never a figure, it is
	// uniform (relative height is untouched), and it falls back to 1× by z17 where the true
	// height reads on its own. The stage says so. `zoom` must be the input of a top-level
	// interpolate, so the multiplier lives in each stop rather than wrapping the whole
	// expression — and the roof cap is that same interpolation with its 0.25 m of eave added in
	// each stop, so the cap sits exactly on the wall prism at every zoom.
	// The volumes rise out of the plan instead of switching on.
	//
	// `FLOOR`, `FULL`, `RISE` and the shared height expressions are module-level (see above):
	// the material overlays reuse the exact same geometry. R5's bevel: the top half-metre of each
	// wall is a darker band of the same stucco family, so a wall meets its eave with an edge
	// instead of a flat plane. It is a second extrusion that starts where the wall stops, not a
	// band drawn over it: two solids over the same span would share their side faces and
	// z-fight. Written per stop for the same reason the cap is.
	// A roof-detail feature's own heights, both relative to the wall top the volumes draw at this
	// zoom: `wallTop + b/100 .. wallTop + t/100`. Written per stop for the same reason the cap is.
	const detailAt = (prop: string) => [
		"interpolate",
		["linear"],
		["zoom"],
		...RISE.flatMap(([at, factor]) => [at, ["+", ["*", ["max", ["coalesce", ["get", "height"], 6], 3], factor], ["/", ["get", prop], 100]]]),
	];
	const detailBase = detailAt("b");
	const detailTop = detailAt("t");
	// Openings are anchored to the ground, not to the wall top, so a door stays a door while the
	// massing is exaggerated; these are already metres and take no zoom expression.
	const groundBase = ["/", ["get", "b"], 100];
	const groundTop = ["/", ["get", "t"], 100];
	const style: any = {
		version: 8,
		name: "Atlas",
		glyphs: `${MAP_BASE}glyphs/{fontstack}/{range}.pbf`,
		// One sun fixed in the world: azimuth 110° (east-south-east, sunrise over the sea),
		// 20° above the horizon. Polar 70° is elevation 20° (MapLibre packs position as
		// [radial, azimuth, polar]); `anchor: "map"` makes the sun belong to the ground, not to
		// the camera. It is the same vector the roof mesh draws with (`COAST_LIGHT` in
		// roofmesh-layer.mjs) and the same one the bake uses. The style has no sky-fill term, so
		// the wall ramp is warm-neutral and the intensity leaves enough ambient for the shade
		// side to stay a blue-grey tan rather than go brown; the mesh carries the cool fill.
		light: coast ? COAST_LIGHT : { anchor: "viewport", color: "#fff4e4", intensity: 0.32, position: [1.2, 200, 40] },
		sources: {
			basemap: { type: "vector", url: `pmtiles://${MAP_BASE}basemap.pmtiles`, attribution: "© OpenStreetMap · Protomaps" },
			// The floor belongs to the coast workspace: it draws footprints from z12.2 out of the
			// archive's own z12/z13 levels (1,156 and 3,591 of them over Tulum's window) and the
			// source has to serve them. This MapLibre build does not overzoom a PMTiles source, so
			// a floor of 14 paints nothing at a z12.4 camera — the land-cover wash this round
			// removed. The reading pages' single volume starts at 13.6 and keeps its z14 floor.
			heights: { type: "vector", url: `pmtiles://${MAP_BASE}heights.pmtiles`, minzoom: coast ? 12 : 14, maxzoom: 15 },
			// The detail archive: parapets, stepped upper volumes, ridge lines, roof gear and the
			// wall openings, one z15 level, overzoomed above it exactly as `heights` is. It is
			// coast-only, and its features carry the building's own `roof`/`wall` values, so the
			// detail is drawn in the colour of the cap it stands on.
			...(coast ? { roofs: { type: "vector", url: `pmtiles://${MAP_BASE}roofs.pmtiles`, minzoom: 15, maxzoom: 15 } } : {}),
			// The ground itself: ESA WorldCover's 10 m classes, pre-coloured into one raster.
			// It answers what OSM does not survey here — where the jungle ends, where the sand
			// and the town begin — so the base is evidence rather than a chosen green.
			// The ground, in two resolutions from the one archive. At the city view a single
			// z12 screen is forty small range requests, and the map stays blank until the last
			// of them lands; the coarse source answers the same screen with six. The fine tiles
			// fade in once the camera is close enough to see a 10 m pixel as a pixel.
			...(coast
				? {
						"landcover-coarse": { type: "raster", url: `pmtiles://${MAP_BASE}landcover.pmtiles`, tileSize: 256, minzoom: 9, maxzoom: 9 },
						landcover: { type: "raster", url: `pmtiles://${MAP_BASE}landcover.pmtiles`, tileSize: 256, minzoom: 13, maxzoom: 13 },
						// Tree-only canopy grain, its own content-addressed raster. z13 (the
						// handover band) and z14; a 256 px source is asked for zoom
						// round(mapZoom + 1), so the z14 tiles are what the 13.2 coast camera
						// actually draws, and the z13 tiles answer 12.2-12.5. Both zooms carry
						// the lit and the shaded tone; the archive is 4.4 MB, ~180 KB for a
						// coast frame. See `applyModelLook` for the R6 re-measurement.
						"canopy-grain": {
							type: "raster",
							url: `pmtiles://${CANOPY_GRAIN.url}`,
							tileSize: 256,
							minzoom: 13,
							maxzoom: 14,
							attribution: CANOPY_GRAIN.attribution,
						},
						// R10 material prototype only: textured foliage over the tree class.
						...(materials
							? {
									"canopy-mat": {
										type: "raster",
										url: `pmtiles://${CANOPY_MAT.url}`,
										tileSize: 256,
										minzoom: 13,
										maxzoom: 14,
										attribution: CANOPY_MAT.attribution,
									},
								}
							: {}),
						// The bake draws no footprint the style does not draw a roof for: its floor is
						// z14, exactly where `heights` begins. Declared as its manifest entry is
						// (`docs/research/baked-light.asset.json`), and excluded from the handover
						// test below — it is shade on the ground, not the geography that proves the
						// map is useful.
						"baked-light": {
							type: "raster",
							url: `pmtiles://${BAKED_LIGHT.url}`,
							tileSize: 256,
							minzoom: 14,
							maxzoom: 15,
							attribution: BAKED_LIGHT.attribution,
						},
						// The prototype's first-light shade: a window over Aldea Zama at z15-17,
						// baked from the same heights archive by `tools/bakelight` at the map's own
						// sun. It is a local file, not a published asset, and only this branch names
						// it. Registered only when the clock gives it strength, so a midday or night
						// frame never even requests its header.
						...(firstLightShade ? {
							"first-light-shade": {
								type: "raster",
								url: "pmtiles:///atlas-first-light/baked-light.pmtiles",
								tileSize: 256,
								minzoom: 15,
								maxzoom: 17,
								attribution: "Prototype shade from the heights archive; OSM, Overture, Google Open Buildings",
							},
						} : {}),
						// The roads above z14: the shipped basemap's own roads layer, rebuilt with a
						// street that OSM maps as two one-way carriageways collapsed to one
						// centreline. Only where a pair is wide enough to read as two roads — from
						// z14 up — so below that the map keeps the shipped tiles unchanged. This is
						// the same layer and the same properties, so the style draws it identically;
						// the source declares its range for the same reason `heights` does.
						"roads-merged": {
							type: "vector",
							url: `pmtiles://${MAP_BASE}roads.pmtiles`,
							minzoom: 14,
							maxzoom: 15,
							attribution: "© OpenStreetMap · Protomaps",
						},
					}
				: {}),
			// The workspace never clusters: a town-scale screen names its areas, and shows homes
			// only once they can be told apart. A reading page keeps the coast's honest clusters.
			listings: { type: "geojson", data: listingsGeoJson(payload), cluster: !coast, clusterRadius: 46, clusterMaxZoom: 11 },
			pois: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
			// The workspace changes city without rebuilding the map, so its area layer always
			// exists and is refilled; a city with no named area draws nothing from an empty set.
			...(coast || (payload.hoods && payload.hoods.length) ? { hoods: { type: "geojson", data: hoodsGeoJson(payload) } } : {}),
		},
		layers: [
			{ id: "bg", type: "background", paint: { "background-color": coast ? COAST.background : PALETTE.ivory } },
			{ id: "earth", type: "fill", source: "basemap", "source-layer": "earth", paint: { "fill-color": coast ? COAST.land : PALETTE.earth } },
			...(coast
				? [
						{
							// The real ground, under everything: jungle, sand, town, mangrove and
							// water as WorldCover classified them. It replaces the old split of
							// three hand-tinted greens, which painted over land nobody had
							// surveyed — and painted the beach green with it. This is the coarse
							// pass: it paints the first frame, so the map is never an empty grid.
							// R6b: it paints until the z13 level has faded in over it (11.8-12.3)
							// and stops drawing at 12.3, so the first frame is still ground from
							// a handful of requests while the detail level is fetched behind it.
							id: "landcover-coarse",
							type: "raster",
							source: "landcover-coarse",
							maxzoom: LANDCOVER_LEVELS.coarse.maxzoom,
							paint: { "raster-opacity": rampPaint(LANDCOVER_LEVELS.coarse.stops), "raster-fade-duration": 0, "raster-brightness-min": 0.04, "raster-brightness-max": 0.44, "raster-contrast": 0.16, "raster-saturation": 0.05 },
						},
						{
							// The same classification at full 10 m detail, and the ground from the
							// coast pose up: at 13.2 a z9 tile is 18x overzoomed (flat), a z13 tile
							// is 1.15x (the classification itself). R6b: minzoom 12 so the layer is
							// in range through its own crossfade; the source still declares 13, so
							// MapLibre overzooms its z13 tiles below that and never asks for a tile
							// the archive does not have.
							id: "landcover",
							type: "raster",
							source: "landcover",
							minzoom: LANDCOVER_LEVELS.detail.minzoom,
							paint: { "raster-opacity": rampPaint(LANDCOVER_LEVELS.detail.stops), "raster-fade-duration": 0, "raster-brightness-min": 0.04, "raster-brightness-max": 0.44, "raster-contrast": 0.16, "raster-saturation": 0.05 },
						},
					]
				: []),
			...(coast
				? [
						// The three greens sit over the WorldCover raster at their own opacities, so
						// the classified ground still shows through; the canopy tile in `ready()`
						// gives them the texture the flat polygons lack. The opacities fade towards
						// the city frame: at 12 km an OSM landuse polygon is a shape on the land
						// cover, not the land cover itself, and drawn at its area strength its
						// straight edges read as geometry over the raster. By the area camera the
						// split is the ground and the raster is only its grain.
						{ id: "vegetation-dark", type: "fill", source: "basemap", "source-layer": "landuse", filter: vegetationDark, paint: { "fill-color": COAST.vegDark, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 11.4, 0.26, 12.4, 0.38, 13.6, 0.62, 14.4, 0.75] } },
						{ id: "vegetation-mid", type: "fill", source: "basemap", "source-layer": "landuse", filter: vegetationMid, paint: { "fill-color": COAST.vegMid, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 11.4, 0.16, 13.6, 0.28, 14.4, 0.38] } },
						{ id: "vegetation-park", type: "fill", source: "basemap", "source-layer": "landuse", filter: vegetationPark, paint: { "fill-color": COAST.vegPark, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 11.4, 0.12, 13.6, 0.22, 14.4, 0.30] } },
						{
							// The landuse kinds the style never drew, each in its own family and
							// each fading in where it can be seen: a pitch is only a shape at the
							// area camera, and at the city frame the greens and the raster ground
							// already carry the block. These are the same OSM polygons the basemap
							// ships; no new source, no new tile set.
							id: "landuse-pitch",
							type: "fill",
							source: "basemap",
							"source-layer": "landuse",
							filter: ["in", ["get", "kind"], ["literal", ["pitch", "stadium"]]],
							// R4: the landuse washes are the region entry's, not the area view's.
							maxzoom: 12.5,
							paint: { "fill-color": COAST.pitch, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 12.4, 0.16, 14, 0.5, 16, 0.66] },
						},
						{
							id: "landuse-playground",
							type: "fill",
							source: "basemap",
							"source-layer": "landuse",
							filter: ["in", ["get", "kind"], ["literal", ["playground", "dog_park", "theme_park"]]],
							maxzoom: 12.5,
							paint: { "fill-color": COAST.playground, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0.2, 14.4, 0.5, 16, 0.62] },
						},
						{
							id: "landuse-cemetery",
							type: "fill",
							source: "basemap",
							"source-layer": "landuse",
							filter: ["==", ["get", "kind"], "cemetery"],
							maxzoom: 12.5,
							paint: { "fill-color": COAST.cemetery, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 12.4, 0.2, 14, 0.5, 16, 0.6] },
						},
						{
							id: "landuse-rock",
							type: "fill",
							source: "basemap",
							"source-layer": "landuse",
							filter: ["in", ["get", "kind"], ["literal", ["bare_rock", "scree", "sand"]]],
							maxzoom: 12.5,
							paint: { "fill-color": COAST.rock, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 12.4, 0.2, 14, 0.45, 16, 0.55] },
						},
						{
							// A pier is the one landuse polygon that sits on the water, so it is
							// drawn after the water below it and reads as planking over the sea.
							id: "landuse-pier",
							type: "fill",
							source: "basemap",
							"source-layer": "landuse",
							filter: ["==", ["get", "kind"], "pier"],
							minzoom: 12,
							paint: { "fill-color": COAST.pier, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 12, 0.5, 14, 0.8, 16, 0.9] },
						},
						{
							// A canopy mottle on WorldCover's tree class only, over the greens.
							// Its alpha is zero everywhere else, so this cannot tint a field, a
							// road, a beach or the sea — the invented canopy the earlier round
							// rejected. The alpha is already a soft clump field; opacity is the
							// one knob.
							id: "canopy-grain",
							type: "raster",
							source: "canopy-grain",
							minzoom: 12.2,
							paint: { "raster-opacity": CANOPY_GRAIN.opacity, "raster-fade-duration": 0, "raster-brightness-min": 0.03, "raster-brightness-max": 0.30, "raster-contrast": 0.24, "raster-saturation": -0.15 },
						},
						...(materials
							? [
									{
										// R10 material prototype: textured foliage on the WorldCover tree class,
										// above the canopy mottle and under the beach/roads/volumes. Its opacity and
										// grading are set by the clock in applyModelLook (day full, night held back).
										id: "atlas-canopy-mat",
										type: "raster",
										source: "canopy-mat",
										minzoom: 12.2,
										paint: { "raster-opacity": 0, "raster-fade-duration": 0, "raster-brightness-min": 0.02, "raster-brightness-max": 0.94, "raster-contrast": 0.10, "raster-saturation": 0.02 },
									},
								]
							: []),
					]
				: []),
			{ id: "beach", type: "fill", source: "basemap", "source-layer": "landuse", filter: ["in", ["get", "kind"], ["literal", ["beach", "sand"]]], paint: { "fill-color": coast ? COAST.beach : PALETTE.beach } },
			...(coast
				? [
						{
							// The town's built extent, from OSM's own landuse polygons. Warm and
							// solid enough to read as a settlement from 12 km, then fading as the
							// real roofs take over: a wash at this scale is the only honest way to
							// show a town whose houses are a tenth of a pixel each.
							id: "urban",
							type: "fill",
							source: "basemap",
							"source-layer": "landuse",
							filter: ["in", ["get", "kind"], ["literal", ["residential", "commercial", "retail", "industrial"]]],
							// R4: a wash on the ground, kept only for the region entry (z9). At the
							// area view up the fabric is the classified built-up class and the roofs.
							maxzoom: 12.5,
							// A tint, not paint: OSM's built extent in the coast's own ink at a
							// tenth. The roofs and the flat volumes carry the town's colour.
							paint: { "fill-color": COAST.urban },
						},
						{
							// The baked shade, over the classified ground and the town's wash, under
							// the roads, the coastline and the volumes. It is what puts the town's
							// blocks on the ground: the extrusion shades its own walls, but nothing
							// darkened the lane beside it, so at street width the town read as pale
							// blocks on flat clay. No screen-space shadow pass is drawn any more;
							// two shadows were worse than one (docs/evidence/baked-light/).
							//
							// It used to arrive at full strength on the first frame at z14, which is a
							// second, independent pop inside the same step the buildings appeared in. It
							// now fades in over the window the volumes rise through.
							id: "baked-light",
							type: "raster",
							source: "baked-light",
							minzoom: 13.6,
							// Hidden in the first-light build: its 35 deg sun no longer matches the map's
							// 20 deg sun, and a mismatched ground shadow is worse than none. The prototype
							// layer below replaces it inside the Aldea Zama window.
							layout: { visibility: "none" },
							paint: {
								"raster-opacity": ["interpolate", ["linear"], ["zoom"], 13.6, 0, 14.4, BAKED_LIGHT.strength],
								"raster-fade-duration": 0,
							},
						},
						...(firstLightShade ? [{
							// Prototype: the same bake at first light (azimuth 110, 20 deg, shadow 2.75 h)
							// over the Aldea Zama window only. Production would republish the archive for
							// the whole corridor at this sun and delete the old one; the tool is unchanged
							// except for `--azimuth`, `--elevation` and `--bbox`.
							id: "first-light-shade",
							type: "raster",
							source: "first-light-shade",
							minzoom: 14.6,
							// Hidden until the clock says the bake has strength: a midday or night
							// frame must not fetch the 2.3 MB prototype archive for an opacity of 0.
							layout: { visibility: "none" },
							paint: {
								"raster-opacity": ["interpolate", ["linear"], ["zoom"], 14.6, 0, 15.2, 1],
								"raster-fade-duration": 0,
							},
						}] : []),
					]
				: []),
			{ id: "water", type: "fill", source: "basemap", "source-layer": "water", filter: waterFilter, paint: { "fill-color": coast ? COAST.water : PALETTE.water } },
			{
				id: "shallow",
				type: "line",
				source: "basemap",
				"source-layer": "water",
				filter: coastFilter,
				// The shelf the sea pass reads back: at the coast the band is a real, walked
				// width ~20 px into the water with a light blur, so the pass's luminance test
				// finds a band and not a haze. The reading pages keep the shipped line.
				paint: {
					"line-color": coast ? COAST.shallow : "#d8efea",
					"line-width": coast ? ["interpolate", ["linear"], ["zoom"], 8, 8, 12, 22, 15, 40] : ["interpolate", ["linear"], ["zoom"], 8, 8, 12, 16, 15, 36],
					"line-blur": coast ? ["interpolate", ["linear"], ["zoom"], 8, 2, 12, 4, 15, 8] : ["interpolate", ["linear"], ["zoom"], 8, 4, 15, 24],
					"line-opacity": coast ? 0.85 : 0.7,
				},
			},
			{
				id: "sand-band",
				type: "line",
				source: "basemap",
				"source-layer": "water",
				filter: coastFilter,
				paint: { "line-color": coast ? COAST.beach : PALETTE.beach, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 2, 12, 4, 15, 8], "line-opacity": 0.9 },
			},
			{
				// The line where the water meets the sand: the one thing that makes a pale
				// shelf read as surf rather than as paint.
				id: "surf",
				type: "line",
				source: "basemap",
				"source-layer": "water",
				filter: coastFilter,
				paint: {
					"line-color": "rgba(255,255,255,0.9)",
					"line-width": coast ? ["interpolate", ["linear"], ["zoom"], 8, 2.5, 12, 5.5, 15, 9] : ["interpolate", ["linear"], ["zoom"], 8, 1.5, 12, 2.5, 15, 5],
					"line-blur": ["interpolate", ["linear"], ["zoom"], 8, 1.5, 15, 3],
					"line-opacity": 0.8,
				},
			},
			{
				id: "coast",
				type: "line",
				source: "basemap",
				"source-layer": "water",
				filter: coastFilter,
				paint: { "line-color": coast ? "rgba(18,49,59,0.45)" : "rgba(20,20,19,0.55)", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 12, 0.8, 16, 1.2] },
			},
			{
				// An alley is not a street. A service way is the lane behind the houses and the
				// drive to the gate; drawn at residential strength the blocks fill with dark and
				// the town loses its structure, so it keeps its own thinner, paler pair.
				id: "road-casing-service",
				type: "line",
				source: "basemap",
				"source-layer": "roads",
				filter: ["==", ["get", "kind_detail"], "service"],
				minzoom: 13,
				paint: { "line-color": coast ? "rgba(18,49,59,0.45)" : PALETTE.roadCasing, "line-width": ["interpolate", ["linear"], ["zoom"], 13, RW(0.54), 16, RW(1.32)], "line-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0, 14, 0.7] },
			},
			{
				// A road needs a casing to read as a road: a bare 1 px line is a hair.
				id: "road-casing-minor",
				type: "line",
				source: "basemap",
				"source-layer": "roads",
				filter: ["all", ["in", ["get", "kind"], ["literal", ["minor_road", "rail"]]], ["!=", ["get", "kind_detail"], "service"]],
				paint: { "line-color": coast ? "rgba(18,49,59,0.45)" : PALETTE.roadCasing, "line-width": ["interpolate", ["linear"], ["zoom"], 10, RW(0.66), 13, RW(1.26), 16, RW(2.88)], "line-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0.3, 10.5, 1] }, layout: { "line-join": "round" },
			},
			{
				id: "road-casing-major",
				type: "line",
				source: "basemap",
				"source-layer": "roads",
				filter: ["in", ["get", "kind"], ["literal", ["major_road", "highway"]]],
				paint: { "line-color": coast ? "rgba(18,49,59,0.45)" : PALETTE.roadCasing, "line-width": ["interpolate", ["linear"], ["zoom"], 6, RW(0.84), 11, RW(1.56), 16, RW(4.08)], "line-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0.3, 10.5, 1] }, layout: { "line-join": "round" },
			},
			{
				id: "roads-service",
				type: "line",
				source: "basemap",
				"source-layer": "roads",
				filter: ["==", ["get", "kind_detail"], "service"],
				minzoom: 13,
				paint: { "line-color": coast ? COAST.roadService : PALETTE.roadMinor, "line-width": ["interpolate", ["linear"], ["zoom"], 13, RW(0.24), 16, RW(1.2)], "line-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0, 14, 0.8] }, layout: { "line-cap": "round", "line-join": "round" },
			},
			{
				id: "roads-minor",
				type: "line",
				source: "basemap",
				"source-layer": "roads",
				filter: ["all", ["in", ["get", "kind"], ["literal", ["minor_road", "rail"]]], ["!=", ["get", "kind_detail"], "service"]],
				paint: { "line-color": coast ? COAST.roadMinor : PALETTE.roadMinor, "line-width": ["interpolate", ["linear"], ["zoom"], 10, RW(0.36), 13, RW(0.78), 16, RW(2.16)], "line-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0.3, 10.5, 1] }, layout: { "line-cap": "round", "line-join": "round" },
			},
			{
				id: "roads-major",
				type: "line",
				source: "basemap",
				"source-layer": "roads",
				filter: ["in", ["get", "kind"], ["literal", ["major_road", "highway"]]],
				paint: { "line-color": coast ? COAST.roadMajor : PALETTE.roadMajor, "line-width": ["interpolate", ["linear"], ["zoom"], 6, RW(0.48), 11, RW(0.96), 16, RW(3.36)], "line-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0.3, 10.5, 1] }, layout: { "line-cap": "round", "line-join": "round" },
			},
			{
				// R9 street lamps, drawn from the road geometry itself: a short round-capped dash
				// is a dot, and a dashed line is a string of lamps. No new data and no new source;
				// the clock's night raises it (opacity 0 by day), and the split above gives it a
				// `--merged` twin like every other road layer. One draw, only after dark.
				id: "road-lamps",
				type: "line",
				source: "basemap",
				"source-layer": "roads",
				filter: ["all", ["in", ["get", "kind"], ["literal", ["major_road", "highway", "minor_road"]]], ["!=", ["get", "kind_detail"], "service"]],
				minzoom: 13.5,
				layout: { "line-cap": "round", "line-join": "round" },
				paint: { "line-color": "#ffcf8a", "line-width": 1.7, "line-dasharray": [1.1, 12.5], "line-blur": 0.45, "line-opacity": 0 },
			},
			{
				// R9: the pool each lamp throws on the street, not the lamp itself. The reference's
				// night is lit by warm pools along the carriageways; lamp points alone leave the
				// street black between them. Unlit by day (opacity 0 = no draw).
				id: "road-glow",
				type: "line",
				source: "basemap",
				"source-layer": "roads",
				filter: ["all", ["in", ["get", "kind"], ["literal", ["major_road", "highway", "minor_road"]]], ["!=", ["get", "kind_detail"], "service"]],
				minzoom: 13.5,
				layout: { "line-cap": "round", "line-join": "round" },
				paint: { "line-color": "#f2d1a4", "line-width": 8, "line-blur": 8, "line-opacity": 0 },
			},
			...(coast
				? [
						{
							// A pedestrian street is the town's living room — Playa's Fifth Avenue is
							// `highway=pedestrian` and was drawn as a 0.3 px hair — so it is a paving
							// band, lighter than a carriageway, with an edge that keeps it from
							// melting into the ground. A living street takes the same treatment.
							id: "road-walk-edge",
							type: "line",
							source: "basemap",
							"source-layer": "roads",
							filter: ["all", ["in", ["get", "kind"], ["literal", ["path", "other"]]], ["in", ["get", "kind_detail"], ["literal", ["pedestrian", "living_street", "plaza"]]]],
							minzoom: 13.5,
							paint: { "line-color": COAST.roadWalkEdge, "line-width": ["interpolate", ["linear"], ["zoom"], 13.5, RW(1.08), 16, RW(4.8), 17, RW(6.6)] },
						},
						{
							id: "road-walk",
							type: "line",
							source: "basemap",
							"source-layer": "roads",
							filter: ["all", ["in", ["get", "kind"], ["literal", ["path", "other"]]], ["in", ["get", "kind_detail"], ["literal", ["pedestrian", "living_street", "plaza"]]]],
							minzoom: 13.5,
							paint: { "line-color": COAST.roadWalk, "line-width": ["interpolate", ["linear"], ["zoom"], 13.5, RW(0.78), 16, RW(4.14), 17, RW(5.76)] },
						},
						{
							// The plate has a path class the live map never drew. It is a hair
							// without a casing, so the workspace gets the same pair.
							id: "road-casing-path",
							type: "line",
							source: "basemap",
							"source-layer": "roads",
							filter: ["all", ["==", ["get", "kind"], "path"], ["in", ["get", "kind_detail"], ["literal", ["footway", "sidewalk", "path", "steps", "crossing"]]]],
							minzoom: 12.5,
							paint: { "line-color": COAST.roadCasing, "line-width": ["interpolate", ["linear"], ["zoom"], 12.5, RW(0.42), 16, RW(0.9)] },
						},
						{
							id: "roads-path",
							type: "line",
							source: "basemap",
							"source-layer": "roads",
							filter: ["all", ["==", ["get", "kind"], "path"], ["in", ["get", "kind_detail"], ["literal", ["footway", "sidewalk", "path", "steps", "crossing"]]]],
							minzoom: 12.5,
							paint: { "line-color": COAST.roadMinor, "line-width": ["interpolate", ["linear"], ["zoom"], 12.5, RW(0.18), 16, RW(0.42)] },
						},
						{
							// A cycleway and a track are what the edge of a Riviera Maya town is made
							// of. The cycleway is a solid hair; the dirt track is dashed, because at
							// this scale that is the only way to say "unpaved" without a surface tag.
							id: "roads-cycleway",
							type: "line",
							source: "basemap",
							"source-layer": "roads",
							filter: ["==", ["get", "kind_detail"], "cycleway"],
							minzoom: 13.5,
							paint: { "line-color": COAST.roadMinor, "line-width": ["interpolate", ["linear"], ["zoom"], 13.5, RW(0.3), 16, RW(0.66)] },
						},
						{
							id: "roads-track",
							type: "line",
							source: "basemap",
							"source-layer": "roads",
							filter: ["==", ["get", "kind_detail"], "track"],
							minzoom: 13.5,
							paint: { "line-color": COAST.roadMinor, "line-width": ["interpolate", ["linear"], ["zoom"], 13.5, RW(0.3), 16, RW(0.6)], "line-dasharray": [2.4, 1.8] },
						},
						{
							// Streets have names, but R4 keeps them for the two zooms where a name is
							// read rather than guessed: from z17 up, and only on a primary road. Below
							// that the town is its streets and its roofs; a name on every segment was
							// the basemap's furniture, not this map's.
							id: "road-names",
							type: "symbol",
							source: "basemap",
							"source-layer": "roads",
							minzoom: 17,
							filter: ["all", ["has", "name"], ["in", ["get", "kind"], ["literal", ["major_road", "highway"]]]],
							layout: {
								"text-field": ["get", "name"],
								"text-font": mono,
								"text-transform": "uppercase",
								"text-letter-spacing": 0.08,
								"text-size": ["interpolate", ["linear"], ["zoom"], 16, 9.5, 17, 11],
								"symbol-placement": "line",
								"symbol-spacing": 150,
								"text-max-angle": 55,
								"text-padding": 2,
								"text-rotation-alignment": "map",
							},
							paint: { "text-color": "rgba(18,49,59,0.55)", "text-halo-color": "rgba(240,244,236,0.88)", "text-halo-width": 1.5 },
						},
					]
				: []),
			...(coast
				? [
						{
							// A mapped tree is a thing standing on the ground, so it needs the
							// ground's shadow or it is a green dot on green. One shadow layer, one
							// canopy: both from OSM's own `natural=tree` nodes.
							id: "street-trees-shadow",
							type: "circle",
							source: "basemap",
							"source-layer": "pois",
							filter: ["==", ["get", "kind"], "tree"],
							minzoom: 15.2,
							paint: {
								"circle-color": "rgba(24,34,26,0.22)",
								"circle-translate": [1.4, 1.2],
								"circle-blur": 0.35,
								"circle-radius": ["interpolate", ["linear"], ["zoom"], 15.2, 2.2, 16, 3.8, 17.5, 7.4],
							},
						},
						{
							// Street trees, under the volumes. WorldCover already paints the canopy
							// areas; these are OSM's individual trees — 146 in central Tulum — which
							// are the ones standing on a street rather than inside a lot. A canopy
							// blob with a soft edge, never a pin.
							id: "street-trees",
							type: "circle",
							source: "basemap",
							"source-layer": "pois",
							filter: ["==", ["get", "kind"], "tree"],
							minzoom: 15.2,
							paint: {
								"circle-color": COAST.treeDot,
								"circle-opacity": 0.92,
								"circle-blur": 0.08,
								"circle-radius": ["interpolate", ["linear"], ["zoom"], 15.2, 1.8, 16, 3.2, 17.5, 6.4],
							},
						},
					]
				: []),
			...(coast
				? [
						{
							// The roofs before there are volumes. At a town's scale a footprint is a pixel,
							// and a pixel of roof colour is what turns a pale built-up area into streets of
							// houses. It carries the same per-house value ramp as the volumes — flat, so
							// unlit — so the handover never changes a house's roof.
							//
							// This is the far end of the descent: from z12.2 the town is already a town of
							// small pale roofs on the classified ground, instead of a warm wash that becomes
							// a city in one step at z14. The archive's own z12 and z13 levels carry 1,156 and
							// 3,591 footprints over this window (measured, `probe-heights-zooms.mjs`), which
							// is the coarse mass the layer needs; no second asset exists or is required.
							// It fades out under the growing prisms, whose top faces are the same roofs.
							id: "buildings-flat",
							type: "fill",
							source: "heights",
							"source-layer": "buildings",
							minzoom: 12.2,
							paint: {
								"fill-color": roofFlatColor,
								"fill-opacity": ["interpolate", ["linear"], ["zoom"], 12.2, 0, 12.5, 0.3, 12.9, 0.56, 13.4, 0.8, 14, 0.52, 14.6, 0],
							},
						},
						{
							// The footprint's silhouette, under the volume like the plate's heights-line:
							// where the light does not separate a roof from its ground, the edge does.
							id: "buildings-edge",
							type: "line",
							source: "heights",
							"source-layer": "buildings",
							minzoom: 14.6,
							paint: { "line-color": COAST.edge, "line-width": ["interpolate", ["linear"], ["zoom"], 14, 0.35, 16, 0.5, 17, 0.7] },
						},
					]
				: []),
			...(coast
				? [
						{
							// The volume: the whole prism in the wall's own colour. MapLibre paints one
							// colour per solid, so a wall cannot take a different colour from its roof
							// inside one layer; this is the lower solid and the cap below is the upper.
							// The wall is not graded to clay by height any more — that grade existed
							// only because a wall had no colour of its own.
							//
							// Its floor is `FLOOR`, eight tenths of a level below the zoom the style used
							// to start drawing at, and `volumeHeight` takes it from nothing to the full
							// drawn height by `FULL`. A house therefore grows out of its own footprint as
							// the camera descends, instead of every building in the town appearing in one
							// frame at full height.
							id: "buildings-wall",
							type: "fill-extrusion",
							source: "heights",
							"source-layer": "buildings",
							minzoom: FLOOR,
							paint: {
								"fill-extrusion-color": wallColor,
								"fill-extrusion-height": wallBodyHeight,
								"fill-extrusion-opacity": 0.94,
								"fill-extrusion-vertical-gradient": true,
							},
						},
						{
							// The bevel: the wall's own top half-metre, in a darker band of its stucco
							// family. `base` is exactly the body's height, so the two solids meet at one
							// plane and never overlap; the cap then sits on this band, which reads as the
							// shadowed edge under the eave.
							id: "buildings-bevel",
							type: "fill-extrusion",
							source: "heights",
							"source-layer": "buildings",
							minzoom: FLOOR,
							paint: {
								"fill-extrusion-color": wallBevelColor,
								"fill-extrusion-base": wallBodyHeight,
								"fill-extrusion-height": volumeHeight,
								"fill-extrusion-opacity": 0.94,
								"fill-extrusion-vertical-gradient": false,
							},
						},
						{
							// The roof cap: the same footprint, based at the wall's top, 0.25 m thick.
							// Its top face is the roof and its 0.25 m side band is the eave, so a house
							// reads as a wall with a roof rather than as one extruded block. Two
							// extrusions of one source is the only way to give the two faces two
							// colours in this engine; the cost is measured in the evidence.
							id: "buildings",
							type: "fill-extrusion",
							source: "heights",
							"source-layer": "buildings",
							minzoom: FLOOR,
							paint: {
								"fill-extrusion-color": roofColor,
								"fill-extrusion-base": volumeHeight,
								"fill-extrusion-height": roofCapHeight,
								"fill-extrusion-opacity": 0.94,
								"fill-extrusion-vertical-gradient": true,
							},
						},
						{
							// The parapet: a 0.30 m ring inset 0.15 m from the footprint, standing
							// 0.45 m off the cap. One polygon with a hole per building, not four boxes.
							id: "roof-rim",
							type: "fill-extrusion",
							source: "roofs",
							"source-layer": "roof-rim",
							minzoom: 15,
							paint: {
								"fill-extrusion-color": rimColor,
								"fill-extrusion-base": detailBase,
								"fill-extrusion-height": detailTop,
								"fill-extrusion-opacity": 0.94,
								"fill-extrusion-vertical-gradient": false,
							},
						},
						{
							// The stepped upper volume: the same footprint inset 1.2–2.5 m, rising
							// 1.6–2.6 m. This is the one item that changes a silhouette.
							id: "roof-step",
							type: "fill-extrusion",
							source: "roofs",
							"source-layer": "roof-step",
							minzoom: 15,
							paint: {
								"fill-extrusion-color": roofColor,
								"fill-extrusion-base": detailBase,
								"fill-extrusion-height": detailTop,
								"fill-extrusion-opacity": 0.94,
								"fill-extrusion-vertical-gradient": false,
							},
						},
						{
							// The ridge line: one 0.25 m quad, 2 cm proud of the cap, along the long
							// axis of a big flat roof. It divides the plane that has nothing on it.
							id: "roof-ridge",
							type: "fill-extrusion",
							source: "roofs",
							"source-layer": "roof-ridge",
							minzoom: 15,
							paint: {
								"fill-extrusion-color": ["case", ["==", ["get", "roof"], 255], RIDGE_TERRACOTTA, ramp(["get", "roof"], ROOF_STOPS, RIDGE_HEX)],
								"fill-extrusion-base": detailBase,
								"fill-extrusion-height": detailTop,
								"fill-extrusion-opacity": 0.96,
								"fill-extrusion-vertical-gradient": false,
							},
						},
						{
							// Roof gear: the tinaco, the stair bulkhead, the condenser. Neutral by
							// kind — these are objects on a roof, not a second roof palette — and
							// placed by the same centroid hash at every zoom.
							id: "roof-gear",
							type: "fill-extrusion",
							source: "roofs",
							"source-layer": "roof-gear",
							minzoom: 15.5,
							paint: {
								"fill-extrusion-color": GEAR_COLOR,
								"fill-extrusion-base": detailBase,
								"fill-extrusion-height": detailTop,
								"fill-extrusion-opacity": 1,
								"fill-extrusion-vertical-gradient": false,
							},
						},
						{
							// Windows and doors: 0.30 m slabs on the wall plane, one band per floor up
							// to the third and one door, from z16.2 — where a 1.15 m window is more
							// than a hair. Anchored to the ground so they stay on the wall while the
							// massing is exaggerated, and dark enough to read as an opening rather
							// than as a lit patch of stucco.
							id: "roof-openings",
							type: "fill-extrusion",
							source: "roofs",
							"source-layer": "openings",
							minzoom: 16.2,
							paint: {
								"fill-extrusion-color": OPENING_COLOR,
								"fill-extrusion-base": groundBase,
								"fill-extrusion-height": groundTop,
								"fill-extrusion-opacity": 1,
								"fill-extrusion-vertical-gradient": false,
							},
						},
					]
				: [
						{
							// The reading pages' single volume: a measured cream, graded with height, as
							// proved; this round changed the workspace's town only.
							id: "buildings",
							type: "fill-extrusion",
							source: "heights",
							"source-layer": "buildings",
							minzoom: 13.6,
							paint: {
								"fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "height"], 6], 0, "#fffdf8", 40, "#f6f1e8", 120, "#e9e4d9"],
								"fill-extrusion-height": ["coalesce", ["get", "height"], 6],
								"fill-extrusion-opacity": 0.92,
								"fill-extrusion-vertical-gradient": true,
							},
						},
					]),
			{
				id: "places",
				type: "symbol",
				source: "basemap",
				"source-layer": "places",
				minzoom: 7,
				filter: ["in", ["get", "kind"], ["literal", ["locality", "region"]]],
				layout: {
					"text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
					"text-font": mono,
					"text-transform": "uppercase",
					"text-letter-spacing": 0.16,
					"text-size": ["interpolate", ["linear"], ["zoom"], 7, 9, 12, 10, 15, 11],
					"text-max-width": 8,
					"text-padding": coast ? 10 : 6,
				},
				paint: { "text-color": "rgba(20,20,19,0.6)", "text-halo-color": PALETTE.ivory, "text-halo-width": 1.4 },
			},
			...(coast || (payload.hoods && payload.hoods.length)
				? [
						{
							// The catalogue's own neighbourhood names, at the centroid of that area's
							// published homes. No invented boundary: a name over real coordinates.
							id: "hood-name",
							type: "symbol",
							source: "hoods",
							maxzoom: 15.4,
							layout: {
								"text-field": ["concat", ["get", "name"], " (", ["to-string", ["get", "n"]], ")"],
								"text-font": mono,
								"text-transform": "uppercase",
								"text-letter-spacing": 0.18,
								"text-size": ["interpolate", ["linear"], ["zoom"], 10, 8.5, 13, 9.5, 14, 10],
								"text-max-width": 11,
								"text-padding": coast ? 16 : 12,
								"text-line-height": 1.25,
								"text-letter-spacing": 0.14,
								"text-allow-overlap": false,
							},
							paint: {
								"text-color": "rgba(18,49,59,0.52)",
								"text-halo-color": "rgba(238,242,234,0.9)",
								"text-halo-width": 2.4,
								"text-opacity": ["case", ["boolean", ["feature-state", "edge"], false], 0, 1],
							},
						},
					]
				: []),
			// The catalogue: clusters at the coast, one dot per development up close.
			{
				id: "listing-cluster",
				type: "circle",
				source: "listings",
				filter: ["has", "point_count"],
				paint: {
					"circle-radius": ["interpolate", ["linear"], ["get", "point_count"], 2, 12, 20, 16, 80, 22],
					"circle-color": PALETTE.ink,
					"circle-opacity": 0.9,
					"circle-stroke-width": 1.5,
					"circle-stroke-color": PALETTE.ivory,
				},
			},
			{
				id: "listing-cluster-count",
				type: "symbol",
				source: "listings",
				filter: ["has", "point_count"],
				layout: { "text-field": ["get", "point_count_abbreviated"], "text-font": mono, "text-size": 10 },
				paint: { "text-color": PALETTE.ivory },
			},
			{
				// A single ripple when the reading moves to another home: located, not decorated.
				// It runs once per selection, so nothing animates while the reader is still.
				id: "listing-ripple",
				type: "circle",
				source: "listings",
				filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "focused"], 1]],
				paint: { "circle-radius": 12, "circle-color": PALETTE.coral, "circle-opacity": 0 },
			},
			{
				id: "listing-halo",
				type: "circle",
				source: "listings",
				filter: ["!", ["has", "point_count"]],
				paint: {
					// R7: the revealed home's warm glow rides this layer rather than adding one, so the
					// selection costs no draw of its own. Sized by zoom like the halo it replaces; the
					// blur turns the coral ring into the reference's soft light on the roof.
					"circle-radius": [
						"interpolate",
						["linear"],
						["zoom"],
						12,
						["case", ["boolean", ["feature-state", "reveal"], false], 26, ["any", ["boolean", ["feature-state", "selected"], false], ["==", ["get", "focused"], 1]], 14, ["boolean", ["feature-state", "hover"], false], 9, 0],
						16,
						["case", ["boolean", ["feature-state", "reveal"], false], 44, ["any", ["boolean", ["feature-state", "selected"], false], ["==", ["get", "focused"], 1]], 22, ["boolean", ["feature-state", "hover"], false], 9, 0],
						18,
						["case", ["boolean", ["feature-state", "reveal"], false], 50, ["any", ["boolean", ["feature-state", "selected"], false], ["==", ["get", "focused"], 1]], 30, ["boolean", ["feature-state", "hover"], false], 9, 0],
					],
					"circle-color": ["case", ["boolean", ["feature-state", "reveal"], false], "#ffdcaa", PALETTE.coral],
					"circle-opacity": ["case", ["boolean", ["feature-state", "reveal"], false], 0.2, ["any", ["boolean", ["feature-state", "selected"], false], ["==", ["get", "focused"], 1]], 0.22, 0.18],
					"circle-blur": ["case", ["boolean", ["feature-state", "reveal"], false], 1, 0],
				},
			},
			{
				id: "listing-dot",
				type: "circle",
				source: "listings",
				minzoom: coast ? 13.4 : 0,
				filter: ["!", ["has", "point_count"]],
				paint: {
					// R7: the revealed home's dot becomes its outline — a warm ring large enough to
					// circle the building's footprint, over the soft glow in `listing-halo`. It is
					// still the click target, and it is still one draw.
					"circle-radius": [
						"interpolate",
						["linear"],
						["zoom"],
						6,
						["case", ["boolean", ["feature-state", "reveal"], false], 8, ["any", ["boolean", ["feature-state", "selected"], false], ["==", ["get", "focused"], 1]], 5, 3],
						12,
						["case", ["boolean", ["feature-state", "reveal"], false], 14, ["any", ["boolean", ["feature-state", "selected"], false], ["==", ["get", "focused"], 1]], 6, 2.4],
						16,
						["case", ["boolean", ["feature-state", "reveal"], false], 22, ["any", ["boolean", ["feature-state", "selected"], false], ["==", ["get", "focused"], 1]], 9, 3.2],
						18,
						["case", ["boolean", ["feature-state", "reveal"], false], 26, ["any", ["boolean", ["feature-state", "selected"], false], ["==", ["get", "focused"], 1]], 11, 3.6],
					],
					"circle-color": ["case", ["boolean", ["feature-state", "reveal"], false], "rgba(255, 229, 176, 0.12)", ["any", ["boolean", ["feature-state", "selected"], false], ["==", ["get", "focused"], 1]], PALETTE.coral, ["==", ["get", "coral"], 1], PALETTE.coral, coast ? COAST.ink : PALETTE.ink],
					// A town has more homes than a screen can tell apart. The ones with a
					// published price carry the screen; the rest wait until the map is close.
					"circle-opacity": coast
						? ["interpolate", ["linear"], ["zoom"], 13.4, ["case", ["boolean", ["feature-state", "reveal"], false], 1, ["==", ["get", "priced"], 1], 0.7, 0.12], 14.6, ["case", ["boolean", ["feature-state", "reveal"], false], 1, ["==", ["get", "priced"], 1], 0.72, 0.28], 15.6, ["case", ["boolean", ["feature-state", "reveal"], false], 1, 0.62]]
						: 1,
					"circle-stroke-width": ["case", ["boolean", ["feature-state", "reveal"], false], 1.6, ["any", ["boolean", ["feature-state", "selected"], false], ["==", ["get", "focused"], 1]], 2, 1],
					"circle-stroke-color": ["case", ["boolean", ["feature-state", "reveal"], false], "#ffe9c4", PALETTE.ivory],
					"circle-stroke-opacity": ["case", ["boolean", ["feature-state", "reveal"], false], 0.95, 1],
				},
			},
			{
				// The selected pin's beat: a short coral bloom above the dot. It is invisible at
				// rest and animates once per selection; reduced motion never starts it.
				id: "listing-grow",
				type: "circle",
				source: "listings",
				filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "focused"], 1]],
				paint: {
					"circle-radius": 9,
					"circle-color": PALETTE.coral,
					"circle-opacity": 0,
					"circle-stroke-width": 2,
					"circle-stroke-color": PALETTE.ivory,
				},
			},
			{
				// A place is a small neutral anchor with its category's colour. In the workspace
				// the anchor is deliberately smaller than a home's dot: places are context.
				id: "pois",
				type: "circle",
				source: "pois",
				paint: {
					"circle-radius": coast
						? ["interpolate", ["linear"], ["zoom"], 12, 2.4, 14, 3.4, 16, 4.6, 18, 5.4]
						: ["interpolate", ["linear"], ["zoom"], 10, 2.6, 14, 4.6, 16, 7, 18, 8],
					"circle-color": ["get", "color"],
					"circle-opacity": coast ? 0.9 : 0.92,
					"circle-stroke-width": coast
						? ["case", ["==", ["get", "focused"], 1], 2.4, 1.1]
						: ["case", ["boolean", ["feature-state", "focused"], false], 2.4, ["==", ["get", "well"], 1], 1.2, 0],
					"circle-stroke-color": PALETTE.ivory,
				},
			},
			// The reading pages' numbered nearby places. The workspace labels its own curated
			// subset instead, so the number badge would be a second, conflicting index.
			...(!coast
				? [
						{
							id: "poi-index",
							type: "circle",
							source: "pois",
							paint: {
								"circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 7.5, 16, 10],
								"circle-color": PALETTE.ivory,
								"circle-stroke-width": ["case", ["boolean", ["feature-state", "focused"], false], 2.4, 1.6],
								"circle-stroke-color": ["get", "color"],
							},
						},
						{
							id: "poi-index-text",
							type: "symbol",
							source: "pois",
							layout: { "text-field": ["to-string", ["get", "index"]], "text-font": mono, "text-size": ["interpolate", ["linear"], ["zoom"], 12, 9, 16, 10.5], "text-allow-overlap": true },
							paint: { "text-color": PALETTE.ink },
						},
					]
				: []),
			{
				id: "poi-label",
				type: "symbol",
				source: "pois",
				// The workspace labels a small curated set and leaves the selected place to its
				// own layer; the reading pages label their nearby places by index.
				...(coast ? { filter: ["all", ["==", ["get", "labelled"], 1], ["!=", ["get", "focused"], 1]] } : {}),
				layout: {
					"text-field": ["get", "text"],
					"text-font": mono,
					"text-size": ["interpolate", ["linear"], ["zoom"], 13, 10, 17, 12],
					"text-max-width": 9,
					"text-variable-anchor": ["top", "bottom", "left", "right"],
					"text-radial-offset": 1.3,
					"text-justify": "auto",
					"text-padding": coast ? 10 : 4,
					"text-allow-overlap": false,
				},
				paint: {
					"text-color": PALETTE.ink,
					"text-halo-color": PALETTE.ivory,
					"text-halo-width": 2.1,
					"text-opacity": ["case", ["any", ["boolean", ["feature-state", "edge"], false], ["boolean", ["feature-state", "nearFocus"], false]], 0, 1],
				},
			},
			{
				// The selected place keeps its name whatever else is on screen. This is a filter
				// on the data, not a second invisible label for every place.
				id: "poi-selected-label",
				type: "symbol",
				source: "pois",
				...(coast ? { filter: ["==", ["get", "focused"], 1] } : {}),
				layout: {
					"text-field": ["get", "text"],
					"text-font": mono,
					"text-size": ["interpolate", ["linear"], ["zoom"], 13, 11, 17, 12.5],
					"text-max-width": 10,
					"text-anchor": "top",
					"text-offset": [0, 1.1],
					"text-allow-overlap": true,
					"text-ignore-placement": true,
				},
				paint: {
					"text-color": PALETTE.coral,
					"text-halo-color": PALETTE.ivory,
					"text-halo-width": 2.4,
					// The reading pages keep their feature-state-driven selected label.
					...(coast ? {} : { "text-opacity": ["case", ["boolean", ["feature-state", "focused"], false], 1, 0] }),
				},
			},
			{
				id: "poi-selected",
				type: "circle",
				source: "pois",
				...(coast ? { filter: ["==", ["get", "focused"], 1] } : {}),
				paint: {
					"circle-radius": 9,
					"circle-color": "rgba(224,100,74,0)",
					"circle-stroke-width": 2.2,
					"circle-stroke-color": PALETTE.coral,
					...(coast ? {} : { "circle-stroke-opacity": ["case", ["boolean", ["feature-state", "focused"], false], 1, 0] }),
				},
			},
			// The homes around the one being read: a few of them state their price, so the
			// neighbourhood reads as a place people live rather than a scatter of dots. A
			// collision hides one rather than stack two; the selected home's name wins.
			{
				id: "listing-price",
				type: "symbol",
				source: "listings",
				// In the workspace a few prices are context at any scale: the point of the screen is
				// what these homes cost, not where the dots are.
				minzoom: coast ? 11.4 : 13.2,
				filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "near"], 1], ["!=", ["get", "focused"], 1], ["==", ["get", "priced"], 1]],
				layout: {
					"text-field": ["get", "price"],
					"text-font": mono,
					"text-size": ["interpolate", ["linear"], ["zoom"], 13, 9.5, 16, 10.5],
					"text-anchor": "top",
					"text-offset": [0, 1.05],
					"text-max-width": 8,
					"text-allow-overlap": false,
					"text-padding": coast ? 8 : 2,
				},
				paint: {
					"text-color": "rgba(20,20,19,0.68)",
					"text-halo-color": PALETTE.ivory,
					"text-halo-width": 1.7,
					// A price cut by the map's edge reads as a broken number; it keeps its dot.
					// A price under the selected capsule yields to it.
					"text-opacity": ["case", ["any", ["boolean", ["feature-state", "edge"], false], ["boolean", ["feature-state", "nearFocus"], false]], 0, 1],
				},
			},
			// The home being read says which one it is, on the map, at close range. It is added
			// last so its name keeps its place when a nearby label would collide with it.
			{
				// The selected home's capsule: its name and, when one is published, its price.
				// It is drawn last with overlap allowed, so the one label that identifies the
				// selection cannot be dropped by a collision or clipped by an alternative.
				id: "listing-name",
				type: "symbol",
				source: "listings",
				filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "focused"], 1]],
				layout: {
					"text-field": coast
						? [
								"case",
								["==", ["get", "priced"], 1],
								["concat", ["get", "title"], "\n", ["get", "price"]],
								["get", "title"],
							]
						: ["get", "title"],
					"text-font": mono,
					"text-size": ["interpolate", ["linear"], ["zoom"], 13, 11, 17, coast ? 12.5 : 13],
					"text-line-height": 1.35,
					"text-anchor": "top",
					"text-offset": [0, 1.5],
					"text-max-width": coast ? 11 : 10,
					"text-allow-overlap": coast,
					"text-ignore-placement": coast,
				},
				paint: {
					"text-color": PALETTE.coral,
					"text-halo-color": PALETTE.ivory,
					"text-halo-width": coast ? 3 : 1.8,
				},
			},
		],
	};
	if (coast) {
		// Above z14 the road group reads from `roads-merged`, where a street that OSM maps as
		// two parallel one-way carriageways is one centreline. Below z14 it keeps the shipped
		// basemap: at the city frame a pair is two hairlines and merging it changes nothing,
		// while up close two ribbons are all the eye sees. The road layers are one contiguous
		// run, and the copy is made here rather than written out twice, so a road layer added
		// later is split without a second place to forget it. A layer is visible below its
		// `maxzoom` and from its `minzoom`, so the two copies meet at exactly z14.
		const shipped = style.layers.filter((layer: any) => layer.id.startsWith("road") && layer.source === "basemap");
		const lastRoad = style.layers.reduce((last: number, layer: any, index: number) => (layer.id.startsWith("road") ? index : last), -1);
		if (shipped.length && lastRoad >= 0) {
			const merged = shipped.map((layer: any) => {
				const copy = JSON.parse(JSON.stringify(layer));
				copy.id = `${layer.id}--merged`;
				copy.source = "roads-merged";
				copy.minzoom = Math.max(copy.minzoom ?? 0, 14);
				return copy;
			});
			for (const layer of shipped) layer.maxzoom = Math.min(layer.maxzoom ?? 24, 14);
			style.layers.splice(lastRoad + 1, 0, ...merged);
		}
		// R4: the basemap's furniture is off by default. The POI dots with their names, and the
		// homes' price labels, were a scatter laid over the town that the reference does not
		// draw; the product affordances that stay are the ones the listing page uses — the
		// nearby-place chips and links in the drawer, the focused place's own ring and name, and
		// the selected home's capsule. Prices on other homes come back with R7's beacons.
		for (const id of ["pois", "poi-label", "listing-price"]) {
			const layer = style.layers.find((candidate: any) => candidate.id === id);
			if (layer) layer.layout = { ...(layer.layout ?? {}), visibility: "none" };
		}
	}
	if (phone && payload.variant !== "coast") {
		// The reading pages keep their flat still on a phone. The workspace does not: the
		// neighbourhood is explored at close range on a phone too, so its measured volumes stay.
		style.layers = style.layers.filter(
			(layer: any) => layer.id !== "buildings" && layer.id !== "buildings-wall" && layer.id !== "buildings-bevel" && layer.id !== "buildings-edge",
		);
	}
	return style;
}

/**
 * The catalogue's own neighbourhood names, at the centroid of that area's published homes.
 * A city with no named area is an empty feature collection, not a missing source: the source
 * outlives a city change, so a new city can fill it without rebuilding the style.
 */
function hoodsGeoJson(payload: MapPayload) {
	return {
		type: "FeatureCollection" as const,
		features: (payload.hoods ?? []).map((hood, index) => ({
			type: "Feature" as const,
			id: index,
			properties: { name: mapText(hood.name), key: (hood as any).key ?? hood.name, n: hood.n },
			geometry: { type: "Point" as const, coordinates: [hood.lng, hood.lat] },
		})),
	};
}

/**
 * The map's labels are drawn with one small mono glyph set. Typographic punctuation that the
 * set does not carry (curly quotes, en/em dashes, ellipsis) would request a missing glyph
 * range and render as a hole; the catalogue's own text keeps its typography everywhere else.
 */
function mapText(value: string): string {
	return value
		.replace(/[\u2018\u2019]/g, "'")
		.replace(/[\u201c\u201d]/g, '"')
		.replace(/[\u2013\u2014]/g, "-")
		.replace(/\u2026/g, "...");
}

function listingsGeoJson(payload: MapPayload) {
	return {
		type: "FeatureCollection",
		features: payload.points.map((point, index) => ({
			type: "Feature",
			id: index,
			properties: {
				slug: point[3],
				title: point[4],
				town: point[5],
				price: point[6],
				coral: point[7],
				neighbourhood: point[8] || null,
				priced: point[2] !== null ? 1 : 0,
				focused: 0,
				near: 0,
			},
			geometry: { type: "Point", coordinates: [point[0], point[1]] },
		})),
	};
}

function cameraFor(payload: MapPayload, phone: boolean) {
	const home = payload.homeTown ?? payload.towns[0] ?? null;
	if (payload.explorer) {
		if (payload.explorer.dev) return { center: payload.explorer.dev, zoom: phone ? 13.8 : 14.2, pitch: phone ? 44 : 52, bearing: 0 };
		if (payload.explorer.city?.center) return { center: payload.explorer.city.center, zoom: phone ? 11.4 : 11.8, pitch: phone ? 38 : 44, bearing: 0 };
	}
	if (payload.center) {
		return { center: payload.center, zoom: payload.zoom ?? 14, pitch: payload.pitch ?? (phone ? 44 : 52), bearing: 0 };
	}
	return {
		center: (home ? [home.lng, home.lat] : [-87.35, 20.24]) as [number, number],
		zoom: payload.zoom ?? (phone ? 8.2 : 8.8),
		pitch: payload.pitch ?? (phone ? 38 : 46),
		bearing: 0,
	};
}

function fitBounds(points: MapPayload["points"]): [[number, number], [number, number]] | null {
	let minLng = 180;
	let maxLng = -180;
	let minLat = 90;
	let maxLat = -90;
	for (const point of points) {
		minLng = Math.min(minLng, point[0]);
		maxLng = Math.max(maxLng, point[0]);
		minLat = Math.min(minLat, point[1]);
		maxLat = Math.max(maxLat, point[1]);
	}
	if (minLng > maxLng) return null;
	return [
		[minLng, minLat],
		[maxLng, maxLat],
	];
}

/**
 * The selected home, and the nearest priced homes that speak for its neighbourhood on the
 * map. Straight-line metres, the same meaning as the nearby list: six at most, and only a
 * home with a published price has something to say.
 */
/** Mark the selected home and the alternatives the controller chose to label. */
function applyLabels(features: any[], selected: string | null, labels: string[] | null) {
	const near = new Set(labels ?? []);
	for (const feature of features) {
		feature.properties.focused = feature.properties.slug === selected ? 1 : 0;
		feature.properties.near = near.has(feature.properties.slug) ? 1 : 0;
	}
}

function focusSelection(features: any[], selected: string | null) {
	for (const feature of features) feature.properties.focused = feature.properties.slug === selected ? 1 : 0;
	const focus = features.find((feature) => feature.properties.focused === 1);
	if (!focus) return [];
	const [fx, fy] = focus.geometry.coordinates;
	const around = features
		.filter((feature) => feature.properties.focused !== 1 && feature.properties.priced === 1)
		.map((feature) => {
			const [x, y] = feature.geometry.coordinates;
			const metres = Math.hypot((x - fx) * 111320 * Math.cos((fy * Math.PI) / 180), (y - fy) * 110574);
			return { feature, metres };
		})
		.filter((entry) => entry.metres <= 2000)
		.sort((a, b) => a.metres - b.metres)
		.slice(0, 6);
	for (const entry of around) entry.feature.properties.near = 1;
	return around.map((entry) => ({
		id: Number(entry.feature.id),
		lng: entry.feature.geometry.coordinates[0] as number,
		lat: entry.feature.geometry.coordinates[1] as number,
	}));
}

const selectedIds = new Set<string>();

async function boot(root: HTMLElement, initial: MapPayload) {
	const maplibregl = await loadMapLibre();
	if (!maplibregl) return;
	// A city change keeps this map instance: `payload` is retargeted rather than the style,
	// the camera or the loaded tiles being rebuilt.
	let payload = initial;
	const mount = root.querySelector<HTMLElement>("[data-map-mount]");
	if (!mount) return;
	const info = root.querySelector<HTMLAnchorElement>("[data-map-info]");
	const infoTown = root.querySelector<HTMLElement>("[data-map-info-town]");
	const infoName = root.querySelector<HTMLElement>("[data-map-info-name]");
	const infoPrice = root.querySelector<HTMLElement>("[data-map-info-price]");
	const readoutEl = root.querySelector<HTMLElement>("[data-map-readout]");
	const phone = matchMedia("(max-width: 720px)").matches;
	// The workspace's own breakpoint: the layout is a map band below the header, so the band's
	// geometry — not the map library's idea of a phone — decides what is drawn.
	const band = matchMedia("(max-width: 1023px)").matches;
	const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
	let tilesRequestedMarked = false;
	let tileFirstMarked = false;
	let tilesLoadedMarked = false;
	let geographyMarked = false;
	// The baked light's current strength. Both the bake and the map's light are world-fixed now,
	// so the layer no longer fades by bearing; the coast block below owns the rule.
	let shadeValue = BAKED_LIGHT.strength;
	let roofMeshLayer: any = null;
	let seaLayer: any = null;
	let treesLayer: any = null;
	let shadowLayer: any = null;
	// The custom layer has no layout visibility in this engine, so its own gate is the on/off.
	// `?trees=0` is the harness door, not a shipped feature switch; the default is on.
	let treesVisible = true;
	// The grain fades under the real crowns only once a tree tile has actually landed, so a 404
	// leaves the map pixel-identical to the build without this layer.
	let treesGrainFade = false;
	// The cast shadows have no layout visibility in this engine either; their own gate is the
	// on/off. `?shadows=off` is the harness door (no source, no fetch, no layer); default on.
	let shadowsVisible = true;
	let repaintClock: () => void = () => {};
	// The enhancement switch (`./enhance`): parsed once, and every lever reads its flag here,
	// so a frame is baseline or enhanced by one decision rather than by three scattered ones.
	const enhance: Enhance = parseEnhance(window.location.search);
	// The model material is the shipped look. The query flag is only the A/B door: `?look=landscape`
	// selects the old landscape paints on the same map, the same sun and the same shadows.
	const MODEL_LOOK = new URLSearchParams(window.location.search).get("look") !== "landscape";
	// The tree layer's harness door. It is read once, has no UI and ships on by default.
	const TREES_ENABLED = new URLSearchParams(window.location.search).get("trees") !== "0";
	// The shadow layer's harness door. Read once, no UI, on by default.
	const SHADOWS_ENABLED = new URLSearchParams(window.location.search).get("shadows") !== "off";
	// The living miniature (lens, grade, grounding, ambient sea) is the shipped model look.
	// `?miniature=off` is the paired-comparison door: nothing of it is added, no driver runs,
	// and the frame is the pre-miniature frame exactly.
	const MINIATURE = MODEL_LOOK && new URLSearchParams(window.location.search).get("miniature") !== "off";
	let miniatureLayer: any = null;
	let ambient: any = null;
	// R7: the reveal (beacon glow, lantern, card) and the lens pass's spot. `revealSpot` is a
	// closure so the miniature layer, created before the workspace block, can ask for the
	// revealed home's screen point on every frame it composites.
	let revealView: Reveal | null = null;
	let revealHome: { lng: number; lat: number } | null = null;
	let revealId: number | null = null;
	let revealSpot: () => { x: number; y: number; veil: number } | null = () => null;
	// R7's beacons: the homes the workspace can open, and the one whose beacon its lantern
	// replaces. Both are written by the workspace wiring and read by the custom layer.
	let beaconPoints: { lng: number; lat: number; slug: string }[] = [];
	let beaconRevealed: () => string | null = () => null;
	let beaconLayer: any = null;
	// The reveal's harness surface, built by the workspace wiring below and read by `ready()`,
	// which owns `window.__atlasMap` (it can run before or after that block).
	let revealApi: (() => Record<string, any>) | null = null;
	// The prototype shade is 2.3 MB and has no strength at most hours. Resolve the clock before
	// the style is built so its source is not even registered when the bake would be invisible;
	// that is what keeps a midday cold start from requesting its header.
	const search = new URLSearchParams(window.location.search);
	if (import.meta.env.ATLAS_PREVIEW && root.closest("[data-workspace]")) {
		if (!search.has("world")) search.set("world", "shared");
		if (!search.has("atmosphere")) search.set("atmosphere", "both");
	}
	// R7's reveal switch. `?reveal=off` is the art-switch door: no beacon layer, no hero glow, no
	// lantern, no card, no desaturation — the pre-reveal page exactly, so the four reference poses
	// can be shot with the reveal absent. Independent of `?miniature=off`.
	const REVEAL = search.get("reveal") !== "off";
	// The reveal belongs to the workspace: the explorer and reading maps have no journey and no
	// selection to read, and the brief keeps beacons off every reading page.
	const REVEAL_PAGE = REVEAL && initial.variant === "coast" && Boolean(root.closest("[data-workspace]"));
	// The AI material prototype's A/B door: `?materials=on` or `=1`, model look and coast only.
	// Absent/empty/off/anything else is OFF, which runs the pre-material code path unchanged.
	const MATERIALS = MODEL_LOOK && initial.variant === "coast" && parseMaterialsFlag(search);
	// P06c sky/sea preview door: `?atmosphere=on|water|sky|both`. Unknown values are off,
	// the default route runs the shipped sea shader and never loads a sky/sea sheet.
	const ATMOSPHERE = MODEL_LOOK && initial.variant === "coast" ? parseAtmosphereFlag(search) : null;
	// P06d native world preview door: ?world=architecture|foliage|both. Unknown/off is off, so the
	// default route never imports world/native.ts and requests none of its preview assets.
	const WORLD = MODEL_LOOK && initial.variant === "coast" ? parseWorldFlag(search) : null;
	// Explicit diagnostic fixture door: the default shared runtime reads live source features;
	// only an explicit query value opts back into the frozen preview block fixture.
	const WORLD_FIXTURE = import.meta.env.DEV && search.has("worldFixture");
	// R10: `?materials=on` carries both the material sheets and the approved C cinematic daylight
	// calibration (clockPalette `cinematic`); `?materials=off`/absent is the shipped map.
	// Diagnostics for the capture harness. With MATERIALS off nothing writes to it beyond the
	// manifest's own immutable metadata; no image is fetched and no layer or array grows.
	const materialsDiag: Record<string, any> = {
		on: MATERIALS,
		images: [] as string[],
		layers: [] as string[],
		urls: {
			wall: MATERIAL_KIT.sheets.wall.url,
			roof: MATERIAL_KIT.sheets.roof.url,
			canopy: MATERIAL_KIT.sheets.canopy.url,
		},
		bytes: {
			wall: MATERIAL_KIT.sheets.wall.bytes,
			roof: MATERIAL_KIT.sheets.roof.bytes,
			canopy: MATERIAL_KIT.sheets.canopy.bytes,
		},
		pixelRatio: MATERIAL_PATTERN_PIXEL_RATIO,
		patternAlphaScale: { wall: 1, roof: 1 },
		requested: { wall: false, roof: false, canopy: false },
		errors: [] as string[],
		roofmesh: { requested: false, active: false, strength: 0, bytes: 0, error: null as string | null },
		trees: { requested: false, active: false, strength: 0, bytes: 0, error: null as string | null },
	};
	const dayParam = search.get("day");
	const dayKey = dayParam === "landscape" ? "landscape" : dayParam === "model" ? "model" : "sunny";
	const initialMoment = resolveMoment(window.location.search);
	const initialCelestial = celestialLight(initialMoment.utc);
	const initialClock = clockPalette(initialCelestial.sun.elevation, { day: dayKey, cinematic: MATERIALS });
	// P06d native world preview state (off unless ?world=architecture|foliage|both).
	let worldModule: any = null;
	let worldArchLayer: any = null;
	let worldFoliageLayer: any = null;
	let worldSharedLayer: any = null;
	let worldSharedModule: any = null;
	let worldSharedStarted = false;
	let worldDiag: any = null;
	let worldClockState: ClockPalette = initialClock;
	let worldCelestialState: any = initialCelestial;
	let worldOwnershipMasked = false;
	const worldOwnershipPrev = new Map<string, any>();
	let worldMaskedLayers: string[] = [];
	const WORLD_MASK_LAYERS = ["buildings-wall", "buildings-bevel", "buildings", "buildings-flat", "atlas-mat-walls", "atlas-mat-roofs"];
	const worldFallbackEvents: { layer: string; reason: string; atMs: number }[] = [];
	let worldOriginalOrder: string[] | null = null;
	let worldBaselineOrder: string[] | null = null;
	let worldContextLossCount = 0;
	let worldContextRestoreCount = 0;
	let worldContextCanvas: any = null;
	const worldOrderNow = (): string[] => {
		try {
			const st: any = (map as any).style;
			const order = st?._order ?? st?.order;
			if (Array.isArray(order)) return [...order];
		} catch {}
		try { return (map.getStyle?.().layers ?? []).map((l: any) => l.id); } catch { return []; }
	};
	const worldSelectionNow = (): string | null => {
		try {
			const root: any = document.querySelector("[data-workspace]");
			const snap = root?.__atlasWorkspaceApi?.state?.();
			return snap?.home ?? snap?.selected ?? payload?.explorer?.devSlug ?? null;
		} catch { return null; }
	};
	const worldLightPayload = (celestial: any) => ({
		azimuthDeg: celestial?.source === "ambient" ? 0 : celestial?.azimuth,
		elevationDeg: celestial?.source === "ambient" ? 72 : celestial?.elevation,
		source: celestial?.source,
		intensityScale: celestial?.intensityScale,
		sunElevationDeg: celestial?.sun?.elevation ?? celestial?.elevation,
	});
	// The hour currently painted, for the one asynchronous consumer (the tree index landing)
	// that has to set a zoom-graded grain opacity without waiting for the next clock tick.
	let clockNow: ClockPalette = initialClock;
	const initialShade = MODEL_LOOK ? initialClock.shadeBase * shadeStrength(initialCelestial.sun.elevation, initialCelestial.sun.azimuth) : 0;
	const firstLightShade = import.meta.env.DEV && MODEL_LOOK && initialShade > 0.02;
	let bloomLayer: any = null;
	// The bloom's knobs are mutable so a harness can sweep a strength on one camera instead of
	// reloading the page for each value; they are the defaults from `./enhance` until then.
	const bloomSettings = { threshold: BLOOM.threshold, knee: BLOOM.knee, strength: BLOOM.strength, downscale: BLOOM.downscale };
	let grainOpacity = GRAIN.opacity;
	// The supersampling pick, measured from the real box. `null` when the lever is off, in
	// which case the constructor keeps the shipped rule and the frame is unchanged.
	const ratioPick: RatioPick | null = enhance.ss
		? choosePixelRatio({
				cssWidth: mount.clientWidth || window.innerWidth,
				cssHeight: mount.clientHeight || window.innerHeight,
				dpr: window.devicePixelRatio || 1,
				phone,
			})
		: null;
	// A custom layer has no `visibility` layout property in this MapLibre build (its style
	// layer is created with empty paint/layout), so the API's on/off is the layer's own gate.
	let roofMeshVisible = true;
	// A city chosen from the regional opening carries the overview's own camera. The live map
	// starts exactly there (the still and the canvas share one view), then one ease continues
	// the descent to the city. A direct link has no such attribute and opens at its target.
	let descentView: { center: [number, number]; zoom: number; pitch?: number } | null = null;
	try {
		const rawDescent = root.dataset.atlasDescent;
		if (rawDescent) {
			const parsed = JSON.parse(rawDescent);
			if (Array.isArray(parsed?.view?.center) && Number.isFinite(Number(parsed.view.zoom))) {
				descentView = { center: parsed.view.center, zoom: Number(parsed.view.zoom), pitch: Number(parsed.view.pitch ?? 0) };
			}
			delete root.dataset.atlasDescent;
			try {
				sessionStorage.removeItem("atlas:descent");
			} catch {
				// no storage: nothing to clear
			}
		}
	} catch {
		descentView = null;
	}
	// The region's own city link is a real link, so a click can beat the fragment controller
	// on a cold load - the browser then loads the city page directly and the descent would be
	// skipped. The referrer names the region, so this is still the same arrival: start at the
	// coast's view and fly in. A shared city link, a reload or a typed URL has no such
	// referrer and still opens at its destination.
	if (!descentView && !reduced && root.closest("[data-workspace]")) {
		try {
			const from = new URL(document.referrer);
			if (from.origin === window.location.origin && /\/explore$/.test(from.pathname) && !from.searchParams.get("city")) {
				descentView = { center: REGION_VIEW.center, zoom: REGION_VIEW.zoom, pitch: 0 };
			}
		} catch {
			// no referrer: a direct visit, which opens at its destination
		}
	}
	let pendingDescent = Boolean(descentView) && !reduced;
	let descentRunning = false;
	const camera = pendingDescent
		? { center: descentView!.center, zoom: descentView!.zoom, pitch: descentView!.pitch ?? 0, bearing: 0 }
		: cameraFor(payload, phone);

	/** Insert the wall/roof translucent pattern overlays once their sheet has loaded. A failed
	 *  load warns once and leaves the map with only the shipped colour layers. */
	const installMaterialPattern = (kind: "wall" | "roof") => {
		if (!MATERIALS) return;
		const sheet = kind === "wall" ? MATERIAL_KIT.sheets.wall : MATERIAL_KIT.sheets.roof;
		const imageName = kind === "wall" ? "atlas-mat-wall" : "atlas-mat-roof";
		const layerId = kind === "wall" ? "atlas-mat-walls" : "atlas-mat-roofs";
		materialsDiag.requested[kind] = true;
		const idAfter = (target: string): string | undefined => {
			const layers = map.getStyle()?.layers ?? [];
			const index = layers.findIndex((entry: any) => entry.id === target);
			return index >= 0 && index + 1 < layers.length ? layers[index + 1].id : undefined;
		};
		map
			.loadImage(sheet.url)
			.then((response: any) => {
				// This MapLibre build's `loadImage` resolves to an image response wrapper whose
				// `.data` is the HTMLImageElement/ImageBitmap; addImage needs the inner image.
				let image = response?.data ?? response;
				if (!image || (image.width === undefined && !(image instanceof HTMLImageElement))) throw new Error("empty image");
				// Pattern-image alpha fix: the raw sheets are smooth so their 8-bit quantised alpha
				// tops out below the contract's perturbation envelope (wall 0.35, roof 0.30).
				// Rescale the sheet's own alpha uniformly (never above its target max, capped 4x)
				// so the source detail reads at the z16.3 close pose; RGB stays pure black/white and
				// the signed mean stays ~0, so the palette and clock underneath are untouched.
				try {
					const width = image.width || MATERIAL_KIT.sheets.wall.width;
					const height = image.height || MATERIAL_KIT.sheets.wall.height;
					const canvas = document.createElement("canvas");
					canvas.width = width;
					canvas.height = height;
					const ctx = canvas.getContext("2d", { willReadFrequently: true });
					if (ctx) {
						ctx.drawImage(image, 0, 0, width, height);
						const imgData = ctx.getImageData(0, 0, width, height);
						const px = imgData.data;
						let maxAlpha = 0;
						for (let i = 3; i < px.length; i += 4) if (px[i] > maxAlpha) maxAlpha = px[i];
						const targetMax = (kind === "wall" ? 0.35 : 0.30) * 255;
						const scale = maxAlpha > 0 ? Math.max(1, Math.min(4, targetMax / maxAlpha)) : 1;
						if (scale > 1.001) {
							for (let i = 0; i < px.length; i += 4) {
								const alpha = px[i + 3];
								if (alpha === 0) {
									px[i] = 0;
									px[i + 1] = 0;
									px[i + 2] = 0;
									continue;
								}
								const white = px[i] + px[i + 1] + px[i + 2] > 382 ? 255 : 0;
								px[i] = white;
								px[i + 1] = white;
								px[i + 2] = white;
								px[i + 3] = Math.min(255, Math.round(alpha * scale));
							}
							image = new ImageData(px, width, height);
						}
						materialsDiag.patternAlphaScale[kind] = +scale.toFixed(3);
					}
				} catch {
					// Keep the original sheet image if canvas readback is unavailable.
				}
				if (!map.hasImage(imageName)) map.addImage(imageName, image, { pixelRatio: MATERIAL_PATTERN_PIXEL_RATIO });
				if (!map.hasImage(imageName)) throw new Error("map.addImage rejected sheet");
				if (!materialsDiag.images.includes(imageName)) materialsDiag.images.push(imageName);
				if (!map.getLayer(layerId)) {
					// No fill-extrusion-color: the schema forbids color alongside a pattern, and the
					// sheet's black/white alpha is blended over the already-coloured solid underneath.
					const base: any = {
						id: layerId,
						type: "fill-extrusion",
						source: "heights",
						"source-layer": "buildings",
						minzoom: FLOOR,
					};
					const patOpacity = 1.0 - 0.7 * (clockNow?.night ?? 0);
					const paint =
						kind === "wall"
							? {
									"fill-extrusion-height": wallBodyHeight,
									"fill-extrusion-opacity": patOpacity,
									"fill-extrusion-vertical-gradient": true,
									"fill-extrusion-pattern": imageName,
								}
							: {
									"fill-extrusion-base": volumeHeight,
									"fill-extrusion-height": roofCapHeight,
									"fill-extrusion-opacity": patOpacity,
									"fill-extrusion-vertical-gradient": true,
									"fill-extrusion-pattern": imageName,
								};
					const target = map.getLayer(kind === "wall" ? "buildings-bevel" : "roof-rim");
					const anchor = kind === "wall" ? "buildings-wall" : "buildings";
					map.addLayer({ ...base, paint }, target ? (kind === "wall" ? "buildings-bevel" : "roof-rim") : map.getLayer(anchor) ? idAfter(anchor) : undefined);
					if (worldOwnershipMasked && worldArchLayer?.getOwnership?.().reliable && worldModule?.nativeOwnershipFilter) {
						try {
							const filter = worldModule.nativeOwnershipFilter(worldArchLayer.getOwnership().keys);
							if (filter) map.setFilter(layerId, filter);
							worldOwnershipPrev.set(layerId, null);
							worldMaskedLayers = [...worldOwnershipPrev.keys()];
						} catch {}
					}
					materialsDiag.layers.push(layerId);
					const liveLayers = (window as any).__atlasMap?.layers;
					if (Array.isArray(liveLayers) && !liveLayers.includes(layerId)) liveLayers.push(layerId);
					map.triggerRepaint();
				}
			})
			.catch((error: any) => {
				const message = `${kind}: ${String(error?.message ?? error).slice(0, 140)}`;
				materialsDiag.errors.push(message);
				console.warn("[atlas] material sheet unavailable", message);
			});
	};

	const map = new maplibregl.Map({
		container: mount,
		style: styleFor(payload, payload.variant === "coast" ? band : phone, firstLightShade, MATERIALS),
		attributionControl: false,
		// Browsing is free: the reader can drag and rotate the one map themselves.
		dragRotate: true,
		touchPitch: true,
		maxZoom: 17,
		minZoom: 6,
		// The walk's own band tops out at 78; the ceiling leaves a drag room to tilt past it.
		maxPitch: WALK_MAX_PITCH,
		antialias: false,
		// Supersampling is the engine's own pixel ratio, not a second canvas: MapLibre sizes the
		// backing store to CSS × ratio and sets the element's CSS box back to the CSS size, so the
		// compositor box-filters the frame down. Every coordinate space the page depends on —
		// `map.project` (DOM pins), `map.getPadding()` (the safe area), the drawer's box, and
		// `queryRenderedFeatures` — is CSS pixels and is untouched by it. Measured, not doubled:
		// `choosePixelRatio` picks from the canvas's own box and a fill budget.
		...(ratioPick ? { pixelRatio: ratioPick.ratio } : phone ? { pixelRatio: Math.min(window.devicePixelRatio || 1, 1.5) } : {}),
		center: camera.center,
		zoom: camera.zoom,
		pitch: camera.pitch,
		bearing: camera.bearing,
		// The map is not the whole page on a phone: one finger scrolls the page, two move the map.
		...(phone ? { cooperativeGestures: true } : {}),
	});
	performance.mark("atlas:map-created");
	// The walk holds the camera at 68-78 deg, so the map's data edge is in shot: below it the
	// sea and the jungle simply stop, in a straight cut across the frame. A sky gradient above
	// the horizon line turns that boundary into haze. One call, no tiles, and it only paints
	// where there is no data, so it costs nothing at the zooms that never reach the horizon.
	if (payload.variant === "coast" && typeof (map as any).setSky === "function") {
		// `setSky` needs a loaded style; the map is constructed with one, so this waits for it.
		const applySky = () => {
			try {
				(map as any).setSky({
					// First light: a pale warm band on the horizon under a cool, luminous blue.
					// The peach is the sun's haze, not a sunset orange, and the blue stays pale so
					// the dark canopy and the lit town have the frame's few hard values.
					"sky-color": "#b9cde2",
					"horizon-color": "#ffd9b6",
					"fog-color": "#f8ddc2",
					"sky-horizon-blend": 0.62,
					"horizon-fog-blend": 0.86,
					"atmosphere-blend": 0.5,
				});
			} catch (error) {
				console.warn("[atlas] sky not applied", error);
			}
		};
		if (map.isStyleLoaded()) applySky();
		else map.once("style.load", applySky);
	}
	map.on("dataloading", () => {
		if (tilesRequestedMarked) return;
		tilesRequestedMarked = true;
		performance.mark("atlas:tiles-requested");
	});
	map.on("data", (event: any) => {
		if (tileFirstMarked || !event?.tile) return;
		tileFirstMarked = true;
		performance.mark("atlas:tile-first");
	});
	map.on("error", (event: any) => console.warn("[atlas] map error", event?.error?.message ?? event));
	// The coast view centres in the map's visible area, not under the Explorer's sidebar.
	if (payload.explorer && !payload.explorer.city && !payload.explorer.dev && !phone) map.setPadding({ left: 420, right: 0, top: 0, bottom: 0 });

	const bloomRoot = root.querySelector<HTMLElement>("[data-bloom]");
	let scope = "city";
	let selectedSlug: string | null = null;
	let bloomTimer = 0;
	let bloomCards: { slug: string; photo: string | null }[] = [];
	const clearBloom = () => {
		clearTimeout(bloomTimer);
		bloomTimer = 0;
		bloomRoot?.replaceChildren();
		bloomCards = [];
	};
	const bloom = () => {
		if (!bloomRoot || reduced || scope === "city") return;
		const buildStart = performance.now();
		const canvas = map.getCanvas();
		const width = canvas.clientWidth;
		const height = canvas.clientHeight;
		if (!width || !height) return;
		const pad = map.getPadding();
		const safe = { left: pad.left, right: width - pad.right, top: pad.top, bottom: height - pad.bottom };
		const phoneNow = width <= 720;
		const limit = phoneNow ? 3 : 5;
		const center = { x: (safe.left + safe.right) / 2, y: (safe.top + safe.bottom) / 2 };
		const minX = phoneNow ? safe.left + 12 : Math.max(safe.left + 12, width * 0.30);
		const maxX = safe.right - (phoneNow ? 132 : 170);
		const minY = phoneNow ? safe.top + 18 : safe.top + 90;
		const maxY = safe.bottom - (phoneNow ? 70 : 100);
		if (maxX <= minX || maxY <= minY) return;
		const seen = new Set<string>();
		const candidates = payload.points
			.filter((point) => {
				const slug = point[3];
				if (!slug || seen.has(slug)) return false;
				seen.add(slug);
				if (slug === selectedSlug) return false;
				const photo = payload.photos?.[slug];
				if (!photo) return false;
				const at = map.project([point[0], point[1]]);
				return at.x >= minX && at.x <= maxX && at.y >= minY && at.y <= maxY;
			})
			.map((point) => {
				const at = map.project([point[0], point[1]]);
				return { point, at, distance: Math.hypot(at.x - center.x, at.y - center.y) };
			})
			.sort((a, b) => a.distance - b.distance)
			.slice(0, limit);
		const placed: { left: number; top: number; right: number; bottom: number }[] = [];
		for (const [index, candidate] of candidates.entries()) {
			const point = candidate.point;
			const photo = payload.photos![point[3]]!;
			const card = document.createElement("article");
			card.className = "cw__bloom-card";
			card.style.setProperty("--bloom-delay", `${index * 90}ms`);
			const image = document.createElement("img");
			image.loading = "lazy";
			image.decoding = "async";
			image.alt = "";
			image.src = photo;
			const body = document.createElement("span");
			body.className = "cw__bloom-body";
			const name = document.createElement("span");
			name.className = "cw__bloom-name";
			name.textContent = String(point[4] ?? "").replace(/\s+/g, " ").trim();
			const price = document.createElement("span");
			price.className = "cw__bloom-price";
			price.textContent = String(point[6] ?? "");
			body.append(name, price);
			card.append(image, body);
			let left = Math.round(candidate.at.x + 12);
			let top = Math.round(candidate.at.y - 72);
			left = Math.max(minX, Math.min(maxX, left));
			top = Math.max(minY, Math.min(maxY, top));
			const box = { left, top, right: left + 158, bottom: top + 62 };
			if (placed.some((other) => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top)) {
				left = Math.max(minX, left - 172);
				top = Math.max(minY, top + 8);
				const retry = { left, top, right: left + 158, bottom: top + 62 };
				if (placed.some((other) => retry.left < other.right && retry.right > other.left && retry.top < other.bottom && retry.bottom > other.top)) continue;
			}
			placed.push({ left, top, right: left + 158, bottom: top + 62 });
			card.style.left = `${left}px`;
			card.style.top = `${top}px`;
			bloomRoot.append(card);
			bloomCards.push({ slug: point[3], photo });
		}
		const api = (window as any).__atlasMap;
		if (api) api.bloom = { count: bloomCards.length, slugs: bloomCards.map((entry) => entry.slug), buildMs: Math.round(performance.now() - buildStart) };
	};
	// A settled view is the only time cards are created; any movement clears them. The journey
	// writes the camera with `jumpTo` per frame, and MapLibre reports that as a move: the pose
	// tells us when it is travelling, so a scroll never rebuilds these cards.
	map.on("movestart", () => {
		if (travelling) return;
		clearBloom();
	});
	map.on("moveend", () => {
		if (travelling) return;
		clearBloom();
		// The photo cards are the area's "where to look next" cue. Once a home is being read,
		// the reading surface already shows its photograph and a card over the map would be a
		// second subject.
		if (reduced || scope === "city" || selectedSlug) return;
		bloomTimer = window.setTimeout(bloom, 140);
	});
	const showInfo = (feature: any) => {
		if (!info) return;
		if (infoTown) infoTown.textContent = feature.properties.town ?? "";
		if (infoName) infoName.textContent = feature.properties.title ?? "";
		if (infoPrice) infoPrice.textContent = feature.properties.price ?? "";
		info.href = `${payload.locale === "es" ? "/es" : ""}/listings/${feature.properties.slug}`;
		info.hidden = false;
	};
	const hideInfo = () => {
		if (info) info.hidden = true;
	};

	let hoveredId: number | null = null;
	let hoveredHood: string | null = null;
	// The beacon is the same target as the dot (R7): a click on its stem or its light opens the
	// home through the arc a dot opens. The beacon exists only on the workspace's coast map, so
	// the list is built from what the style actually has.
	// `atlas-beacon` is a custom layer (R7): it has no queryable features, so the catalogue's
	// dot is the only vector target here. The beacon's stem above the roof is hit by its own
	// screen-space rule, in the reveal's wiring.
	const listingHitLayers = () => ["listing-dot"];
	const setHoodHover = (key: string | null, point?: { x: number; y: number }) => {
		if (key === hoveredHood) return;
		hoveredHood = key;
		root.dispatchEvent(new CustomEvent("atlas:hood-hover", { detail: key ? { key, point } : { key: null } }));
	};
	map.on("mousemove", (event: any) => {
		// The workspace's two context selections: an area label previews, a place is a target.
		if (payload.variant === "coast") {
			const hood = map.queryRenderedFeatures(event.point, { layers: ["hood-name"] })[0];
			if (hood) {
				setHoodHover(String(hood.properties.key ?? ""), { x: event.point.x, y: event.point.y });
				map.getCanvas().style.cursor = "pointer";
				hideInfo();
				return;
			}
			setHoodHover(null);
			const poi = map.queryRenderedFeatures(event.point, { layers: ["pois"] })[0];
			if (poi) {
				map.getCanvas().style.cursor = "pointer";
				hideInfo();
				return;
			}
		}
		const feature = map.queryRenderedFeatures(event.point, { layers: listingHitLayers() })[0];
		const id = feature ? Number(feature.id) : null;
		if (id !== hoveredId) {
			if (hoveredId !== null) map.setFeatureState({ source: "listings", id: hoveredId }, { hover: false });
			if (id !== null) map.setFeatureState({ source: "listings", id }, { hover: true });
			hoveredId = id;
		}
		map.getCanvas().style.cursor = feature ? "pointer" : "";
		if (!feature) {
			hideInfo();
			return;
		}
		showInfo(feature);
	});
	map.on("mouseout", () => {
		hideInfo();
		setHoodHover(null);
	});
	map.on("click", (event: any) => {
		if (payload.variant === "coast") {
			const hood = map.queryRenderedFeatures(event.point, { layers: ["hood-name"] })[0];
			if (hood) {
				root.dispatchEvent(new CustomEvent("atlas:hood-select", { detail: { key: String(hood.properties.key ?? "") } }));
				return;
			}
			const poi = map.queryRenderedFeatures(event.point, { layers: ["pois"] })[0];
			if (poi) {
				root.dispatchEvent(new CustomEvent("atlas:poi-select", { detail: { id: Number(poi.id) } }));
				return;
			}
		}
		const feature = map.queryRenderedFeatures(event.point, { layers: listingHitLayers() })[0];
		if (!feature) return;
		if (payload.explorer) {
			const base = payload.locale === "es" ? "/es" : "/";
			location.href = `${base}?dev=${encodeURIComponent(String(feature.properties.slug))}`;
			return;
		}
		// The pin is a second way into the same selection: the homepage opens the home in place.
		// No camera move of its own, so the one camera owner keeps the last word.
		window.dispatchEvent(new CustomEvent("atlas:select-property", { detail: { slug: String(feature.properties.slug) } }));
	});

	const updateReadout = () => {
		if (!readoutEl) return;
		const center = map.getCenter();
		readoutEl.textContent = `${Math.abs(center.lat).toFixed(2)}°${center.lat >= 0 ? "N" : "S"} · ${Math.abs(center.lng).toFixed(2)}°${center.lng >= 0 ? "E" : "W"}`;
	};
	updateReadout();
	let readoutFrame = 0;
	map.on("move", () => {
		if (readoutFrame) return;
		readoutFrame = requestAnimationFrame(() => {
			readoutFrame = 0;
			updateReadout();
		});
	});

	// The selected development keeps its coral dot when it is one of the unclustered features.
	const markSelected = () => {
		for (const id of selectedIds) map.setFeatureState({ source: "listings", id }, { selected: false });
		selectedIds.clear();
		const slug = payload.explorer?.devSlug ?? (payload.mode === "listing" ? payload.points[0]?.[3] ?? null : null);
		if (!slug) return;
		const index = payload.points.findIndex((point) => point[3] === slug);
		if (index < 0) return;
		selectedIds.add(String(index));
		map.setFeatureState({ source: "listings", id: index }, { selected: true });
	};

	const frame = () => {
		if (payload.explorer?.city?.bounds && !payload.explorer.dev) {
			const padding = phone ? { top: 90, right: 24, bottom: 70, left: 24 } : { top: 90, right: 48, bottom: 70, left: 468 };
			map.fitBounds(payload.explorer.city.bounds, { padding, duration: 0, maxZoom: 12.6 });
			return;
		}
		if (payload.mode === "listings") {
			const bounds = fitBounds(payload.points);
			if (bounds) map.fitBounds(bounds, { padding: { top: 80, bottom: 80, left: 60, right: 60 }, maxZoom: 12.4, duration: 0 });
		}
	};

	// Following is the camera's contract with the reader: an explicit selection or recenter
	// resumes it, a gesture cancels it, and a passive update never overrides it.
	let following = true;
	// The journey's own state, read by the page through `__atlasMap` and written by the pose
	// listener in the workspace block below. Declared here because the map's API is built
	// before that block runs. The pin layer is the workspace stage's, not the map figure's.
	const journeyPinsLayer = createJourneyPins(root.closest(".cw")?.querySelector<HTMLElement>("[data-pins]") ?? null);
	let travelling = false;
	let lastPose: { center: [number, number]; zoom: number; pitch: number; bearing: number } | null = null;
	let lastProgress = -1;

	const applyWorldOwnership = (masked: boolean, force = false) => {
		if (!WORLD) return;
		if (masked && worldOwnershipMasked && !force) return;
		if (!masked && !worldOwnershipMasked && worldOwnershipPrev.size === 0) return;
		if (masked) {
			const ownLayer = worldArchLayer ?? worldSharedLayer;
			const own = ownLayer?.getOwnership?.();
			const filter = own?.reliable && own.keys?.length ? (ownLayer?.getOwnershipFilter?.() ?? (worldModule?.nativeOwnershipFilter ? worldModule.nativeOwnershipFilter(own.keys) : null)) : null;
			if (!filter) return; // unreliable/empty key list: leave the native features and record the gap
			for (const id of WORLD_MASK_LAYERS) {
				let has = false;
				try { has = Boolean(map.getLayer(id)); } catch { has = false; }
				if (!has) continue;
				if (!worldOwnershipPrev.has(id)) { try { worldOwnershipPrev.set(id, map.getFilter(id) ?? null); } catch { worldOwnershipPrev.set(id, null); } }
				try { map.setFilter(id, filter); } catch { worldOwnershipPrev.delete(id); }
			}
			worldMaskedLayers = [...worldOwnershipPrev.keys()];
			worldOwnershipMasked = true;
		} else {
			// A context loss tears the style down before the listener can call setFilter, so keep
			// entries whose layer is temporarily absent and restore them once the style is back.
			for (const [id, prev] of [...worldOwnershipPrev]) {
				let has = false;
				try { has = Boolean(map.getLayer(id)); } catch { has = false; }
				if (!has) continue;
				try {
					map.setFilter(id, prev ?? null);
					worldOwnershipPrev.delete(id);
				} catch {}
			}
			worldMaskedLayers = [...worldOwnershipPrev.keys()];
			worldOwnershipMasked = false;
		}
		worldDiag?.setOwnership?.(worldOwnershipMasked, (worldArchLayer ?? worldSharedLayer)?.getOwnership?.().keys?.length ?? 0, worldMaskedLayers);
		try { if ((map as any).style) map.triggerRepaint?.(); } catch {}
	};
	const worldRecordFallback = (layer: string, reason: string) => {
		const entry = { layer, reason: String(reason).slice(0, 220), atMs: Math.round(performance.now()) };
		worldFallbackEvents.push(entry);
		if (worldFallbackEvents.length > 32) worldFallbackEvents.shift();
		worldDiag?.recordFallback?.(layer, entry.reason);
	};
	const worldDetachLayer = (kind: "architecture" | "foliage", reason: string) => {
		if (!WORLD) return;
		const id = kind === "architecture" ? "atlas-world-architecture" : "atlas-world-foliage";
		if (kind === "architecture") {
			applyWorldOwnership(false);
			worldArchLayer = null;
		} else {
			if (TREES_ENABLED) treesVisible = true;
			worldFoliageLayer = null;
		}
		try { if (map.getLayer(id)) map.removeLayer(id); } catch {}
		worldRecordFallback(kind, reason);
		map.triggerRepaint?.();
	};
	// P07d shared-context lifecycle: every created adapter instance is accounted for once. The
	// adapter disposes its owned geometry/materials/textures/renderer in onRemove; MapLibre's
	// style reload drops custom layers without calling onRemove, so the wiring records and
	// retires the stale instance explicitly before a fresh one replaces it.
	const worldSharedLifecycle: {
		adds: number; removes: number; reinserts: number; styleRecoveries: number;
		history: any[];
	} = { adds: 0, removes: 0, reinserts: 0, styleRecoveries: 0, history: [] };
	const sharedStatsSummary = (layer: any) => {
		try {
			const s = layer?.getStats?.();
			if (!s) return null;
			return {
				ready: Boolean(s.ready), failed: Boolean(s.failed), error: s.error ?? null, phase: s.phase ?? null,
				frames: s.frames ?? 0, draws: s.draws ?? 0, triangles: s.triangles ?? 0, glError: s.glError ?? null,
				enhancements: s.enhancements?.list ?? null,
				disposed: s.disposed ? { ...s.disposed } : null,
				context: s.context ? { ...s.context } : null,
				forbiddenCalls: s.forbiddenCalls ? { ...s.forbiddenCalls } : null,
				glState: s.glState ? { boundaryFrames: s.glState.boundaryFrames, totalMismatches: s.glState.totalMismatches, constructorMismatches: s.glState.constructorMismatches } : null,
				framebuffer: s.framebuffer ? { ...s.framebuffer } : null,
				ownership: s.ownership ? { ...s.ownership } : null,
				coarseTreesDisabled: Boolean(s.coarseTreesDisabled),
				sentinel: s.sentinel ? { ok: s.sentinel.ok, match: s.sentinel.match?.match ?? null, maxDelta: s.sentinel.match?.maxDelta ?? null, stateResetCalled: s.sentinel.stateResetCalled, restoreCalled: s.sentinel.restoreCalled } : null,
				timeline: s.timeline ? { ...s.timeline } : null,
			};
		} catch { return null; }
	};
	const restoreBaselineOrder = () => {
		if (!worldBaselineOrder) return;
		let now: string[] = [];
		try { now = worldOrderNow(); } catch { now = []; }
		if (now.length === worldBaselineOrder.length && now.every((id, i) => id === worldBaselineOrder![i])) return;
		const present = new Set(now);
		const wanted = worldBaselineOrder.filter((id) => present.has(id));
		if (wanted.length < 2) return;
		// Restore the full runtime layer order after a MapLibre style reload or layer reinsertion.
		// The baseline includes every layer present when the shared layer first became ready.
		// Work from the end so each layer is anchored immediately before the next one;
		// moving forward would displace earlier layers as later ones are re-anchored.
		for (let i = wanted.length - 2; i >= 0; i -= 1) {
			const id = wanted[i];
			const next = wanted[i + 1];
			try {
				if (map.getLayer(id) && map.getLayer(next)) {
					const current = worldOrderNow();
					if (current.indexOf(id) + 1 !== current.indexOf(next)) map.moveLayer(id, next);
				}
			} catch {}
		}
	};
	const sharedLayerOptions = () => ({
		id: "atlas-world-shared",
		tier: phone ? "mobile" : "desktop",
		...(WORLD_FIXTURE ? { fixtureUrl: WORLD_FIXTURE } : {}),
		time: ambient ? () => ambient.time() : undefined,
		onReady: () => {
			try { map.triggerRepaint?.(); } catch {}
		},
		onError: () => {
			// recorded/restored through onFallback (deferred by the adapter)
		},
		onFallback: (message: string = "fallback") => {
			applyWorldOwnership(false);
			const failed = worldSharedLayer;
			const summary = sharedStatsSummary(failed);
			worldSharedLayer = null;
			try { if (map.getLayer("atlas-world-shared")) map.removeLayer("atlas-world-shared"); } catch {}
			if (failed) {
				// MapLibre's removeLayer calls onRemove; if it did not, retire the failed instance once.
				const after = sharedStatsSummary(failed);
				if (after && after.phase !== "disposed") { try { failed.onRemove?.(map, (map as any).painter?.context?.gl); } catch {} }
				worldSharedLifecycle.history.push({ reason: "fallback", atMs: Math.round(performance.now()), before: summary, after: sharedStatsSummary(failed) });
			}
			worldRecordFallback("shared", message);
			try { map.triggerRepaint?.(); } catch {}
		},
		onOwnershipChange: (masked: boolean) => applyWorldOwnership(masked),
		// Dynamic batches replace only their own tuples; force the mask filter to follow the
		// current ownership keys without toggling the mask off between batches.
		onOwnershipUpdate: () => applyWorldOwnership(true, true),
		onCoarseTrees: (disabled: boolean) => {
			if (TREES_ENABLED) treesVisible = !disabled;
			map.triggerRepaint?.();
		},
	});
	const createAndAddSharedLayerInstance = (reason: string) => {
		if (!worldSharedModule) return null;
		const layer = worldSharedModule.createSharedWorldLayer(sharedLayerOptions());
		worldSharedLayer = layer;
		layer.setLight(worldLightPayload(worldCelestialState), { day: dayKey, cinematic: MATERIALS });
		map.addLayer(layer, "buildings-flat");
		worldSharedLifecycle.adds += 1;
		try {
			if (reason === "start" && !worldBaselineOrder) worldBaselineOrder = worldOrderNow();
			else if (worldBaselineOrder) restoreBaselineOrder();
		} catch {}
		try { map.triggerRepaint?.(); } catch {}
		return { layer, reason, addIndex: worldSharedLifecycle.adds };
	};
	const retireSharedLayer = (reason: string) => {
		const layer = worldSharedLayer;
		if (!layer) {
			applyWorldOwnership(false);
			if (TREES_ENABLED) treesVisible = true;
			return null;
		}
		const before = sharedStatsSummary(layer);
		let present = false;
		try { present = Boolean(map.getLayer("atlas-world-shared")); } catch { present = false; }
		if (present) {
			try { map.removeLayer("atlas-world-shared"); } catch {}
		}
		let after = sharedStatsSummary(layer);
		if (after && after.phase !== "disposed") {
			// The style reload path (or a raw external drop) left the instance undisposed; retire once.
			try { layer.onRemove?.(map, (map as any).painter?.context?.gl); } catch {}
			after = sharedStatsSummary(layer);
		}
		worldSharedLayer = null;
		worldSharedLifecycle.removes += 1;
		const record = {
			reason, atMs: Math.round(performance.now()), removedFromMap: present,
			before, after,
			disposedOnce: Boolean(after?.phase === "disposed" && (after?.disposed?.doubleDispose ?? 0) === 0 && after?.context?.onRemoveCount === 1),
		};
		worldSharedLifecycle.history.push(record);
		if (worldSharedLifecycle.history.length > 32) worldSharedLifecycle.history.shift();
		applyWorldOwnership(false);
		if (TREES_ENABLED) treesVisible = true;
		try { map.triggerRepaint?.(); } catch {}
		return record;
	};
	const worldSharedRemove = () => {
		if (!worldSharedLayer) return { ok: false, error: "no shared layer instance" };
		const record = retireSharedLayer("api-remove");
		worldSharedStarted = true;
		return { ok: Boolean(record?.disposedOnce), record, lifecycle: { adds: worldSharedLifecycle.adds, removes: worldSharedLifecycle.removes, reinserts: worldSharedLifecycle.reinserts, history: worldSharedLifecycle.history.map((h) => ({ ...h })) } };
	};
	const ensureSharedAfterDisruption = (reason: "style-reload" | "context-restore") => {
		if (WORLD !== "shared" || revealed !== true) return false;
		let present = false;
		try { present = Boolean(map.getLayer("atlas-world-shared")); } catch { present = false; }
		let phase: string | null = null;
		try { phase = worldSharedLayer?.getStats?.()?.phase ?? null; } catch { phase = null; }
		if (present && worldSharedLayer && phase !== "disposed" && phase !== "failed") return false;
		if (worldSharedLayer) retireSharedLayer(reason);
		else { applyWorldOwnership(false); if (TREES_ENABLED) treesVisible = true; }
		worldSharedStarted = false;
		if (reason === "style-reload") worldSharedLifecycle.styleRecoveries += 1;
		startWorldShared();
		return true;
	};
	const worldSharedReinsert = async () => {
		if (!WORLD || revealed !== true) return { ok: false, error: "shared preview not active" };
		const existing = worldSharedLayer;
		let has = false;
		try { has = Boolean(map.getLayer("atlas-world-shared")); } catch { has = false; }
		if (existing && has) {
			return { ok: true, already: true, ready: Boolean(existing.isReady?.()), lifecycle: { adds: worldSharedLifecycle.adds, removes: worldSharedLifecycle.removes, reinserts: worldSharedLifecycle.reinserts, history: worldSharedLifecycle.history.map((h) => ({ ...h })) } };
		}
		if (existing) retireSharedLayer("reinsert-stale");
		applyWorldOwnership(false);
		if (TREES_ENABLED) treesVisible = true;
		try {
			if (!worldSharedModule) worldSharedModule = await import("./world-shared/adapter.ts");
			if (!worldSharedModule) return { ok: false, error: "adapter module unavailable" };
			const created = createAndAddSharedLayerInstance("reinsert");
			if (!created) return { ok: false, error: "layer creation failed" };
			worldSharedStarted = true;
			worldSharedLifecycle.reinserts += 1;
			return { ok: true, ready: false, layerId: created.layer?.id ?? "atlas-world-shared", lifecycle: { adds: worldSharedLifecycle.adds, removes: worldSharedLifecycle.removes, reinserts: worldSharedLifecycle.reinserts, history: worldSharedLifecycle.history.map((h) => ({ ...h })) } };
		} catch (error: any) {
			worldRecordFallback("shared", String(error?.message ?? error));
			return { ok: false, error: String(error?.message ?? error) };
		}
	};
	// The map is *ready to command* when its style is parsed. That is not the same as useful
	// geography being painted, so readiness and reveal are two separate moments.
	let signalReady: (() => void) | null = null;
	const readyPromise = new Promise<void>((resolve) => {
		signalReady = resolve;
	});
	const ready = () => {
		performance.mark("atlas:style-loaded");
		// The dot matrix is the reading pages' texture. A tool shows the ground plain, with
		// water, vegetation and settlement at full strength instead of a uniform veil.
		if (payload.variant !== "coast") {
			map.addImage("dots-land", dotPattern(PALETTE.earth, "#c9bda6", 12, 0.9));
			map.addImage("dots-sea", dotPattern(PALETTE.water, "#6fb3ac", 8, 1.1));
			map.addImage("dots-jungle", dotPattern(PALETTE.vegetation, "#8aa874", 9, 1.0));
			map.addImage("dots-beach", dotPattern(PALETTE.beach, "#c9a86f", 6, 0.9));
			map.setPaintProperty("earth", "fill-pattern", "dots-land");
			if (map.getLayer("vegetation")) map.setPaintProperty("vegetation", "fill-pattern", "dots-jungle");
			map.setPaintProperty("water", "fill-pattern", "dots-sea");
			map.setPaintProperty("beach", "fill-pattern", "dots-beach");
		}
		// The workspace adds no texture image of its own any more: the ground is the WorldCover
		// raster, which is drawn as it was built. Nothing is painted where the classification
		// said sand, water or town, so the beach cannot turn green again.
		if (payload.variant === "coast") {
			const canopies: [string, string][] = [
				["vegetation-dark", "canopy-dark"],
				["vegetation-mid", "canopy-mid"],
				["vegetation-park", "canopy-park"],
			];
			const backgrounds: Record<string, string> = {
				"canopy-dark": COAST.vegDark,
				"canopy-mid": COAST.vegMid,
				"canopy-park": COAST.vegPark,
			};
			for (const [layer, image] of canopies) {
				if (!map.hasImage(image)) map.addImage(image, canopyPattern(backgrounds[image]!));
				if (map.getLayer(layer)) map.setPaintProperty(layer, "fill-pattern", image);
			}
			// The sea treatment reads the water the ground has already painted and writes back
			// only where its mask is water, so it sits after every ground layer and before the
			// first volume. It costs one colour copy and one full-screen draw; measured in
			// `docs/evidence/atlas-first-light/`.
			// The one ambient render driver: ~30 fps at rest while the sea pass has water to move,
			// paused when hidden, under reduced motion or on a low battery. The scripted camera is
			// never driven by it; while the map moves it only advances its clock.
			if (MINIATURE && !ambient) {
				ambient = createAmbientDriver({
					map,
					fps: 30,
					wants: () => Boolean(seaLayer) && map.getZoom() >= 12.6 && !travelling && (window as any).__atlasMap?.descending !== true,
					busy: () => travelling || map.isMoving() || (window as any).__atlasMap?.descending === true,
				});
			}
			if (!map.getLayer("atlas-sea") && map.getLayer("buildings-flat")) {
				try {
					seaLayer = createSeaLayer({
						sunAzimuth: 110,
						time: ambient ? () => ambient.time() : undefined,
						// A settled-frame look: the pass copies the whole framebuffer, so it is skipped
						// while the camera is in a flight or a walk. The sea is the one part of the
						// frame that can wait for rest; the town and its shadows never do.
						enabled: () => map.getZoom() >= 12.6 && !travelling && (window as any).__atlasMap?.descending !== true,
						// P06c preview: only the opt-in query flag compiles the preview program. With
						// the flag absent this is null and the shipped program/GL calls are unchanged.
						preview: ATMOSPHERE,
						assets: ATMOSPHERE ? selectSkySeaAssets(phone) : null,
					});
					map.addLayer(seaLayer, "buildings-flat");
					// The pass is skipped while the camera moves (it copies the whole framebuffer, so
					// it is a settled-frame look). With the miniature on, the ambient driver repaints
					// after the camera stops; with `?miniature=off` nothing would, and the settled
					// frame would keep the last moving paint — the sea without its treatment. One
					// repaint on `moveend` is that settled frame, and it cannot loop: the next paint
					// finds the pass enabled and draws.
					map.on("moveend", () => {
						if (seaLayer && !travelling && map.getZoom() >= 12.6) map.triggerRepaint();
					});
				} catch (error) {
					console.warn("sea layer failed", error);
					seaLayer = null;
				}
			}
			// The real canopy: instanced crowns from the measured tree inventory, drawn below the
			// volumes and above the classified ground. Its own content-addressed pair; a 404
			// draws nothing and logs one warning (the grain fade stays off with it).
			if (TREES_ENABLED && !map.getLayer("atlas-trees") && map.getLayer("buildings-flat")) {
				try {
					const treesMaterial = MATERIALS
						? { url: MATERIAL_KIT.sheets.canopy.url, meanRGB: [...MATERIAL_KIT.sheets.canopy.meanRGB], strength: 0.9 }
						: null;
					if (treesMaterial) {
						materialsDiag.requested.canopy = true;
						materialsDiag.trees.requested = true;
						materialsDiag.trees.strength = treesMaterial.strength;
					}
					treesLayer = createTreesLayer({
						binUrl: TREES.url,
						indexUrl: TREES.indexUrl,
						light: COAST_LIGHT,
						// The ambient driver's clock, so the canopy sways with the same seconds the
						// sea uses; undefined (and therefore still) with ?miniature=off.
						time: ambient ? () => ambient.time() : undefined,
						enabled: () => treesVisible,
						...(treesMaterial
							? {
									material: treesMaterial,
									onMaterialChange: (state: any) => {
										materialsDiag.trees.active = Boolean(state?.active);
										materialsDiag.trees.bytes = Number(state?.bytes) || 0;
										materialsDiag.trees.error = state?.error ?? null;
										if (state?.error) materialsDiag.errors.push(`canopy: ${String(state.error).slice(0, 140)}`);
									},
								}
							: {}),
						onReady: () => {
							treesGrainFade = true;
							repaintClock();
							map.triggerRepaint();
						},
					});
					map.addLayer(treesLayer, "buildings-flat");
				} catch (error) {
					// A shader that cannot compile must cost the canopy, not the map.
					console.warn("trees layer failed", error);
					treesLayer = null;
				}
			}
			// The town's real cast shadows: the published z16 hulls swept along the live sun, one
			// blended draw, drawn immediately under the volumes so a wall occludes a shadow behind
			// it. `?shadows=off` adds no layer, no index request and no range request.
			if (SHADOWS_ENABLED && !map.getLayer("atlas-shadows") && map.getLayer("buildings-wall")) {
				try {
					shadowLayer = createShadowLayer({
						binUrl: mapAsset("shadows.bin"),
						indexUrl: mapAsset("shadows.index.json"),
						enabled: () => shadowsVisible,
						onReady: () => map.triggerRepaint(),
					});
					map.addLayer(shadowLayer, "buildings-wall");
				} catch (error) {
					// A shader that cannot compile must cost the shadows, not the map.
					console.warn("shadow layer failed", error);
					shadowLayer = null;
				}
			}
			// The mesh sits on top of the existing flat roof-cap boxes. It is a coast-only
			// custom layer, kept out of the reading-page style and all other map variants.
			// The same immutable set that supplies the heights archive supplies its tiles.
			if (!map.getLayer("roofmesh") && map.getLayer("buildings")) {
				try {
					// v2 roof sheet strength: neutral roof grain at the prototype scale,
					// balanced against the roof-only value scale from the clock.
					const roofMaterial = MATERIALS ? { url: MATERIAL_KIT.sheets.roof.url, strength: 1.1 } : null;
					if (roofMaterial) {
						materialsDiag.requested.roof = true;
						materialsDiag.roofmesh.requested = true;
						materialsDiag.roofmesh.strength = roofMaterial.strength;
					}
					roofMeshLayer = createRoofMeshLayer({
						url: mapAsset("roofmesh.bin"),
						minzoom: 13,
						light: COAST_LIGHT,
						desat: MODEL_LOOK ? 0.45 : 0,
						enabled: () => roofMeshVisible,
						...(roofMaterial
							? {
									material: roofMaterial,
									onMaterialChange: (state: any) => {
										materialsDiag.roofmesh.active = Boolean(state?.active);
										materialsDiag.roofmesh.bytes = Number(state?.bytes) || 0;
										materialsDiag.roofmesh.error = state?.error ?? null;
										if (state?.error) materialsDiag.errors.push(`roof: ${String(state.error).slice(0, 140)}`);
									},
								}
							: {}),
					});
					map.addLayer(roofMeshLayer, map.getLayer("places") ? "places" : undefined);
				} catch (error) {
					// A shader that cannot compile must cost the mesh, not the map.
					console.warn("roofmesh layer failed", error);
					roofMeshLayer = null;
				}
			}
			// P06d native world preview: dynamically imported only when ?world is on, so the
			// default route never loads world/native.ts and requests none of its assets. The two
			// ablations are independent: architecture replaces only the seam block features; foliage
			// replaces the coarse canopy layer once its cutout archive tile is ready, and restores
			// the coarse layer if the canopy texture/archive fails.
			if (WORLD && !worldModule) {
				(async () => {
					if (WORLD === "shared") return;
					try {
						const mod = await import("./world/native.ts");
						if (!mod) return;
						worldModule = mod;
						const tier = mod.selectKitTier(phone);
						worldDiag = mod.createWorldDiagnostics({ mode: WORLD, tier });
						const lightOpts = { day: dayKey, cinematic: MATERIALS };
						const wantFoliage = WORLD === "foliage" || WORLD === "both";
						const wantArchitecture = WORLD === "architecture" || WORLD === "both";
						if (!worldOriginalOrder) worldOriginalOrder = worldOrderNow();
						if (wantFoliage && !worldFoliageLayer && !map.getLayer("atlas-world-foliage")) {
							try {
								worldFoliageLayer = mod.createNativeFoliageLayer({
									id: "atlas-world-foliage",
									binUrl: TREES.url,
									indexUrl: TREES.indexUrl,
									tier,
									maxInstances: 12000,
									time: ambient ? () => ambient.time() : undefined,
									onReady: () => {
										const fadeNow = worldFoliageLayer?.getStats?.().fade ?? 1;
										if (TREES_ENABLED && fadeNow >= 0.5) treesVisible = false;
										worldDiag?.mark?.("foliage-ready", { coarseTreesDisabled: fadeNow >= 0.5, fade: fadeNow });
										map.triggerRepaint();
									},
									onFallback: () => {
										treesVisible = TREES_ENABLED;
										worldDiag?.mark?.("foliage-fallback", { coarseTreesRestored: true });
										map.triggerRepaint();
									},
									onOwnerChange: (owner: "coarse" | "native" | "none", fade: number) => {
										treesVisible = owner === "coarse" && TREES_ENABLED;
										worldDiag?.mark?.("foliage-owner", { owner, fade: +Number(fade).toFixed(3), coarseTreesDisabled: !treesVisible });
										map.triggerRepaint();
									},
									onError: (message: string) => {
										worldDiag?.mark?.("foliage-error", { message });
										worldDetachLayer("foliage", message);
									},
								});
								worldFoliageLayer.setLight(worldLightPayload(worldCelestialState), lightOpts);
								worldFoliageLayer.setPalette({ trunk: worldClockState.trees.trunk, contact: worldClockState.trees.contact });
								map.addLayer(worldFoliageLayer, "buildings-flat");
								worldDiag?.mark?.("foliage-layer-added", { tier });
							} catch (error) {
								console.warn("native foliage layer failed", error);
								worldFoliageLayer = null;
								treesVisible = TREES_ENABLED;
								worldRecordFallback("foliage", String((error as any)?.message ?? error));
							}
						}
						if (wantArchitecture && !worldArchLayer && !map.getLayer("atlas-world-architecture")) {
							try {
								worldArchLayer = mod.createNativeArchitectureLayer({
									id: "atlas-world-architecture",
									tier,
									onOwnershipChange: (masked: boolean) => applyWorldOwnership(masked),
									onReady: () => {
										worldDiag?.mark?.("architecture-ready", { ownership: worldArchLayer?.getOwnership?.() });
										map.triggerRepaint();
									},
									onError: (message: string) => {
										worldDiag?.mark?.("architecture-error", { message });
										worldDetachLayer("architecture", message);
									},
									onFallback: (message: string = "fallback") => {
										applyWorldOwnership(false);
										worldDiag?.mark?.("architecture-fallback", { message });
										if (!/context lost/i.test(message) && worldArchLayer) worldRecordFallback("architecture", message);
									},
								});
								worldArchLayer.setLight(worldLightPayload(worldCelestialState), lightOpts);
								map.addLayer(worldArchLayer, "buildings-flat");
								worldDiag?.mark?.("architecture-layer-added", { tier });
							} catch (error) {
								console.warn("native architecture layer failed", error);
								worldArchLayer = null;
								applyWorldOwnership(false);
								worldRecordFallback("architecture", String((error as any)?.message ?? error));
							}
						}
						map.triggerRepaint();
					} catch (error) {
						console.warn("native world preview failed", error);
						treesVisible = TREES_ENABLED;
						applyWorldOwnership(false);
						worldRecordFallback("world", String((error as any)?.message ?? error));
					}
				})();
			}
			// Experimental AI material kit: wall and roof detail patterns, fetched and installed
			// only with `?materials=on` on the coast model look. Off = no request, no image, no layer.
			if (MATERIALS) {
				installMaterialPattern("wall");
				installMaterialPattern("roof");
			}
			// R7's beacons: every home the workspace can open, one thin stem with a small dim light on
			// its roof, drawn in the map so it takes the lens and the tilt (a DOM dot would not). A
			// custom layer, not a symbol layer: the GeoJSON source is split into tiles and a symbol
			// layer would draw once per tile (measured +4 at the close pose), while this draws every
			// beacon in one call (+1, the round's whole budget). The revealed home's beacon is not
			// drawn — its DOM lantern stands there — and the halo/outline are feature-state paint on
			// `listing-halo` and `listing-dot`, so the selection adds no layer at all.
			if (REVEAL_PAGE && !map.getLayer("atlas-beacon") && map.getLayer("places")) {
				try {
					beaconLayer = createBeaconLayer({
						points: () => beaconPoints,
						revealed: () => beaconRevealed(),
						enabled: () => map.getZoom() >= 13.4,
					});
					map.addLayer(beaconLayer, "places");
				} catch (error) {
					// The reveal is a moment, not the map: a shader this engine refuses must cost the
					// beacons, not the ground.
					console.warn("reveal beacons failed", error);
					beaconLayer = null;
				}
			}
			// The bloom sits immediately before the first symbol layer, so what it copies is
			// ground, roofs and sea only: no label is ever sampled into a glow, and nothing the
			// glow draws can cover text, the pins or the drawer.
			if (MODEL_LOOK) bloomSettings.strength = 0.12;
			if (enhance.bloom && !map.getLayer("atlas-bloom") && map.getLayer("places")) {
				try {
					bloomLayer = createBloomLayer({
						threshold: bloomSettings.threshold,
						knee: bloomSettings.knee,
						strength: bloomSettings.strength,
						downscale: bloomSettings.downscale,
						enabled: () => enhance.bloom,
					});
					map.addLayer(bloomLayer, "places");
				} catch (error) {
					console.warn("bloom layer failed", error);
					bloomLayer = null;
				}
			}
			if (MINIATURE) {
				// Grounding: a soft dark contact line on every footprint, under the walls, from
				// the heights archive the volumes already draw. The inner half is hidden by the
				// wall; the outer half is the ambient-occlusion halo on the ground. Its width is
				// metres-like (doubles per zoom) and grows a little with the building's height.
				if (!map.getLayer("buildings-ao") && map.getLayer("buildings-wall")) {
					const tall = ["min", 1.6, ["max", 0.7, ["/", ["coalesce", ["get", "height"], 6], 8]]];
					map.addLayer(
						{
							id: "buildings-ao",
							type: "line",
							source: "heights",
							"source-layer": "buildings",
							minzoom: 13.4,
							layout: { "line-join": "round" },
							paint: {
								"line-color": "#000000",
								"line-opacity": 0,
								"line-width": ["interpolate", ["exponential", 2], ["zoom"], 14, ["*", 1.4, tall], 18, ["*", 22, tall]],
								"line-blur": ["interpolate", ["exponential", 2], ["zoom"], 14, ["*", 1.2, tall], 18, ["*", 19, tall]],
							},
						},
						"buildings-wall",
					);
				}
				// The lens and grade sit after the roof mesh and the bloom, immediately before the
				// first label layer: every label is drawn after it and stays sharp. The street
				// names are the one symbol layer drawn under the volumes; they move up with it.
				if (!map.getLayer("atlas-miniature") && map.getLayer("places")) {
					try {
						miniatureLayer = createMiniatureLayer({
							reduced,
							// The miniature starts where the model does: the region overview (z9) is the
							// entry still, not a model; the area and town views (z12+) take the look.
							lensEnabled: () => !travelling && (window as any).__atlasMap?.descending !== true && map.getZoom() >= 12,
							// R7: the revealed home, in screen pixels, and how far the town outside it
							// loses saturation. 0 outside a reveal, so the pass is the R1 pass exactly.
							spot: () => revealSpot(),
						});
						map.addLayer(miniatureLayer, "places");
						if (map.getLayer("road-names")) map.moveLayer("road-names", "places");
					} catch (error) {
						console.warn("miniature layer failed", error);
						miniatureLayer = null;
					}
				}
			}
		}

		if (!pendingDescent) frame();
		markSelected();
		if (MODEL_LOOK) {
			try {
				// The clock: one real moment in Tulum, or `?t=HH:MM&date=YYYY-MM-DD` for a still.
				// It is read at load and again on visibility/focus return, never on a timer, so a
				// settled map stays at zero idle renders.
				let moment = initialMoment;
				let celestial = initialCelestial;
				// The day key is the model material by default. `?day=landscape` swaps it for
				// the old green day for the A/B; it does not change the night or the landscape
				// look.
				let clock = initialClock;
				const paintClock = () => {
					clockNow = clock;
					worldClockState = clock;
					worldCelestialState = celestial;
					// The living background is the one page surface that sits under the reading
					// column; mark its hour so the type can keep its contrast without changing
					// the veiled, text-first composition.
					const living = root.closest<HTMLElement>(".ca-living");
					if (living) living.dataset.clock = clock.night > 0.5 ? "night" : "day";
					const shade = clock.shadeBase * shadeStrength(celestial.sun.elevation, celestial.sun.azimuth);
					// Under the real crowns the canopy grain steps back to 0.4 of its hour opacity:
					// the floor reads under the trees instead of instead of them. Only once a tree
					// tile has landed; a 404 keeps today's opacity exactly.
					const grain = treesGrainFade && treesLayer
						? ["interpolate", ["linear"], ["zoom"], 15.5, clock.canopy.opacity, 16.0, clock.canopy.opacity * 0.4]
						: clock.canopy.opacity;
					applyModelLook(map, clock, shade, grain, payload.variant === "coast");
					applyClockLight(map, clock, { ...celestial, label: moment.label }, roofMeshLayer, seaLayer, treesLayer, shadowLayer);
					if (seaLayer) {
						seaLayer.setLook("model");
						// The sun path does not vanish at the instant of sunset: a faint afterglow
						// keeps the warm column for the first degrees below the horizon, then the
						// moon takes the path over (silver) or it goes out under a new moon.
						const e = celestial.sun.elevation;
						const afterglow = Math.max(0, Math.min(1, (e + 6) / 6)) * (1 - Math.max(0, Math.min(1, e / 3)));
						const moonPath = celestial.source === "moon" ? 0.06 + 0.34 * celestial.moon.fraction : 0;
						const pathGain = celestial.source === "sun" ? clock.sea.pathGain : Math.max(afterglow * 0.35, moonPath);
						const seaAz = afterglow > 0.05 ? celestial.sun.azimuth : celestial.source === "ambient" ? 0 : celestial.azimuth;
						const seaEl = celestial.source === "sun" || afterglow > 0.05 ? celestial.sun.elevation : celestial.source === "moon" ? celestial.moon.elevation : 72;
						seaLayer.setPalette({
							...clock.sea,
							pathGain,
							skyGain: 1,
							skyTop: color01(clock.sky.skyColor),
							skyHorizon: color01(clock.sky.horizonColor),
							sparkle: clock.miniature.sparkle,
							swell: clock.miniature.swell,
							// The shelf and the foam are the style's own `shallow` and `surf` lines,
							// read back by the pass as luminance; the hour supplies their colours
							// and lets them fade out with the sun (a night sea has no lit shelf).
							shelf: [0.40, 0.78, 0.70],
							shelfGain: 0.9 * (1 - clock.night),
							foam: color01(clock.surf),
							foamGain: 0.85 * (1 - clock.night),
							// One low-frequency shadow field on the water, day only.
							cloud: 0.18 * (1 - clock.night),
							// P06c preview sky mask/cloud inputs; absent/ignored on the default path.
							...(ATMOSPHERE ? {
								bg: color01(clock.bg),
								cloudColor: color01(clock.sky.horizonColor),
								cloudGain: 0.85 * (1 - clock.night) + 0.10 * clock.night,
								night: clock.night,
							} : {}),
						});
						seaLayer.setSun(seaAz, seaEl);
					}
					if (worldArchLayer || worldFoliageLayer || worldSharedLayer) {
						const payload = worldLightPayload(celestial);
						const opts = { day: dayKey, cinematic: MATERIALS };
						worldArchLayer?.setLight?.(payload, opts);
						worldFoliageLayer?.setLight?.(payload, opts);
						worldSharedLayer?.setLight?.(payload, opts);
						worldFoliageLayer?.setPalette?.({ trunk: clock.trees.trunk, contact: clock.trees.contact });
					}
					if (MATERIALS) roofMeshLayer?.setRoofScale?.(1.0 - 0.03 * (1.0 - clock.night));
					if (MINIATURE) {
						miniatureLayer?.setGrade(clock.miniature);
						// The warm grade is the town's material; water keeps the sea palette.
						miniatureLayer?.setWater?.([clock.sea.waterLo, clock.sea.waterHi, clock.sea.greenLo, clock.sea.greenHi], clock.sea.greenInvert);
						if (map.getLayer("buildings-ao")) {
							const m = clock.miniature;
							map.setPaintProperty("buildings-ao", "line-color", m.ao);
							map.setPaintProperty("buildings-ao", "line-opacity", ["interpolate", ["linear"], ["zoom"], 13.4, 0, 14.4, m.aoOpacity]);
						}
					}
					// The opening slabs are the one geometry that reads as light after dark; the
					// bloom, when the enhancement asks for it, is retried only at night.
					if (clock.night > 0.5) {
						bloomSettings.strength = Math.min(bloomSettings.strength, 0.10);
						bloomSettings.threshold = Math.max(bloomSettings.threshold, 0.62);
						bloomLayer?.setStrength(bloomSettings.strength);
						bloomLayer?.setThreshold(bloomSettings.threshold);
					}
				};
				paintClock();
				repaintClock = paintClock;
				const resync = () => {
					if (moment.forced || document.hidden) return;
					const nextMoment = resolveMoment("");
					const nextCelestial = celestialLight(nextMoment.utc);
					if (Math.abs(nextCelestial.sun.elevation - celestial.sun.elevation) < 0.01) return;
					moment = nextMoment;
					celestial = nextCelestial;
					clock = clockPalette(celestial.sun.elevation, { day: dayKey, cinematic: MATERIALS });
					paintClock();
					map.triggerRepaint();
				};
				document.addEventListener("visibilitychange", () => {
					if (!document.hidden) resync();
				});
				window.addEventListener("focus", resync);
			} catch (error) {
				console.warn("[atlas] model look not applied", error);
			}
		}

		(window as any).__atlasMap = {
			mode: payload.mode,
			look: MODEL_LOOK ? "model" : "landscape",
			layers: map.getStyle().layers.map((layer: any) => layer.id),
			patterns: (payload.variant === "coast"
				? [Boolean(map.getLayer("landcover")), ...["canopy-dark", "canopy-mid", "canopy-park"].map((name) => map.hasImage(name))]
				: ["dots-land", "dots-sea", "dots-jungle", "dots-beach"].map((name) => Boolean(map.getImage(name)))
			).every(Boolean),
			styleAt: Math.round(performance.now()),
			liveAt: null,
			usefulAt: null,
			explorer: Boolean(payload.explorer),
			camera: () => ({ zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), center: map.getCenter() }),
			shade: () => ({ bearing: map.getBearing(), opacity: shadeValue }),
			roofmesh: roofMeshLayer
				? {
						layer: roofMeshLayer,
						stats: () => roofMeshLayer.getStats(),
						setVisible: (visible: boolean) => {
							roofMeshVisible = Boolean(visible);
							map.triggerRepaint();
						},
					}
				: null,
			trees: {
				enabled: TREES_ENABLED,
				layer: treesLayer,
				stats: () => (treesLayer ? treesLayer.getStats() : { ready: false, failed: !TREES_ENABLED, draws: 0, instances: 0, triangles: 0 }),
				setVisible: (visible: boolean) => {
					treesVisible = Boolean(visible);
					map.triggerRepaint();
				},
				// Harness instrumentation only: crown mask / crown-top mask for the stills' proof.
				setDebug: (mode: 0 | 1 | 2) => treesLayer?.setDebug?.(mode),
			},
			// The cast shadows: a custom layer, so `map.getStyle().layers` cannot see it; this is
			// the handle the harness reads for tiles, records, triangles, bytes and failures.
			shadows: {
				enabled: SHADOWS_ENABLED,
				layer: shadowLayer,
				stats: () => (shadowLayer ? shadowLayer.getStats() : { ready: false, failed: !SHADOWS_ENABLED, tiles: 0, records: 0, triangles: 0, draws: 0, requestedBytes: 0, visible: 0, failures: 0, elevation: null, azimuth: null }),
				setVisible: (visible: boolean) => {
					shadowsVisible = Boolean(visible);
					map.triggerRepaint();
				},
			},
			sea: seaLayer
				? {
						layer: true,
						stats: () => seaLayer.getStats(),
						setLook: (name: "landscape" | "model") => seaLayer.setLook(name),
						setSunAzimuth: (deg: number) => seaLayer.setSunAzimuth(deg),
						setSun: (az: number, el: number) => seaLayer.setSun(az, el),
						setPreviewMode: (mode: "both" | "water" | "sky") => seaLayer.setPreviewMode(mode),
						// Harness only: a paired frame-time at one camera, pass on vs pass off.
						setEnabled: (on: boolean | null) => seaLayer.setEnabled(on),
					}
				: { layer: false },
			// P06c sky/sea preview state: off by default, opt-in via ?atmosphere=on|water|sky.
			atmosphere: ATMOSPHERE
				? {
						on: true,
						mode: ATMOSPHERE,
						stats: () => (seaLayer ? seaLayer.getStats() : null),
						setMode: (mode: "both" | "water" | "sky") => seaLayer?.setPreviewMode?.(mode),
					}
				: { on: false },
			// P06d native world preview state: off by default, opt-in via ?world=architecture|foliage|both.
			world: WORLD
				? {
						on: true,
						mode: WORLD,
						tier: phone ? "mobile" : "desktop",
						architecture: worldArchLayer,
						foliage: worldFoliageLayer,
						shared: {
							stats: () => worldSharedLayer?.getStats?.() ?? null,
							measureProbes: () => worldSharedLayer?.measureProbes?.(map) ?? null,
							setProbes: (visible: boolean) => worldSharedLayer?.setProbes?.(visible) ?? false,
							sentinelCheck: (timeoutMs?: number) => worldSharedLayer?.sentinelCheck?.(timeoutMs) ?? Promise.resolve(null),
							getProbeDefinitions: () => worldSharedLayer?.getProbeDefinitions?.() ?? [],
							isReady: () => Boolean(worldSharedLayer?.isReady?.()),
							hasFailed: () => Boolean(worldSharedLayer?.hasFailed?.()),
							getEnhancements: () => worldSharedLayer?.getEnhancements?.() ?? null,
							setEnhancement: (id: string, on: boolean) => worldSharedLayer?.setEnhancement?.(id, on) ?? null,
							setEnhancements: (next: Record<string, boolean>) => worldSharedLayer?.setEnhancements?.(next) ?? null,
							projectLocal: (local: [number, number, number]) => worldSharedLayer?.projectLocal?.(local) ?? null,
							setPartVisible: (part: string, visible: boolean) => worldSharedLayer?.setPartVisible?.(part, visible) ?? false,
							setDiagnosticMode: (mode: string) => worldSharedLayer?.setDiagnosticMode?.(mode) ?? null,
							getDiagnosticMode: () => worldSharedLayer?.getDiagnosticMode?.() ?? null,
							// P07d lifecycle harness surface: remove/reinsert the shared layer and read the
							// accounted disposal history (adds/removes/reinserts/style recoveries).
							hasLayer: () => { try { return Boolean(map.getLayer("atlas-world-shared")); } catch { return false; } },
							remove: () => worldSharedRemove(),
							reinsert: () => worldSharedReinsert(),
							lifecycle: () => ({
								adds: worldSharedLifecycle.adds, removes: worldSharedLifecycle.removes,
								reinserts: worldSharedLifecycle.reinserts, styleRecoveries: worldSharedLifecycle.styleRecoveries,
								history: worldSharedLifecycle.history.map((h) => ({ ...h })),
							}),
						},
						stats: () => ({
							mode: WORLD,
							tier: phone ? "mobile" : "desktop",
							architecture: worldArchLayer?.getStats?.() ?? { ready: false, failed: false, draws: 0 },
							foliage: worldFoliageLayer?.getStats?.() ?? { ready: false, failed: false, draws: 0 },
							shared: worldSharedLayer?.getStats?.() ?? null,
							ownership: {
								masked: worldOwnershipMasked,
								layers: [...worldMaskedLayers],
								previousFilters: worldOwnershipPrev.size,
								keys: (worldArchLayer ?? worldSharedLayer)?.getOwnership?.() ?? null,
							},
							coarseTreesDisabled: !treesVisible,
							originalOrder: worldOriginalOrder ? [...worldOriginalOrder] : null,
							layerOrder: worldOrderNow(),
							orderRestored: worldOriginalOrder ? worldOrderNow().join("|") === worldOriginalOrder.join("|") : null,
							selection: worldSelectionNow(),
							fallbackEvents: worldFallbackEvents.map((e) => ({ ...e })),
							sharedLifecycle: { adds: worldSharedLifecycle.adds, removes: worldSharedLifecycle.removes, reinserts: worldSharedLifecycle.reinserts, styleRecoveries: worldSharedLifecycle.styleRecoveries },
							context: { lossCount: worldContextLossCount, restoreCount: worldContextRestoreCount },
							diagnostics: worldDiag?.snapshot?.() ?? null,
							gaps: worldModule?.WORLD_OWNERSHIP_GAPS ?? null,
						}),
					}
				: { on: false },
			// The detail archive's own layers, for the capture harness: hidden in one call, so a
			// pose can be shot with the same camera and the same tiles, with and without.
			roofDetail: {
				layers: ROOF_DETAIL_LAYERS.filter((id) => Boolean(map.getLayer(id))),
				setVisible: (visible: boolean) => {
					for (const id of ROOF_DETAIL_LAYERS) {
						if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
					}
				},
				visible: () =>
					ROOF_DETAIL_LAYERS.every((id) => !map.getLayer(id) || map.getLayoutProperty(id, "visibility") !== "none"),
			},
			raw: map,
			renders: () => (window as any).__atlasRenders ?? 0,
			// The living miniature as it is in force: lens/grade stats and the ambient driver's
			// state (running, or why it is paused), for the cost harness.
			// The AI material prototype's state, for the capture harness (A/B frame verification).
			materials: materialsDiag,
			miniature: {
				on: MINIATURE,
				stats: () => ({
					layer: miniatureLayer ? miniatureLayer.getStats() : null,
					driver: ambient ? ambient.stats() : null,
					// A lost context tears the map down; a harness must still be able to read
					// the stats object instead of throwing.
					ao: (() => {
						try { return Boolean(map.getLayer("buildings-ao")); } catch { return false; }
					})(),
				}),
			},
			// The enhancement switch as it is actually in force, for a capture harness: what the
			// ratio pick decided and why, what the bloom is set to, and one call that changes any
			// lever on a live map so a pair of frames shares one camera and one set of tiles.
			enhance: {
				get: () => ({
					levers: { ...enhance },
					pixelRatio: map.getPixelRatio(),
					pick:
						enhance.ss
							? choosePixelRatio({
									cssWidth: mount.clientWidth || window.innerWidth,
									cssHeight: mount.clientHeight || window.innerHeight,
									dpr: window.devicePixelRatio || 1,
									phone,
								})
							: ratioPick,
					grain: grainOpacity,
					bloom: bloomLayer ? { layer: true, ...bloomLayer.getSettings(), stats: bloomLayer.getStats() } : { layer: false },
				}),
				set: (next: Partial<Enhance> & { bloomStrength?: number; bloomThreshold?: number; bloomDownscale?: number; grainOpacity?: number }) => applyEnhance(next),
			},
			moving: () => map.isMoving(),
			// The journey writes `jumpTo` per frame, so `isMoving()` is false while the camera is
			// travelling; this is the honest settle signal for the page and the harness.
			travelling: () => travelling,
			progress: () => lastProgress,
			pose: () => (lastPose ? { ...lastPose } : null),
			pins: () => journeyPinsLayer.count(),
			// R7: the reveal's own state for the harness (see the coast block); `on: false` with
			// `?reveal=off` or on a map that has no reveal.
			reveal: revealApi ? revealApi() : { on: false },
			following: () => following,
			counts: { points: payload.points.length, towns: payload.towns.length },
		};
		root.dataset.atlasReady = "1";
		// A harness reads the switch from here as well as from `__atlasMap.enhance`: one page, one
		// camera, four frames.
		(window as any).__atlasEnhance = (window as any).__atlasMap.enhance;
		// Deferred: the controller's adopt measures and commands the map, and the workspace's
		// listeners are installed after this block. Firing synchronously here would command a
		// map whose listeners do not exist yet.
		queueMicrotask(() => root.dispatchEvent(new CustomEvent("atlas:map-ready")));
		// Defined below this block; the reveal watch starts after the body has run.
		requestAnimationFrame(startUsefulWatch);
		signalReady?.();
		signalReady = null;
	};
	// One call changes any lever on a live map. It exists so a harness can shoot "off", each
	// lever alone and all three from the same page, camera and tile set, which is the only way a
	// pair of frames differs by the lever and nothing else.
	const applyGrain = () => {
		const list = [enhance.ss ? "ss" : null, enhance.bloom ? "bloom" : null, enhance.grain ? "grain" : null].filter(Boolean) as string[];
		if (list.length) root.dataset.enhance = list.join(" ");
		else delete root.dataset.enhance;
		// The strength lives in `./enhance`, not in the stylesheet, so one number describes it and
		// a harness can sweep it without a rebuild.
		root.style.setProperty("--ca-grain", String(grainOpacity));
	};
	const applyEnhance = (next: Partial<Enhance> & { bloomStrength?: number; bloomThreshold?: number; bloomDownscale?: number; grainOpacity?: number }) => {
		const { bloomStrength, bloomThreshold, bloomDownscale, grainOpacity: nextGrain, ...levers } = next;
		if (typeof bloomDownscale === "number" && bloomDownscale !== bloomSettings.downscale) {
			bloomSettings.downscale = Math.max(2, Math.round(bloomDownscale));
			// The texture sizes are the layer's; a new divisor is a new layer.
			if (map.getLayer("atlas-bloom")) map.removeLayer("atlas-bloom");
			bloomLayer = null;
			if (!levers.bloom) levers.bloom = true;
		}
		Object.assign(enhance, levers);
		if (typeof bloomStrength === "number") {
			bloomSettings.strength = Math.max(0, bloomStrength);
			bloomLayer?.setStrength(bloomSettings.strength);
		}
		if (typeof bloomThreshold === "number") {
			bloomSettings.threshold = Math.min(1, Math.max(0, bloomThreshold));
			bloomLayer?.setThreshold(bloomSettings.threshold);
		}
		if (typeof nextGrain === "number") grainOpacity = Math.min(1, Math.max(0, nextGrain));
		if (enhance.ss) {
			const pick = choosePixelRatio({
				cssWidth: mount.clientWidth || window.innerWidth,
				cssHeight: mount.clientHeight || window.innerHeight,
				dpr: window.devicePixelRatio || 1,
				phone,
			});
			map.setPixelRatio(pick.ratio);
		} else {
			// The shipped rule, exactly: devicePixelRatio on a desktop, its 1.5 cap on a phone.
			map.setPixelRatio(phone ? Math.min(window.devicePixelRatio || 1, 1.5) : window.devicePixelRatio || 1);
		}
		if (enhance.bloom && !map.getLayer("atlas-bloom") && map.getLayer("places")) {
			try {
				bloomLayer = createBloomLayer({
					threshold: bloomSettings.threshold,
					knee: bloomSettings.knee,
					strength: bloomSettings.strength,
					downscale: bloomSettings.downscale,
					enabled: () => enhance.bloom,
				});
				map.addLayer(bloomLayer, "places");
			} catch (error) {
				console.warn("bloom layer failed", error);
				bloomLayer = null;
			}
		} else if (!enhance.bloom && map.getLayer("atlas-bloom")) {
			map.removeLayer("atlas-bloom");
			bloomLayer = null;
		}
		applyGrain();
		map.triggerRepaint();
		return { ...enhance, pixelRatio: map.getPixelRatio() };
	};
	applyGrain();

	if (WORLD && map.getCanvas) {
		const canvas: any = map.getCanvas();
		worldContextCanvas = canvas;
		canvas.addEventListener("webglcontextlost", (ev: any) => {
			try { ev.preventDefault?.(); } catch {}
			worldContextLossCount += 1;
			try { worldModule?.invalidateSharedWorldResidency?.(); } catch {}
			try { worldArchLayer?.noteContextLost?.(); } catch {}
			try { worldFoliageLayer?.noteContextLost?.(); } catch {}
			try { worldSharedLayer?.noteContextLost?.(); } catch {}
			applyWorldOwnership(false);
			if (TREES_ENABLED) treesVisible = true;
			worldRecordFallback("context", "webgl context lost");
		}, false);
		canvas.addEventListener("webglcontextrestored", () => {
			worldContextRestoreCount += 1;
			const reattach = (attempt = 0) => {
				let styleReady = false;
				try { styleReady = Boolean((map as any).style && (map as any).style._loaded === true); } catch { styleReady = false; }
				if (!styleReady) {
					if (attempt < 120) setTimeout(() => reattach(attempt + 1), 100);
					return;
				}
				// The style may have survived the loss with our mask filter still attached. Put the
				// saved native filters back before a layer can claim ownership again.
				applyWorldOwnership(false);
				for (const [kind, layer, id] of [
					["foliage", worldFoliageLayer, "atlas-world-foliage"],
					["architecture", worldArchLayer, "atlas-world-architecture"],
					["shared", worldSharedLayer, "atlas-world-shared"],
				] as const) {
					// Shared B is recreated below through the lifecycle helper; never re-add a
					// disposed instance or bypass its once-only retirement accounting here.
					if (kind === "shared") continue;
					if (!layer) continue;
					let has = false;
					try { has = Boolean(map.getLayer(id)); } catch { has = false; }
					if (has) {
						try { (layer as any).handleContextRestored?.(); } catch (error) { worldRecordFallback(kind, `restore failed: ${String((error as any)?.message ?? error)}`); }
						continue;
					}
					try {
						map.addLayer(layer as any, "buildings-flat");
						(layer as any).noteContextRestore?.();
						worldDiag?.mark?.(`${kind}-context-restored`, { attempt });
					} catch (error) {
						worldRecordFallback(kind, `reattach failed: ${String((error as any)?.message ?? error)}`);
					}
				}
				// Shared B is recreated through the lifecycle helper so a disposed instance is
				// never re-added to the map and is retired exactly once.
				try { ensureSharedAfterDisruption("context-restore"); } catch (error) { worldRecordFallback("shared", `reattach failed: ${String((error as any)?.message ?? error)}`); }
				try { map.triggerRepaint?.(); } catch {}
			};
			reattach(0);
		}, false);
	}
	if (map.isStyleLoaded()) ready();
	else map.once("style.load", ready);

	// Useful geography is checked, not assumed. `style.load` fires before a single tile is
	// requested; `load` waits for every tile in the viewport and is late. The honest moment is
	// "the basemap is loaded, no tile is outstanding, and a rendered frame has geography under
	// the current camera". A timeout below reports degradation only; it never reveals.
	let revealed = false;
	let degraded = false;
	const geographyPainted = () => {
		const canvas = map.getCanvas();
		const width = canvas.clientWidth || 0;
		const height = canvas.clientHeight || 0;
		if (!width || !height) return false;
		const probes: [number, number][] = [
			[width * 0.5, height * 0.5],
			[width * 0.34, height * 0.42],
			[width * 0.66, height * 0.6],
		];
		const layers = ["earth", "water", "beach", "roads-minor", "roads-major", "places"].filter((id) => map.getLayer(id));
		if (!layers.length) return false;
		return probes.some((point) => map.queryRenderedFeatures(point, { layers }).length > 0);
	};
	const useful = () => {
		// The handover is gated by actual painted geography, not by a source-complete flag.
		// Waiting for every basemap/decorative tile added time without making the opening more
		// useful; the probe below is the honest test. The baked-light raster is deliberately not
		// part of this test: it is shade on the ground, a source that can land after the town is
		// already readable, and gating on it would hold the still for a prettier shadow.
		if (!tilesLoadedMarked) {
			tilesLoadedMarked = true;
			performance.mark("atlas:tiles-loaded");
		}
		if (!geographyMarked) {
			if (!geographyPainted()) return false;
			geographyMarked = true;
			performance.mark("atlas:geography-painted");
		}
		return true;
	};
	let descentFrame: any = null;
	let descentToken = 0;
	// A single velocity-continuous shot. Its waypoints are not stops. A choice redirects
	// from the current pose AND velocity; no post-flight landing command is appended.
	const ARRIVAL_CUT = 420;
	const easeOut = (t: number) => 1 - Math.pow(1 - t, 2);
	const lerpPose = (a: any, b: any, t: number) => ({
		center: [a.center[0] + (b.center[0] - a.center[0]) * t, a.center[1] + (b.center[1] - a.center[1]) * t] as [number, number],
		zoom: a.zoom + (b.zoom - a.zoom) * t,
		pitch: a.pitch + (b.pitch - a.pitch) * t,
		bearing: a.bearing + (b.bearing - a.bearing) * t,
	});
	const currentPose = () => ({
		center: map.getCenter().toArray() as [number, number],
		zoom: map.getZoom(),
		pitch: map.getPitch(),
		bearing: map.getBearing(),
	});
	/** A landing frame as a pose: a bounds fit, or a named centre. */
	const poseOf = (detail: any): any => {
		if (!detail) return null;
		const pitch = Number(detail.pitch ?? (band ? 42 : 46));
		if (Array.isArray(detail.bounds)) {
			const fitted = map.cameraForBounds(detail.bounds, { maxZoom: Number(detail.maxZoom ?? 12.4), pitch, bearing: 0 });
			return fitted ? { center: Array.isArray(fitted.center) ? fitted.center : [fitted.center.lng, fitted.center.lat], zoom: fitted.zoom, pitch, bearing: 0 } : null;
		}
		if (Array.isArray(detail.center)) {
			return { center: detail.center as [number, number], zoom: Number(detail.zoom ?? 12.2), pitch, bearing: 0 };
		}
		return null;
	};
	/** The town under the film: the payload's own centre, or the middle of its bounds. */
	const townCentre = (): [number, number] | null => {
		if (Array.isArray(payload.center)) return payload.center as [number, number];
		if (Array.isArray(payload.bounds)) {
			const [[w, s], [e, n]] = payload.bounds as [[number, number], [number, number]];
			return [(w + e) / 2, (s + n) / 2];
		}
		return null;
	};
	/** The pose the film lands on: the latest city frame, else the town's own volumetric frame. */
	const landingPose = (): any => {
		const named = poseOf(descentFrame);
		if (named && named.zoom >= 13.9 && scope !== "city") return named;
		const town = townCentre();
		if (!town) return named;
		return { center: town, zoom: phone ? 15.05 : 15.35, pitch: phone ? 52 : 56, bearing: 0 };
	};
	let flight: FlightKnot[] = [];
	let flightStart = 0;
	let flightTarget: any = null;
	let arrivalPins: PinView[] = [];
	const arrivalPinBirth = new Map<string, number>();
	const paintArrivalPins = (zoom: number) => {
		const now = performance.now();
		const canvas = map.getCanvas();
		const padding = map.getPadding();
		const candidates = payload.points.map((point) => ({ point, screen: map.project([point[0], point[1]]) }))
			.filter(({ screen }) => screen.x > padding.left + 32 && screen.x < canvas.clientWidth - padding.right - 32 && screen.y > padding.top + 60 && screen.y < canvas.clientHeight - padding.bottom - 32)
			.sort((a, b) => Number(arrivalPinBirth.has(b.point[3])) - Number(arrivalPinBirth.has(a.point[3])) || Math.hypot(a.screen.x - canvas.clientWidth * 0.5, a.screen.y - canvas.clientHeight * 0.5) - Math.hypot(b.screen.x - canvas.clientWidth * 0.5, b.screen.y - canvas.clientHeight * 0.5))
			.slice(0, 3);
		const keep = new Set(candidates.map(({ point }) => point[3]));
		for (const slug of arrivalPinBirth.keys()) if (!keep.has(slug)) arrivalPinBirth.delete(slug);
		arrivalPins = candidates.map(({ point }, index) => {
			if (zoom >= 15.25 && !arrivalPinBirth.has(point[3])) arrivalPinBirth.set(point[3], now + index * 100);
			const age = reduced ? 1 : Math.max(0, Math.min(1, (now - (arrivalPinBirth.get(point[3]) ?? now)) / 850));
			return {
				lng: point[0], lat: point[1], slug: point[3], name: point[4], price: point[6],
				rise: Math.min(age * age * (3 - 2 * age), Math.max(0, Math.min(1, (zoom - 15.25) / 0.4))),
				active: false,
			};
		});
		journeyPinsLayer.render(arrivalPins, (lng, lat) => map.project([lng, lat]), { width: canvas.clientWidth, height: canvas.clientHeight });
	};
	const startDescent = () => {
		if (!pendingDescent) return;
		const town = townCentre();
		if (!town) return;
		pendingDescent = false;
		descentRunning = true;
		const api = (window as any).__atlasMap;
		if (api) api.descending = true;
		performance.mark("atlas:descent-start");
		const token = ++descentToken;
		flightStart = performance.now();
		flightTarget = landingPose();
		flight = flightPlan(currentPose(), flightTarget, phone ? PHONE_FLIGHT : DESKTOP_FLIGHT);
		map.stop();
		const tick = () => {
			if (token !== descentToken) return;
			const seconds = (performance.now() - flightStart) / 1000;
			const target = landingPose();
			if (JSON.stringify(target) !== JSON.stringify(flightTarget)) {
				flight = redirectFlight(flight, seconds, target);
				flightTarget = target;
			}
			const { pose } = sampleFlight(flight, seconds);
			map.jumpTo(pose);
			paintArrivalPins(pose.zoom);
			if (seconds < flight.at(-1)!.at) requestAnimationFrame(tick);
			else {
				descentRunning = false;
				if (api) api.descending = false;
				descentFrame = null;
				performance.mark("atlas:city-settled");
				performance.mark("atlas:arrival-settled");
				root.dispatchEvent(new CustomEvent("atlas:arrival-settled"));
				// Finish the last pin's compositor-only rise, not another camera move.
				const until = performance.now() + 1100;
				const finishPins = () => {
					if (token !== descentToken || !arrivalPins.length) return;
					paintArrivalPins(map.getZoom());
					if (performance.now() < until) requestAnimationFrame(finishPins);
				};
				requestAnimationFrame(finishPins);
			}
		};
		requestAnimationFrame(tick);
	};
	/** A gesture during the film: the reader has taken the camera, so take it to the landing. */
	const cutArrival = () => {
		if (!descentRunning) return;
		const token = ++descentToken;
		descentRunning = false;
		const api = (window as any).__atlasMap;
		const pose = landingPose();
		const began = performance.now();
		const fromPose = currentPose();
		const step = () => {
			if (token !== descentToken) return;
			const t = Math.min(1, (performance.now() - began) / ARRIVAL_CUT);
			map.jumpTo(lerpPose(fromPose, pose, easeOut(t)));
			if (t < 1) requestAnimationFrame(step);
			else {
				if (api) api.descending = false;
				descentFrame = null;
				performance.mark("atlas:city-settled");
				performance.mark("atlas:arrival-cut-settled");
				performance.mark("atlas:arrival-settled");
				root.dispatchEvent(new CustomEvent("atlas:arrival-settled"));
			}
		};
		requestAnimationFrame(step);
	};
	const startWorldShared = () => {
		if (WORLD !== "shared" || revealed !== true || worldSharedStarted) return;
		worldSharedStarted = true;
		(async () => {
			try {
				const mod = await import("./world-shared/adapter.ts");
				if (!mod) return;
				worldSharedModule = mod;
				if (!worldOriginalOrder) worldOriginalOrder = worldOrderNow();
				if (!worldSharedLayer && !map.getLayer("atlas-world-shared")) {
					createAndAddSharedLayerInstance("start");
				}
				map.triggerRepaint?.();
			} catch (error) {
				worldSharedStarted = false;
				worldRecordFallback("shared", String((error as any)?.message ?? error));
				try { map.triggerRepaint?.(); } catch {}
			}
		})();
	};
	// P07d: a full style reload drops MapLibre custom layers without invoking their onRemove.
	// Rebuild the coast runtime layers, retire any stale shared adapter instance exactly once,
	// and re-add the shared layer so ownership/coarse-tree/R7/labels/picking contracts survive.
	let coastStyleRecoveryRunning = false;
	const recoverCoastStyle = () => {
		if (!MODEL_LOOK || payload.variant !== "coast" || revealed !== true) return;
		if (coastStyleRecoveryRunning) return;
		coastStyleRecoveryRunning = true;
		try {
			const gl = (map as any).painter?.context?.gl;
			const retireCustom = (layer: any) => {
				if (!layer || typeof layer.onRemove !== "function") return;
				try { layer.onRemove(map, gl); } catch {}
			};
			for (const [image, background] of [["canopy-dark", COAST.vegDark], ["canopy-mid", COAST.vegMid], ["canopy-park", COAST.vegPark]] as [string, string][]) {
				try { if (!map.hasImage(image)) map.addImage(image, canopyPattern(background)); } catch {}
			}
			if (!map.getLayer("atlas-sea") && map.getLayer("buildings-flat")) {
				retireCustom(seaLayer);
				try {
					seaLayer = createSeaLayer({
						sunAzimuth: 110,
						time: ambient ? () => ambient.time() : undefined,
						enabled: () => map.getZoom() >= 12.6 && !travelling && (window as any).__atlasMap?.descending !== true,
						preview: ATMOSPHERE,
						assets: ATMOSPHERE ? selectSkySeaAssets(phone) : null,
					});
					map.addLayer(seaLayer, "buildings-flat");
				} catch (error) { console.warn("sea layer reload failed", error); seaLayer = null; }
			}
			if (TREES_ENABLED && !map.getLayer("atlas-trees") && map.getLayer("buildings-flat")) {
				retireCustom(treesLayer);
				try {
					const treesMaterial = MATERIALS ? { url: MATERIAL_KIT.sheets.canopy.url, meanRGB: [...MATERIAL_KIT.sheets.canopy.meanRGB], strength: 0.9 } : null;
					if (treesMaterial) { materialsDiag.requested.canopy = true; materialsDiag.trees.requested = true; materialsDiag.trees.strength = treesMaterial.strength; }
					treesLayer = createTreesLayer({
						binUrl: TREES.url,
						indexUrl: TREES.indexUrl,
						light: COAST_LIGHT,
						time: ambient ? () => ambient.time() : undefined,
						enabled: () => treesVisible,
						...(treesMaterial ? { material: treesMaterial, onMaterialChange: (state: any) => {
							materialsDiag.trees.active = Boolean(state?.active); materialsDiag.trees.bytes = Number(state?.bytes) || 0;
							materialsDiag.trees.error = state?.error ?? null; if (state?.error) materialsDiag.errors.push(`canopy: ${String(state.error).slice(0, 140)}`);
						} } : {}),
						onReady: () => { treesGrainFade = true; repaintClock(); map.triggerRepaint(); },
					});
					map.addLayer(treesLayer, "buildings-flat");
				} catch (error) { console.warn("trees layer reload failed", error); treesLayer = null; }
			}
			if (SHADOWS_ENABLED && !map.getLayer("atlas-shadows") && map.getLayer("buildings-wall")) {
				retireCustom(shadowLayer);
				try {
					shadowLayer = createShadowLayer({
						binUrl: mapAsset("shadows.bin"), indexUrl: mapAsset("shadows.index.json"),
						enabled: () => shadowsVisible, onReady: () => map.triggerRepaint(),
					});
					map.addLayer(shadowLayer, "buildings-wall");
				} catch (error) { console.warn("shadow layer reload failed", error); shadowLayer = null; }
			}
			if (!map.getLayer("roofmesh") && map.getLayer("buildings")) {
				retireCustom(roofMeshLayer);
				try {
					const roofMaterial = MATERIALS ? { url: MATERIAL_KIT.sheets.roof.url, strength: 1.1 } : null;
					if (roofMaterial) { materialsDiag.requested.roof = true; materialsDiag.roofmesh.requested = true; materialsDiag.roofmesh.strength = roofMaterial.strength; }
					roofMeshLayer = createRoofMeshLayer({
						url: mapAsset("roofmesh.bin"), minzoom: 13, light: COAST_LIGHT, desat: MODEL_LOOK ? 0.45 : 0,
						enabled: () => roofMeshVisible,
						...(roofMaterial ? { material: roofMaterial, onMaterialChange: (state: any) => {
							materialsDiag.roofmesh.active = Boolean(state?.active); materialsDiag.roofmesh.bytes = Number(state?.bytes) || 0;
							materialsDiag.roofmesh.error = state?.error ?? null; if (state?.error) materialsDiag.errors.push(`roof: ${String(state.error).slice(0, 140)}`);
						} } : {}),
					});
					map.addLayer(roofMeshLayer, map.getLayer("places") ? "places" : undefined);
				} catch (error) { console.warn("roofmesh layer reload failed", error); roofMeshLayer = null; }
			}
			if (MATERIALS) { installMaterialPattern("wall"); installMaterialPattern("roof"); }
			if (REVEAL_PAGE && !map.getLayer("atlas-beacon") && map.getLayer("places")) {
				retireCustom(beaconLayer);
				try {
					beaconLayer = createBeaconLayer({
						points: () => beaconPoints,
						revealed: () => beaconRevealed(),
						enabled: () => map.getZoom() >= 13.4,
					});
					map.addLayer(beaconLayer, "places");
				} catch (error) { console.warn("reveal beacons reload failed", error); beaconLayer = null; }
			}
			if (enhance.bloom && !map.getLayer("atlas-bloom") && map.getLayer("places")) {
				retireCustom(bloomLayer);
				try {
					bloomLayer = createBloomLayer({
						threshold: bloomSettings.threshold, knee: bloomSettings.knee, strength: bloomSettings.strength,
						downscale: bloomSettings.downscale, enabled: () => enhance.bloom,
					});
					map.addLayer(bloomLayer, "places");
				} catch (error) { console.warn("bloom layer reload failed", error); bloomLayer = null; }
			}
			if (MINIATURE) {
				if (!map.getLayer("buildings-ao") && map.getLayer("buildings-wall")) {
					const tall = ["min", 1.6, ["max", 0.7, ["/", ["coalesce", ["get", "height"], 6], 8]]];
					map.addLayer({
						id: "buildings-ao", type: "line", source: "heights", "source-layer": "buildings", minzoom: 13.4,
						layout: { "line-join": "round" },
						paint: {
							"line-color": "#000000", "line-opacity": 0,
							"line-width": ["interpolate", ["exponential", 2], ["zoom"], 14, ["*", 1.4, tall], 18, ["*", 22, tall]],
							"line-blur": ["interpolate", ["exponential", 2], ["zoom"], 14, ["*", 1.2, tall], 18, ["*", 19, tall]],
						},
					}, "buildings-wall");
				}
				if (!map.getLayer("atlas-miniature") && map.getLayer("places")) {
					retireCustom(miniatureLayer);
					try {
						miniatureLayer = createMiniatureLayer({
							reduced,
							lensEnabled: () => !travelling && (window as any).__atlasMap?.descending !== true && map.getZoom() >= 12,
							spot: () => revealSpot(),
						});
						map.addLayer(miniatureLayer, "places");
						if (map.getLayer("road-names")) map.moveLayer("road-names", "places");
					} catch (error) { console.warn("miniature layer reload failed", error); miniatureLayer = null; }
				}
			}
			if (WORLD === "shared") ensureSharedAfterDisruption("style-reload");
			// Selection-driven label/capsule visibility is runtime state changed after ready();
			// re-apply it after a style reload so labels/picking/R7 match the pre-reload contract.
			try {
				const ws = (document.querySelector("[data-workspace]") as any)?.__atlasWorkspaceApi?.state?.();
				const scope = ws?.scope ?? (document.querySelector("[data-workspace]") as any)?.dataset?.focusDepth ?? null;
				if (scope) {
					const cityScope = scope === "city";
					for (const id of ["hood-name", "places"]) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", cityScope ? "visible" : "none");
				}
				if (map.getLayer("listing-name")) {
					const capsule = Boolean(document.querySelector(".cw__reveal-card") || document.querySelector(".cw__lantern"));
					map.setLayoutProperty("listing-name", "visibility", capsule ? "none" : "visible");
				}
			} catch {}
			if (revealId !== null) {
				try { map.setFeatureState({ source: "listings", id: revealId }, { reveal: true }); } catch {}
			}
			if (worldBaselineOrder) { try { restoreBaselineOrder(); } catch {} }
			try { repaintClock(); } catch {}
			try { map.triggerRepaint?.(); } catch {}
		} finally {
			coastStyleRecoveryRunning = false;
		}
	};
	let coastStyleLoadsSeen = map.isStyleLoaded() ? 1 : 0;
	map.on("style.load", () => {
		coastStyleLoadsSeen += 1;
		if (coastStyleLoadsSeen <= 1) return;
		recoverCoastStyle();
	});
	const reveal = () => {
		if (revealed) return;
		revealed = true;
		const now = Math.round(performance.now());
		const api = (window as any).__atlasMap;
		if (api) {
			api.liveAt = now;
			api.usefulAt = now;
			api.handoverAt = now;
		}
		performance.mark("atlas:handover");
		root.classList.add("is-live");
		root.dataset.atlasLive = "1";
		// A discovery selection may have been made while the map was still a still; the page
		// re-sends it now that there is a camera to move.
		root.dispatchEvent(new CustomEvent("atlas:map-live"));
		if (WORLD === "shared") startWorldShared();
		if (pendingDescent) startDescent();
		else if (reduced && descentView) paintArrivalPins(map.getZoom());
		requestAnimationFrame(() => map.resize());
	};
	const tryReveal = () => {
		if (revealed) return;
		if (!useful()) return;
		// Two frames: the probe can see the first painted frame, the reader sees the next.
		requestAnimationFrame(() => requestAnimationFrame(() => {
			if (revealed) return;
			if (useful()) reveal();
		}));
	};
	const watchStarted = performance.now();
	const retry = () => {
		// Bounded: a map that never becomes useful stays a still and a degradation notice,
		// rather than polling forever.
		if (revealed || performance.now() - watchStarted > 60000) return;
		tryReveal();
		if (!revealed) window.setTimeout(retry, 500);
	};
	const startUsefulWatch = () => {
		map.on("idle", retry);
		map.on("sourcedata", (event: any) => {
			if (event.sourceId === "basemap" && event.isSourceLoaded) tryReveal();
		});
		// Report only: the still stays if geography has not painted.
		window.setTimeout(() => {
			if (revealed || degraded) return;
			degraded = true;
			root.dataset.atlasDegraded = "1";
			root.dispatchEvent(new CustomEvent("atlas:map-degraded"));
		}, 6000);
		retry();
	};
	map.on("render", () => { (window as any).__atlasRenders = ((window as any).__atlasRenders ?? 0) + 1; });
	root.addEventListener("atlas:map-retry", () => {
		map.resize();
		map.triggerRepaint();
	});

	// The workspace: an instrument, not a reading page. The map keeps its gestures, the page's
	// own state decides what is selected, and the camera moves only when the controller asks.
	if (payload.variant === "coast") {
		// An instrument says how long a kilometre is.
		map.addControl(new maplibregl.ScaleControl({ maxWidth: 96, unit: "metric" }), "bottom-left");
		// The bake is world-fixed and the map's light is now world-fixed too (`anchor: "map"`),
		// so the ground shade follows the wall at every bearing. The reader may still rotate;
		// there is nothing to fade, and the shade never breathes with the scroll.
		const shadeFor = () => BAKED_LIGHT.strength;
		const paintShade = (value: number) => {
			if (Math.abs(value - shadeValue) < 0.001) return;
			shadeValue = value;
			if (map.getLayer("baked-light")) map.setPaintProperty("baked-light", "raster-opacity", value);
		};
		paintShade(shadeFor());
		let focused: string | null = null;
		let nearIds: { id: number; lng: number; lat: number }[] = [];
		let edgesReady = false;
		let poiIds: number[] = [];
		let poiPoints: { id: number; lng: number; lat: number }[] = [];
		let poiFeatures: any[] = [];
		let hoodPoints: { id: number; lng: number; lat: number }[] = (payload.hoods ?? []).map((hood, index) => ({ id: index, lng: hood.lng, lat: hood.lat }));
		// The journey: the controller owns the progress, the map owns the ground it is written
		// into. `travelling` is what the page (and the harness) reads instead of `isMoving()`:
		// the path is written with `jumpTo` per frame, so the map is never in an ease.
		let lastPins: PinView[] = [];
		// Writing a layout property is a style change; it is written when it changes, never per
		// frame.
		let capsuleHidden: boolean | null = null;
		const drawPins = () => {
			if (descentRunning) return;
			const canvas = map.getCanvas();
			journeyPinsLayer.render(lastPins.length ? lastPins : arrivalPins, (lng, lat) => map.project([lng, lat]), { width: canvas.clientWidth, height: canvas.clientHeight });
			// The DOM pin states the active home's name and price. The map's own capsule would
			// print the same two lines a few pixels away.
			const capsule = lastPins.some((pin) => pin.active);
			if (capsule !== capsuleHidden && map.getLayer("listing-name")) {
				capsuleHidden = capsule;
				map.setLayoutProperty("listing-name", "visibility", capsule ? "none" : "visible");
			}
		};
		let pinFrame = 0;
		const schedulePins = () => {
			if (pinFrame || travelling) return;
			pinFrame = requestAnimationFrame(() => {
				pinFrame = 0;
				if (lastPins.length || arrivalPins.length) drawPins();
			});
		};
		const colourOf = (category: string) => {
			let hash = 0;
			for (let i = 0; i < category.length; i += 1) hash = (hash * 31 + category.charCodeAt(i)) % 9973;
			return POI_COLORS[hash % POI_COLORS.length];
		};
		const setPoiFocus = (id: number | null) => {
			for (const known of poiIds) {
				try {
					map.setFeatureState({ source: "pois", id: known }, { focused: known === id });
				} catch {
					// the source was replaced under us; the next payload restores the states
				}
			}
		};
		// A gesture is the reader's; it cancels following immediately. Programmatic eases have
		// no originalEvent, so they are not mistaken for gestures.
		const manual = (event: any) => {
			if (!event?.originalEvent || !following) return;
			// MapLibre raises zoomstart for a wheel before our DOM wheel listener runs. A wheel
			// during the opening must cut to the chosen landing, not leave the reader in mid-air.
			if (event.type === "zoomstart" && event.originalEvent.type === "wheel" && descentRunning) {
				following = false;
				cutArrival();
				root.dispatchEvent(new CustomEvent("atlas:workspace-manual"));
				return;
			}
			following = false;
			// A drag takes the camera where the finger goes: the film is cancelled, not cut, so
			// the gesture is not answered with a jump it did not ask for.
			descentToken += 1;
			descentRunning = false;
			const api = (window as any).__atlasMap;
			if (api) api.descending = false;
			// A drag already interrupts an ease in MapLibre; stopping it here would swallow
			// the drag itself. A wheel/pinch is different: the ease must be cancelled.
			if (event.type !== "dragstart") map.stop();
			root.dispatchEvent(new CustomEvent("atlas:workspace-manual"));
		};
		map.on("dragstart", manual);
		map.on("zoomstart", manual);
		// A touch or a key press takes the camera immediately, even during the opening approach.
		const interrupt = () => {
			if (!following) return;
			following = false;
			// A wheel, a tap or a key skips the film: it lands rather than stopping in the air.
			if (descentRunning) cutArrival();
			else descentToken += 1;
			map.stop();
			root.dispatchEvent(new CustomEvent("atlas:workspace-manual"));
		};
		map.getCanvas().addEventListener("pointerdown", interrupt, { passive: true });
		map.getCanvas().addEventListener("keydown", interrupt);
		map.getCanvas().addEventListener("wheel", interrupt, { passive: true });
		// The safe area is measured from the real panel rectangles by the controller and sent
		// here; these are only the values used before the first measurement arrives.
		let pad = band ? { top: 44, right: 12, bottom: 56, left: 12 } : { top: 54, right: 72, bottom: 62, left: 72 };
		const clampPad = (raw?: any) => {
			const canvas = map.getCanvas();
			const width = canvas.clientWidth || 800;
			const height = canvas.clientHeight || 600;
			// P04 focus: the approved desktop clear frame starts after the comparison column
			// (x ~ 56-62% of width), so the old 46% left clamp would pull the solved target off
			// its measured anchor. Default routes keep the existing clamp unchanged.
			const focusPad = root.closest("[data-workspace]")?.getAttribute("data-focus-experiment") === "unfolded";
			const hmax = Math.round(width * (focusPad ? 0.78 : 0.46));
			// The phone sheet can reserve most of the map's height; the old 42 % clamp left the
			// selected pin under it. Keep a small free band above the sheet instead.
			const vmax = Math.round(height * (focusPad ? 0.92 : 0.82));
			const at = (value: unknown, fallback: number, max: number) => {
				const number = Number(value);
				return Math.min(Math.max(0, Number.isFinite(number) ? number : fallback), max);
			};
			return {
				top: at(raw?.top, pad.top, vmax),
				right: at(raw?.right, pad.right, hmax),
				bottom: at(raw?.bottom, pad.bottom, vmax),
				left: at(raw?.left, pad.left, hmax),
			};
		};
		const safeRect = () => {
			const canvas = map.getCanvas();
			return {
				left: pad.left,
				right: (canvas.clientWidth || 800) - pad.right,
				top: pad.top,
				bottom: (canvas.clientHeight || 600) - pad.bottom,
			};
		};
		// Whether the home being read is actually inside the ground the panels leave free. Only
		// asked when a camera move ends or the layout changes — never per frame.
		const reportFraming = () => {
			if (!focused || travelling || descentRunning) return;
			const point = payload.points.find((entry) => entry[3] === focused);
			if (!point) return;
			const projected = map.project([point[0], point[1]]);
			const rect = safeRect();
			const inside =
				projected.x > rect.left + 24 &&
				projected.x < rect.right - 24 &&
				projected.y > rect.top + 24 &&
				projected.y < rect.bottom - 24;
			root.dispatchEvent(new CustomEvent("atlas:workspace-framed", { detail: { inside } }));
		};
		root.addEventListener("atlas:workspace-padding", (event: any) => {
			const next = clampPad(event.detail?.padding);
			// MapLibre writes padding with a camera jump, and a jump cancels a frame in flight:
			// an unchanged safe area must not be written again.
			const current = map.getPadding();
			if (next.top === current.top && next.right === current.right && next.bottom === current.bottom && next.left === current.left) return;
			pad = next;
			map.setPadding(pad);
			if (!map.isMoving()) {
				reportFraming();
				if (edgesReady) markEdges();
			}
		});

		/* ---------- R7: the listing reveal ---------- */

		// The lantern and the card are DOM (`./reveal`); the map keeps the beacons, the hero glow
		// and the town's quiet. This block is the wiring: a settled camera reveals the home being
		// read, travel and a gesture fold it, the selection changing folds it, and `?reveal=off`
		// adds none of it.
		const sheetQuery = matchMedia("(max-width: 1023px)");
		const workspaceRoot = root.closest<HTMLElement>("[data-workspace]");
		const revealHost = root.closest(".cw")?.querySelector<HTMLElement>("[data-reveal]") ?? null;
		const readingSheet = root.closest(".cw")?.querySelector<HTMLElement>(".cw__context") ?? null;
		const sheetScroll = root.closest(".cw")?.querySelector<HTMLElement>(".cw__context-scroll") ?? null;
		/** The reading sheet's box in stage pixels: the card docks to it on a phone. */
		const sheetBox = () => {
			if (!sheetQuery.matches || !readingSheet || !readingSheet.classList.contains("is-open")) return null;
			const stage = map.getCanvas().getBoundingClientRect();
			const box = readingSheet.getBoundingClientRect();
			if (!box.width || !box.height) return null;
			return { left: box.left - stage.left, top: box.top - stage.top, right: box.right - stage.left, bottom: box.bottom - stage.top };
		};
		if (REVEAL_PAGE && revealHost) {
			revealView = createReveal(
				revealHost,
				{
					project: (lng, lat) => {
						const point = map.project([lng, lat]);
						return { x: point.x, y: point.y };
					},
					safe: () => safeRect(),
					dock: () => sheetBox(),
					dockHost: () => (sheetBox() ? sheetScroll : null),
					reduced: () => reduced,
				},
				{
					openLabel: payload.locale === "es" ? "Abrir listado ↗" : "Open listing ↗",
					activateLabel: payload.locale === "es" ? "Abrir la ficha de esta casa" : "Open this home's record",
					onActivate: (slug) => root.dispatchEvent(new CustomEvent("atlas:reveal-activate", { detail: { slug } })),
				},
			);
			revealSpot = () => {
				if (!revealView || !revealHome) return null;
				if (!revealView.state().open) return null;
				const point = map.project([revealHome.lng, revealHome.lat]);
				return { x: point.x, y: point.y, veil: 0.15 };
			};
		}
		let revealFrame = 0;
		const clearReveal = (reason: string) => {
			if (!revealView) return;
			const wasOpen = revealView.state().open;
			revealView.fold(reason);
			if (revealId !== null) {
				try {
					map.setFeatureState({ source: "listings", id: revealId }, { reveal: false });
				} catch {
					// a style still loading re-applies nothing; the fold is what matters
				}
				revealId = null;
			}
			revealHome = null;
			if (workspaceRoot) delete workspaceRoot.dataset.reveal;
			if (wasOpen) map.triggerRepaint();
		};
		const showReveal = (settledAt: number) => {
			if (!revealView) return;
			// The camera is the gate: a pose that is still walking, a descent, or an ease is not a
			// settle, and a card that appeared mid-flight would name the wrong ground.
			if (travelling || descentRunning || pendingDescent || map.isMoving()) return;
			const slug = focused;
			if (!slug) {
				clearReveal("none");
				return;
			}
			const open = revealView.state();
			if (open.open && open.slug === slug) return;
			const point = payload.points.find((entry) => entry[3] === slug);
			const data = payload.reveal?.[slug];
			if (!point || !data) {
				clearReveal("nodata");
				return;
			}
			const projected = map.project([point[0], point[1]]);
			const rect = safeRect();
			// A home under a panel is not revealed: the card would have to leave the safe area or
			// cover the panel to point at it. On a phone the card is docked to the sheet, so the
			// test is only that the home is in the free band above it, not that a card would fit
			// there.
			const margin = sheetBox() ? 6 : 16;
			if (projected.x < rect.left + margin || projected.x > rect.right - margin || projected.y < rect.top + margin || projected.y > rect.bottom - margin) {
				clearReveal("outside");
				return;
			}
			const index = payload.points.findIndex((entry) => entry[3] === slug);
			if (index >= 0) {
				if (revealId !== null && revealId !== index) {
					try {
						map.setFeatureState({ source: "listings", id: revealId }, { reveal: false });
					} catch {
						// the source was replaced under us
					}
				}
				revealId = index;
				try {
					map.setFeatureState({ source: "listings", id: index }, { reveal: true });
				} catch {
					// the next settle re-applies it
				}
			}
			revealHome = { lng: point[0], lat: point[1] };
			revealView.show(
				{
					slug,
					lng: point[0],
					lat: point[1],
					name: String(point[4] ?? ""),
					hood: data.hood,
					price: data.price,
					beds: data.beds,
					area: data.area,
					href: data.href,
					photo: data.photo,
				},
				settledAt,
			);
			map.triggerRepaint();
			if (workspaceRoot) workspaceRoot.dataset.reveal = slug;
			root.dispatchEvent(new CustomEvent("atlas:reveal", { detail: { slug, settledAt, state: revealView.state() } }));
		};
		/** The camera has settled: the reveal starts from the pose that settled it. */
		const settleReveal = (stamp: number) => {
			if (!revealView) return;
			showReveal(stamp);
		};
		const renderReveal = () => {
			if (!revealView || revealFrame) return;
			revealFrame = requestAnimationFrame(() => {
				revealFrame = 0;
				if (!revealView || !revealView.state().open) return;
				if (revealView.away()) {
					clearReveal("away");
					return;
				}
				revealView.render();
			});
		};
		map.on("move", renderReveal);
		map.on("resize", renderReveal);
		root.addEventListener("atlas:reveal-fold", () => clearReveal("escape"));
		root.addEventListener("atlas:arrival-settled", () => settleReveal(performance.now()));
		map.on("moveend", () => {
			if (!travelling && !descentRunning) settleReveal(performance.now());
		});
		// The beacon layer's data: the homes with a reveal card, and the one the lantern replaces.
		beaconPoints = payload.points
			.filter((point) => payload.reveal?.[point[3]] && Number.isFinite(point[0]) && Number.isFinite(point[1]))
			.map((point) => ({ lng: point[0], lat: point[1], slug: point[3] }));
		beaconRevealed = () => (revealId !== null ? focused : null);

		// A custom layer is not queryable, so a beacon is hit by the same rule it is drawn by:
		// the stem's screen box above the roof, in CSS pixels.
		const beaconHit = (point: { x: number; y: number }) => {
			if (!beaconLayer || map.getZoom() < 13.4) return null;
			const metrics = beaconMetrics(map.getZoom());
			if (!metrics) return null;
			let best: { slug: string; d: number } | null = null;
			for (const home of beaconPoints) {
				if (revealId !== null && home.slug === focused) continue;
				const at = map.project([home.lng, home.lat]);
				const dx = Math.abs(at.x - point.x);
				if (dx > metrics.halo + 4) continue;
				const above = at.y - point.y;
				if (above < -(metrics.halo + 2) || above > metrics.stem + metrics.halo + 4) continue;
				if (!best || dx < best.d) best = { slug: home.slug, d: dx };
			}
			return best?.slug ?? null;
		};
		if (REVEAL_PAGE) {
			map.on("click", (event: any) => {
				// The roof's dot is the existing target and the existing handler owns it. The
				// stem above the roof is the beacon's: one click, one selection.
				if (map.queryRenderedFeatures(event.point, { layers: ["listing-dot"] }).length) return;
				const slug = beaconHit(event.point);
				if (!slug) return;
				window.dispatchEvent(new CustomEvent("atlas:select-property", { detail: { slug } }));
			});
			map.on("mousemove", (event: any) => {
				if (beaconHit(event.point)) map.getCanvas().style.cursor = "pointer";
			});
		}
		if (revealView) {
			revealApi = () => ({
				on: true,
				state: () => revealView!.state(),
				fold: (reason?: string) => clearReveal(reason ?? "api"),
				/** The home whose halo and outline are in force (feature-state `reveal`). */
				heroes: () => (revealId !== null ? 1 : 0),
				beacons: () => (beaconLayer ? beaconLayer.getStats().beacons : 0),
				lit: () => (revealId !== null ? 1 : 0),
				layers: () => ["atlas-beacon"].filter((id) => Boolean(map.getLayer(id))),
				/** The beacon points themselves (lng/lat/slug), for a test that must click one. */
				points: () => beaconPoints.map((home) => ({ ...home })),
				spot: () => revealSpot(),
			});
			// `ready()` owns the API and may already have run (a style that loads synchronously);
			// this is the same object, written once more now that the reveal exists.
			const exposed = (window as any).__atlasMap;
			if (exposed) exposed.reveal = revealApi();
		}
		map.on("moveend", reportFraming);
		// A settled view is the only moment the subset may change: never per frame. The
		// controller filters the already-loaded place layer by this box; it does not fetch.
		const reportView = () => {
			// The journey writes the camera frame by frame; the settled answer is asked for once,
			// when it stops, not on every frame's `moveend`.
			if (travelling || descentRunning) return;
			const rect = safeRect();
			if (rect.right <= rect.left || rect.bottom <= rect.top) return;
			const nw = map.unproject([rect.left, rect.top]);
			const se = map.unproject([rect.right, rect.bottom]);
			root.dispatchEvent(
				new CustomEvent("atlas:workspace-view", {
					detail: { bounds: [[Math.min(nw.lng, se.lng), Math.min(nw.lat, se.lat)], [Math.max(nw.lng, se.lng), Math.max(nw.lat, se.lat)]] },
				}),
			);
		};
		map.on("moveend", reportView);
		map.on("resize", () => markEdges());
		map.on("move", schedulePins);
		map.on("resize", schedulePins);

		// The journey's camera, written by the controller once per frame it is moving.
		// `jumpTo` is the only honest way to interpolate continuously: an `easeTo` per segment
		// is exactly the stop-and-restart this replaces. The pins are DOM and are positioned
		// from the same pose, in the same frame, so the marker never lags the ground.
		root.addEventListener("atlas:workspace-read-camera", (event: any) => {
			if (!event.detail) return;
			const center = map.getCenter();
			event.detail.camera = { center: [center.lng, center.lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
		});
		root.addEventListener("atlas:workspace-pose", (event: any) => {
			const detail = event.detail ?? {};
			// Scope adoption also emits a journey pose. During the shot it is a
			// destination update, never a second writer allowed to jump the camera.
			if (descentRunning || pendingDescent) {
				if (detail.camera !== false && Array.isArray(detail.center)) descentFrame = detail;
				return;
			}
			arrivalPins = [];
			travelling = Boolean(detail.travelling);
			lastProgress = Number(detail.progress ?? -1);
			lastPins = Array.isArray(detail.pins) ? (detail.pins as PinView[]) : [];
			// A walk folds the card: the home being left returns to its beacon, and the next
			// settle reveals the next home. `?reveal=off` never built a reveal, so this is a no-op.
			if (detail.travelling) clearReveal("travel");
			if (detail.camera !== false && Array.isArray(detail.center)) {
				const target = {
					center: detail.center as [number, number],
					zoom: Number(detail.zoom),
					pitch: Number(detail.pitch),
					bearing: Number(detail.bearing ?? 0),
				};
				following = true;
				map.jumpTo(target);
				lastPose = target;
			}
			if (lastPins.length) drawPins();
			else {
				journeyPinsLayer.clear();
				if (capsuleHidden && map.getLayer("listing-name")) {
					capsuleHidden = false;
					map.setLayoutProperty("listing-name", "visibility", "visible");
				}
			}
			if (detail.final) {
				travelling = false;
				drawPins();
				reportFraming();
				reportView();
				if (edgesReady) markEdges();
				settleReveal(performance.now());
			}
		});


		// The selected home's pin used to bloom here with a paint-side ripple. A paint-side
		// animation makes the map render every frame of the cue, which is the cost the journey's
		// rise exists to avoid; the DOM pin's rise is the same cue on the compositor. The
		// `listing-ripple` and `listing-grow` layers stay in the style because the region map
		// still uses them for its own selection.
		// A camera command is explicit when the reader asked for it (a selection, recenter,
		// overview, "Show on map"). A passive update is never allowed to pull a manual camera.
		const allowCamera = (detail: any) => {
			if (detail?.explicit === false && !following) return false;
			if (detail?.explicit !== false) following = true;
			return true;
		};
		const labelState = new Map<string, string>();
		const setLabelState = (source: string, id: number, edge: boolean, nearFocus: boolean) => {
			const key = `${source}:${id}`;
			const value = `${edge ? 1 : 0}${nearFocus ? 1 : 0}`;
			if (labelState.get(key) === value) return;
			try {
				map.setFeatureState({ source, id }, { edge, nearFocus });
				labelState.set(key, value);
			} catch {
				// The style is still loading; the next move/select re-applies the state.
			}
		};
		const markEdges = () => {
			// A label cut by the map edge or hidden under a panel is not a label. The anchor is
			// tested against the measured safe rectangle with a margin for the text; the dot
			// stays, the text yields. Price margins are the narrowest; place and area names are
			// wider, so they yield earlier rather than half-print.
			const rect = safeRect();
			const cut = (lng: number, lat: number, margin: number) => {
				const point = map.project([lng, lat]);
				return point.x < rect.left + margin || point.x > rect.right - margin || point.y < rect.top + 14 || point.y > rect.bottom - margin;
			};
			// The selected home's capsule is drawn outside placement, so the labels around it
			// must yield explicitly: the priority is selected, then alternatives.
			const home = focused ? payload.points.find((entry) => entry[3] === focused) : null;
			const focusPoint = home ? map.project([home[0], home[1]]) : null;
			const near = (lng: number, lat: number, radius: number) => {
				if (!focusPoint) return false;
				const point = map.project([lng, lat]);
				return Math.hypot(point.x - focusPoint.x, point.y - focusPoint.y) < radius;
			};
			for (const label of nearIds) setLabelState("listings", label.id, cut(label.lng, label.lat, 54), near(label.lng, label.lat, 90));
			for (const place of poiPoints) setLabelState("pois", place.id, cut(place.lng, place.lat, 70), near(place.lng, place.lat, 80));
			for (const hood of hoodPoints) setLabelState("hoods", hood.id, cut(hood.lng, hood.lat, 96), false);
		};
		edgesReady = true;
		root.addEventListener("atlas:workspace-select", (event: any) => {
			const detail = event.detail ?? {};
			scope = String(detail.scope ?? scope);
			selectedSlug = detail.selected ? String(detail.selected) : null;
			clearBloom();
			if (!allowCamera(detail)) return;
			const selected: string | null = detail.selected ?? null;
			const data = listingsGeoJson(payload);
			if (Array.isArray(detail.labels)) {
				applyLabels(data.features, selected, detail.labels);
				const near = new Set<string>(detail.labels);
				nearIds = data.features
					.filter((feature) => near.has(feature.properties.slug))
					.map((feature) => ({ id: Number(feature.id), lng: feature.geometry.coordinates[0] as number, lat: feature.geometry.coordinates[1] as number }));
			} else {
				nearIds = focusSelection(data.features, selected);
			}
			map.getSource("listings")?.setData(data);
			focused = selected;
			// The selection is the reveal's subject. A different home folds the old card; no home
			// folds it outright; a settled camera reveals the new one (the pose that settles it
			// re-asks, so a selection that is still flying never shows a card over the wrong ground).
			if (revealView) {
				const open = revealView.state();
				if (open.open && open.slug !== selected) clearReveal("select");
				if (!selected) clearReveal("none");
			}
			// In an area or at a home the breadcrumb names the place; the other areas and the
			// city's own place label must not compete with it.
			const cityScope = detail.scope === "city";
			for (const id of ["hood-name", "places"]) {
				if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", cityScope ? "visible" : "none");
			}
			markEdges();
			if (!detail.camera || !Array.isArray(detail.camera.center)) return;
			if (descentRunning || pendingDescent) {
				descentFrame = detail.camera;
				return;
			}
			// One transition, one owner: a newer target replaces the one in flight rather than
			// queueing behind it, so ten quick choices settle on the tenth.
			// `map.setPadding` already holds the safe area, and MapLibre's camera maths takes
			// the transform's own padding into account: passing it again here would subtract
			// the columns twice and refuse to fit.
			const target = {
				center: detail.camera.center as [number, number],
				zoom: Number(detail.camera.zoom ?? 15.4),
				pitch: Number(detail.camera.pitch ?? (band ? 40 : 54)),
				bearing: Number(detail.camera.bearing ?? 0),
			};
			if (reduced) {
				map.jumpTo(target);
				return;
			}
			map.easeTo({
				...target,
				duration: Number(detail.camera.duration ?? 900),
				easing: (t: number) => 1 - Math.pow(1 - t, 3),
			});
		});
		// A scope change frames the city or the area without touching the reading position.
		root.addEventListener("atlas:workspace-frame", (event: any) => {
			const detail = event.detail ?? {};
			if (!allowCamera(detail)) return;
			// The first city frame is the descent's destination, not an instruction to jump
			// there: the map is still at the overview's camera. Once the live geography is
			// painted, one ease continues from that matched view.
			if (pendingDescent) {
				descentFrame = detail;
				if (revealed) startDescent();
				return;
			}
			// While the film runs, a frame is where it should land: choosing a neighbourhood
			// mid-flight bends the arc's ending and nothing else.
			if (descentRunning) {
				descentFrame = detail;
				return;
			}
			const duration = reduced ? 0 : Number(detail.duration ?? 760);
			const pitch = Number(detail.pitch ?? (band ? 38 : 44));
			const bearing = 0;
			if (Array.isArray(detail.bounds)) {
				const maxZoom = Number(detail.maxZoom ?? 12.4);
				// Pitch is part of the fit: a flat fit followed by a tilt moves the subject.
				const fitted = map.cameraForBounds(detail.bounds, { maxZoom, pitch, bearing });
				if (!fitted) {
					map.fitBounds(detail.bounds, { maxZoom, duration });
					return;
				}
				const target = { center: fitted.center, zoom: fitted.zoom, pitch, bearing };
				if (duration === 0) map.jumpTo(target);
				else map.easeTo({ ...target, duration, easing: (t: number) => 1 - Math.pow(1 - t, 3) });
				return;
			}
			const center = detail.center;
			if (Array.isArray(center)) {
				const target = { center: center as [number, number], zoom: Number(detail.zoom ?? 12.2), pitch, bearing };
				if (duration === 0) map.jumpTo(target);
				else map.easeTo({ ...target, duration, easing: (t: number) => 1 - Math.pow(1 - t, 3) });
			}
		});
		// "Show on map" is an explicit action: a POI never flies the camera as a side effect.
		// A panel opening changes the free ground; if the selected home would sit under the
		// drawer, pan by the smallest offset that clears it. Zoom, pitch and scope do not move.
		const nudgeFocused = () => {
			if (descentRunning || pendingDescent) return;
			// The journey already frames its home inside the padded ground; a pan here would
			// fight the pose that was just written.
			if (!focused || map.isMoving() || travelling) return;
			const point = payload.points.find((entry) => entry[3] === focused);
			if (!point) return;
			const projected = map.project([point[0], point[1]]);
			const rect = safeRect();
			const margin = 24;
			let dx = 0;
			let dy = 0;
			if (projected.x < rect.left + margin) dx = projected.x - (rect.left + margin);
			else if (projected.x > rect.right - margin) dx = projected.x - (rect.right - margin);
			if (projected.y < rect.top + margin) dy = projected.y - (rect.top + margin);
			else if (projected.y > rect.bottom - margin) dy = projected.y - (rect.bottom - margin);
			if (!dx && !dy) return;
			// panBy moves the content: a positive x moves the marker left by that many pixels.
			map.panBy([dx, dy], { duration: 0 });
		};
		root.addEventListener("atlas:workspace-nudge", () => requestAnimationFrame(nudgeFocused));

		// The workspace's curated place subset: the controller ranks it, the map draws it.
		root.addEventListener("atlas:workspace-pois", (event: any) => {
			const detail = event.detail ?? {};
			const points: any[] = Array.isArray(detail.points) ? detail.points : [];
			const source = map.getSource("pois") as any;
			if (!source) return;
			poiIds = points.map((point) => Number(point.id));
			poiPoints = points.map((point) => ({ id: Number(point.id), lng: Number(point.lng), lat: Number(point.lat) }));
			poiFeatures = points.map((point) => ({
				type: "Feature",
				id: Number(point.id),
				properties: {
					index: Number(point.id),
					text: mapText(String(point.label ?? point.name ?? "Place")),
					category: point.category ?? "other",
					labelled: point.labelled ? 1 : 0,
					focused: 0,
					color: colourOf(String(point.category ?? "other")),
					well: 0,
				},
				geometry: { type: "Point", coordinates: [point.lng, point.lat] },
			}));
			source.setData({ type: "FeatureCollection", features: poiFeatures });
			setPoiFocus(null);
			markEdges();
		});
		root.addEventListener("atlas:poi-focus", (event: any) => {
			const id = event.detail?.id;
			const focusedId = typeof id === "number" && Number.isFinite(id) ? id : null;
			setPoiFocus(focusedId);
			if (!poiFeatures.length) return;
			for (const feature of poiFeatures) feature.properties.focused = focusedId !== null && Number(feature.id) === focusedId ? 1 : 0;
			const source = map.getSource("pois") as any;
			source?.setData({ type: "FeatureCollection", features: poiFeatures });
			markEdges();
		});
		root.addEventListener("atlas:workspace-focus-point", (event: any) => {
			const detail = event.detail ?? {};
			if (!allowCamera(detail)) return;
			if (!Array.isArray(detail.center)) return;
			const target = { center: detail.center as [number, number], zoom: Number(detail.zoom ?? 16), pitch: Number(detail.pitch ?? (band ? 40 : 50)), bearing: 0 };
			if (descentRunning || pendingDescent) {
				descentFrame = target;
				return;
			}
			if (reduced) map.jumpTo(target);
			else map.easeTo({ ...target, duration: Number(detail.duration ?? 650), easing: (t: number) => 1 - Math.pow(1 - t, 3) });
		});
		map.on("move", markEdges);

		// A different city, the same map. The controller has already swapped the rail, the
		// record and the URL by the time this arrives: this retargets the catalogue and the
		// area labels, clears the last city's focus, and leaves the camera to the controller.
		root.addEventListener("atlas:workspace-city", (event: any) => {
			const next: MapPayload | undefined = event.detail?.payload;
			if (!next) return;
			scope = "city";
			clearBloom();
			clearReveal("city");
			for (const id of selectedIds) map.setFeatureState({ source: "listings", id }, { selected: false });
			selectedIds.clear();
			focused = null;
			nearIds = [];
			poiIds = [];
			poiPoints = [];
			poiFeatures = [];
			labelState.clear();
			hoodPoints = (next.hoods ?? []).map((hood, index) => ({ id: index, lng: hood.lng, lat: hood.lat }));
			following = true;
			payload = next;
			map.getSource("listings")?.setData(listingsGeoJson(payload));
			map.getSource("hoods")?.setData(hoodsGeoJson(payload));
			map.getSource("pois")?.setData({ type: "FeatureCollection", features: [] });
			markEdges();
			const exposed = (window as any).__atlasMap;
			if (exposed) exposed.counts = { points: payload.points.length, towns: payload.towns.length };
		});
	}

	// The selected development's places: the ring, the dots and the chips.
	if (payload.nearby?.pois?.length) initPoiOverlay(map, root, payload, phone);

	if (payload.poiUrl) {
		fetch(payload.poiUrl, { headers: { accept: "application/json" } })
			.then((response) => (response.ok ? response.json() : null))
			.then((layer) => {
				if (!layer?.points?.length) return;
				const features = layer.points.map((point: [number, number, number, number, string]) => ({
					type: "Feature",
					properties: { category: layer.categories[point[2]] ?? "other", color: POI_COLORS[point[2] % POI_COLORS.length], well: point[3], name: point[4] },
					geometry: { type: "Point", coordinates: [point[0], point[1]] },
				}));
				map.getSource("pois")?.setData({ type: "FeatureCollection", features });
				root.dispatchEvent(new CustomEvent("atlas:pois", { detail: { layer } }));
			})
			.catch(() => {
				// no POI layer: the map still shows the catalogue
			});
	}

	root.addEventListener("atlas:map-point", (event: any) => {
		const detail = event.detail ?? {};
		if (typeof detail.x !== "number" || typeof detail.y !== "number") return;
		const canvas = map.getCanvas().getBoundingClientRect();
		const x = detail.x - canvas.left;
		const y = detail.y - canvas.top;
		// The nearest rendered pin within a finger's width. A point query on a circle layer
		// can return features whose boxes merely cross the cursor, so compare centres instead.
		let best: any = null;
		let distance = 14;
		for (const feature of map.queryRenderedFeatures({ layers: ["listing-dot"] })) {
			const [lng, lat] = feature.geometry.coordinates;
			const projected = map.project([lng, lat]);
			const d = Math.hypot(projected.x - x, projected.y - y);
			if (d <= distance) {
				distance = d;
				best = feature;
			}
		}
		if (!best) return;
		window.dispatchEvent(new CustomEvent("atlas:select-property", { detail: { slug: String(best.properties.slug) } }));
	});
	root.addEventListener("atlas:filter", (event: any) => {
		const category = event.detail?.category ?? null;
		if (!map.getLayer("pois")) return;
		map.setFilter("pois", category ? ["==", ["get", "category"], category] : null);
	});
	root.addEventListener("atlas:fly", (event: any) => {
		const { lng, lat } = event.detail ?? {};
		if (typeof lng === "number" && typeof lat === "number") map.flyTo({ center: [lng, lat], zoom: 15, duration: 1200 });
	});
	// The living background follows the page. It never owns the wheel or a gesture, so the
	// reader's scrolling is never intercepted by geography.
	if (root.closest("[data-map-background]")) {
		const shell = root.closest<HTMLElement>("[data-map-background]")!;
		map.scrollZoom.disable();
		for (const name of ["dragPan", "dragRotate", "touchZoomRotate", "doubleClickZoom", "keyboard", "boxZoom", "touchPitch"]) {
			(map as any)[name]?.disable?.();
		}
		map.getCanvas().style.cursor = "default";
		// Atmosphere, not inventory: the catalogue recedes so the page stays the subject. The
		// one selected property keeps its full weight, so the connector has a clear anchor.
		const soften = () => {
			const chosen = ["any", ["boolean", ["feature-state", "selected"], false], ["==", ["get", "focused"], 1]];
			map.setPaintProperty("listing-cluster", "circle-opacity", 0.3);
			map.setPaintProperty("listing-cluster-count", "text-opacity", 0.72);
			// The homes around the one being read are part of the picture, not inventory: the
			// ones that state a price read a little stronger than the rest.
			map.setPaintProperty("listing-dot", "circle-opacity", ["case", chosen, 0.95, ["==", ["get", "near"], 1], 0.8, 0.5]);
			map.setPaintProperty("listing-dot", "circle-stroke-width", ["case", chosen, 1.8, ["==", ["get", "near"], 1], 1.4, 1]);
			map.setPaintProperty("listing-halo", "circle-opacity", ["case", chosen, 0.3, 0.12]);
		};
		if (map.isStyleLoaded()) soften();
		else map.once("style.load", soften);
		const ease = (t: number) => 1 - Math.pow(1 - t, 3);
		// Cinematic, not a ride: one continuous ease between two honest framings. The
		// transition's character is the small pitch/bearing difference between levels, never
		// an overshoot or a detour around the place.
		const glide = (t: number) => t * t * (3 - 2 * t);
		// The content column sits left of centre on wide screens; the ground answers in the space beside it.
		const padding = () => {
			const width = window.innerWidth;
			if (width < 900) return { top: 24, right: 24, bottom: 24, left: 24 };
			return { top: 48, right: Math.round(width * 0.08), bottom: 48, left: Math.round(width * 0.34) };
		};
		root.addEventListener("atlas:background-focus", (event: any) => {
			const detail = event.detail ?? {};
			const duration = reduced ? 0 : Math.max(0, Number(detail.duration ?? 900));
			// A padding larger than the canvas cannot be fitted. Clamp it to the space that
			// actually exists so a selection never silently fails to frame.
			const raw = detail.padding ?? padding();
			const canvas = map.getCanvas();
			const width = canvas.clientWidth || window.innerWidth;
			const height = canvas.clientHeight || window.innerHeight;
			const hmax = Math.round(width * 0.45);
			const vmax = Math.round(height * 0.45);
			const pad = {
				top: Math.min(Math.max(0, Math.round(Number(raw.top) || 0)), vmax),
				right: Math.min(Math.max(0, Math.round(Number(raw.right) || 0)), hmax),
				bottom: Math.min(Math.max(0, Math.round(Number(raw.bottom) || 0)), vmax),
				left: Math.min(Math.max(0, Math.round(Number(raw.left) || 0)), hmax),
			};
			const easing = detail.choreography && !reduced ? glide : ease;
			// The camera announces its own settlement, so overlays follow the frame the reader
			// is looking at rather than a guessed delay. A fallback keeps a still map honest.
			let settleTimer = 0;
			const settled = () => {
				map.off("moveend", settled);
				clearTimeout(settleTimer);
				window.dispatchEvent(new CustomEvent("atlas:camera-settled"));
			};
			const settle = () => {
				clearTimeout(settleTimer);
				map.once("moveend", settled);
				settleTimer = window.setTimeout(settled, duration + 700);
			};
			if (detail.bounds) {
				const pitch = Number(detail.pitch ?? 44);
				const bearing = Number(detail.bearing ?? 0);
				// Pitch and bearing are part of the fit: a flat fit followed by a tilt drops the
				// subject out of the visible band.
				const camera = map.cameraForBounds(detail.bounds, { padding: pad, maxZoom: detail.zoom ?? 13.2, pitch, bearing });
				if (!camera) {
					// Still no honest fit: frame the bounds without padding rather than leave the
					// reader looking at the coast after choosing a place.
					settle();
					map.fitBounds(detail.bounds, { maxZoom: detail.zoom ?? 13.2, duration, easing });
					return;
				}
				const target = {
					center: camera.center,
					zoom: camera.zoom,
					pitch,
					bearing: camera.bearing ?? bearing,
					padding: pad,
				};
				settle();
				if (duration === 0) map.jumpTo(target);
				else map.easeTo({ ...target, duration, easing });
				return;
			}
			if (!Array.isArray(detail.center)) return;
			const target = {
				center: detail.center as [number, number],
				zoom: Number(detail.zoom ?? 11.6),
				pitch: Number(detail.pitch ?? 44),
				bearing: Number(detail.bearing ?? 0),
				padding: pad,
			};
			settle();
			if (duration === 0) map.jumpTo(target);
			else map.easeTo({ ...target, duration, easing });
		});
		// One ripple when the reading moves to another home: a two-second placement cue, not a
		// loop. Reduced motion gets the coral pin and no movement at all.
		let rippleFrame = 0;
		let lastSelected: string | null = null;
		// A price label cut by the map's edge reads as a broken number. Each one is measured
	// against the ground the page actually shows (the band on a phone, the whole figure
	// elsewhere); a label that would not fit keeps its dot and says nothing.
	let nearLabels: { id: number; lng: number; lat: number }[] = [];
	const labelEdges = new Map<number, boolean>();
	let edgeFrame = 0;
	const markLabelEdges = () => {
		edgeFrame = 0;
		const canvas = map.getCanvas().getBoundingClientRect();
		let area = { x: 0, y: 0, width: canvas.width, height: canvas.height };
		if (phone) {
			const band = document.querySelector("[data-stage-band]");
			if (band) {
				const rect = band.getBoundingClientRect();
				area = { x: 0, y: rect.top - canvas.top, width: rect.width, height: rect.height };
			}
		}
		const margin = 58;
		for (const label of nearLabels) {
			const point = map.project([label.lng, label.lat]);
			const cut =
				point.x < margin ||
				point.x > area.width - margin ||
				point.y < area.y + 8 ||
				point.y > area.y + area.height - 26;
			if (labelEdges.get(label.id) === cut) continue;
			labelEdges.set(label.id, cut);
			map.setFeatureState({ source: "listings", id: label.id }, { edge: cut });
		}
	};
	const scheduleLabelEdges = () => {
		if (edgeFrame) return;
		edgeFrame = requestAnimationFrame(markLabelEdges);
	};
	map.on("move", scheduleLabelEdges);
	map.on("resize", scheduleLabelEdges);

	const ripple = () => {
			if (reduced) return;
			cancelAnimationFrame(rippleFrame);
			const start = performance.now();
			const step = (now: number) => {
				const t = Math.min(1, (now - start) / 900);
				const eased = 1 - Math.pow(1 - t, 2);
				map.setPaintProperty("listing-ripple", "circle-radius", 12 + eased * 30);
				map.setPaintProperty("listing-ripple", "circle-opacity", 0.3 * (1 - eased));
				if (t < 1) rippleFrame = requestAnimationFrame(step);
			};
			rippleFrame = requestAnimationFrame(step);
		};
		const stopRipple = () => {
			cancelAnimationFrame(rippleFrame);
			if (map.getLayer("listing-ripple")) map.setPaintProperty("listing-ripple", "circle-opacity", 0);
			if (map.getLayer("listing-grow")) map.setPaintProperty("listing-grow", "circle-opacity", 0);
		};
		root.addEventListener("atlas:background-scope", (event: any) => {
			const allowed = event.detail?.slugs ? new Set<string>(event.detail.slugs) : null;
			const town = event.detail?.town ?? null;
			const neighbourhood = event.detail?.neighbourhood ?? null;
			const selected = event.detail?.selected ?? null;
			const data = listingsGeoJson(payload);
			data.features = data.features.filter(
				(feature) =>
					(!allowed || allowed.has(feature.properties.slug)) &&
					(!town || feature.properties.town === town) &&
					(!neighbourhood || feature.properties.neighbourhood === neighbourhood),
			);
			nearLabels = focusSelection(data.features, selected);
			map.getSource("listings")?.setData(data);
			scheduleLabelEdges();
			if (selected && selected !== lastSelected) ripple();
			if (!selected) stopRipple();
			lastSelected = selected;
			hideInfo();
		});
		// The places around the selected property. They arrive only after a selection and are
		// cleared when it closes; the property itself stays the one coral anchor.
		let poiIds: number[] = [];
		const setPoiFocus = (id: number | null) => {
			const source = map.getSource("pois") as any;
			if (!source) return;
			for (const known of poiIds) {
				try {
					map.setFeatureState({ source: "pois", id: known }, { focused: known === id });
				} catch {
					// the source was replaced under us; the next payload restores the states
				}
			}
		};
		root.addEventListener("atlas:nearby-pois", (event: any) => {
			const points: any[] = Array.isArray(event.detail?.points) ? event.detail.points : [];
			const source = map.getSource("pois") as any;
			if (!source) return;
			const colourOf = (category: string) => {
				let hash = 0;
				for (let i = 0; i < category.length; i += 1) hash = (hash * 31 + category.charCodeAt(i)) % 9973;
				return POI_COLORS[hash % POI_COLORS.length];
			};
			const placed = points.filter((point) => typeof point.lng === "number" && typeof point.lat === "number");
			poiIds = placed.map((point) => Number(point.id));
			source.setData({
				type: "FeatureCollection",
				features: placed.map((point) => ({
					type: "Feature",
					id: Number(point.id),
					properties: {
						index: Number(point.id),
						text: point.mapText ?? point.name ?? point.categoryLabel ?? "Place",
						category: point.category ?? "other",
						color: colourOf(String(point.category ?? "other")),
						well: 0,
					},
					geometry: { type: "Point", coordinates: [point.lng, point.lat] },
				})),
			});
			setPoiFocus(null);
		});
		// Choosing a nearby row is a local emphasis, not a camera move: the place the reader is
		// looking at is already on screen, and moving the map would undo the comparison.
		root.addEventListener("atlas:poi-focus", (event: any) => {
			const id = event.detail?.id;
			setPoiFocus(typeof id === "number" && Number.isFinite(id) ? id : null);
		});
		// One restrained connector, drawn from the selected content to the pin the map is
		// actually showing. It is decoration: no pointer events, no accessibility tree.
		let connectorSvg: SVGSVGElement | null = null;
		let connector: { slug: string; x: number; y: number; reveal: boolean } | null = null;
		let connectorFrame = 0;
		const hideConnector = () => {
			if (connectorSvg) connectorSvg.innerHTML = "";
		};
		const drawConnector = () => {
			connectorFrame = 0;
			if (!connector || !connector.reveal) {
				hideConnector();
				return;
			}
			const index = payload.points.findIndex((point) => point[3] === connector!.slug);
			if (index < 0) {
				hideConnector();
				return;
			}
			const point = payload.points[index];
			const projected = map.project([point[0], point[1]]);
			const mountRect = mount.getBoundingClientRect();
			const shellRect = shell.getBoundingClientRect();
			const px = mountRect.left - shellRect.left + projected.x;
			const py = mountRect.top - shellRect.top + projected.y;
			const ax = connector.x - shellRect.left;
			const ay = connector.y - shellRect.top;
			const inside = projected.x >= 0 && projected.y >= 0 && projected.x <= mount.clientWidth && projected.y <= mount.clientHeight;
			if (!inside || ax < 0 || ay < 0 || px < 0 || py < 0) {
				hideConnector();
				return;
			}
			if (!connectorSvg) {
				connectorSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
				connectorSvg.setAttribute("class", "ca-connector");
				connectorSvg.setAttribute("aria-hidden", "true");
				connectorSvg.setAttribute("focusable", "false");
				shell.append(connectorSvg);
			}
			connectorSvg.setAttribute("viewBox", `0 0 ${shell.clientWidth} ${shell.clientHeight}`);
			const bend = Math.max(16, Math.min(54, Math.abs(px - ax) * 0.26));
			const cx = ax + (px - ax) * 0.5;
			const cy = ay + (py - ay) * 0.5 - bend * 0.45;
			connectorSvg.innerHTML = `<path d="M ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${px.toFixed(1)} ${py.toFixed(1)}" /><circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.5" />`;
		};
		const scheduleConnector = () => {
			if (connectorFrame) return;
			connectorFrame = requestAnimationFrame(drawConnector);
		};
		map.on("move", scheduleConnector);
		map.on("resize", scheduleConnector);
		root.addEventListener("atlas:connector", (event: any) => {
			const detail = event.detail ?? {};
			if (!detail.slug || !detail.anchor) {
				connector = null;
				hideConnector();
				return;
			}
			connector = { slug: String(detail.slug), x: Number(detail.anchor.x), y: Number(detail.anchor.y), reveal: detail.reveal !== false };
			scheduleConnector();
		});
		document.addEventListener("astro:before-swap", () => map.remove(), { once: true });
	}

	// Resolves when the style is parsed and the camera has been applied. The still stays on
	// screen until the useful-geography check reveals the canvas; commands are valid before
	// that because the map is real, only covered.
	await readyPromise;
}

/**
 * Turn the still into the live map. Resolves once the map can be commanded (its style is
 * parsed and the camera applied); the still stays underneath until useful geography is
 * painted, and stays for good if the map cannot start.
 */
export function activateMap(root: HTMLElement): Promise<void> {
	// The workspace keeps one map for the whole visit: a city change reaches the live instance
	// through `atlas:workspace-city`, so a second call must never build a second map.
	if ((root as any).__atlasActivated) return Promise.resolve();
	const raw = root.querySelector("[data-map-data]")?.textContent;
	if (!raw) return Promise.reject(new Error("no map payload"));
	let payload: MapPayload;
	try {
		payload = JSON.parse(raw);
	} catch {
		return Promise.reject(new Error("bad map payload"));
	}
	(root as any).__atlasActivated = true;
	return boot(root, payload).catch((error) => {
		(root as any).__atlasActivated = false;
		throw error;
	});
}
