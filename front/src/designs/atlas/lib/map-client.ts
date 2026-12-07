/**
 * The live map: a dot-matrix ground, a building-height wireframe, and one light filament per
 * listing. It loads after the page has painted and only when the map is near the viewport;
 * the canvas in `components/Map.astro` is the first paint.
 *
 * The ground is drawn from the vector tiles as patterns of dots (land, sea, jungle, sand),
 * not as filled polygons, and the whole canvas is masked into the page with a radial fog so
 * the tile extract never shows an edge. The coast stays as a hairline.
 */
import { parseTimeParam, skyFor, sunFor, type Sky, type SkyState } from "./sun";
import type { SeaState } from "./sea";
import { MAP_BASE } from "./map-assets";
import { formatHash, formatLike, nextReadout, parseHash, READOUTS, seaBand, tickValue, type Readout } from "./instrument";

type Town = { name: string; lng: number; lat: number; n: number };
type MapPayload = {
	id: string;
	locale: "en" | "es";
	mode: "home" | "listings" | "town" | "listing";
	center: [number, number] | null;
	zoom: number | null;
	points: [number, number, number | null, string, string, string, string, number][];
	towns: Town[];
	homeTown: Town | null;
	tour: {
		slug: string; href: string; name: string; town: string; price: string | null; priceCurrency: string | null;
		state: string; stateLabel: string; stateNote: string | null; source: string | null; perArea: string | null; perAreaShort: string | null; perAreaTitle: string | null;
		beds: string | null; delivery: string | null; effect: string | null;
		beach: string | null; beachSource: string | null; cenote: string | null; cenoteSource: string | null; signal: string | null; lng: number; lat: number;
		beachPoint: { lng: number; lat: number; label: string } | null;
		cenotePoint: { lng: number; lat: number; label: string } | null;
	}[];
	fxFresh: boolean;
	poiUrl: string | null;
	attribution: string;
	sky: Sky | null;
	skyCenter: [number, number] | null;
	debugTime: string | null;
	debugSea: string | null;
	sunPlace: string;
	sea: SeaState;
	seaAttribution: string | null;
	skyLabels: Record<SkyState, string>;
	explorer: {
		city: { slug: string; center: [number, number] | null; bounds: [[number, number], [number, number]] | null } | null;
		dev: [number, number] | null;
		devSlug: string | null;
		pois: { lng: number; lat: number; label: string }[];
	} | null;
};

const PALETTE = {
	ivory: "#f6f1e7",
	land: "#efe7d7",
	water: "#cfe8e3",
	ink: "#141413",
	coral: "#d97757",
};

const POI_COLORS = ["#d97757", "#b98a5e", "#8a6a9a", "#d9b36a", "#4f8f8a", "#7d8f5a", "#b05a5a", "#8a5a5a", "#6a7f9a", "#5f7f6a", "#7a7a7a", "#9a8a5a"];

let maplibrePromise: Promise<any> | null = null;

function loadMapLibre(): Promise<any> {
	if ((window as any).maplibregl) return Promise.resolve((window as any).maplibregl);
	if (maplibrePromise) return maplibrePromise;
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
		script.onload = () => resolve((window as any).maplibregl);
		script.onerror = () => reject(new Error("maplibre failed"));
		document.head.append(script);
	});
	return maplibrePromise;
}

const colorCache = new Map<string, string>();
const rgba = (hex: string, alpha: number) => {
	const key = `${hex}${alpha}`;
	const cached = colorCache.get(key);
	if (cached) return cached;
	const value = parseInt(hex.slice(1), 16);
	const string = `rgba(${(value >> 16) & 255},${(value >> 8) & 255},${value & 255},${alpha})`;
	colorCache.set(key, string);
	return string;
};

/**
 * A tile of the field's own colour with a darker dot: the dots are texture on the sea,
 * jungle and land, never a grey veil over a transparent fill.
 */
function dotPattern(background: string, dot: string, size: number, radius: number, dx = 0, dy = 0): ImageData {
	const canvas = document.createElement("canvas");
	canvas.width = size;
	canvas.height = size;
	const context = canvas.getContext("2d")!;
	context.fillStyle = background;
	context.fillRect(0, 0, size, size);
	context.fillStyle = dot;
	// Draw the dot and its wrapped copies, so a phase offset never pops at the tile edge.
	for (const ox of [-size, 0, size]) {
		for (const oy of [-size, 0, size]) {
			context.beginPath();
			context.arc(size / 2 + dx + ox, size / 2 + dy + oy, radius, 0, Math.PI * 2);
			context.fill();
		}
	}
	return context.getImageData(0, 0, size, size);
}

const DAY_SKY = skyFor({ azimuth: 210, altitude: 45, hourAngle: 0, state: "day", localTime: "", iso: "" });

function styleFor(payload: MapPayload, phone: boolean, sky: Sky | null) {
	const palette = sky ?? payload.sky ?? DAY_SKY;
	const ground = palette.ground;
	const mono = ["costa-mono"];
	const waterFilter = ["in", ["get", "kind"], ["literal", ["water", "ocean", "lake", "river", "stream", "strait", "bay", "lagoon"]]];
	const coastFilter = ["in", ["get", "kind"], ["literal", ["ocean", "bay", "strait", "lagoon"]]];
	const style: any = {
		version: 8,
		name: "Atlas sky",
		glyphs: `${MAP_BASE}glyphs/{fontstack}/{range}.pbf`,
		// The real sun: its azimuth and altitude set the light's direction, colour and
		// intensity, so the extrusion faces shade as they would at that hour.
		light: { anchor: "viewport", ...palette.light },
		sources: {
			basemap: { type: "vector", url: `pmtiles://${MAP_BASE}basemap.pmtiles`, attribution: "© OpenStreetMap · Protomaps" },
			heights: { type: "vector", url: `pmtiles://${MAP_BASE}heights.pmtiles` },
			pois: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
		},
		layers: [
			{ id: "bg", type: "background", paint: { "background-color": ground.bg } },
			// The ground: real fields first, then their dot textures on top.
			{ id: "earth", type: "fill", source: "basemap", "source-layer": "earth", paint: { "fill-color": ground.earth, "fill-opacity": 1 } },
			{
				id: "vegetation",
				type: "fill",
				source: "basemap",
				"source-layer": "landuse",
				filter: ["in", ["get", "kind"], ["literal", ["forest", "wood", "scrub", "nature_reserve", "national_park", "park", "garden", "recreation_ground", "grassland", "grass", "golf_course", "wetland", "marsh", "swamp"]]],
				paint: { "fill-color": ground.vegetation, "fill-opacity": 1 },
			},
			{ id: "beach", type: "fill", source: "basemap", "source-layer": "landuse", filter: ["in", ["get", "kind"], ["literal", ["beach", "sand"]]], paint: { "fill-color": ground.beach, "fill-opacity": 1 } },
			// A time-of-day tint over the land, below the roads and the buildings.
			{ id: "ground-tint", type: "fill", source: "basemap", "source-layer": "earth", paint: { "fill-color": ground.tintLand, "fill-opacity": ground.tintOpacity } },
			{
				id: "water",
				type: "fill",
				source: "basemap",
				"source-layer": "water",
				filter: waterFilter,
				paint: { "fill-color": ground.water, "fill-opacity": 1 },
			},
			// The sea tint, under the shallow band and the coast hairline.
			{ id: "water-tint", type: "fill", source: "basemap", "source-layer": "water", filter: waterFilter, paint: { "fill-color": ground.tintWater, "fill-opacity": ground.tintOpacity } },
			{
				// A pale shallow band along the coast: two tones of sea, no bathymetry needed.
				id: "shallow",
				type: "line",
				source: "basemap",
				"source-layer": "water",
				filter: coastFilter,
				paint: {
					"line-color": ground.shallow,
					"line-width": ["interpolate", ["linear"], ["zoom"], 8, 8, 12, 16, 15, 36],
					"line-blur": ["interpolate", ["linear"], ["zoom"], 8, 4, 15, 24],
					"line-opacity": 0.7,
				},
			},
			{
				// The warm sand band where land meets sea.
				id: "sand-band",
				type: "line",
				source: "basemap",
				"source-layer": "water",
				filter: coastFilter,
				paint: { "line-color": ground.sand, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 2, 12, 4, 15, 8], "line-opacity": 0.9 },
			},
			{
				// A soft surf glow on the sea side of the coast.
				id: "surf",
				type: "line",
				source: "basemap",
				"source-layer": "water",
				filter: coastFilter,
				paint: { "line-color": ground.surf, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1.5, 12, 2.5, 15, 5], "line-blur": ["interpolate", ["linear"], ["zoom"], 8, 1.5, 15, 3], "line-opacity": 0.8 },
			},
			{
				// The coastline: a crisp hairline on top of the surf.
				id: "coast",
				type: "line",
				source: "basemap",
				"source-layer": "water",
				filter: coastFilter,
				paint: { "line-color": ground.coast, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 12, 0.8, 16, 1.2] },
			},
			{
				id: "roads-path",
				type: "line",
				source: "basemap",
				"source-layer": "roads",
				filter: ["==", ["get", "kind"], "path"],
				minzoom: 12.5,
				paint: { "line-color": ground.road, "line-width": ["interpolate", ["linear"], ["zoom"], 12.5, 0.3, 16, 0.7] },
			},
			{
				id: "roads-minor",
				type: "line",
				source: "basemap",
				"source-layer": "roads",
				filter: ["in", ["get", "kind"], ["literal", ["minor_road", "rail"]]],
				paint: { "line-color": ground.road, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.3, 13, 0.6, 16, 1.1] },
			},
			{
				id: "roads-major",
				type: "line",
				source: "basemap",
				"source-layer": "roads",
				filter: ["in", ["get", "kind"], ["literal", ["major_road", "highway"]]],
				paint: { "line-color": ground.road, "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.4, 11, 0.8, 16, 1.8] },
			},
			{
				// A thin edge on the footprints; ivory at night, ink by day.
				id: "heights-line",
				type: "line",
				source: "heights",
				"source-layer": "buildings",
				minzoom: 13.6,
				paint: { "line-color": ground.edge, "line-width": ["interpolate", ["linear"], ["zoom"], 13.6, 0.4, 16, 0.75] },
			},
			{
				id: "heights-3d",
				type: "fill-extrusion",
				source: "heights",
				"source-layer": "buildings",
				minzoom: 13.2,
				paint: {
					// Ivory walls, a touch warmer with height; the light shades the faces.
					"fill-extrusion-color": ground.walls,
					"fill-extrusion-height": ["coalesce", ["get", "height"], 6],
					"fill-extrusion-opacity": 1,
					"fill-extrusion-vertical-gradient": true,
				},
			},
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
					"text-padding": 6,
				},
				paint: { "text-color": ground.label, "text-halo-color": ground.labelHalo, "text-halo-width": 1.4 },
			},
			{
				id: "pois",
				type: "circle",
				source: "pois",
				paint: {
					"circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 2.2, 14, 3.4, 17, 4.6],
					"circle-color": ["get", "color"],
					"circle-opacity": 0.85,
					"circle-stroke-width": ["case", ["==", ["get", "well"], 1], 1, 0],
					"circle-stroke-color": ground.poiStroke,
				},
			},
		],
	};
	if (phone) {
		// The phone keeps the solid volumes; the ink edge line is the part dropped for FPS.
		style.layers = style.layers.filter((layer: any) => layer.id !== "heights-line");
	}
	return style;
}

