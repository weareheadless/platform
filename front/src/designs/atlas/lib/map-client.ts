/**
 * The live map, loaded after the page has painted and only when the map is near the
 * viewport. The first paint is the canvas in `components/Map.astro`; this replaces it with
 * MapLibre, the self-hosted Protomaps basemap, the building-height layer and the beams.
 *
 * Nothing here runs under Save-Data beyond the canvas, and the birds never run under
 * reduced motion. On a phone the heights layer and the birds are skipped.
 */
type MapPayload = {
	id: string;
	locale: "en" | "es";
	mode: "home" | "listings" | "town";
	center: [number, number] | null;
	zoom: number | null;
	points: [number, number, number | null, string, string, string, string, number][];
	towns: string[];
	fxFresh: boolean;
	poiUrl: string | null;
	attribution: string;
};

const PALETTE = {
	land: "#efe7d7",
	water: "#cfe8e3",
	deep: "#bcdedb",
	fringe: "#dcf0eb",
	beach: "#ecd9b8",
	jungle: "#dce6d5",
	jungleDense: "#d0dfc6",
	wetland: "#d8e3d6",
	ink: "#141413",
	coral: "#d97757",
	coralInk: "#9d4321",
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
			link.href = "/atlas-map/maplibre-atlas.css";
			link.dataset.atlasMaplibre = "1";
			document.head.append(link);
		}
		const script = document.createElement("script");
		script.src = "/atlas-map/maplibre-atlas.js";
		script.async = true;
		script.onload = () => resolve((window as any).maplibregl);
		script.onerror = () => reject(new Error("maplibre failed"));
		document.head.append(script);
	});
	return maplibrePromise;
}

const rgba = (hex: string, alpha: number) => {
	const value = parseInt(hex.slice(1), 16);
	return `rgba(${(value >> 16) & 255},${(value >> 8) & 255},${value & 255},${alpha})`;
};

