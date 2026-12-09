/**
 * The Atlas map style, for a pre-rendered plate.
 *
 * This mirrors `styleFor` in `../../src/designs/atlas/lib/map-client.ts` layer for layer,
 * minus the things a still must not carry: no POI layer, no beams, no tour, no instrument.
 * The palette and the light are not copied here: the renderer computes the design pack's own
 * `Sky` from `sun.ts` (the same `sunFor`/`skyFor` the page uses) and hands it to `build`, so a
 * plate is the ground the live map draws at that camera and that hour.
 *
 * Loaded as a plain script by `plate.html`; exposes `window.AtlasPlateStyle`.
 */
(function () {
	const MONO = ["costa-mono"];

	const WATER_KINDS = ["water", "ocean", "lake", "river", "stream", "strait", "bay", "lagoon"];
	const COAST_KINDS = ["ocean", "bay", "strait", "lagoon"];
	const VEGETATION_KINDS = [
		"forest", "wood", "scrub", "nature_reserve", "national_park", "park", "garden",
		"recreation_ground", "grassland", "grass", "golf_course", "wetland", "marsh", "swamp",
	];

	function build(sky, base) {
		const ground = sky.ground;
		const waterFilter = ["in", ["get", "kind"], ["literal", WATER_KINDS]];
		const coastFilter = ["in", ["get", "kind"], ["literal", COAST_KINDS]];
		return {
			version: 8,
			name: "Atlas plate",
			glyphs: `${base}glyphs/{fontstack}/{range}.pbf`,
			light: { anchor: "viewport", ...sky.light },
			sources: {
				basemap: { type: "vector", url: `pmtiles://${base}basemap.pmtiles`, attribution: "© OpenStreetMap · Protomaps" },
				heights: { type: "vector", url: `pmtiles://${base}heights.pmtiles` },
			},
			layers: [
				{ id: "bg", type: "background", paint: { "background-color": ground.bg } },
				{ id: "earth", type: "fill", source: "basemap", "source-layer": "earth", paint: { "fill-color": ground.earth, "fill-opacity": 1 } },
				{
					id: "vegetation", type: "fill", source: "basemap", "source-layer": "landuse",
					filter: ["in", ["get", "kind"], ["literal", VEGETATION_KINDS]],
					paint: { "fill-color": ground.vegetation, "fill-opacity": 1 },
				},
				{ id: "beach", type: "fill", source: "basemap", "source-layer": "landuse", filter: ["in", ["get", "kind"], ["literal", ["beach", "sand"]]], paint: { "fill-color": ground.beach, "fill-opacity": 1 } },
				{
					id: "urban", type: "fill", source: "basemap", "source-layer": "landuse",
					filter: ["in", ["get", "kind"], ["literal", ["residential", "commercial", "retail", "industrial"]]],
					maxzoom: 15,
					paint: { "fill-color": ground.urban, "fill-opacity": 1 },
				},
				{ id: "ground-tint", type: "fill", source: "basemap", "source-layer": "earth", paint: { "fill-color": ground.tintLand, "fill-opacity": ground.tintOpacity } },
				{ id: "water", type: "fill", source: "basemap", "source-layer": "water", filter: waterFilter, paint: { "fill-color": ground.water, "fill-opacity": 1 } },
				{ id: "water-tint", type: "fill", source: "basemap", "source-layer": "water", filter: waterFilter, paint: { "fill-color": ground.tintWater, "fill-opacity": ground.tintOpacity } },
				{
					id: "shallow", type: "line", source: "basemap", "source-layer": "water", filter: coastFilter,
					paint: {
						"line-color": ground.shallow,
						"line-width": ["interpolate", ["linear"], ["zoom"], 8, 8, 12, 16, 15, 36],
						"line-blur": ["interpolate", ["linear"], ["zoom"], 8, 4, 15, 24],
						"line-opacity": 0.7,
					},
				},
				{
					id: "sand-band", type: "line", source: "basemap", "source-layer": "water", filter: coastFilter,
					paint: { "line-color": ground.sand, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 2, 12, 4, 15, 8], "line-opacity": 0.9 },
				},
				{
					id: "surf", type: "line", source: "basemap", "source-layer": "water", filter: coastFilter,
					paint: { "line-color": ground.surf, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1.5, 12, 2.5, 15, 5], "line-blur": ["interpolate", ["linear"], ["zoom"], 8, 1.5, 15, 3], "line-opacity": 0.8 },
				},
				{
					id: "coast", type: "line", source: "basemap", "source-layer": "water", filter: coastFilter,
					paint: { "line-color": ground.coast, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 12, 0.8, 16, 1.2] },
				},
				{
					id: "road-casing-path", type: "line", source: "basemap", "source-layer": "roads",
					filter: ["==", ["get", "kind"], "path"], minzoom: 12.5,
					paint: { "line-color": ground.roadCasing, "line-width": ["interpolate", ["linear"], ["zoom"], 12.5, 0.7, 16, 1.5] },
				},
				{
					id: "roads-path", type: "line", source: "basemap", "source-layer": "roads",
					filter: ["==", ["get", "kind"], "path"], minzoom: 12.5,
					paint: { "line-color": ground.road, "line-width": ["interpolate", ["linear"], ["zoom"], 12.5, 0.3, 16, 0.7] },
				},
				{
					// A casing under each carriageway: what makes a road read as a road.
					id: "road-casing-minor", type: "line", source: "basemap", "source-layer": "roads",
					filter: ["in", ["get", "kind"], ["literal", ["minor_road", "rail"]]],
					paint: { "line-color": ground.roadCasing, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.1, 13, 2.0, 16, 3.4], "line-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0.3, 10.5, 1] },
				},
				{
					id: "roads-minor", type: "line", source: "basemap", "source-layer": "roads",
					filter: ["in", ["get", "kind"], ["literal", ["minor_road", "rail"]]],
					paint: { "line-color": ground.roadMinor, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 13, 1.1, 16, 2.0], "line-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0.3, 10.5, 1] },
				},
				{
					id: "road-casing-major", type: "line", source: "basemap", "source-layer": "roads",
					filter: ["in", ["get", "kind"], ["literal", ["major_road", "highway"]]],
					paint: { "line-color": ground.roadCasing, "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1.4, 11, 2.6, 16, 5.2], "line-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0.3, 10.5, 1] },
				},
				{
					id: "roads-major", type: "line", source: "basemap", "source-layer": "roads",
					filter: ["in", ["get", "kind"], ["literal", ["major_road", "highway"]]],
					paint: { "line-color": ground.roadMajor, "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.8, 11, 1.6, 16, 3.4], "line-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0.3, 10.5, 1] },
				},
				{
					id: "heights-line", type: "line", source: "heights", "source-layer": "buildings", minzoom: 13.6,
					paint: { "line-color": ground.edge, "line-width": ["interpolate", ["linear"], ["zoom"], 13.6, 0.4, 16, 0.75] },
				},
				{
					id: "heights-3d", type: "fill-extrusion", source: "heights", "source-layer": "buildings", minzoom: 13.2,
					paint: {
						"fill-extrusion-color": ground.walls,
						"fill-extrusion-height": ["coalesce", ["get", "height"], 6],
						"fill-extrusion-opacity": 1,
						"fill-extrusion-vertical-gradient": true,
					},
				},
				{
					id: "places", type: "symbol", source: "basemap", "source-layer": "places", minzoom: 7,
					filter: ["in", ["get", "kind"], ["literal", ["locality", "region"]]],
					layout: {
						"text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
						"text-font": MONO,
						"text-transform": "uppercase",
						"text-letter-spacing": 0.16,
						"text-size": ["interpolate", ["linear"], ["zoom"], 7, 9, 12, 10, 15, 11],
						"text-max-width": 8,
						"text-padding": 6,
					},
					paint: { "text-color": ground.label, "text-halo-color": ground.labelHalo, "text-halo-width": 1.4 },
				},
			],
		};
	}

	/**
	 * A tile of the field's own colour with a darker dot — the same texture the live map
	 * paints over sea, jungle, land and sand. Fixed phase: no live wave drift in a still.
	 */
	function dotPattern(background, dot, size, radius, dx, dy) {
		dx = dx || 0;
		dy = dy || 0;
		const canvas = document.createElement("canvas");
		canvas.width = size;
		canvas.height = size;
		const context = canvas.getContext("2d");
		context.fillStyle = background;
		context.fillRect(0, 0, size, size);
		context.fillStyle = dot;
		for (const ox of [-size, 0, size]) {
			for (const oy of [-size, 0, size]) {
				context.beginPath();
				context.arc(size / 2 + dx + ox, size / 2 + dy + oy, radius, 0, Math.PI * 2);
				context.fill();
			}
		}
		return context.getImageData(0, 0, size, size);
	}

	/**
	 * The canopy tile: the vegetation class's own green with a staggered field of dark dots.
	 * Fixed seed, so two renders of the same plate are pixel-identical.
	 */
	function canopyPattern(background, size) {
		size = size || 64;
		const canvas = document.createElement("canvas");
		canvas.width = size;
		canvas.height = size;
		const context = canvas.getContext("2d");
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
		// Fixed-seed scatter, not the woven grid: the plate and the live coast share it.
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

	/** The dot fields and the sky/fog, in the same order the live map applies them on load. */
	function dress(map, sky, seaRadius) {
		const ground = sky.ground;
		map.addImage("dots-land", dotPattern(ground.earth, ground.earthDot, 12, 0.9));
		map.addImage("dots-sea", dotPattern(ground.water, ground.waterDot, 8, seaRadius));
		map.addImage("dots-jungle", dotPattern(ground.vegetation, ground.vegetationDot, 9, 1.0));
		map.addImage("dots-beach", dotPattern(ground.beach, ground.beachDot, 6, 0.9));
		map.addImage("canopy-veg", canopyPattern(ground.vegetation, 64));
		map.setPaintProperty("earth", "fill-pattern", "dots-land");
		map.setPaintProperty("vegetation", "fill-pattern", "canopy-veg");
		map.setPaintProperty("vegetation", "fill-opacity", 0.75);
		map.setPaintProperty("water", "fill-pattern", "dots-sea");
		map.setPaintProperty("beach", "fill-pattern", "dots-beach");
		if (typeof map.setSky === "function") {
			map.setSky({
				"sky-color": ground.fog,
				"horizon-color": ground.bg,
				"fog-color": ground.fog,
				"sky-horizon-blend": 0.6,
				"horizon-fog-blend": 0.5,
				"fog-ground-blend": 0.18,
				"atmosphere-blend": sky.state === "night" ? 0.9 : 0.55,
			});
		}
		if (typeof map.setFog === "function") {
			map.setFog({
				color: ground.fog,
				"high-color": ground.bg,
				"horizon-blend": 0.18,
				"space-color": sky.state === "night" ? "#0d1118" : ground.bg,
				"star-intensity": sky.state === "night" ? 0.25 : 0,
			});
		}
		map.setLight({ anchor: "viewport", ...sky.light });
	}

	window.AtlasPlateStyle = { build, dress, dotPattern, canopyPattern };
})();