function cameraFor(payload: MapPayload, phone: boolean) {
	const home = payload.homeTown ?? payload.towns[0] ?? null;
	if (payload.explorer) {
		if (payload.explorer.dev) return { center: payload.explorer.dev, zoom: phone ? 14.4 : 15, pitch: phone ? 64 : 70, bearing: -12 };
		if (payload.explorer.city?.center) return { center: payload.explorer.city.center, zoom: phone ? 12.6 : 13, pitch: phone ? 60 : 66, bearing: -12 };
		return { center: (home ? [home.lng - 0.06, home.lat - 0.08] : [-87.35, 20.24]) as [number, number], zoom: 9.4, pitch: phone ? 60 : 57, bearing: -18 };
	}
	// The opening overview: the whole Riviera, where the globe projection is visible.
	if (payload.zoom !== null && payload.zoom <= 10) {
		return { center: (payload.center ?? (home ? [home.lng, home.lat] : [-87.35, 20.24])) as [number, number], zoom: payload.zoom, pitch: 0, bearing: 0 };
	}
	if (payload.mode === "home" && payload.tour.length) {
		const stop = payload.tour[0]!;
		return { center: [stop.lng, stop.lat] as [number, number], zoom: phone ? 13.8 : 14.2, pitch: phone ? 66 : 70, bearing: -12 };
	}
	if (payload.mode === "home" && home) {
		return { center: [home.lng, home.lat] as [number, number], zoom: phone ? 13.7 : 14.2, pitch: phone ? 66 : 70, bearing: -18 };
	}
	if (payload.mode === "listing" && payload.center) {
		return { center: payload.center, zoom: payload.zoom ?? 14.6, pitch: phone ? 64 : 68, bearing: -12 };
	}
	if (payload.mode === "town" && home) {
		// The town, at a scale where the buildings read; the whole municipality is the inset.
		return { center: [home.lng, home.lat] as [number, number], zoom: phone ? 13.2 : 13.7, pitch: phone ? 64 : 68, bearing: -14 };
	}
	return { center: payload.center ?? [-87.35, 20.24], zoom: payload.zoom ?? 13.6, pitch: phone ? 64 : 68, bearing: -14 };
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

async function boot(root: HTMLElement, payload: MapPayload) {
	const maplibregl = await loadMapLibre();
	if (!maplibregl) return;
	const mount = root.querySelector<HTMLElement>("[data-map-mount]");
	if (!mount) return;
	const beamLayer = root.querySelector<HTMLElement>(".ca-map__beams-layer");
	const info = root.querySelector<HTMLAnchorElement>("[data-map-info]");
	const infoTown = root.querySelector<HTMLElement>("[data-map-info-town]");
	const infoName = root.querySelector<HTMLElement>("[data-map-info-name]");
	const infoPrice = root.querySelector<HTMLElement>("[data-map-info-price]");
	const readoutEl = root.querySelector<HTMLElement>("[data-map-readout]");
	const inset = root.querySelector<HTMLCanvasElement>("[data-map-inset]");
	const phone = matchMedia("(max-width: 720px)").matches;
	const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
	const saveData = Boolean((navigator as any).connection?.saveData);
	// A low-end phone keeps the ground and the camera, and drops the per-frame overlay work.
	const lowEnd = !reduced && ((navigator as any).hardwareConcurrency ?? 8) <= 4 || ((navigator as any).deviceMemory ?? 8) <= 4;
	const camera = cameraFor(payload, phone);
	const sunAt = (date: Date) => (payload.skyCenter ? sunFor({ lat: payload.skyCenter[1], lng: payload.skyCenter[0] }, date) : null);
	const at = parseTimeParam(payload.debugTime) ?? new Date();
	const initialSun = sunAt(at);
	let sky: Sky = initialSun ? skyFor(initialSun, payload.locale) : (payload.sky ?? DAY_SKY);
	const sea = payload.sea;
	// A lagoon has no wave model: keep its pattern calm and still.
	const seaAnimated = !reduced && !saveData && sea.sourceKind !== "lagoon";
	const seaRadius = () => 0.8 + Math.min(sea.waveHeight, 4) * 0.45;
	let seaUpdates = 0;
	let seaVisible = true;

	const map = new maplibregl.Map({
		container: mount,
		style: styleFor(payload, phone, sky),
		attributionControl: false,
		dragRotate: false,
		touchPitch: false,
		maxZoom: 17,
		minZoom: 2,
		maxPitch: 85,
		antialias: !phone,
		...(phone ? { pixelRatio: Math.min(window.devicePixelRatio || 1, 1.5) } : {}),
		center: camera.center,
		zoom: camera.zoom,
		pitch: camera.pitch,
		bearing: camera.bearing,
	});
	map.on("error", (event: any) => console.warn("[atlas] map error", event?.error?.message ?? event));

	// ---------- beams: a filament per price, drawn in screen space ----------
	const beams = document.createElement("canvas");
	beams.className = "ca-map__beams";
	beams.setAttribute("aria-hidden", "true");
	(beamLayer ?? root).append(beams);
	const context = beams.getContext("2d");
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	const prices = payload.points.map((point) => point[2]).filter((value): value is number => value !== null);
	const sorted = [...prices].sort((a, b) => b - a);
	const coralFrom = sorted.length ? sorted[Math.max(0, Math.floor(sorted.length * 0.1) - 1)]! : Infinity;
	const maxLog = prices.length ? Math.log10(Math.max(...prices, 10)) : 1;
	const minLog = prices.length ? Math.log10(Math.max(Math.min(...prices), 10)) : 1;
	let projected: { x: number; y: number; point: MapPayload["points"][number]; height: number }[] = [];
	let beamCount = 0;
	let coralCount = 0;
	let placesHidden = false;
	let activeSlug: string | null = null;
	let activeStop: MapPayload["tour"][number] | null = null;
	let readout: Readout | null = null;
	let beamScale = 1;
	let moving = false;
	let flying = false;
	let lastBeams = 0;

	const drawBeams = () => {
		if (!context) return;
		(window as any).__atlasFrames = ((window as any).__atlasFrames ?? 0) + 1;
		const width = root.clientWidth;
		const height = root.clientHeight;
		if (!width || !height) return;
		beams.width = Math.round(width * dpr);
		beams.height = Math.round(height * dpr);
		beams.style.width = `${width}px`;
		beams.style.height = `${height}px`;
		context.setTransform(dpr, 0, 0, dpr, 0, 0);
		context.clearRect(0, 0, width, height);
		projected = [];
		beamCount = 0;
		coralCount = 0;

		// Zoomed out: one tick per town cluster, not 300 filaments piling up.
		if (map.getZoom() < 10.5) {
			// The cluster labels replace the basemap's place labels at the overview. Only
			// change the layer when it changes: setting the same value still repaints.
			if (map.getLayer("places") && !placesHidden) {
				map.setLayoutProperty("places", "visibility", "none");
				placesHidden = true;
			}
			const labelBoxes: { text: string; x: number; y: number; w: number }[] = [];
			for (const town of payload.towns) {
				const screen = map.project([town.lng, town.lat]);
				if (screen.x < -60 || screen.x > width + 60 || screen.y < -40 || screen.y > height + 40) continue;
				context.strokeStyle = rgba(sky.beams.ink, 0.7);
				context.lineWidth = 1.2;
				context.beginPath();
				context.moveTo(screen.x, screen.y);
				context.lineTo(screen.x, screen.y - 14);
				context.stroke();
				context.beginPath();
				context.arc(screen.x, screen.y, 2.4, 0, Math.PI * 2);
				context.fillStyle = rgba(sky.beams.ink, 0.8);
				context.fill();
				context.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
				context.fillStyle = rgba(sky.beams.ink, 0.7);
				const text = `${town.name.toUpperCase()} ${town.n}`;
				const textWidth = context.measureText(text).width;
				const safeRight = width - 230;
				let lx = screen.x + 6;
				if (lx + textWidth > safeRight) lx = screen.x - 6 - textWidth;
				if (lx < 430) continue;
				context.fillText(text, lx, screen.y - 12);
				labelBoxes.push({ text, x: Math.round(lx), y: Math.round(screen.y - 22), w: Math.ceil(textWidth) });
			}
			(window as any).__atlasBeams = { count: payload.towns.length, coral: 0, hollow: 0, aggregated: true, labels: labelBoxes };
			return;
		}

		if (map.getLayer("places") && placesHidden) {
			map.setLayoutProperty("places", "visibility", "visible");
			placesHidden = false;
		}
		// The top tenth of what is actually in view, so each town shows its own crest.
		const inView: { x: number; y: number; point: MapPayload["points"][number] }[] = [];
		for (const point of payload.points) {
			const screen = map.project([point[0], point[1]]);
			if (screen.x < -40 || screen.x > width + 40 || screen.y < -40 || screen.y > height + 80) continue;
			inView.push({ x: screen.x, y: screen.y, point });
		}
		const visiblePrices = inView
			.filter((item) => item.point[2] !== null)
			.map((item) => item.point[2]!)
			.sort((a, b) => b - a);
		const viewCoralFrom = visiblePrices.length ? visiblePrices[Math.max(0, Math.floor(visiblePrices.length * 0.1) - 1)]! : Infinity;
		const tallest = height * 0.4;
		const widget = root.querySelector<HTMLElement>("[data-tour-widget]");
		const rootRect = root.getBoundingClientRect();
		const widgetRect = widget ? widget.getBoundingClientRect() : null;

		// The city view declutters: the highest-priced 20, never within 6 px of each other.
		const declutter = Boolean(payload.explorer && !payload.explorer.dev && map.getZoom() < 14.5);
		const ordered = declutter ? [...inView].sort((a, b) => (b.point[2] ?? -1) - (a.point[2] ?? -1)) : inView;
		const drawn: { x: number; y: number }[] = [];
		for (const item of ordered) {
			if (declutter) {
				if (drawn.length >= 20) break;
				if (drawn.some((other) => Math.hypot(other.x - item.x, other.y - item.y) < 6)) continue;
				drawn.push({ x: item.x, y: item.y });
			}
			const { x: px, y: py, point } = item;
			if (point[2] === null) {
				const activeNull = activeSlug !== null && point[3] === activeSlug;
				context.strokeStyle = activeNull ? rgba(sky.beams.coral, 0.95) : rgba(sky.beams.ink, 0.6);
				context.lineWidth = activeNull ? 2 : 1;
				context.beginPath();
				context.arc(px, py, activeNull ? 8 : 4, 0, Math.PI * 2);
				context.stroke();
				if (activeNull) {
					context.strokeStyle = "rgba(255,255,255,0.9)";
					context.lineWidth = 1;
					context.beginPath();
					context.arc(px, py, 12, 0, Math.PI * 2);
					context.stroke();
				}
				projected.push({ x: px, y: py, point, height: 0 });
				continue;
			}
			const norm = (Math.log10(Math.max(point[2], 10)) - minLog) / (maxLog - minLog || 1);
			const active = activeSlug !== null && point[3] === activeSlug;
			const beam = (18 + norm * tallest) * (active ? 1.3 : 1) * beamScale;
			const coral = point[2] >= viewCoralFrom;
			const color = active ? sky.beams.coral : coral ? sky.beams.coral : sky.beams.ink;
			const dim = activeSlug !== null && !active;
			beamCount += 1;
			if (coral || active) coralCount += 1;

			// a thin leader from the active beam to the widget edge
			if (active && widgetRect) {
				const tx = Math.max(widgetRect.left - rootRect.left, Math.min(px, widgetRect.right - rootRect.left));
				const ty = Math.max(widgetRect.top - rootRect.top, Math.min(py, widgetRect.bottom - rootRect.top));
				context.save();
				context.strokeStyle = rgba(sky.beams.ink, 0.32);
				context.lineWidth = 0.7;
				context.setLineDash([2, 4]);
				context.beginPath();
				context.moveTo(px, py);
				context.lineTo(tx, ty);
				context.stroke();
				context.restore();
			}

			// The ground ring: one thin coral ring for the current development, ink for the rest.
			context.strokeStyle = active ? rgba(sky.beams.coral, 0.95) : rgba(color, dim ? 0.3 : 0.55);
			context.lineWidth = active ? 1.6 : 1;
			context.beginPath();
			context.arc(px, py, active ? 8 : coral ? 4.5 : 3.6, 0, Math.PI * 2);
			context.stroke();

			// the filament: a hairline that fades upward
			const filament = context.createLinearGradient(px, py, px, py - beam);
			filament.addColorStop(0, rgba(color, (active ? 1 : coral ? (dim ? 0.45 : 0.95) : dim ? 0.4 : 0.8) * Math.min(sky.beams.glow, 1.3)));
			filament.addColorStop(1, rgba(color, 0));
			context.strokeStyle = filament;
			context.lineWidth = (active ? 2.4 : coral ? 1.5 : 1) * Math.min(sky.beams.glow, 1.25);
			context.beginPath();
			context.moveTo(px, py);
			context.lineTo(px, py - beam);
			context.stroke();
			if (active) {
				context.strokeStyle = "rgba(255,255,255,0.7)";
				context.lineWidth = 0.8;
				context.beginPath();
				context.moveTo(px, py);
				context.lineTo(px, py - beam);
				context.stroke();
			}
			context.fillStyle = rgba(color, active ? 1 : coral ? 0.95 : dim ? 0.35 : 0.75);
			context.beginPath();
			context.arc(px, py - beam, coral ? 2 : 1.4, 0, Math.PI * 2);
			context.fill();
			projected.push({ x: px, y: py, point, height: beam });
		}
		(window as any).__atlasBeams = { count: beamCount, coral: coralCount, hollow: payload.points.filter((point) => point[2] === null).length, aggregated: false, active: activeSlug };
		drawHighlights(context, width, height);
	};

	/** The readout's own layer, drawn over the beams; static unless the readout animates. */
	const drawHighlights = (ctx: CanvasRenderingContext2D, width: number, height: number) => {
		if (!readout || !activeStop) return;
		const stop = activeStop;
		const from = map.project([stop.lng, stop.lat]);
		ctx.save();
		if (readout === "sun") {
			// A broad warm wash from the sun's side, then the needle: the ground reads as lit.
			const bearing = map.getBearing();
			const washAngle = ((sky.azimuth - bearing) * Math.PI) / 180;
			const wx = from.x + Math.sin(washAngle) * width;
			const wy = from.y - Math.cos(washAngle) * height;
			const wash = ctx.createLinearGradient(from.x, from.y, wx, wy);
			wash.addColorStop(0, "rgba(255, 236, 200, 0.30)");
			wash.addColorStop(1, "rgba(255, 236, 200, 0)");
			ctx.fillStyle = wash;
			ctx.fillRect(0, 0, width, height);
			const angle = ((sky.azimuth - bearing) * Math.PI) / 180;
			const length = Math.min(width, height) * 0.16;
			const x = from.x + Math.sin(angle) * length;
			const y = from.y - Math.cos(angle) * length;
			ctx.strokeStyle = rgba(sky.beams.ink, 0.75);
			ctx.lineWidth = 1;
			ctx.setLineDash([3, 4]);
			ctx.beginPath();
			ctx.moveTo(from.x, from.y);
			ctx.lineTo(x, y);
			ctx.stroke();
			ctx.setLineDash([]);
			ctx.beginPath();
			ctx.arc(x, y, 3, 0, Math.PI * 2);
			ctx.stroke();
			ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
			ctx.fillStyle = rgba(sky.beams.ink, 0.8);
			ctx.fillText(`${Math.round(sky.azimuth)}° · ${sky.localTime}`, x + 7, y + 3);
		}
		if (readout === "median") {
			const peers = payload.points.filter((point) => point[5] === stop.town && point[2] !== null);
			const prices = peers.map((point) => point[2]!).sort((a, b) => a - b);
			const medianPrice = prices.length ? prices[Math.floor(prices.length / 2)]! : null;
			for (const point of payload.points) {
				if (point[5] !== stop.town) continue;
				const screen = map.project([point[0], point[1]]);
				if (screen.x < 0 || screen.x > width || screen.y < 0 || screen.y > height) continue;
				ctx.strokeStyle = rgba(sky.beams.ink, 0.45);
				ctx.lineWidth = 0.8;
				ctx.beginPath();
				ctx.arc(screen.x, screen.y, 9, 0, Math.PI * 2);
				ctx.stroke();
			}
			if (medianPrice !== null) {
				const norm = (Math.log10(Math.max(medianPrice, 10)) - minLog) / (maxLog - minLog || 1);
				const tick = 18 + norm * (height * 0.4);
				ctx.strokeStyle = rgba(sky.beams.ink, 0.8);
				ctx.lineWidth = 1;
				ctx.beginPath();
				ctx.moveTo(from.x - 10, from.y - tick);
				ctx.lineTo(from.x + 10, from.y - tick);
				ctx.stroke();
				ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
				ctx.fillStyle = rgba(sky.beams.ink, 0.8);
				ctx.fillText("MEDIAN", from.x + 13, from.y - tick + 3);
			}
		}
		if (readout === "beach") {
			const targets = [stop.beachPoint, stop.cenotePoint].filter(Boolean) as { lng: number; lat: number; label: string }[];
			for (const target of targets) {
				const to = map.project([target.lng, target.lat]);
				ctx.strokeStyle = rgba(sky.beams.coral, 0.8);
				ctx.lineWidth = 1;
				ctx.setLineDash([2, 3]);
				ctx.beginPath();
				ctx.moveTo(from.x, from.y);
				ctx.quadraticCurveTo((from.x + to.x) / 2, Math.min(from.y, to.y) - 36, to.x, to.y);
				ctx.stroke();
				ctx.setLineDash([]);
				ctx.beginPath();
				ctx.arc(to.x, to.y, 3, 0, Math.PI * 2);
				ctx.stroke();
				ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
				ctx.fillStyle = rgba(sky.beams.ink, 0.85);
				ctx.fillText(target.label, to.x + 6, to.y + 3);
			}
		}
		if (readout === "fx") {
			ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
			ctx.fillStyle = rgba(sky.beams.ink, 0.85);
			for (const item of projected) {
				if (item.point[2] === null) continue;
				if (item.x < 40 || item.x > width - 40 || item.y < 60) continue;
				ctx.fillText(item.point[6], item.x + 5, item.y - item.height - 4);
			}
		}
		ctx.restore();
	};

	const nearest = (x: number, y: number) => {
		let best: { item: (typeof projected)[number]; distance: number } | null = null;
		for (const item of projected) {
			const withinX = Math.abs(item.x - x) <= 7;
			const withinY = y >= item.y - item.height - 10 && y <= item.y + 12;
			if (!withinX || !withinY) continue;
			const distance = Math.abs(item.x - x);
			if (!best || distance < best.distance) best = { item, distance };
		}
		return best?.item ?? null;
	};

	const showInfo = (item: (typeof projected)[number]) => {
		if (!info) return;
		if (infoTown) infoTown.textContent = item.point[5];
		if (infoName) infoName.textContent = item.point[4];
		if (infoPrice) infoPrice.textContent = item.point[6];
		info.href = `${payload.locale === "es" ? "/es" : ""}/listings/${item.point[3]}`;
		info.hidden = false;
	};
	const hideInfo = () => {
		if (info) info.hidden = true;
	};

	map.on("mousemove", (event: any) => {
		const hit = nearest(event.point.x, event.point.y);
		if (hit) {
			map.getCanvas().style.cursor = "pointer";
			showInfo(hit);
		} else {
			map.getCanvas().style.cursor = "";
			hideInfo();
		}
	});
	map.on("mouseout", hideInfo);
	map.on("click", (event: any) => {
		const hit = nearest(event.point.x, event.point.y);
		if (!hit) return;
		if (payload.explorer) {
			const base = payload.locale === "es" ? "/es" : "/";
			location.href = `${base}?dev=${encodeURIComponent(hit.point[3])}`;
			return;
		}
		showInfo(hit);
	});
	// Beams at 25 fps rather than every map frame: the camera can move faster than the
	// overlay needs to, and on a phone the canvas redraw is the expensive part.
	const drawBeamsThrottled = () => {
		if (flying) return;
		const now = performance.now();
		if (now - lastBeams < (lowEnd ? 90 : 40)) return;
		lastBeams = now;
		drawBeams();
	};
	map.on("render", () => { (window as any).__atlasRenders = ((window as any).__atlasRenders ?? 0) + 1; drawBeamsThrottled(); });
	map.on("resize", drawBeams);
	map.on("movestart", () => {
		moving = true;
		if (flying) {
			map.setLayoutProperty("heights-3d", "visibility", "none");
			if (map.getLayer("heights-line")) map.setLayoutProperty("heights-line", "visibility", "none");
		}
	});
	map.on("moveend", () => {
		moving = false;
		flying = false;
		map.setLayoutProperty("heights-3d", "visibility", "visible");
		if (map.getLayer("heights-line")) map.setLayoutProperty("heights-line", "visibility", "visible");
		drawBeams();
	});

	// ---------- the coast inset ----------
	const drawInset = () => {
		if (!inset || !payload.towns.length) return;
		const ctx = inset.getContext("2d");
		if (!ctx) return;
		const width = inset.width;
		const height = inset.height;
		const lngs = payload.towns.map((town) => town.lng);
		const lats = payload.towns.map((town) => town.lat);
		const minLng = Math.min(...lngs) - 0.15;
		const maxLng = Math.max(...lngs) + 0.15;
		const minLat = Math.min(...lats) - 0.12;
		const maxLat = Math.max(...lats) + 0.12;
		const x = (lng: number) => 8 + ((lng - minLng) / (maxLng - minLng || 1)) * (width - 16);
		const y = (lat: number) => height - 8 - ((lat - minLat) / (maxLat - minLat || 1)) * (height - 16);
		const ink = sky.state === "night" ? PALETTE.ivory : PALETTE.ink;
		ctx.clearRect(0, 0, width, height);
		ctx.fillStyle = rgba(ink, 0.14);
		for (let gx = 6; gx < width; gx += 7) for (let gy = 6; gy < height; gy += 7) ctx.fillRect(gx, gy, 1, 1);
		ctx.strokeStyle = rgba(ink, 0.7);
		ctx.fillStyle = rgba(ink, 0.8);
		for (const town of payload.towns) {
			const tx = x(town.lng);
			const ty = y(town.lat);
			ctx.beginPath();
			ctx.moveTo(tx, ty);
			ctx.lineTo(tx, ty - 4);
			ctx.stroke();
			ctx.beginPath();
			ctx.arc(tx, ty, 1.4, 0, Math.PI * 2);
			ctx.fill();
		}
		try {
			const bounds = map.getBounds();
			ctx.strokeStyle = rgba(PALETTE.coral, 0.9);
			ctx.lineWidth = 1;
			ctx.strokeRect(x(bounds.getWest()), y(bounds.getNorth()), x(bounds.getEast()) - x(bounds.getWest()), y(bounds.getSouth()) - y(bounds.getNorth()));
		} catch {
			// before the first camera event
		}
	};

	// ---------- the home tour ----------
	const startTour = () => {
		const tour = payload.tour;
		if (!tour.length) return;
		const widget = root.querySelector<HTMLElement>("[data-tour-widget]");
		const counter = root.querySelector<HTMLElement>("[data-tour-counter]");
		const playBtn = root.querySelector<HTMLButtonElement>("[data-tour-play]");
		const open = root.querySelector<HTMLAnchorElement>("[data-tour-open]");
		const track = root.querySelector<HTMLElement>("[data-timeline-track]");
		const marker = root.querySelector<HTMLElement>("[data-timeline-marker]");
		const scrubWrap = root.querySelector<HTMLElement>("[data-sun-scrub-wrap]");
		const scrub = root.querySelector<HTMLInputElement>("[data-sun-scrub]");
		const playLabel = playBtn?.dataset.playLabel ?? "Play";
		const pauseLabel = playBtn?.dataset.pauseLabel ?? "Pause";
		const pad = (value: number) => String(value).padStart(2, "0");
		let index = 0;
		let playing = !payload.explorer && !reduced && !saveData;
		let userPaused = false;
		let timer = 0;
		let orbit = 0;
		let resume = 0;

		// A missing field keeps its slot (invisible) so the widget never shifts when stops swap.
		const setField = (key: string, value: string | null | undefined) => {
			const element = root.querySelector<HTMLElement>(`[data-tour-field="${key}"]`);
			if (!element) return;
			element.textContent = value ?? "";
			element.classList.toggle("is-empty", !value);
		};

		// The price ticks to its value on arrival: tabular figures, no motion under reduced motion.
		const setPrice = (text: string | null | undefined) => {
			const element = root.querySelector<HTMLElement>('[data-tour-field="price"]');
			if (!element) return;
			if (!text) {
				element.textContent = "";
				element.classList.add("is-empty");
				return;
			}
			element.classList.remove("is-empty");
			const match = /([\d][\d.,]*)/.exec(text);
			const target = match ? Number(match[1].replace(/[.,]/g, "")) : NaN;
			if (!match || !Number.isFinite(target) || reduced || saveData) {
				element.textContent = text;
				return;
			}
			const prefix = text.slice(0, match.index);
			const suffix = text.slice(match.index + match[1].length);
			const began = performance.now();
			const step = (now: number) => {
				const progress = Math.min(1, (now - began) / 360);
				element.textContent = `${prefix}${formatLike(tickValue(0, target, progress), match[1])}${suffix}`;
				if (progress < 1) requestAnimationFrame(step);
				else element.textContent = text;
			};
			requestAnimationFrame(step);
		};

		const setRail = (id: string, value: string | null | undefined) => {
			const element = root.querySelector<HTMLElement>(`[data-readout-value="${id}"]`);
			if (element) element.textContent = value ?? "—";
		};
		const setChip = () => {
			const label = root.querySelector<HTMLElement>("[data-chip-label]");
			const value = root.querySelector<HTMLElement>("[data-chip-value]");
			const active = readout ?? "waves";
			if (label) label.textContent = payload.skyLabels ? (root.querySelector<HTMLElement>(`[data-readout="${active}"] .ca-rail__label`)?.textContent ?? active) : active;
			if (value) value.textContent = root.querySelector<HTMLElement>(`[data-readout-value="${active}"]`)?.textContent ?? "—";
		};

		const update = (stop: MapPayload["tour"][number]) => {
			if (widget) {
				widget.dataset.tourIndex = String(index);
				widget.dataset.tourSlug = stop.slug;
			}
			setField("town", stop.town);
			setField("name", stop.name);
			setPrice(stop.price);
			const priceEl = root.querySelector<HTMLElement>('[data-tour-field="price"]');
			if (priceEl) priceEl.dataset.tourPriceCurrency = stop.priceCurrency ?? "";
			setField("stateLabel", stop.stateLabel);
			setField("stateNote", stop.stateNote);
			setField("source", stop.source);
			setField("perArea", stop.perArea);
			const perAreaEl = root.querySelector<HTMLElement>('[data-tour-field="perArea"]');
			if (perAreaEl) perAreaEl.title = stop.perAreaTitle ?? "";
			setField("beds", stop.beds);
			setField("delivery", stop.delivery);
			setField("effect", stop.effect);
			setField("beach", stop.beach);
			setField("cenote", stop.cenote);
			setField("signal", stop.signal);
			for (const key of ["beds", "delivery", "effect", "beach", "cenote", "signal"]) {
				const row = root.querySelector<HTMLElement>(`[data-tour-row="${key}"]`);
				if (row) {
					row.classList.toggle("is-empty", !(stop as any)[key]);
					if (key === "beach") row.dataset.poiSource = stop.beachSource ?? "";
					if (key === "cenote") row.dataset.poiSource = stop.cenoteSource ?? "";
				}
			}
			if (open) open.href = stop.href;
			if (counter) counter.textContent = `${pad(index + 1)} / ${pad(tour.length)}`;
			setRail("beach", stop.beach);
			setRail("median", stop.perAreaShort);
			setRail("sun", sky ? `${Math.round(sky.azimuth)}° · ${sky.localTime}` : "—");
			setChip();
			(window as any).__atlasTour = { index, slug: stop.slug, playing, length: tour.length };
		};

		const writeHash = () => {
			if (payload.explorer && !document.querySelector(".ca-explorer")?.classList.contains("is-touring")) return;
			const stop = tour[index];
			if (!stop) return;
			const next = formatHash(stop.slug, readout);
			if (location.hash !== next) history.replaceState(null, "", `${location.pathname}${location.search}${next}`);
		};

		const markTimeline = () => {
			if (marker) marker.style.left = `${tour.length > 1 ? (index / (tour.length - 1)) * 100 : 0}%`;
		};

		// One scan line per arrival: a CSS transform, never a frame loop.
		const scan = () => {
			if (reduced || saveData) return;
			root.classList.remove("is-scan");
			void root.offsetWidth;
			root.classList.add("is-scan");
			window.setTimeout(() => root.classList.remove("is-scan"), 950);
		};

		const schedule = () => {
			clearTimeout(timer);
			if (!playing || reduced || saveData) return;
			timer = window.setTimeout(() => {
				if (!playing) return;
				goTo(index + 1, true);
			}, 7000);
		};

		const setPlaying = (value: boolean) => {
			playing = value;
			if (payload.explorer && !value) document.querySelector(".ca-explorer")?.classList.remove("is-touring");
			if (playBtn) {
				playBtn.textContent = value ? pauseLabel : playLabel;
				playBtn.setAttribute("aria-label", value ? pauseLabel : playLabel);
			}
			(window as any).__atlasTour = { ...((window as any).__atlasTour ?? {}), playing: value };
			clearTimeout(timer);
			clearTimeout(orbit);
			if (value) schedule();
		};

		const goTo = (next: number, fly: boolean) => {
			index = ((next % tour.length) + tour.length) % tour.length;
			const stop = tour[index]!;
			activeSlug = stop.slug;
			activeStop = stop;
			update(stop);
			drawBeams();
			markTimeline();
			writeHash();
			const camera = { center: [stop.lng, stop.lat] as [number, number], zoom: phone ? 13.8 : 14.2, pitch: phone ? 66 : 70, bearing: -12 + (index % 5) * 3, ...(phone ? { offset: [0, -130] as [number, number] } : {}) };
			const zoomDelta = Math.abs(camera.zoom - map.getZoom());
			if (fly && !reduced && !saveData && zoomDelta > 5) {
				map.jumpTo(camera);
				scan();
			} else if (fly && !reduced && !saveData) {
				flying = true;
				map.flyTo({ ...camera, duration: 2200, curve: 1.55, speed: 0.75, essential: true });
				window.setTimeout(scan, 2300);
			} else {
				map.jumpTo(camera);
				scan();
			}
			// One slow bearing ease on arrival, then the map idles: no continuous orbit.
			clearTimeout(orbit);
			if (!payload.explorer && !reduced && !saveData) {
				orbit = window.setTimeout(() => {
					if (!moving && !document.hidden) map.easeTo({ bearing: map.getBearing() + 4, duration: 1600, essential: true });
				}, fly ? 2400 : 400);
			}
			schedule();
		};

		const setReadout = (next: Readout | null, write = true) => {
			readout = next;
			for (const button of root.querySelectorAll<HTMLElement>("[data-readout]")) {
				button.setAttribute("aria-pressed", String(button.dataset.readout === next));
			}
			if (scrubWrap) scrubWrap.hidden = next !== "sun";
			root.classList.toggle("has-readout", next !== null);
			setSeaActive(next === "waves");
			setSeaTint(next === "sea");
			const note = root.querySelector<HTMLElement>("[data-readout-note]");
			if (note) {
				const missing = next === "beach" && activeStop && !activeStop.beachPoint && !activeStop.cenotePoint;
				note.textContent = missing ? (payload.locale === "es" ? `Sin coordenadas para ${activeStop?.beach ?? activeStop?.cenote ?? ""}` : `No coordinates for ${activeStop?.beach ?? activeStop?.cenote ?? ""}`) : "";
				note.hidden = !missing;
			}
			setChip();
			(window as any).__atlasReadout = { active: next, order: [...READOUTS] };
			drawBeams();
			if (write) writeHash();
		};

		const interact = () => {
			if (!playing) return;
			setPlaying(false);
			clearTimeout(resume);
			resume = window.setTimeout(() => {
				if (!userPaused) setPlaying(true);
			}, 15000);
		};
		map.on("pointerdown", interact);
		map.on("wheel", interact);
		map.on("touchstart", interact);
		map.on("dragstart", interact);

		root.querySelector("[data-tour-prev]")?.addEventListener("click", () => {
			userPaused = true;
			setPlaying(false);
			goTo(index - 1, false);
		});
		root.querySelector("[data-tour-next]")?.addEventListener("click", () => {
			userPaused = true;
			setPlaying(false);
			goTo(index + 1, false);
		});
		playBtn?.addEventListener("click", () => {
			userPaused = playing;
			setPlaying(!playing);
		});
		for (const button of root.querySelectorAll<HTMLElement>("[data-readout]")) {
			button.addEventListener("click", () => setReadout(readout === button.dataset.readout ? null : (button.dataset.readout as Readout)));
		}
		root.querySelector("[data-readout-chip]")?.addEventListener("click", () => {
			const next = nextReadout(readout, 1);
			setReadout(next);
		});

		// The bottom timeline is the scrubber: drag to jump to a stop.
		const scrubTo = (clientX: number) => {
			if (!track) return;
			const rect = track.getBoundingClientRect();
			const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
			userPaused = true;
			setPlaying(false);
			goTo(Math.round(ratio * (tour.length - 1)), false);
		};
		track?.addEventListener("pointerdown", (event) => {
			(event.target as HTMLElement).setPointerCapture?.(event.pointerId);
			scrubTo(event.clientX);
		});
		track?.addEventListener("pointermove", (event) => {
			if (event.buttons) scrubTo(event.clientX);
		});

		// The sun readout carries a scrubber: move the sun through today, release to now.
		scrub?.addEventListener("input", () => {
			const minutes = Number(scrub.value);
			const day = new Date(payload.debugTime ? (parseTimeParam(payload.debugTime) ?? new Date()) : new Date());
			day.setHours(0, minutes, 0, 0);
			const next = sunAt(day);
			if (next) applySky(skyFor(next, payload.locale));
		});
		scrub?.addEventListener("change", () => {
			const next = sunAt(new Date());
			if (next) applySky(skyFor(next, payload.locale));
		});

		(window as any).__atlasTourStart = () => {
			userPaused = false;
			setPlaying(true);
			// From the coast, Play is a cut: the zoom delta is large and the flight would load
			// the whole tile pyramid. One scan line on arrival is the transition.
			const fromCoast = !document.querySelector("[data-explorer]")?.getAttribute("data-city");
			goTo(index, !fromCoast);
		};
		document.addEventListener("atlas:tour", () => (window as any).__atlasTourStart?.());
		document.addEventListener("keydown", (event) => {
			if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
			if (event.code === "Space") {
				event.preventDefault();
				userPaused = playing;
				setPlaying(!playing);
			} else if (event.key === "ArrowRight") {
				event.preventDefault();
				userPaused = true;
				setPlaying(false);
				goTo(index + 1, false);
			} else if (event.key === "ArrowLeft") {
				event.preventDefault();
				userPaused = true;
				setPlaying(false);
				goTo(index - 1, false);
			} else if (/^[1-6]$/.test(event.key)) {
				const next = READOUTS[Number(event.key) - 1] ?? null;
				setReadout(readout === next ? null : next);
			} else if (event.key === "Escape" && readout) {
				setReadout(null);
			}
		});
		window.addEventListener("hashchange", () => {
			const state = parseHash(location.hash);
			const at = state.stop ? tour.findIndex((stop) => stop.slug === state.stop) : -1;
			if (at >= 0 && at !== index) goTo(at, false);
			if (state.readout !== readout) setReadout(state.readout, false);
		});

		if (reduced || saveData) {
			setPlaying(false);
			if (playBtn) playBtn.hidden = true;
		}
		const initial = parseHash(location.hash);
		const startIndex = initial.stop ? tour.findIndex((stop) => stop.slug === initial.stop) : 0;
		goTo(startIndex >= 0 ? startIndex : 0, false);
		if (initial.readout) setReadout(initial.readout, true);
		if (playing) schedule();
	};
	// ---------- the sun and the sea, applied to the live map ----------
	const applyExplorerView = () => {
		if (!payload.explorer) return;
		const padding = phone
			? { top: 100, right: 20, bottom: 40, left: 20 }
			: { top: 120, right: 240, bottom: 120, left: 480 };
		if (payload.explorer.city?.bounds && !payload.explorer.dev) {
			map.fitBounds(payload.explorer.city.bounds, { padding, duration: 0, maxZoom: 14.6 });
			map.setPitch(phone ? 60 : 66);
		}
		if (!payload.explorer.city?.bounds || payload.explorer.dev) map.jumpTo({ center: camera.center, zoom: camera.zoom, pitch: camera.pitch, bearing: camera.bearing });
		const dev = payload.explorer.dev;
		const pois = payload.explorer.pois ?? [];
		requestAnimationFrame(() => map.resize());
		if (!dev || !pois.length || map.getSource("explore-pois")) return;
		const lines = pois.map((poi) => ({
			type: "Feature" as const,
			properties: { label: poi.label },
			geometry: { type: "LineString" as const, coordinates: [dev, [poi.lng, poi.lat]] },
		}));
		const dots = pois.map((poi) => ({
			type: "Feature" as const,
			properties: { label: poi.label },
			geometry: { type: "Point" as const, coordinates: [poi.lng, poi.lat] },
		}));
		map.addSource("explore-pois", { type: "geojson", data: { type: "FeatureCollection", features: [...lines, ...dots] } });
		map.addLayer({ id: "explore-poi-line", type: "line", source: "explore-pois", filter: ["==", ["geometry-type"], "LineString"], paint: { "line-color": sky.beams.coral, "line-width": 1, "line-dasharray": [2, 3], "line-opacity": 0.85 } });
		map.addLayer({ id: "explore-poi-dot", type: "circle", source: "explore-pois", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-radius": 3, "circle-color": sky.beams.ink, "circle-stroke-color": "#ffffff", "circle-stroke-width": 1 } });
		map.addLayer({ id: "explore-poi-label", type: "symbol", source: "explore-pois", filter: ["==", ["geometry-type"], "Point"], layout: { "text-field": ["get", "label"], "text-font": ["costa-mono"], "text-size": 10, "text-offset": [0, 1.2], "text-anchor": "top" }, paint: { "text-color": sky.beams.ink, "text-halo-color": "#ffffff", "text-halo-width": 1 } });
	};

	const updateSunHud = (next: Sky) => {
		for (const timeEl of root.querySelectorAll<HTMLElement>("[data-sun-time]")) timeEl.textContent = next.localTime;
		for (const stateEl of root.querySelectorAll<HTMLElement>("[data-sun-state]")) stateEl.textContent = payload.skyLabels[next.state] ?? "";
		const railSun = root.querySelector<HTMLElement>('[data-readout-value="sun"]');
		if (railSun) railSun.textContent = `${Math.round(next.azimuth)}°`;
		(window as any).__atlasSun = {
			azimuth: next.azimuth,
			altitude: next.altitude,
			state: next.state,
			localTime: next.localTime,
			place: payload.sunPlace,
			debugTime: payload.debugTime,
		};
	};

	const applyHorizon = (next: Sky) => {
		if (typeof (map as any).setSky === "function") {
			(map as any).setSky({
				"sky-color": next.ground.fog,
				"horizon-color": next.ground.bg,
				"fog-color": next.ground.fog,
				"sky-horizon-blend": 0.6,
				"horizon-fog-blend": 0.5,
				"fog-ground-blend": 0.18,
				"atmosphere-blend": next.state === "night" ? 0.9 : 0.55,
			});
		}
		if (typeof (map as any).setFog === "function") {
			(map as any).setFog({
				color: next.ground.fog,
				"high-color": next.ground.bg,
				"horizon-blend": 0.18,
				"space-color": next.state === "night" ? "#0d1118" : next.ground.bg,
				"star-intensity": next.state === "night" ? 0.25 : 0,
			});
		}
	};

	const applySky = (next: Sky) => {
		sky = next;
		applyHorizon(next);
		const skyTop: Record<string, string> = { night: "#101b2e", dawn: "#e8cdb8", day: "#e9e2d6", midday: "#ece6da", golden: "#e9c39a" };
		root.style.setProperty("--ca-sky-top", skyTop[next.state] ?? "#e9e2d6");
		root.style.setProperty("--ca-sky-ground", next.ground.bg);
		root.style.setProperty("--ca-sky-fog", next.ground.fog);
		root.style.setProperty("--ca-sky-fog-soft", next.ground.fogSoft);
		root.style.setProperty("--ca-sky-dots", next.ground.dots);
		for (const state of ["night", "dawn", "day", "midday", "golden"] as SkyState[]) root.classList.toggle(`ca-map--${state}`, next.state === state);
		map.setLight({ anchor: "viewport", ...next.light });
		map.setPaintProperty("bg", "background-color", next.ground.bg);
		map.setPaintProperty("earth", "fill-color", next.ground.earth);
		map.setPaintProperty("vegetation", "fill-color", next.ground.vegetation);
		map.setPaintProperty("beach", "fill-color", next.ground.beach);
		map.setPaintProperty("water", "fill-color", next.ground.water);
		map.setPaintProperty("ground-tint", "fill-color", next.ground.tintLand);
		map.setPaintProperty("ground-tint", "fill-opacity", next.ground.tintOpacity);
		map.setPaintProperty("water-tint", "fill-color", next.ground.tintWater);
		map.setPaintProperty("water-tint", "fill-opacity", next.ground.tintOpacity);
		map.setPaintProperty("shallow", "line-color", next.ground.shallow);
		map.setPaintProperty("sand-band", "line-color", next.ground.sand);
		map.setPaintProperty("surf", "line-color", next.ground.surf);
		map.setPaintProperty("coast", "line-color", next.ground.coast);
		map.setPaintProperty("roads-path", "line-color", next.ground.road);
		map.setPaintProperty("roads-minor", "line-color", next.ground.road);
		map.setPaintProperty("roads-major", "line-color", next.ground.road);
		if (map.getLayer("heights-line")) map.setPaintProperty("heights-line", "line-color", next.ground.edge);
		map.setPaintProperty("heights-3d", "fill-extrusion-color", next.ground.walls);
		map.setPaintProperty("places", "text-color", next.ground.label);
		map.setPaintProperty("places", "text-halo-color", next.ground.labelHalo);
		map.setPaintProperty("pois", "circle-stroke-color", next.ground.poiStroke);
		map.updateImage("dots-land", dotPattern(next.ground.earth, next.ground.earthDot, 12, 0.9));
		map.updateImage("dots-sea", dotPattern(next.ground.water, next.ground.waterDot, 8, seaRadius(), 0, 0));
		map.updateImage("dots-jungle", dotPattern(next.ground.vegetation, next.ground.vegetationDot, 9, 1.0));
		map.updateImage("dots-beach", dotPattern(next.ground.beach, next.ground.beachDot, 6, 0.9));
		drawBeams();
		updateSunHud(next);
	};

	// The sea is a readout, not decoration: the pattern drifts only while Waves is selected,
	// pauses when the tab is hidden or the map is off-screen, and is static otherwise.
	let seaRaf = 0;
	let seaLast = 0;
	const seaFrame = (time: number) => {
		seaRaf = 0;
		if (!seaVisible || document.hidden) return;
		if (time - seaLast > (phone ? 120 : 70)) {
			seaLast = time;
			const size = 8;
			const phase = (time / (sea.period * 1000)) % 1;
			const travel = ((sea.direction + 180) * Math.PI) / 180;
			const dx = Math.sin(travel) * size * phase;
			const dy = -Math.cos(travel) * size * phase;
			const radius = seaRadius() * (1 + 0.18 * Math.sin(phase * Math.PI * 2));
			map.updateImage("dots-sea", dotPattern(sky.ground.water, sky.ground.waterDot, size, radius, dx, dy));
			seaUpdates += 1;
			(window as any).__atlasSea.updates = seaUpdates;
		}
		seaRaf = requestAnimationFrame(seaFrame);
	};
	const setSeaActive = (on: boolean) => {
		if (!seaAnimated) return;
		const state = (window as any).__atlasSea;
		if (state) state.active = on;
		if (on && !seaRaf) seaRaf = requestAnimationFrame(seaFrame);
		if (!on && seaRaf) {
			cancelAnimationFrame(seaRaf);
			seaRaf = 0;
			map.updateImage("dots-sea", dotPattern(sky.ground.water, sky.ground.waterDot, 8, seaRadius(), 0, 0));
		}
	};
	const startSea = () => {
		(window as any).__atlasSea = {
			animated: seaAnimated,
			active: false,
			updates: 0,
			waveHeight: sea.waveHeight,
			period: sea.period,
			direction: sea.direction,
			sourceKind: sea.sourceKind,
			stale: sea.stale,
		};
		if (!seaAnimated) return;
		const io = new IntersectionObserver((entries) => {
			seaVisible = entries[0]?.isIntersecting ?? true;
		}, { threshold: 0 });
		io.observe(root);
		document.addEventListener("visibilitychange", () => {
			if (document.hidden && seaRaf) {
				cancelAnimationFrame(seaRaf);
				seaRaf = 0;
			} else if (!document.hidden && (window as any).__atlasSea?.active && !seaRaf) {
				seaRaf = requestAnimationFrame(seaFrame);
			}
		});
	};
	/** The sea-temperature readout holds its band while it is the active readout. */
	const setSeaTint = (on: boolean) => {
		const tint = seaBand(sea.sst);
		if (!tint) return;
		if (on) map.updateImage("dots-sea", dotPattern(tint, sky.ground.waterDot, 8, seaRadius()));
		else if (!(window as any).__atlasSea?.active) map.updateImage("dots-sea", dotPattern(sky.ground.water, sky.ground.waterDot, 8, seaRadius()));
	};

	// ---------- load: patterns, framing, drift ----------
	map.on("load", () => {
		map.addImage("dots-land", dotPattern(sky.ground.earth, sky.ground.earthDot, 12, 0.9));
		map.addImage("dots-sea", dotPattern(sky.ground.water, sky.ground.waterDot, 8, seaRadius()));
		map.addImage("dots-jungle", dotPattern(sky.ground.vegetation, sky.ground.vegetationDot, 9, 1.0));
		map.addImage("dots-beach", dotPattern(sky.ground.beach, sky.ground.beachDot, 6, 0.9));
		map.setPaintProperty("earth", "fill-pattern", "dots-land");
		map.setPaintProperty("vegetation", "fill-pattern", "dots-jungle");
		map.setPaintProperty("water", "fill-pattern", "dots-sea");
		map.setPaintProperty("beach", "fill-pattern", "dots-beach");

		if (payload.mode === "listings") {
			// The filtered set, framed by its own bounds; zoomed out it reads as clusters.
			const bounds = fitBounds(payload.points);
			if (bounds) {
				map.fitBounds(bounds, {
					padding: { top: 90, bottom: 90, left: 60, right: 60 },
					pitch: camera.pitch,
					bearing: camera.bearing,
					maxZoom: 14.2,
					duration: 0,
				});
			}
		}
		// home, town and listing are already framed by cameraFor.

		if (payload.mode === "listing" && payload.points.length) activeSlug = payload.points[0]![3];
		applySky(sky);
		root.classList.add("is-live");
		requestAnimationFrame(() => map.resize());
		if (camera.zoom <= 8) {
			root.classList.add("ca-map--globe");
			if (typeof (map as any).setProjection === "function") (map as any).setProjection({ type: "globe" });
		}
		applyHorizon(sky);
		drawBeams();
		drawInset();
		startSea();
		// The debug overview is a still frame of the whole coast; the tour would fly away from it.
		if (!(payload.zoom !== null && payload.zoom <= 10)) {
			startTour();
			if (payload.explorer) {
				activeSlug = payload.explorer.devSlug ?? null;
				activeStop = payload.explorer.devSlug ? payload.tour.find((stop) => stop.slug === payload.explorer.devSlug) ?? null : null;
				applyExplorerView();
				const legacy = parseHash(location.hash);
				if (legacy.stop && payload.tour.some((stop) => stop.slug === legacy.stop)) {
					document.querySelector(".ca-explorer")?.classList.add("is-touring");
					(window as any).__atlasTourStart?.();
				}
			}
		}

		(window as any).__atlasMap = {
			mode: payload.mode,
			fxFresh: payload.fxFresh,
			layers: map.getStyle().layers.map((layer: any) => layer.id),
			patterns: ["dots-land", "dots-sea", "dots-jungle", "dots-beach"].every((name) => Boolean(map.getImage(name))),
			fillPatterns: {
				earth: map.getPaintProperty("earth", "fill-pattern") ?? null,
				water: map.getPaintProperty("water", "fill-pattern") ?? null,
				vegetation: map.getPaintProperty("vegetation", "fill-pattern") ?? null,
			},
			fields: {
				earth: map.getPaintProperty("earth", "fill-color") ?? null,
				water: map.getPaintProperty("water", "fill-color") ?? null,
				vegetation: map.getPaintProperty("vegetation", "fill-color") ?? null,
				beach: map.getPaintProperty("beach", "fill-color") ?? null,
				extrusion: map.getPaintProperty("heights-3d", "fill-extrusion-opacity") ?? null,
				light: map.getStyle().light?.color ?? null,
			},
			masked: getComputedStyle(mount).maskImage !== "none",
			liveAt: Math.round(performance.now()),
			lowEnd,
			explorer: Boolean(payload.explorer),
			dropped: lowEnd ? "beam overlay redraw during flight" : null,
			camera: () => ({ zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), center: map.getCenter() }),
			raw: map,
			renders: () => (window as any).__atlasRenders ?? 0,
			moving: () => map.isMoving(),
			setLayer: (id: string, visible: boolean) => map.setLayoutProperty(id, "visibility", visible ? "visible" : "none"),
			counts: { points: payload.points.length, towns: payload.towns.length },
		};

		// A visitor who leaves the page open sees the hour change; a debug time is frozen.
		if (!payload.debugTime) {
			setInterval(() => {
				const nextSun = sunAt(new Date());
				if (!nextSun) return;
				const nextSky = skyFor(nextSun, payload.locale);
				if (nextSky.state !== sky.state) applySky(nextSky);
				else updateSunHud(nextSky);
			}, 60_000);
		}
	});

	const updateReadout = () => {
		if (!readoutEl) return;
		const center = map.getCenter();
		readoutEl.textContent = `${Math.abs(center.lat).toFixed(2)}°${center.lat >= 0 ? "N" : "S"} · ${Math.abs(center.lng).toFixed(2)}°${center.lng >= 0 ? "E" : "W"}`;
	};
	// The server renders the camera's centre; this keeps it true after a fit or a drag.
	updateReadout();
	// Coordinates tick live during a flight, at most once per frame.
	let readoutFrame = 0;
	const queueReadout = () => {
		if (readoutFrame) return;
		readoutFrame = requestAnimationFrame(() => {
			readoutFrame = 0;
			updateReadout();
			drawInset();
		});
	};
	map.on("move", queueReadout);

	// ---------- POI layer, fetched only when the map is live ----------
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
				const source = map.getSource("pois");
				source?.setData({ type: "FeatureCollection", features });
				root.dispatchEvent(new CustomEvent("atlas:pois", { detail: { layer } }));
			})
			.catch(() => {
				// no POI layer: the map still shows the catalogue
			});
	}

	root.addEventListener("atlas:filter", (event: any) => {
		const category = event.detail?.category ?? null;
		if (!map.getLayer("pois")) return;
		map.setFilter("pois", category ? ["==", ["get", "category"], category] : null);
	});
	root.addEventListener("atlas:fly", (event: any) => {
		const { lng, lat } = event.detail ?? {};
		if (typeof lng === "number" && typeof lat === "number") map.flyTo({ center: [lng, lat], zoom: 15, duration: 1400 });
	});
}

