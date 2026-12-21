/*
 * Costa Atlas V4 — Riviera Maya rooftop diversity kit · city runtime adapter
 *
 * Drop-in Three.js adapter for the whole-Tulum V4 city runtime. The city manifest
 * carries one optional entry, manifest.shared.roof (schema atlas-v4-roof-kit/1),
 * describing per-sector instance batches. The adapter:
 *   - builds the shared prototype geometries + 2 shared materials once;
 *   - prefetches a tiny batch JSON per sector (local coords relative to the sector
 *     bounds, identical to the other sector meshes);
 *   - attaches one merged vertex-coloured mesh (+ one water mesh when the sector has
 *     pools) as a child of the sector's THREE.Group, so the existing sector reveal,
 *     visibility, shadows and memory accounting keep working unchanged;
 *   - also supports mode:"instanced" (one InstancedMesh per prototype) for hosts
 *     that prefer GPU instancing or the isolated showcase.
 *
 * The adapter never reads listing state, camera state, selected area or active view.
 * Everything it draws is generic artistic decoration, not a verified property feature.
 */
import { KIT_CONFIG, ROOF_KIT_SCHEMA, ROOF_KIT_VERSION, ROOF_BATCH_SCHEMA } from "./roof-catalog.mjs";
import { buildPrototypeGeometries } from "./roof-prototypes.mjs";

const STRIDE = 6; // x, y, z, yaw, scale, tint