function styleFor(payload: MapPayload, phone: boolean) {
	const ink = PALETTE.ink;
	const mono = ["costa-mono"];
	const style: any = {
		version: 8 as const,
		name: "Atlas light",
		glyphs: "/atlas-map/glyphs/{fontstack}/{range}.pbf",
		sources: {
			basemap: { type: "vector" as const, url: "pmtiles:///atlas-map/basemap.pmtiles", attribution: "© OpenStreetMap · Protomaps" },
			heights: { type: "vector" as const, url: "pmtiles:///atlas-map/heights.pmtiles" },
			pois: { type: "geojson" as const, data: { type: "FeatureCollection" as const, features: [] } },
		},
		layers: [
			{ id: "bg", type: "background" as const, paint: { "background-color": PALETTE.land } },
			{ id: "earth", type: "fill" as const, source: "basemap", "source-layer": "earth", paint: { "fill-color": PALETTE.land } },
			{
				id: "vegetation",
				type: "fill" as const,
				source: "basemap",
				"source-layer": "landuse",
				filter: ["in", ["get", "kind"], ["literal", ["forest", "wood", "scrub", "nature_reserve", "national_park", "park", "garden", "recreation_ground", "grassland", "grass", "golf_course", "wetland", "marsh", "swamp"]]],
				paint: {
					"fill-color": ["match", ["get", "kind"], ["forest", "wood", "scrub"], PALETTE.jungleDense, ["wetland", "marsh", "swamp"], PALETTE.wetland, ["nature_reserve", "national_park"], PALETTE.jungle, "#e4ead6"],
				},
			},
			{ id: "beach", type: "fill" as const, source: "basemap", "source-layer": "landuse", filter: ["in", ["get", "kind"], ["literal", ["beach", "sand"]]], paint: { "fill-color": PALETTE.beach, "fill-opacity": 0.9 } },
			{
				id: "water",
				type: "fill" as const,
				source: "basemap",
				"source-layer": "water",
				filter: ["in", ["get", "kind"], ["literal", ["water", "ocean", "lake", "river", "stream", "strait", "bay", "lagoon"]]],
				paint: {
					"fill-color": ["interpolate", ["linear"], ["zoom"], 6, ["match", ["get", "kind"], ["ocean"], PALETTE.deep, PALETTE.water], 12, PALETTE.water, 15, PALETTE.water],
				},
			},
			{
				id: "fringe",
				type: "line" as const,
				source: "basemap",
				"source-layer": "water",
				filter: ["in", ["get", "kind"], ["literal", ["ocean", "strait", "bay"]]],
				paint: {
					"line-color": PALETTE.fringe,
					"line-width": ["interpolate", ["linear"], ["zoom"], 8, 6, 11, 12, 13, 26, 15, 52],
					"line-blur": ["interpolate", ["linear"], ["zoom"], 8, 3, 13, 11, 17, 42],
					"line-opacity": 0.62,
				},
			},
			{
				id: "coast",
				type: "line" as const,
				source: "basemap",
				"source-layer": "water",
				filter: ["in", ["get", "kind"], ["literal", ["ocean", "bay", "strait"]]],
				paint: { "line-color": PALETTE.beach, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.8, 12, 1.4, 16, 3] },
			},
			{
				id: "roads-path",
				type: "line" as const,
				source: "basemap",
				"source-layer": "roads",
				filter: ["==", ["get", "kind"], "path"],
				minzoom: 12.5,
				paint: { "line-color": rgba(ink, 0.07), "line-width": ["interpolate", ["linear"], ["zoom"], 12.5, 0.3, 16, 0.7] },
			},
			{
				id: "roads-minor",
				type: "line" as const,
				source: "basemap",
				"source-layer": "roads",
				filter: ["in", ["get", "kind"], ["literal", ["minor_road", "rail"]]],
				paint: { "line-color": rgba(ink, 0.1), "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.3, 13, 0.7, 16, 1.4] },
			},
			{
				id: "roads-major",
				type: "line" as const,
				source: "basemap",
				"source-layer": "roads",
				filter: ["in", ["get", "kind"], ["literal", ["major_road", "highway"]]],
				paint: { "line-color": rgba(ink, 0.14), "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.4, 11, 0.9, 16, 2.2] },
			},
			{
				// The building layer as a fine translucent wireframe: the height footprint
				// in plan, with the extrusion below kept at a whisper.
				id: "heights-line",
				type: "line" as const,
				source: "heights",
				"source-layer": "buildings",
				minzoom: 13.4,
				paint: { "line-color": rgba(ink, 0.28), "line-width": ["interpolate", ["linear"], ["zoom"], 13.4, 0.35, 16, 0.9], "line-opacity": 0.75 },
			},
			{
				id: "heights-3d",
				type: "fill-extrusion" as const,
				source: "heights",
				"source-layer": "buildings",
				minzoom: 13.4,
				paint: {
					"fill-extrusion-color": "#d7d0bd",
					"fill-extrusion-height": ["coalesce", ["get", "height"], 6],
					"fill-extrusion-opacity": 0.28,
					"fill-extrusion-vertical-gradient": true,
				},
			},
			{
				id: "places",
				type: "symbol" as const,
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
				paint: { "text-color": rgba(ink, 0.5), "text-halo-color": PALETTE.land, "text-halo-width": 1.2 },
			},
			{
				id: "pois",
				type: "circle" as const,
				source: "pois",
				paint: {
					"circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 2.2, 14, 3.4, 17, 4.6],
					"circle-color": ["get", "color"],
					"circle-opacity": 0.85,
					"circle-stroke-width": ["case", ["==", ["get", "well"], 1], 1, 0],
					"circle-stroke-color": PALETTE.land,
				},
			},
		],
	};
	// A phone gets the same map without the building-height layer: it is the heaviest part
	// of the scene and the beams, roads and water carry the read on a small screen.
	if (phone) style.layers = style.layers.filter((layer: any) => layer.id !== "heights-line" && layer.id !== "heights-3d");
	return style;
}

function drawBirds(root: HTMLElement) {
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
	let frame = 0;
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
		context.strokeStyle = "rgba(20,20,19,0.42)";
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
		if (time - frame > 33) {
			frame = time;
			requestAnimationFrame(render);
		} else {
			requestAnimationFrame(render);
		}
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

function fitBounds(points: MapPayload["points"], padding: number) {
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
	] as [[number, number], [number, number]];
}

async function boot(root: HTMLElement, payload: MapPayload) {
	const maplibregl = await loadMapLibre();
	if (!maplibregl) return;
	const mount = root.querySelector<HTMLElement>("[data-map-mount]");
	if (!mount) return;
	const tip = root.querySelector<HTMLElement>("[data-map-tip]");
	const readout = root.querySelector<HTMLElement>("[data-map-readout]");
	const phone = matchMedia("(max-width: 720px)").matches;
	const bounds = fitBounds(payload.points, 40);

	const options: any = {
		container: mount,
		style: styleFor(payload, phone),
		attributionControl: false,
		dragRotate: false,
		touchPitch: false,
		maxZoom: 16.5,
		minZoom: 6.5,
		antialias: !phone,
		...(phone ? { pixelRatio: Math.min(window.devicePixelRatio || 1, 2) } : {}),
		pitch: payload.mode === "town" ? 52 : 56,
		bearing: phone ? -34 : -10,
		center: payload.center ?? [-87.35, 20.24],
		zoom: payload.zoom ?? 8.6,
	};
	const map = new maplibregl.Map(options);
	map.on("error", (event: any) => console.warn("[atlas] map error", event?.error?.message ?? event));

	// The signature: one thin light beam per priced listing, drawn in screen space so it
	// stays a filament at every zoom instead of a footprint that shrinks below a pixel.
	const beams = document.createElement("canvas");
	beams.className = "ca-map__beams";
	beams.setAttribute("aria-hidden", "true");
	root.append(beams);
	const context = beams.getContext("2d");
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	const prices = payload.points.map((point) => point[2]).filter((value): value is number => value !== null);
	const sorted = [...prices].sort((a, b) => b - a);
	const coralFrom = sorted.length ? sorted[Math.max(0, Math.floor(sorted.length * 0.1) - 1)]! : Infinity;
	const maxLog = Math.log10(Math.max(...prices, 10));
	const minLog = Math.log10(Math.max(Math.min(...prices), 10));
	let projected: { x: number; y: number; point: MapPayload["points"][number]; height: number }[] = [];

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
		const tallest = height * 0.42;
		projected = [];
		for (const point of payload.points) {
			const screen = map.project([point[0], point[1]]);
			if (screen.x < -40 || screen.x > width + 40 || screen.y < -40 || screen.y > height + 80) continue;
			if (point[2] === null) {
				context.strokeStyle = "rgba(20,20,19,0.55)";
				context.lineWidth = 1;
				context.beginPath();
				context.arc(screen.x, screen.y, 3, 0, Math.PI * 2);
				context.stroke();
				projected.push({ x: screen.x, y: screen.y, point, height: 0 });
				continue;
			}
			const norm = (Math.log10(Math.max(point[2], 10)) - minLog) / (maxLog - minLog || 1);
			const beam = 16 + norm * tallest;
			const coral = point[2] >= coralFrom;
			context.strokeStyle = coral ? "rgba(217,119,87,0.95)" : "rgba(20,20,19,0.55)";
			context.lineWidth = coral ? 1.6 : 1;
			context.beginPath();
			context.moveTo(screen.x, screen.y);
			context.lineTo(screen.x, screen.y - beam);
			context.stroke();
			context.fillStyle = coral ? "rgba(217,119,87,0.95)" : "rgba(20,20,19,0.55)";
			context.beginPath();
			context.arc(screen.x, screen.y - beam, coral ? 2 : 1.3, 0, Math.PI * 2);
			context.fill();
			projected.push({ x: screen.x, y: screen.y, point, height: beam });
		}
	};
	map.on("render", drawBeams);
	map.on("resize", drawBeams);

	const nearest = (x: number, y: number) => {
		let best: { item: (typeof projected)[number]; distance: number } | null = null;
		for (const item of projected) {
			const distance = Math.hypot(item.x - x, item.y - (item.y - item.height / 2));
			const along = x >= item.x - 8 && x <= item.x + 8 && y >= item.y - item.height - 10 && y <= item.y + 12;
			if (!along) continue;
			if (!best || distance < best.distance) best = { item, distance };
		}
		return best?.item ?? null;
	};

	const showTip = (item: (typeof projected)[number]) => {
		if (!tip) return;
		tip.innerHTML = `<strong>${escapeHtml(item.point[4])}</strong><span>${escapeHtml(item.point[5])} · ${escapeHtml(item.point[6])}</span>`;
		tip.style.left = `${item.x}px`;
		tip.style.top = `${item.y - item.height}px`;
		tip.classList.add("is-on");
	};
	const hideTip = () => tip?.classList.remove("is-on");
	map.on("mousemove", (event: any) => {
		const hit = nearest(event.point.x, event.point.y);
		if (hit) {
			map.getCanvas().style.cursor = "pointer";
			showTip(hit);
		} else {
			map.getCanvas().style.cursor = "";
			hideTip();
		}
	});
	map.on("mouseout", hideTip);
	map.on("click", (event: any) => {
		const hit = nearest(event.point.x, event.point.y);
		if (hit) location.href = `${payload.locale === "es" ? "/es" : ""}/listings/${hit.point[3]}`;
	});

	map.on("load", () => {
		if (bounds && !payload.center) {
			map.fitBounds(bounds, { padding: { top: 90, bottom: 90, left: 60, right: 60 }, pitch: options.pitch, bearing: options.bearing, duration: 0, maxZoom: payload.mode === "town" ? 13.4 : 9.6 });
		}
		root.classList.add("is-live");
		if (!phone) drawBirds(root);
	});

	if (readout) {
		map.on("move", () => {
			const center = map.getCenter();
			readout.textContent = `${Math.abs(center.lat).toFixed(2)}°${center.lat >= 0 ? "N" : "S"} · ${Math.abs(center.lng).toFixed(2)}°${center.lng >= 0 ? "E" : "W"}`;
		});
	}

	// The POI layer arrives after the map: it is one compact document per town.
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

	// Category filter chips, wired by the town page.
	root.addEventListener("atlas:filter", (event: any) => {
		const category = event.detail?.category ?? null;
		if (!map.getLayer("pois")) return;
		map.setFilter("pois", category ? ["==", ["get", "category"], category] : null);
	});
	root.addEventListener("atlas:fly", (event: any) => {
		const { lng, lat } = event.detail ?? {};
		if (typeof lng === "number" && typeof lat === "number") map.flyTo({ center: [lng, lat], zoom: 14.4, duration: 1400 });
	});
}

function escapeHtml(value: string) {
	return String(value).replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character] ?? character);
}

export function initMaps() {
	const nodes = [...document.querySelectorAll<HTMLElement>("[data-map]")];
	if (!nodes.length) return;
	const connection = (navigator as any).connection;
	const saveData = Boolean(connection?.saveData);
	for (const node of nodes) {
		if (saveData) continue;
		const raw = node.querySelector("[data-map-data]")?.textContent;
		if (!raw) continue;
		let payload: MapPayload;
		try {
			payload = JSON.parse(raw);
		} catch {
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