/** Save-Data: no MapLibre. The poster stays; prev/next still move the widget. */
function initFallbackTour(root: HTMLElement, payload: MapPayload) {
	const tour = payload.tour ?? [];
	if (!tour.length) return;
	const pad = (value: number) => String(value).padStart(2, "0");
	let index = 0;
	const counter = root.querySelector<HTMLElement>("[data-tour-counter]");
	const open = root.querySelector<HTMLAnchorElement>("[data-tour-open]");
	const play = root.querySelector<HTMLButtonElement>("[data-tour-play]");
	if (play) play.hidden = true;
	const setField = (key: string, value: string | null | undefined) => {
		const element = root.querySelector<HTMLElement>(`[data-tour-field="${key}"]`);
		if (!element) return;
		element.textContent = value ?? "";
		element.classList.toggle("is-empty", !value);
	};
	const update = () => {
		const stop = tour[index]!;
		const widget = root.querySelector<HTMLElement>("[data-tour-widget]");
		if (widget) {
			widget.dataset.tourIndex = String(index);
			widget.dataset.tourSlug = stop.slug;
		}
		for (const key of ["town", "name", "price", "stateLabel", "stateNote", "source", "perArea", "beds", "delivery", "effect", "beach", "cenote", "signal"]) setField(key, (stop as any)[key]);
		const priceEl = root.querySelector<HTMLElement>('[data-tour-field="price"]');
		if (priceEl) priceEl.dataset.tourPriceCurrency = stop.priceCurrency ?? "";
		for (const key of ["beds", "delivery", "effect", "beach", "cenote", "signal"]) {
			const row = root.querySelector<HTMLElement>(`[data-tour-row="${key}"]`);
			if (row) {
				row.classList.toggle("is-empty", !(stop as any)[key]);
				if (key === "beach") row.dataset.poiSource = stop.beachSource ?? "";
				if (key === "cenote") row.dataset.poiSource = stop.cenoteSource ?? "";
			}
		}
		if (open) open.href = stop.href;
		if (counter) counter.textContent = `${pad(index + 1)} / ${pad(tour.length)}`;
		(window as any).__atlasTour = { index, slug: stop.slug, playing: false, length: tour.length };
	};
	const step = (delta: number) => {
		index = ((index + delta) % tour.length + tour.length) % tour.length;
		update();
	};
	root.querySelector("[data-tour-prev]")?.addEventListener("click", () => step(-1));
	root.querySelector("[data-tour-next]")?.addEventListener("click", () => step(1));
	document.addEventListener("keydown", (event) => {
		if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
		if (event.key === "ArrowRight") step(1);
		if (event.key === "ArrowLeft") step(-1);
	});
	update();
}

export function initMaps() {
	const nodes = [...document.querySelectorAll<HTMLElement>("[data-map]")];
	if (!nodes.length) return;
	const connection = (navigator as any).connection;
	const saveData = Boolean(connection?.saveData);
	for (const node of nodes) {
		const raw = node.querySelector("[data-map-data]")?.textContent;
		if (!raw) continue;
		let payload: MapPayload;
		try {
			payload = JSON.parse(raw);
		} catch {
			continue;
		}
		if (saveData) {
			initFallbackTour(node, payload);
			continue;
		}
		let started = false;
		const start = () => {
			if (started) return;
			started = true;
			boot(node, payload).catch((error) => console.warn("[atlas] map", error));
		};
		const io = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					io.disconnect();
					const idle = (window as any).requestIdleCallback;
					if (idle) idle(start, { timeout: 1800 });
					else setTimeout(start, 200);
				}
			},
			{ rootMargin: "420px" },
		);
		io.observe(node);
	}
}
