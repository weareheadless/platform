/**
 * The live map: the same ground as the still (Protomaps vector tiles drawn as an editorial
 * relief), with the catalogue as native MapLibre layers — clustered dots at the coast, one dot
 * per development up close, the selected one in coral.
 *
 * It is loaded only when the visitor asks for it (`activateMap`), never on page load. Once it
 * is up, MapLibre renders on demand: there is no tour, no per-frame overlay and no animation
 * loop, so an idle map costs nothing.
 */
import { MAP_BASE } from "./map-assets";
import { initPoiOverlay } from "./poi-overlay";

type Town = { name: string; lng: number; lat: number; n: number };

type MapPayload = {
	id: string;
	locale: "en" | "es";
	mode: "home" | "listings" | "town" | "listing";
	center: [number, number] | null;
	zoom: number | null;
	pitch: number | null;
	points: [number, number, number | null, string, string, string, string, number][];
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
	vegetation: "#cfe0c2",
	water: "#b9ded9",
	beach: "#ecd9b8",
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

function styleFor(payload: MapPayload, phone: boolean) {
	const mono = ["costa-mono"];
	const waterFilter = ["in", ["get", "kind"], ["literal", ["water", "ocean", "lake", "river", "stream", "strait", "bay", "lagoon"]]];
	const coastFilter = ["in", ["get", "kind"], ["literal", ["ocean", "bay", "strait", "lagoon"]]];
	const style: any = {
		version: 8,
		name: "Atlas",
		glyphs: `${MAP_BASE}glyphs/{fontstack}/{range}.pbf`,
		// A warm, low sun on the volumes: the buildings read as ivory, never grey.
		light: { anchor: "viewport", color: "#fff4e4", intensity: 0.32, position: [1.2, 200, 40] },
		sources: {
			basemap: { type: "vector", url: `pmtiles://${MAP_BASE}basemap.pmtiles`, attribution: "© OpenStreetMap · Protomaps" },
			heights: { type: "vector", url: `pmtiles://${MAP_BASE}heights.pmtiles` },
			listings: { type: "geojson", data: listingsGeoJson(payload), cluster: true, clusterRadius: 46, clusterMaxZoom: 11 },
			pois: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
		},
		layers: [
			{ id: "bg", type: "background", paint: { "background-color": PALETTE.ivory } },
			{ id: "earth", type: "fill", source: "basemap", "source-layer": "earth", paint: { "fill-color": PALETTE.earth } },
			{
				id: "vegetation",
				type: "fill",
				source: "basemap",
				"source-layer": "landuse",
				filter: ["in", ["get", "kind"], ["literal", ["forest", "wood", "scrub", "nature_reserve", "national_park", "park", "garden", "recreation_ground", "grassland", "grass", "golf_course", "wetland", "marsh", "swamp"]]],
				paint: { "fill-color": PALETTE.vegetation },
			},
			{ id: "beach", type: "fill", source: "basemap", "source-layer": "landuse", filter: ["in", ["get", "kind"], ["literal", ["beach", "sand"]]], paint: { "fill-color": PALETTE.beach } },
			{ id: "water", type: "fill", source: "basemap", "source-layer": "water", filter: waterFilter, paint: { "fill-color": PALETTE.water } },
			{
				id: "shallow",
				type: "line",
				source: "basemap",
				"source-layer": "water",
				filter: coastFilter,
				paint: { "line-color": "#d8efea", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 8, 12, 16, 15, 36], "line-blur": ["interpolate", ["linear"], ["zoom"], 8, 4, 15, 24], "line-opacity": 0.7 },
			},
			{
				id: "sand-band",
				type: "line",
				source: "basemap",
				"source-layer": "water",
				filter: coastFilter,
				paint: { "line-color": PALETTE.beach, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 2, 12, 4, 15, 8], "line-opacity": 0.9 },
			},
			{
				id: "coast",
				type: "line",
				source: "basemap",
				"source-layer": "water",
				filter: coastFilter,
				paint: { "line-color": "rgba(20,20,19,0.55)", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 12, 0.8, 16, 1.2] },
			},
			{
				id: "roads-minor",
				type: "line",
				source: "basemap",
				"source-layer": "roads",
				filter: ["in", ["get", "kind"], ["literal", ["minor_road", "rail"]]],
				paint: { "line-color": "rgba(20,20,19,0.14)", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.3, 13, 0.6, 16, 1.1] },
			},
			{
				id: "roads-major",
				type: "line",
				source: "basemap",
				"source-layer": "roads",
				filter: ["in", ["get", "kind"], ["literal", ["major_road", "highway"]]],
				paint: { "line-color": "rgba(20,20,19,0.14)", "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.4, 11, 0.8, 16, 1.8] },
			},
			{
				// The one 3D layer: pale volumes where the catalogue is read, gone at the coast view.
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
				paint: { "text-color": "rgba(20,20,19,0.6)", "text-halo-color": PALETTE.ivory, "text-halo-width": 1.4 },
			},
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
				id: "listing-halo",
				type: "circle",
				source: "listings",
				filter: ["!", ["has", "point_count"]],
				paint: {
					"circle-radius": ["case", ["boolean", ["feature-state", "selected"], false], 13, ["boolean", ["feature-state", "hover"], false], 9, 0],
					"circle-color": PALETTE.coral,
					"circle-opacity": 0.18,
				},
			},
			{
				id: "listing-dot",
				type: "circle",
				source: "listings",
				filter: ["!", ["has", "point_count"]],
				paint: {
					"circle-radius": ["interpolate", ["linear"], ["zoom"], 6, 3, 12, 3.6, 16, 5],
					"circle-color": ["case", ["boolean", ["feature-state", "selected"], false], PALETTE.coral, ["==", ["get", "coral"], 1], PALETTE.coral, PALETTE.ink],
					"circle-stroke-width": 1.4,
					"circle-stroke-color": PALETTE.ivory,
				},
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
					"circle-stroke-color": PALETTE.ivory,
				},
			},
		],
	};
	if (phone) {
		// A phone keeps the ground and the camera; the building volumes are the part dropped.
		style.layers = style.layers.filter((layer: any) => layer.id !== "buildings");
	}
	return style;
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
				priced: point[2] !== null ? 1 : 0,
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

