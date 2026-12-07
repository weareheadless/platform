/**
 * The plate renderer page: one MapLibre map, a fixed camera, a fixed hour, no interaction.
 *
 * `renderPlate(spec)` is called from the Node orchestrator. It rebuilds the map (or reuses
 * one), waits for every tile and a few frames, and returns the plate's metadata: the camera
 * read back from MapLibre, the sky, and the lon/lat→pixel maps (a best-fit affine for a later
 * overlay that wants six numbers, and the near-exact homography for the same window).
 */
(function () {
	let current = null;

	const raf = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

	async function settle(map, timeout = 45000) {
		const started = performance.now();
		// `loaded()` means every source has settled; `areTilesLoaded()` means no tile is in
		// flight. Three frames after both, the last paint is on the canvas.
		while (performance.now() - started < timeout) {
			if (map.loaded() && map.areTilesLoaded()) {
				await raf();
				await raf();
				await raf();
				if (map.loaded() && map.areTilesLoaded()) return;
			}
			await new Promise((resolve) => setTimeout(resolve, 80));
		}
		throw new Error("map did not settle");
	}

	function solve(matrix, vector) {
		const n = vector.length;
		const a = matrix.map((row, i) => row.concat([vector[i]]));
		for (let col = 0; col < n; col += 1) {
			let pivot = col;
			for (let row = col + 1; row < n; row += 1) if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
			if (Math.abs(a[pivot][col]) < 1e-12) throw new Error("singular fit");
			[a[col], a[pivot]] = [a[pivot], a[col]];
			const d = a[col][col];
			for (let j = col; j <= n; j += 1) a[col][j] /= d;
			for (let row = 0; row < n; row += 1) {
				if (row === col) continue;
				const f = a[row][col];
				if (!f) continue;
				for (let j = col; j <= n; j += 1) a[row][j] -= f * a[col][j];
			}
		}
		return a.map((row) => row[n]);
	}

	function leastSquares(rows, values) {
		// rows: [ [p1..pk] ]; normal equations A^T A x = A^T b
		const k = rows[0].length;
		const ata = Array.from({ length: k }, () => new Array(k).fill(0));
		const atb = new Array(k).fill(0);
		for (let i = 0; i < rows.length; i += 1) {
			for (let r = 0; r < k; r += 1) {
				atb[r] += rows[i][r] * values[i];
				for (let c = 0; c < k; c += 1) ata[r][c] += rows[i][r] * rows[i][c];
			}
		}
		return solve(ata, atb);
	}

	/**
	 * Fit both maps around the camera centre. The affine is a local linearisation over a
	 * radius that suits the class (a listing's neighbours, a town's listings, a coast patch);
	 * the homography covers the wide visible ground and is the exact projective map. Both are
	 * fitted by projecting a lon/lat grid with MapLibre itself, never a model of the camera.
	 */
	function fitProjections(map, center, width, height, plateClass) {
		const lng0 = center[0];
		const lat0 = center[1];
		const zoom = map.getZoom();
		// MapLibre's world is 512 px per tile: metres per pixel at the centre.
		const mpp = (78271.51696402048 * Math.cos((lat0 * Math.PI) / 180)) / Math.pow(2, zoom);
		const metersPerDegLat = 110540;
		const metersPerDegLng = 111320 * Math.cos((lat0 * Math.PI) / 180);
		const radius = { coast: 0.15, town: 0.02, listing: 0.008 }[plateClass] ?? 0.01;
		const wide = Math.min(0.6, (width * mpp) / metersPerDegLng / 2 * 0.8);

		const grid = (radiusDeg) => {
			const points = [];
			const N = 10;
			const dLng = radiusDeg;
			const dLat = (radiusDeg * metersPerDegLng) / metersPerDegLat;
			for (let i = 0; i <= N; i += 1) {
				for (let j = 0; j <= N; j += 1) {
					const lng = lng0 - dLng + (2 * dLng * i) / N;
					const lat = lat0 - dLat + (2 * dLat * j) / N;
					const p = map.project([lng, lat]);
					points.push({ u: lng - lng0, v: lat - lat0, x: p.x, y: p.y });
				}
			}
			return points;
		};

		// The affine is the tangent at the camera centre: exact where a listing's beam sits,
		// and a first-order map around it. (A best-fit over the patch would drift off the
		// centre under pitch, which is the one point that must not move.)
		const origin = map.project([lng0, lat0]);
		const delta = radius / 20;
		const px = map.project([lng0 + delta, lat0]);
		const mx = map.project([lng0 - delta, lat0]);
		const py = map.project([lng0, lat0 + delta]);
		const my = map.project([lng0, lat0 - delta]);
		const a = (px.x - mx.x) / (2 * delta);
		const b = (py.x - my.x) / (2 * delta);
		const d = (px.y - mx.y) / (2 * delta);
		const e = (py.y - my.y) / (2 * delta);
		const affine = [a, b, origin.x - a * lng0 - b * lat0, d, e, origin.y - d * lng0 - e * lat0];
		// The affine is a tangent map: exact at the centre and good to 2 px inside a radius
		// that is reported with it. Shrink the radius until that holds.
		let validRadius = radius;
		let affineResidual = [];
		for (let attempt = 0; attempt < 12; attempt += 1) {
			affineResidual = grid(validRadius).map((s) => {
				const lng = s.u + lng0;
				const lat = s.v + lat0;
				const x = affine[0] * lng + affine[1] * lat + affine[2];
				const y = affine[3] * lng + affine[4] * lat + affine[5];
				return Math.hypot(x - s.x, y - s.y);
			});
			if (Math.max(...affineResidual) <= 2) break;
			validRadius /= 2;
		}

		const homographySamples = grid(wide);
		const rows = [];
		const values = [];
		for (const s of homographySamples) {
			rows.push([s.u, s.v, 1, 0, 0, 0, -s.x * s.u, -s.x * s.v]);
			values.push(s.x);
			rows.push([0, 0, 0, s.u, s.v, 1, -s.y * s.u, -s.y * s.v]);
			values.push(s.y);
		}
		const h = leastSquares(rows, values);
		const H = [h[0], h[1], h[2] - h[0] * lng0 - h[1] * lat0, h[3], h[4], h[5] - h[3] * lng0 - h[4] * lat0, h[6], h[7], 1 - h[6] * lng0 - h[7] * lat0];
		const homographyResidual = homographySamples.map((s) => {
			const lng = s.u + lng0;
			const lat = s.v + lat0;
			const w = H[6] * lng + H[7] * lat + H[8];
			const x = (H[0] * lng + H[1] * lat + H[2]) / w;
			const y = (H[3] * lng + H[4] * lat + H[5]) / w;
			return Math.hypot(x - s.x, y - s.y);
		});
		const stats = (list) => ({
			maxResidualPx: Math.round(Math.max(...list) * 100) / 100,
			rmsResidualPx: Math.round(Math.sqrt(list.reduce((t, v) => t + v * v, 0) / list.length) * 100) / 100,
		});
		return {
			affine: {
				matrix: affine.map((v) => Math.round(v * 1e6) / 1e6),
				validRadiusDeg: Math.round(validRadius * 1e6) / 1e6,
				samples: affineResidual.length,
				...stats(affineResidual),
			},			homography: {
				matrix: H.map((v) => Math.round(v * 1e9) / 1e9),
				windowRadiusDeg: Math.round(wide * 1e6) / 1e6,
				samples: homographySamples.length,
				...stats(homographyResidual),
			},
		};
	}

	function paintSky(host, sky, horizonPct) {
		const skyTop = { night: "#101b2e", dawn: "#e8cdb8", day: "#e9e2d6", midday: "#ece6da", golden: "#e9c39a" }[sky.state] ?? "#e9e2d6";
		host.style.height = `${horizonPct}%`;
		host.innerHTML = `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
			<defs><linearGradient id="plate-sky" x1="0" y1="0" x2="0" y2="1">
				<stop offset="0" style="stop-color:${skyTop}" />
				<stop offset="0.68" style="stop-color:${sky.ground.fog}" />
				<stop offset="1" style="stop-color:${sky.ground.fog}" />
			</linearGradient></defs>
			<path fill="url(#plate-sky)" d="M0,100 C28,78 72,78 100,100 L100,0 L0,0 Z" />
			<path fill="none" stroke="${sky.state === "night" ? "rgba(246,241,231,0.5)" : "rgba(20,20,19,0.5)"}" stroke-width="1" vector-effect="non-scaling-stroke" d="M0,100 C28,78 72,78 100,100" />
		</svg>`;
	}

	window.renderPlate = async function (spec) {
		const stage = document.getElementById("stage");
		const host = document.getElementById("map");
		const skyHost = document.getElementById("sky");
		stage.style.width = `${spec.width}px`;
		stage.style.height = `${spec.height}px`;
		stage.style.background = spec.sky.ground.bg;
		paintSky(skyHost, spec.sky, spec.horizonPct ?? 28);

		if (current) {
			current.remove();
			current = null;
		}

		const map = new maplibregl.Map({
			container: host,
			style: AtlasPlateStyle.build(spec.sky, spec.base),
			attributionControl: false,
			interactive: false,
			dragRotate: false,
			touchPitch: false,
			maxZoom: 17,
			minZoom: 2,
			maxPitch: 85,
			antialias: true,
			preserveDrawingBuffer: true,
			pixelRatio: 1,
			fadeDuration: 0,
			renderWorldCopies: true,
			center: spec.camera.center,
			zoom: spec.camera.zoom,
			pitch: spec.camera.pitch,
			bearing: spec.camera.bearing,
		});
		current = map;
		map.on("error", (event) => console.warn("[plate] map error", event?.error?.message ?? event));

		await new Promise((resolve) => map.once("load", resolve));
		AtlasPlateStyle.dress(map, spec.sky, spec.seaRadius);
		map.jumpTo({ center: spec.camera.center, zoom: spec.camera.zoom, pitch: spec.camera.pitch, bearing: spec.camera.bearing });
		map.resize();
		await settle(map);

		const center = map.getCenter();
		const meta = {
			camera: {
				center: [Math.round(center.lng * 1e6) / 1e6, Math.round(center.lat * 1e6) / 1e6],
				zoom: Math.round(map.getZoom() * 1000) / 1000,
				pitch: Math.round(map.getPitch() * 1000) / 1000,
				bearing: Math.round(map.getBearing() * 1000) / 1000,
			},
			sky: {
				state: spec.sky.state,
				azimuth: Math.round(spec.sky.azimuth * 100) / 100,
				altitude: Math.round(spec.sky.altitude * 100) / 100,
				localTime: spec.sky.localTime,
				light: spec.sky.light,
			},
			projection: fitProjections(map, [center.lng, center.lat], spec.width, spec.height, spec.class),
			layers: map.getStyle().layers.map((layer) => layer.id),
		};
		window.__plateMeta = meta;
		return meta;
	};
})();
