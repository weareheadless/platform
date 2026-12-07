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
		state: string; stateLabel: string; stateNote: string | null; source: string | null; perArea: string | null; perAreaTitle: string | null;
		beds: string | null; delivery: string | null; effect: string | null;
		beach: string | null; beachSource: string | null; cenote: string | null; cenoteSource: string | null; signal: string | null; lng: number; lat: number;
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
	if (payload.mode === "home" && payload.tour.length) {
		const stop = payload.tour[0]!;
		return { center: [stop.lng, stop.lat] as [number, number], zoom: phone ? 13.8 : 14.2, pitch: 60, bearing: -12 };
	}
	if (payload.mode === "home" && home) {
		return { center: [home.lng, home.lat] as [number, number], zoom: phone ? 13.7 : 14.2, pitch: 60, bearing: -18 };
	}
	if (payload.mode === "listing" && payload.center) {
		return { center: payload.center, zoom: payload.zoom ?? 14.6, pitch: 55, bearing: -12 };
	}
	if (payload.mode === "town" && home) {
		// The town, at a scale where the buildings read; the whole municipality is the inset.
		return { center: [home.lng, home.lat] as [number, number], zoom: phone ? 13.2 : 13.7, pitch: 56, bearing: -14 };
	}
	return { center: payload.center ?? [-87.35, 20.24], zoom: payload.zoom ?? 13.6, pitch: 56, bearing: -14 };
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
	const readout = root.querySelector<HTMLElement>("[data-map-readout]");
	const inset = root.querySelector<HTMLCanvasElement>("[data-map-inset]");
	const phone = matchMedia("(max-width: 720px)").matches;
	const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
	const saveData = Boolean((navigator as any).connection?.saveData);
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
		minZoom: 8,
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
	let activeSlug: string | null = null;
	let moving = false;
	let flying = false;
	let lastBeams = 0;

	const drawBeams = () => {
		if (!context) return;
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
				context.fillText(`${town.name.toUpperCase()} ${town.n}`, screen.x + 6, screen.y - 12);
			}
			(window as any).__atlasBeams = { count: payload.towns.length, coral: 0, hollow: 0, aggregated: true };
			return;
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
		const now = performance.now();
		const pulse = activeSlug && !reduced ? (Math.sin(now / 620) + 1) / 2 : 0;
		const widget = root.querySelector<HTMLElement>("[data-tour-widget]");
		const rootRect = root.getBoundingClientRect();
		const widgetRect = widget ? widget.getBoundingClientRect() : null;

		for (const item of inView) {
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
			const beam = (18 + norm * tallest) * (active ? 1.3 : 1);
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

			// base ring; the active stop gets a white halo and a soft pulse
			context.strokeStyle = active ? "rgba(255,255,255,0.95)" : rgba(color, dim ? 0.3 : 0.55);
			context.lineWidth = active ? 2 : 1;
			context.beginPath();
			context.arc(px, py, active ? 7 : coral ? 4.5 : 3.6, 0, Math.PI * 2);
			context.stroke();
			if (active) {
				context.strokeStyle = rgba(sky.beams.coral, 0.55 * (1 - pulse));
				context.lineWidth = 1.2;
				context.beginPath();
				context.arc(px, py, 9 + pulse * 12, 0, Math.PI * 2);
				context.stroke();
			}

			// soft additive glow; night glass lets the filaments glow brighter
			context.save();
			context.globalCompositeOperation = "lighter";
			context.globalAlpha = dim ? 0.25 : 1;
			const glow = context.createLinearGradient(px, py, px, py - beam);
			glow.addColorStop(0, rgba(color, (active ? 0.55 : coral ? 0.3 : 0.16) * sky.beams.glow));
			glow.addColorStop(1, rgba(color, 0));
			context.strokeStyle = glow;
			context.lineWidth = (active ? 8 : coral ? 6 : 4) * Math.min(sky.beams.glow, 1.5);
			context.beginPath();
			context.moveTo(px, py);
			context.lineTo(px, py - beam);
			context.stroke();
			context.restore();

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
		if (hit) showInfo(hit);
	});
	// Beams at 25 fps rather than every map frame: the camera can move faster than the
	// overlay needs to, and on a phone the canvas redraw is the expensive part.
	const drawBeamsThrottled = () => {
		const now = performance.now();
		if (now - lastBeams < 40) return;
		lastBeams = now;
		drawBeams();
	};
	map.on("render", drawBeamsThrottled);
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
		ctx.clearRect(0, 0, width, height);
		ctx.fillStyle = rgba(PALETTE.ink, 0.14);
		for (let gx = 6; gx < width; gx += 7) for (let gy = 6; gy < height; gy += 7) ctx.fillRect(gx, gy, 1, 1);
		ctx.strokeStyle = rgba(PALETTE.ink, 0.7);
		ctx.fillStyle = rgba(PALETTE.ink, 0.8);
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
		const playLabel = playBtn?.dataset.playLabel ?? "Play";
		const pauseLabel = playBtn?.dataset.pauseLabel ?? "Pause";
		const pad = (value: number) => String(value).padStart(2, "0");
		let index = 0;
		let playing = !reduced && !saveData;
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

		const update = (stop: MapPayload["tour"][number]) => {
			if (widget) {
				widget.dataset.tourIndex = String(index);
				widget.dataset.tourSlug = stop.slug;
			}
			setField("town", stop.town);
			setField("name", stop.name);
			setField("price", stop.price);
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
			(window as any).__atlasTour = { index, slug: stop.slug, playing, length: tour.length };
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
			update(stop);
			drawBeams();
			const camera = { center: [stop.lng, stop.lat] as [number, number], zoom: phone ? 13.8 : 14.2, pitch: 60, bearing: -12 + (index % 5) * 3, ...(phone ? { offset: [0, -130] as [number, number] } : {}) };
			if (fly && !reduced && !saveData) {
				flying = true;
				map.flyTo({ ...camera, duration: 2000, essential: true });
			} else map.jumpTo(camera);
			clearTimeout(orbit);
			if (fly && playing && !reduced) {
				orbit = window.setTimeout(() => {
					if (playing) map.easeTo({ bearing: map.getBearing() + 7, duration: 4200, essential: true });
				}, 2100);
			}
			schedule();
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
			}
		});

		if (reduced || saveData) {
			setPlaying(false);
			if (playBtn) playBtn.hidden = true;
		}
		update(tour[0]!);
		activeSlug = tour[0]!.slug;
		if (playing) schedule();

		// The active stop breathes: a soft base pulse, 30 fps, off under reduced motion.
		if (!reduced) {
			let last = 0;
			const tick = (time: number) => {
				if (!moving && time - last > 40) {
					drawBeams();
					last = time;
				}
				requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
		}
	};

	// ---------- the sun and the sea, applied to the live map ----------
	const updateSunHud = (next: Sky) => {
		const timeEl = root.querySelector<HTMLElement>("[data-sun-time]");
		const stateEl = root.querySelector<HTMLElement>("[data-sun-state]");
		if (timeEl) timeEl.textContent = next.localTime;
		if (stateEl) stateEl.textContent = payload.skyLabels[next.state] ?? "";
		(window as any).__atlasSun = {
			azimuth: next.azimuth,
			altitude: next.altitude,
			state: next.state,
			localTime: next.localTime,
			place: payload.sunPlace,
			debugTime: payload.debugTime,
		};
	};

	const applySky = (next: Sky) => {
		sky = next;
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

	const startSea = () => {
		(window as any).__atlasSea = {
			animated: seaAnimated,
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
		let last = 0;
		const tick = (time: number) => {
			if (seaVisible && !document.hidden && time - last > (phone ? 120 : 70)) {
				last = time;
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
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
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
		if (!phone && !reduced) drawBirds(root, sky.beams.ink);
		drawBeams();
		drawInset();
		startTour();
		startSea();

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
			camera: () => ({ zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), center: map.getCenter() }),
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
		if (!readout) return;
		const center = map.getCenter();
		readout.textContent = `${Math.abs(center.lat).toFixed(2)}°${center.lat >= 0 ? "N" : "S"} · ${Math.abs(center.lng).toFixed(2)}°${center.lng >= 0 ? "E" : "W"}`;
	};
	// The server renders the camera's centre; this keeps it true after a fit or a drag.
	updateReadout();
	map.on("move", () => {
		updateReadout();
		drawInset();
	});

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

function drawBirds(root: HTMLElement, ink = PALETTE.ink) {
	if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
	const connection = (navigator as any).connection;
	if (connection?.saveData) return;
	if (matchMedia("(max-width: 720px)").matches) return;

	const canvas = document.createElement("canvas");
	canvas.className = "ca-map__birds";
	canvas.setAttribute("aria-hidden", "true");
	root.append(canvas);
	const context = canvas.getContext("2d");
	if (!context) return;
	let width = 0;
	let height = 0;
	let visible = true;

	const resize = () => {
		const dpr = Math.min(window.devicePixelRatio || 1, 2);
		width = root.clientWidth;
		height = root.clientHeight;
		canvas.width = Math.round(width * dpr);
		canvas.height = Math.round(height * dpr);
		canvas.style.width = `${width}px`;
		canvas.style.height = `${height}px`;
		context.setTransform(dpr, 0, 0, dpr, 0, 0);
	};
	resize();
	addEventListener("resize", resize, { passive: true });

	const birds = [
		{ x: 0.16, y: 0.2, s: 1, phase: 0 },
		{ x: 0.42, y: 0.12, s: 0.8, phase: 2.1 },
		{ x: 0.68, y: 0.24, s: 1.15, phase: 4.2 },
		{ x: 0.84, y: 0.16, s: 0.7, phase: 1.2 },
	];

	const render = (time: number) => {
		if (!visible) return;
		context.clearRect(0, 0, width, height);
		context.strokeStyle = rgba(ink, 0.4);
		context.lineWidth = 1.1;
		for (const bird of birds) {
			const drift = ((time * 0.000018 + bird.phase) % 1.3) - 0.15;
			const x = (bird.x + drift) * width;
			const y = bird.y * height + Math.sin(time * 0.0004 + bird.phase) * 10;
			const span = 7 * bird.s;
			const flap = Math.sin(time * 0.0016 + bird.phase) * 2.4 * bird.s;
			context.beginPath();
			context.moveTo(x - span, y + flap);
			context.quadraticCurveTo(x - span * 0.45, y - 2.4 * bird.s, x, y);
			context.quadraticCurveTo(x + span * 0.45, y - 2.4 * bird.s, x + span, y + flap);
			context.stroke();
		}
		requestAnimationFrame(render);
	};
	requestAnimationFrame(render);

	const io = new IntersectionObserver((entries) => {
		visible = entries[0]?.isIntersecting ?? false;
		if (visible) requestAnimationFrame(render);
	});
	io.observe(root);
	document.addEventListener("visibilitychange", () => {
		visible = !document.hidden;
		if (visible) requestAnimationFrame(render);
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