const selectedIds = new Set<string>();

async function boot(root: HTMLElement, payload: MapPayload) {
	const maplibregl = await loadMapLibre();
	if (!maplibregl) return;
	const mount = root.querySelector<HTMLElement>("[data-map-mount]");
	if (!mount) return;
	const info = root.querySelector<HTMLAnchorElement>("[data-map-info]");
	const infoTown = root.querySelector<HTMLElement>("[data-map-info-town]");
	const infoName = root.querySelector<HTMLElement>("[data-map-info-name]");
	const infoPrice = root.querySelector<HTMLElement>("[data-map-info-price]");
	const readoutEl = root.querySelector<HTMLElement>("[data-map-readout]");
	const phone = matchMedia("(max-width: 720px)").matches;
	const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
	const camera = cameraFor(payload, phone);

	const map = new maplibregl.Map({
		container: mount,
		style: styleFor(payload, phone),
		attributionControl: false,
		dragRotate: false,
		touchPitch: false,
		maxZoom: 17,
		minZoom: 6,
		maxPitch: 60,
		antialias: false,
		...(phone ? { pixelRatio: Math.min(window.devicePixelRatio || 1, 1.5) } : {}),
		center: camera.center,
		zoom: camera.zoom,
		pitch: camera.pitch,
		bearing: camera.bearing,
		// The map is not the whole page on a phone: one finger scrolls the page, two move the map.
		...(phone ? { cooperativeGestures: true } : {}),
	});
	map.on("error", (event: any) => console.warn("[atlas] map error", event?.error?.message ?? event));
	// The coast view centres in the map's visible area, not under the Explorer's sidebar.
	if (payload.explorer && !payload.explorer.city && !payload.explorer.dev && !phone) map.setPadding({ left: 420, right: 0, top: 0, bottom: 0 });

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
	map.on("mousemove", (event: any) => {
		const feature = map.queryRenderedFeatures(event.point, { layers: ["listing-dot"] })[0];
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
	map.on("mouseout", hideInfo);
	map.on("click", (event: any) => {
		const cluster = map.queryRenderedFeatures(event.point, { layers: ["listing-cluster"] })[0];
		if (cluster) {
			const source = map.getSource("listings") as any;
			source.getClusterExpansionZoom(cluster.properties.cluster_id, (error: any, zoom: number) => {
				if (!error) map.easeTo({ center: (cluster.geometry as any).coordinates, zoom, duration: reduced ? 0 : 500 });
			});
			return;
		}
		const feature = map.queryRenderedFeatures(event.point, { layers: ["listing-dot"] })[0];
		if (!feature) return;
		if (payload.explorer) {
			const base = payload.locale === "es" ? "/es" : "/";
			location.href = `${base}?dev=${encodeURIComponent(String(feature.properties.slug))}`;
			return;
		}
		showInfo(feature);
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

	map.on("load", () => {
		map.addImage("dots-land", dotPattern(PALETTE.earth, "#c9bda6", 12, 0.9));
		map.addImage("dots-sea", dotPattern(PALETTE.water, "#6fb3ac", 8, 1.1));
		map.addImage("dots-jungle", dotPattern(PALETTE.vegetation, "#8aa874", 9, 1.0));
		map.addImage("dots-beach", dotPattern(PALETTE.beach, "#c9a86f", 6, 0.9));
		map.setPaintProperty("earth", "fill-pattern", "dots-land");
		map.setPaintProperty("vegetation", "fill-pattern", "dots-jungle");
		map.setPaintProperty("water", "fill-pattern", "dots-sea");
		map.setPaintProperty("beach", "fill-pattern", "dots-beach");

		frame();
		markSelected();
		root.classList.add("is-live");
		requestAnimationFrame(() => map.resize());

		(window as any).__atlasMap = {
			mode: payload.mode,
			layers: map.getStyle().layers.map((layer: any) => layer.id),
			patterns: ["dots-land", "dots-sea", "dots-jungle", "dots-beach"].every((name) => Boolean(map.getImage(name))),
			liveAt: Math.round(performance.now()),
			explorer: Boolean(payload.explorer),
			camera: () => ({ zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), center: map.getCenter() }),
			raw: map,
			renders: () => (window as any).__atlasRenders ?? 0,
			moving: () => map.isMoving(),
			counts: { points: payload.points.length, towns: payload.towns.length },
		};
	});
	map.on("render", () => { (window as any).__atlasRenders = ((window as any).__atlasRenders ?? 0) + 1; });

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

	root.addEventListener("atlas:filter", (event: any) => {
		const category = event.detail?.category ?? null;
		if (!map.getLayer("pois")) return;
		map.setFilter("pois", category ? ["==", ["get", "category"], category] : null);
	});
	root.addEventListener("atlas:fly", (event: any) => {
		const { lng, lat } = event.detail ?? {};
		if (typeof lng === "number" && typeof lat === "number") map.flyTo({ center: [lng, lat], zoom: 15, duration: 1200 });
	});
	// A homepage journey owns its camera, not the wheel. Free exploration is explicit.
	if (root.closest("[data-map-journey]")) {
		map.scrollZoom.disable();
		const handlers = ["dragPan", "dragRotate", "touchZoomRotate", "doubleClickZoom", "keyboard"];
		const setInteractive = (enabled: boolean) => {
			for (const name of handlers) if (map[name]) map[name][enabled ? "enable" : "disable"]();
			map.scrollZoom.disable();
		};
		setInteractive(false);
		root.addEventListener("atlas:journey-camera", (event: any) => map.jumpTo(event.detail));
		root.addEventListener("atlas:journey-interactive", (event: any) => setInteractive(Boolean(event.detail)));
		document.addEventListener("astro:before-swap", () => map.remove(), { once: true });
	}

	// The page fades the still out only when there is a frame to replace it with.
	await new Promise<void>((resolve) => {
		if (map.loaded()) resolve();
		else map.once("load", () => resolve());
	});
}

/**
 * Turn the still into the live map. Resolves once the first map frame is on screen; the page
 * keeps the still underneath until then, and keeps it for good if this rejects.
 */
export function activateMap(root: HTMLElement): Promise<void> {
	const raw = root.querySelector("[data-map-data]")?.textContent;
	if (!raw) return Promise.reject(new Error("no map payload"));
	let payload: MapPayload;
	try {
		payload = JSON.parse(raw);
	} catch {
		return Promise.reject(new Error("bad map payload"));
	}
	return boot(root, payload);
}