function joinUrl(base, rel) {
	if (/^(https?:)?\//.test(rel) || rel.startsWith("data:") || rel.startsWith("blob:")) return rel;
	return base.replace(/\/?$/, "/") + rel.replace(/^\.?\//, "");
}

export function createRoofKit(THREE, opts = {}) {
	const config = opts.config || KIT_CONFIG;
	const state = {
		manifest: null, entry: null, baseUrl: opts.baseUrl || "./",
		mode: opts.mode || "merged",
		protos: null, materials: null,
		batches: new Map(),         // key -> batch (parsed)
		promises: new Map(),        // key -> Promise<batch|null>
		attached: new Map(),        // key -> { group, stats, mode }
		enabled: opts.enabled !== false,
		stats: { sectors: 0, instances: 0, triangles: 0, solidTriangles: 0, waterTriangles: 0, drawCalls: 0, gpuBytes: 0, batchBytes: 0, batches: 0, errors: 0, byPrototype: {}, byKind: {} },
		errors: [],
	};

	function ensureBuilt() {
		if (state.protos) return;
		state.protos = buildPrototypeGeometries(THREE, config);
		state.materials = {
			solid: new THREE.MeshStandardMaterial({ name: "roofs:solid", vertexColors: true, roughness: 0.86, metalness: 0.0, side: THREE.DoubleSide }),
			water: new THREE.MeshStandardMaterial({ name: "roofs:water", vertexColors: true, roughness: 0.16, metalness: 0.0, side: THREE.DoubleSide }),
		};
		if (typeof opts.patchMaterial === "function") {
			opts.patchMaterial(state.materials.solid, "solid");
			opts.patchMaterial(state.materials.water, "water");
		}
	}

	function setManifest(manifest, baseUrl) {
		ensureBuilt();
		state.manifest = manifest || null;
		state.entry = manifest && manifest.shared ? manifest.shared.roof || null : null;
		if (baseUrl) state.baseUrl = baseUrl;
		if (state.entry && state.entry.schema && state.entry.schema !== ROOF_KIT_SCHEMA) throw new Error("roof manifest schema mismatch: " + state.entry.schema);
		if (state.entry && state.entry.version && state.entry.version !== ROOF_KIT_VERSION) throw new Error("roof manifest version mismatch: " + state.entry.version);
		return state.entry;
	}

	function batchUrl(key) {
		const e = state.entry;
		if (!e) return null;
		if (e.sectors && e.sectors[key]) return joinUrl(state.baseUrl, typeof e.sectors[key] === "string" ? e.sectors[key] : e.sectors[key].url);
		if (e.batchPattern) return joinUrl(state.baseUrl, e.batchPattern.replace("{key}", key));
		return null;
	}

	function fetchBatch(key) {
		if (state.batches.has(key)) return Promise.resolve(state.batches.get(key));
		if (state.promises.has(key)) return state.promises.get(key);
		const url = batchUrl(key);
		if (!url || typeof fetch !== "function") return Promise.resolve(null);
		const p = fetch(url, { cache: "default" }).then((res) => {
			if (!res.ok) throw new Error("roof batch HTTP " + res.status + " for " + key);
			return res.json();
		}).then((batch) => {
			if (!batch || batch.schema !== ROOF_BATCH_SCHEMA) throw new Error("bad roof batch schema for " + key);
			state.batches.set(key, batch);
			state.stats.batches++;
			state.stats.batchBytes += batch.bytes || JSON.stringify(batch).length;
			return batch;
		}).catch((err) => {
			state.stats.errors++;
			state.errors.push({ key, error: String((err && err.message) || err) });
			if (typeof opts.onError === "function") opts.onError(err, key);
			return null;
		});
		state.promises.set(key, p);
		return p;
	}

	function prefetch(key) { return fetchBatch(key); }

	/* ---- merged mode: copy indexed prototype vertices/triangles into per-sector typed arrays */
	function buildMerged(key, batch) {
		const names = Object.keys(batch.instances || {});
		let solidVerts = 0, waterVerts = 0, solidTris = 0, waterTris = 0, count = 0;
		for (const name of names) {
			const arr = batch.instances[name];
			const n = Math.floor(arr.length / STRIDE);
			if (!n) continue;
			const proto = state.protos[name];
			if (!proto) throw new Error("unknown roof prototype in batch: " + name);
			count += n;
			solidVerts += n * proto.solid.attributes.position.count;
			solidTris += n * proto.solidTris;
			if (proto.water) { waterVerts += n * proto.water.attributes.position.count; waterTris += n * proto.waterTris; }
		}
		const makeTarget = (verts, tris) => ({
			position: new Float32Array(verts * 3), normal: new Int8Array(verts * 3), color: new Uint8Array(verts * 3),
			index: new Uint32Array(tris * 3), verts, tris, vo: 0, io: 0,
		});
		const out = { solid: makeTarget(solidVerts, solidTris) };
		if (waterVerts) out.water = makeTarget(waterVerts, waterTris);
		// prototype by prototype (cache-friendly): transform shared prototype vertices once per instance
		for (const name of names) {
			const arr = batch.instances[name];
			const n = Math.floor(arr.length / STRIDE);
			if (!n) continue;
			const proto = state.protos[name];
			const parts = [[out.solid, proto.solid]];
			if (proto.water && out.water) parts.push([out.water, proto.water]);
			for (const [target, geo] of parts) {
				const gp = geo.attributes.position.array, gn = geo.attributes.normal.array, gc = geo.attributes.color.array, gi = geo.index.array;
				const vc = geo.attributes.position.count, ic = gi.length;
				let vo = target.vo, io = target.io;
				for (let i = 0; i < n; i++) {
					const o = i * STRIDE;
					const ix = arr[o], iy = arr[o + 1], iz = arr[o + 2], yaw = arr[o + 3], sc = arr[o + 4], tint = arr[o + 5] != null ? arr[o + 5] : 1;
					const cs = Math.cos(yaw), sn = Math.sin(yaw);
					for (let k = 0; k < vc; k++) {
						const a = k * 3, w = (vo + k) * 3;
						const vx = gp[a], vy = gp[a + 1], vz = gp[a + 2];
						target.position[w] = ix + (vx * cs + vz * sn) * sc;
						target.position[w + 1] = iy + vy * sc;
						target.position[w + 2] = iz + (-vx * sn + vz * cs) * sc;
						const nx = gn[a], ny = gn[a + 1], nz = gn[a + 2];
						target.normal[w] = Math.max(-127, Math.min(127, Math.round(nx * cs + nz * sn)));
						target.normal[w + 1] = Math.max(-127, Math.min(127, ny));
						target.normal[w + 2] = Math.max(-127, Math.min(127, Math.round(-nx * sn + nz * cs)));
						target.color[w] = Math.min(255, Math.round(gc[a] * tint));
						target.color[w + 1] = Math.min(255, Math.round(gc[a + 1] * tint));
						target.color[w + 2] = Math.min(255, Math.round(gc[a + 2] * tint));
					}
					for (let k = 0; k < ic; k++) target.index[io + k] = gi[k] + vo;
					vo += vc; io += ic;
				}
				target.vo = vo; target.io = io;
			}
		}
		const group = new THREE.Group();
		group.name = `roofs:${key}`;
		group.userData.roofKit = { key, count, solidTris, waterTris, mode: "merged" };
		let draws = 0, gpuBytes = 0;
		const meshes = [];
		for (const kind of ["solid", "water"]) {
			const t = out[kind];
			if (!t || !t.verts) continue;
			const g = new THREE.BufferGeometry();
			g.setAttribute("position", new THREE.BufferAttribute(t.position, 3));
			g.setAttribute("normal", new THREE.BufferAttribute(t.normal, 3, true));
			g.setAttribute("color", new THREE.BufferAttribute(t.color, 3, true));
			g.setIndex(new THREE.BufferAttribute(t.index, 1));
			g.computeBoundingBox();
			g.computeBoundingSphere();
			const m = new THREE.Mesh(g, state.materials[kind]);
			m.name = `roofs:${kind}:${key}`;
			m.castShadow = true; m.receiveShadow = true;
			m.matrixAutoUpdate = false;
			group.add(m); meshes.push(m); draws++;
			gpuBytes += t.position.byteLength + t.normal.byteLength + t.color.byteLength + t.index.byteLength;
		}
		return { group, meshes, draws, gpuBytes, triangles: solidTris + waterTris, solidTris, waterTris, count };
	}

	/* ---- instanced mode: shared prototype geometry + per-instance matrix / tint */
	function buildInstanced(key, batch) {
		const group = new THREE.Group();
		group.name = `roofs:${key}`;
		group.userData.roofKit = { key, mode: "instanced" };
		const meshes = [];
		let draws = 0, gpuBytes = 0, count = 0, solidTris = 0, waterTris = 0;
		const m4 = new THREE.Matrix4(), pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scl = new THREE.Vector3(), yAxis = new THREE.Vector3(0, 1, 0), col = new THREE.Color();
		for (const name of Object.keys(batch.instances || {})) {
			const arr = batch.instances[name];
			const n = Math.floor(arr.length / STRIDE);
			if (!n) continue;
			const proto = state.protos[name];
			if (!proto) throw new Error("unknown roof prototype in batch: " + name);
			count += n; solidTris += n * proto.solidTris; waterTris += n * (proto.waterTris || 0);
			for (const [geo, mat, tag] of [[proto.solid, state.materials.solid, "solid"], [proto.water, state.materials.water, "water"]]) {
				if (!geo) continue;
				const im = new THREE.InstancedMesh(geo, mat, n);
				im.name = `roofs:${tag}:${name}:${key}`;
				im.castShadow = true; im.receiveShadow = true;
				const colors = new Float32Array(n * 3);
				for (let i = 0; i < n; i++) {
					const o = i * STRIDE;
					pos.set(arr[o], arr[o + 1], arr[o + 2]);
					quat.setFromAxisAngle(yAxis, arr[o + 3]);
					scl.setScalar(arr[o + 4]);
					m4.compose(pos, quat, scl);
					im.setMatrixAt(i, m4);
					const tint = arr[o + 5] != null ? arr[o + 5] : 1;
					col.setRGB(tint, tint, tint);
					colors[i * 3] = tint; colors[i * 3 + 1] = tint; colors[i * 3 + 2] = tint;
				}
				im.instanceMatrix.needsUpdate = true;
				im.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
				im.instanceColor.needsUpdate = true;
				im.computeBoundingBox(); im.computeBoundingSphere();
				group.add(im); meshes.push(im); draws++;
				gpuBytes += n * (16 + 3) * 4;
			}
		}
		return { group, meshes, draws, gpuBytes, triangles: solidTris + waterTris, solidTris, waterTris, count };
	}

	function accumulate(batch, sign) {
		const st = state.stats;
		for (const name of Object.keys(batch.instances || {})) {
			const n = Math.floor(batch.instances[name].length / STRIDE);
			if (!n) continue;
			st.byPrototype[name] = (st.byPrototype[name] || 0) + sign * n;
			const kind = config.prototypes[name] ? config.prototypes[name].kind : "other";
			st.byKind[kind] = (st.byKind[kind] || 0) + sign * n;
			if (st.byPrototype[name] <= 0) delete st.byPrototype[name];
			if (st.byKind[kind] <= 0) delete st.byKind[kind];
		}
	}

	function attachBuilt(key, batch, group, built) {
		if (state.attached.has(key)) detachSector(key);
		group.add(built.group);
		built.group.visible = state.enabled;
		state.attached.set(key, { group: built.group, built, batch, meshes: built.meshes });
		const st = state.stats;
		st.sectors++; st.instances += built.count; st.triangles += built.triangles; st.solidTriangles += built.solidTris; st.waterTriangles += built.waterTris;
		st.drawCalls += built.draws; st.gpuBytes += built.gpuBytes;
		accumulate(batch, 1);
		built.group.traverse((o) => { if (o.isMesh) o.matrixAutoUpdate = false; });
		return built.group;
	}

	/* Attach a sector batch to the sector's existing THREE.Group. Works synchronously when
	 * the batch was prefetched; otherwise fetches and attaches when it arrives. */
	function attachSector(key, group, meta) {
		const sectorMeta = meta || (state.manifest && state.manifest.sectors ? state.manifest.sectors[key] : null);
		const origin = sectorMeta && sectorMeta.bounds ? [sectorMeta.bounds[0], sectorMeta.bounds[1]] : null;
		const doAttach = (batch) => {
			if (!batch) return null;
			if (!origin) { state.errors.push({ key, error: "missing sector bounds for roof attach" }); state.stats.errors++; return null; }
			if (batch.origin && (Math.abs(batch.origin[0] - origin[0]) > 0.01 || Math.abs(batch.origin[1] - origin[1]) > 0.01)) {
				state.errors.push({ key, error: "batch origin does not match sector bounds" }); state.stats.errors++; return null;
			}
			const built = state.mode === "instanced" ? buildInstanced(key, batch) : buildMerged(key, batch);
			if (!built.count) return null; // empty sector batch: attach nothing, add no draw call
			return attachBuilt(key, batch, group, built);
		};
		if (state.batches.has(key)) return Promise.resolve(doAttach(state.batches.get(key)));
		return fetchBatch(key).then(doAttach);
	}

	function attachBatch(key, batch, group, meta) {
		const sectorMeta = meta || (state.manifest && state.manifest.sectors ? state.manifest.sectors[key] : null);
		state.batches.set(key, batch);
		const built = state.mode === "instanced" ? buildInstanced(key, batch) : buildMerged(key, batch);
		if (!built.count) return null; // empty sector batch: attach nothing
		return attachBuilt(key, batch, group, built);
	}

	function detachSector(key) {
		const rec = state.attached.get(key);
		if (!rec) return false;
		if (rec.group.parent) rec.group.parent.remove(rec.group);
		if (state.mode !== "instanced") for (const m of rec.meshes) if (m.geometry && m.geometry !== state.protos) m.geometry.dispose();
		const st = state.stats, b = rec.built;
		st.sectors--; st.instances -= b.count; st.triangles -= b.triangles; st.solidTriangles -= b.solidTris; st.waterTriangles -= b.waterTris;
		st.drawCalls -= b.draws; st.gpuBytes -= b.gpuBytes;
		accumulate(rec.batch, -1);
		state.attached.delete(key);
		return true;
	}

	function setEnabled(flag) {
		state.enabled = !!flag;
		for (const rec of state.attached.values()) rec.group.visible = state.enabled;
		return state.enabled;
	}

	function getStats() {
		return {
			schema: ROOF_KIT_SCHEMA, version: ROOF_KIT_VERSION, mode: state.mode, enabled: state.enabled,
			sectorsAttached: state.stats.sectors, instances: state.stats.instances,
			triangles: state.stats.triangles, solidTriangles: state.stats.solidTriangles, waterTriangles: state.stats.waterTriangles,
			drawCalls: state.stats.drawCalls, gpuBytes: state.stats.gpuBytes, batchBytes: state.stats.batchBytes,
			batchesLoaded: state.stats.batches, errors: state.stats.errors,
			byPrototype: { ...state.stats.byPrototype }, byKind: { ...state.stats.byKind },
			prototypes: Object.fromEntries(Object.entries(state.protos || {}).map(([k, v]) => [k, { triangles: v.triangles, solidTris: v.solidTris, waterTris: v.waterTris, heightM: v.height, kind: v.kind }])),
			attachedKeys: [...state.attached.keys()],
			lastErrors: state.errors.slice(-5),
		};
	}

	function dispose() {
		for (const key of [...state.attached.keys()]) detachSector(key);
		if (state.protos) for (const p of Object.values(state.protos)) { p.solid && p.solid.dispose(); p.water && p.water.dispose(); }
		if (state.materials) { state.materials.solid.dispose(); state.materials.water.dispose(); }
		state.protos = null; state.materials = null; state.batches.clear(); state.promises.clear();
	}

	return {
		setManifest, prefetch, attachSector, attachBatch, detachSector, setEnabled, getStats, dispose,
		ensureBuilt,
		get materials() { return state.materials; },
		get prototypes() { return state.protos; },
		get entry() { return state.entry; },
		setMode(mode) { state.mode = mode === "instanced" ? "instanced" : "merged"; },
	};
}
