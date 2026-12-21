/*
 * Costa Atlas V4 City — camera contract, views, clamps, optional aerial tour.
 * Aerial-only elevated camera: zoom/altitude clamp [32, 3600] m AGL (listing context
 * tested 35–50 m above ground with roof clearance), pitch clamp [-82, -10] deg, heading free. Every input, transition,
 * redirect, deep link and flight sample passes through clampPose().
 */
export const FOV_DEG = 46;
export const CLAMP = {
	minAltM: 32,
	maxAltM: 3600,
	minPitchDeg: -82,
	maxPitchDeg: -12,
	targetX: [-4500, 6200],
	targetZ: [-5900, 6000],
};
export const PROFILE_KEYS = ["desktop", "phone"];

// Three distinct selection levels: city -> neighbourhood -> listing. Every level has a
// separate authored resting pose per profile; the tightest elevated camera is reserved for
// the listing level (35–55 m AGL, verified above local roofs, no street detail).
export const VIEW_DEFS = {
	city: {
		level: 1,
		label: { en: "City", es: "Ciudad" },
		desktop: { target: [-100, -400], alt: 430, heading: 104, pitch: -25 },
		phone: { target: [40, -430], alt: 500, heading: 104, pitch: -26 },
		area: { anchor: [-80, -300], name: { en: "Aldea Zama", es: "Aldea Zama" } },
	},
	neighbourhood: {
		level: 2,
		label: { en: "Neighbourhood", es: "Barrio" },
		desktop: { target: [-170, -260], alt: 220, heading: 82, pitch: -35 },
		phone: { target: [-170, -260], alt: 260, heading: 84, pitch: -37 },
		area: { anchor: [-140, -220], name: { en: "Aldea Zama", es: "Aldea Zama" } },
	},
	listing: {
		level: 3,
		label: { en: "Listing", es: "Anuncio" },
		desktop: { target: [-185, -290], alt: 50, heading: 70, pitch: -28 },
		phone: { target: [-185, -290], alt: 68, heading: 72, pitch: -30 },
		area: { anchor: [-220, -300], name: { en: "Aldea Zama", es: "Aldea Zama" } },
	},
};
export const VIEW_ORDER = ["city", "neighbourhood", "listing"];
export const VIEW_ALIASES = {
	overview: "city", aldea: "neighbourhood", tulum: "neighbourhood", playa: "neighbourhood", muwan: "listing",
	min80: "listing", home: "city", ciudad: "city", barrio: "neighbourhood", anuncio: "listing",
};
export function resolveViewId(id) {
	const k = String(id || "").toLowerCase();
	if (VIEW_DEFS[k]) return k;
	return VIEW_ALIASES[k] || null;
}

const rad = (d) => d * Math.PI / 180;
const deg = (r) => r * 180 / Math.PI;
export function normalizeHeading(h) {
	let x = Number(h) || 0;
	x = ((x % 360) + 360) % 360;
	if (x > 180) x -= 360;
	return x;
}
export function profileForWidth(width) { return width < 700 ? "phone" : "desktop"; }

// Ground target of the screen-centre ray for a camera pose.
export function groundTargetFromPose(p) {
	const h = rad(p.headingDeg), pitch = rad(p.pitchDeg);
	const D = p.y / Math.tan(-pitch);
	return { x: p.x + Math.sin(h) * D, z: p.z - Math.cos(h) * D };
}
export function poseFromTarget(target, alt, headingDeg, pitchDeg) {
	const h = rad(headingDeg), pitch = rad(pitchDeg);
	const D = alt / Math.tan(-pitch);
	return {
		x: target[0] - Math.sin(h) * D, y: alt, z: target[1] + Math.cos(h) * D,
		headingDeg: normalizeHeading(headingDeg), pitchDeg,
	};
}

// Single clamp gate used by every camera writer (inputs, flights, deep links).
export function clampPose(pose) {
	const p = {
		x: Number.isFinite(pose.x) ? pose.x : 0,
		y: Math.max(CLAMP.minAltM, Math.min(CLAMP.maxAltM, Number.isFinite(pose.y) ? pose.y : 1500)),
		z: Number.isFinite(pose.z) ? pose.z : 0,
		headingDeg: normalizeHeading(pose.headingDeg),
		pitchDeg: Math.max(CLAMP.minPitchDeg, Math.min(CLAMP.maxPitchDeg, Number.isFinite(pose.pitchDeg) ? pose.pitchDeg : -24)),
	};
	// keep the centred ground target inside the whole-Tulum region (free pan over the city and coast)
	const t = groundTargetFromPose(p);
	const tx = Math.max(CLAMP.targetX[0], Math.min(CLAMP.targetX[1], t.x));
	const tz = Math.max(CLAMP.targetZ[0], Math.min(CLAMP.targetZ[1], t.z));
	if (tx !== t.x || tz !== t.z) {
		const h = rad(p.headingDeg), D = p.y / Math.tan(-rad(p.pitchDeg));
		p.x = tx - Math.sin(h) * D;
		p.z = tz + Math.cos(h) * D;
	}
	p.x = Math.round(p.x * 1000) / 1000; p.y = Math.round(p.y * 1000) / 1000; p.z = Math.round(p.z * 1000) / 1000;
	p.headingDeg = Math.round(p.headingDeg * 10000) / 10000; p.pitchDeg = Math.round(p.pitchDeg * 10000) / 10000;
	return p;
}
export function poseForView(id, profile) {
	const def = VIEW_DEFS[id] || VIEW_DEFS.city;
	const v = def[profile] || def.desktop;
	return clampPose(poseFromTarget(v.target, v.alt, v.heading, v.pitch));
}
export function restPoseFor(profile) {
	const v = new URLSearchParams(location.search).get("view");
	const id = resolveViewId(v) || "city";
	return { view: id, level: VIEW_DEFS[id].level, pose: poseForView(id, profile) };
}
export function poseDistance(a, b) {
	return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
export function poseNear(a, b, tolM = 2.5, tolDeg = 0.75) {
	return poseDistance(a, b) <= tolM && Math.abs(normalizeHeading(a.headingDeg - b.headingDeg)) <= tolDeg && Math.abs(a.pitchDeg - b.pitchDeg) <= tolDeg;
}

// Cubic Hermite segment evaluator (vector of numbers, uniform parameterisation).
function hermiteNum(p0, p1, m0, m1, t) {
	const t2 = t * t, t3 = t2 * t;
	return (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * p1 + (t3 - t2) * m1;
}
const poseVec = (p) => [p.x, p.y, p.z, p.headingDeg, p.pitchDeg];
const vecPose = (v) => ({ x: v[0], y: v[1], z: v[2], headingDeg: normalizeHeading(v[3]), pitchDeg: v[4] });

/** Direct view transition: smooth C1 Hermite with zero endpoint velocity and a gentle aerial arc. */
export function makeTransition(from, to, durationS) {
	const a = poseVec(from), b = poseVec(to);
	// shortest heading delta so displays never spin the long way round
	let dh = ((b[3] - a[3] + 540) % 360) - 180;
	b[3] = a[3] + dh;
	const chord = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
	const lift = Math.min(520, chord * 0.10, Math.max(0, CLAMP.maxAltM - Math.max(a[1], b[1])) * 0.8);
	return {
		kind: "transition", from: clampPose(from), to: clampPose(to), durationS: Math.max(1.2, durationS || 2.8),
		lift, f: [a, b],
		at(t) {
			const u = Math.max(0, Math.min(1, t));
			// ease-in-out blend of parameter gives zero velocity endpoints with C1 internal shape
			const s = u * u * (3 - 2 * u);
			const v = a.map((_, i) => hermiteNum(a[i], b[i], 0, 0, s));
			v[1] += lift * Math.sin(Math.PI * s);
			return clampPose(vecPose(v));
		},
	};
}

/** Optional aerial tour: rest overview -> coast -> Aldea Zama -> Muwan area -> town -> rest overview. */
export function makePath(poses, durationS) {
	const raw = poses.map(poseVec);
	for (let i = 1; i < raw.length; i++) {
		while (raw[i][3] - raw[i - 1][3] > 180) raw[i][3] -= 360;
		while (raw[i][3] - raw[i - 1][3] < -180) raw[i][3] += 360;
	}
	const n = raw.length - 1;
	const segLen = [];
	let total = 0;
	for (let i = 0; i < n; i++) {
		const a = raw[i], b = raw[i + 1];
		const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) + Math.abs(b[3] - a[3]) * 6 + Math.abs(b[4] - a[4]) * 8;
		segLen.push(Math.max(1, d)); total += segLen[i];
	}
	const tang = raw.map((_, i) => {
		if (i === 0 || i === n) return raw[i].map(() => 0);
		return raw[i].map((_, k) => (raw[i + 1][k] - raw[i - 1][k]) * 0.5);
	});
	return {
		durationS, segLen, total,
		at(t) {
			const u = Math.max(0, Math.min(1, t));
			let d = u * total;
			let i = 0;
			while (i < n - 1 && d > segLen[i]) { d -= segLen[i]; i++; }
			const local = segLen[i] > 0 ? Math.min(1, d / segLen[i]) : 1;
			const v = raw[i].map((_, k) => hermiteNum(raw[i][k], raw[i + 1][k], tang[i][k], tang[i + 1][k], local));
			return clampPose(vecPose(v));
		},
	};
}
export function makeTour(profile) {
	// Optional aerial tour rises through the three selection levels and returns to city.
	const ids = ["city", "neighbourhood", "listing", "neighbourhood", "city"];
	return { kind: "tour", ids, levels: [1, 2, 3, 2, 1], ...makePath(ids.map((id) => poseForView(id, profile)), 26) };
}
export function clampReport(pose) {
	return {
		altM: pose.y, pitchDeg: pose.pitchDeg, headingDeg: pose.headingDeg,
		withinAlt: pose.y >= CLAMP.minAltM - 1e-6 && pose.y <= CLAMP.maxAltM + 1e-6,
		withinPitch: pose.pitchDeg >= CLAMP.minPitchDeg - 1e-6 && pose.pitchDeg <= CLAMP.maxPitchDeg + 1e-6,
	};
}


// ------------------------------------------------------------------ W3 opening flight (ATLAS_FLIGHT_DIRECTION)
// One finite, ground-led shot: high/shallow approach descending into town, a slow shallow
// close-pass orbit at roof height/steep pitch, then a climb-out with real ground speed and
// >=25deg further heading change onto the resting frame. Pure functions: sampling,
// velocity, redirect continuity and the opening controller are Node-testable without WebGL.
export const OPENING_DURATION_S = 15.6;
export const OPENING_CLIMB_DURATION_S = 4.8;
export const OPENING_APPROACH_END_S = 8.4;
export const OPENING_CLOSE_END_S = 10.8;
export const OPENING_GATE_S = 6.0;
export const OPENING_PIN_ALT = { desktop: { start: 230, end: 80 }, phone: { start: 260, end: 95 } };

function _pchipSlopes(ts, vs, endSlope) {
	// Non-uniform Catmull-Rom tangents: continuous velocity through every interior key.
	// Interior waypoints are never destinations, so tangents are not zeroed at local extrema
	// (PCHIP zeroed all channels together at the orbit/climb seam and created an interior stop).
	// The final key takes an explicit endSlope (0 for a gentle rest, or the seam velocity for a
	// hand-off into the climb-out composite).
	const n = ts.length;
	const out = new Array(n).fill(0);
	if (n < 2) return out;
	for (let i = 0; i < n; i++) {
		if (i === 0) { out[i] = (vs[1] - vs[0]) / (ts[1] - ts[0]); continue; }
		if (i === n - 1) { out[i] = Number.isFinite(endSlope) ? endSlope : 0; continue; }
		out[i] = (vs[i + 1] - vs[i - 1]) / (ts[i + 1] - ts[i - 1]);
	}
	return out;
}
function _hermiteValue(v0, v1, m0, m1, h, u) {
	const u2 = u * u, u3 = u2 * u;
	return (2 * u3 - 3 * u2 + 1) * v0 + (u3 - 2 * u2 + u) * h * m0 + (-2 * u3 + 3 * u2) * v1 + (u3 - u2) * h * m1;
}
function _hermiteDeriv(v0, v1, m0, m1, h, u) {
	const u2 = u * u;
	return ((6 * u2 - 6 * u) * v0 + (3 * u2 - 4 * u + 1) * h * m0 + (-6 * u2 + 6 * u) * v1 + (3 * u2 - 2 * u) * h * m1) / h;
}
function _trackFromKeys(keys, restPose, meta) {
	const ts = keys.map((k) => k.t);
	const vals = [0, 1, 2, 3, 4].map((c) => keys.map((k) => poseVec(k.pose)[c]));
	const endSlopes = meta && Array.isArray(meta.endSlopes) ? meta.endSlopes : null;
	const slopes = vals.map((arr, c) => _pchipSlopes(ts, arr, endSlopes ? endSlopes[c] : undefined));
	const durationS = ts[ts.length - 1];
	const restVec = poseVec(restPose);
	const segFor = (t) => {
		let i = 0;
		while (i < ts.length - 2 && t > ts[i + 1]) i++;
		return i;
	};
	const at = (t) => {
		const tt = Math.max(0, Math.min(durationS, Number(t) || 0));
		if (tt <= 0) return clampPose(keys[0].pose);
		if (tt >= durationS) return clampPose({ ...restPose });
		const i = segFor(tt);
		const h = ts[i + 1] - ts[i], u = (tt - ts[i]) / h;
		const v = [0, 1, 2, 3, 4].map((c) => _hermiteValue(vals[c][i], vals[c][i + 1], slopes[c][i], slopes[c][i + 1], h, u));
		return clampPose(vecPose(v));
	};
	const velocity = (t) => {
		const tt = Number(t) || 0;
		if (tt <= 0) {
			const h = ts[1] - ts[0];
			return [0, 1, 2, 3, 4].map((c) => _hermiteDeriv(vals[c][0], vals[c][1], slopes[c][0], slopes[c][1], h, 0));
		}
		if (tt >= durationS) return [0, 0, 0, 0, 0];
		const i = segFor(tt);
		const h = ts[i + 1] - ts[i], u = (tt - ts[i]) / h;
		return [0, 1, 2, 3, 4].map((c) => _hermiteDeriv(vals[c][i], vals[c][i + 1], slopes[c][i], slopes[c][i + 1], h, u));
	};
	return { durationS, at, velocity, restPose: { ...restPose }, restVec, ts, ...meta };
}
function _openingRestTarget(restPose, opts) {
	if (Array.isArray(opts && opts.restTarget) && opts.restTarget.length >= 2) return [Number(opts.restTarget[0]), Number(opts.restTarget[1])];
	const t = groundTargetFromPose(restPose);
	return [t.x, t.z];
}
export function makeOpeningShot(profile, restPose, opts = {}) {
	const phone = profile === "phone";
	const rp = clampPose(restPose);
	const restTarget = _openingRestTarget(rp, opts);
	const restView = opts.restView || "city";
	const center = Array.isArray(opts.center) && opts.center.length >= 2
		? [Number(opts.center[0]), Number(opts.center[1])]
		: (restView === "listing" ? restTarget.slice() : (phone ? [-160, -290] : [-175, -290]));
	const H = rp.headingDeg;
	const closeAlt = phone ? 68 : 56;
	const closePitch = phone ? -46.5 : -46;
	const keys = [];
	const aTimes = [0, 1.5, 3, 4.2, 5, 5.8, 6.4, 7, 7.6, 8.4];
	const aAlt = phone ? [2500, 2000, 1320, 880, 520, 320, 220, 152, 104, 68] : [2200, 1750, 1150, 760, 450, 276, 192, 131, 91, 56];
	const aPitch = phone ? [-15, -15.5, -16.5, -18, -20, -24, -30, -37, -43, -46.5] : [-15, -15.5, -16.5, -18, -20, -24, -30, -37, -43, -46];
	const aHeadOff = [24, 23, 17, 11, 6, 3, 1, 0, 0, 0];
	const aOff = phone
		? [[-2400, -1050], [-2150, -880], [-1600, -620], [-1020, -370], [-620, -250], [-330, -135], [-165, -78], [-64, -35], [-18, -10], [0, 0]]
		: [[-2200, -1000], [-1980, -830], [-1480, -590], [-940, -340], [-570, -230], [-300, -125], [-160, -78], [-70, -38], [-28, -16], [0, 0]];
	for (let i = 0; i < aTimes.length; i++) {
		const target = [center[0] + aOff[i][0], center[1] + aOff[i][1]];
		keys.push({ t: aTimes[i], pose: clampPose(poseFromTarget(target, aAlt[i], H + aHeadOff[i], aPitch[i])) });
	}
	const oHeadOff = [-11, -22, -32];
	const oDrift = phone ? [[0.5, 0.9], [1, 1.7], [2.5, 4.5]] : [[0.4, 0.8], [0.8, 1.5], [2.5, 4.5]];
	const oAltOff = [-0.3, -0.6, -0.9];
	const oPitchOff = phone ? [-0.4, -0.6, 0] : [-0.4, -0.6, 0];
	const oTimes = [9.2, 10.0, 10.8];
	let orbitEndTarget = [center[0] + 2.5, center[1] + 4.5];
	let orbitEndAlt = closeAlt + oAltOff[oAltOff.length - 1];
	for (let i = 0; i < oTimes.length; i++) {
		const target = [center[0] + oDrift[i][0], center[1] + oDrift[i][1]];
		const alt = closeAlt + oAltOff[i];
		const pitch = closePitch + oPitchOff[i];
		const pose = poseFromTarget(target, alt, H + oHeadOff[i], pitch);
		if (i === oTimes.length - 1) {
			orbitEndTarget = target;
			orbitEndAlt = alt;
			keys.push({ t: oTimes[i], pose: clampPose(pose) });
		} else {
			keys.push({ t: oTimes[i], pose: clampPose(pose) });
		}
	}
	// Orbit ends at 10.8 s. Hand off into a C1 climb-out composite: x/z/pitch carry the
	// orbit seam velocity; heading and altitude reach their slow reversal with zero
	// derivative (only those channels flatten, x/z/pitch keep the camera moving), then the
	// 4.8 s climb-out peaks mid-way and decelerates gently onto the resting composition.
	const lastKey = keys[keys.length - 1], prevKey = keys[keys.length - 2];
	const lastVec = poseVec(lastKey.pose), prevVec = poseVec(prevKey.pose);
	const lastSpan = lastKey.t - prevKey.t;
	const orbitEndSlopes = [0, 1, 2, 3, 4].map((c) => (lastVec[c] - prevVec[c]) / lastSpan);
	orbitEndSlopes[1] = 0; // altitude flattens into the climb (smoothstep starts at zero slope)
	orbitEndSlopes[3] = 0; // heading smoothly reverses from orbit to climb-out
	const orbitMeta = {
		kind: "opening", profile, restView, restTarget, center,
		phaseAt(t) {
			if (t < OPENING_APPROACH_END_S) return "approach";
			if (t < OPENING_CLOSE_END_S) return "close-pass";
			return "climb-out";
		},
		gateS: OPENING_GATE_S,
		gatePose: null,
		endSlopes: orbitEndSlopes,
	};
	const orbitTrack = _trackFromKeys(keys, lastKey.pose, orbitMeta);
	const p0 = lastKey.pose;
	const climbD = OPENING_CLIMB_DURATION_S;
	const totalD = Math.round((OPENING_CLOSE_END_S + climbD) * 1000) / 1000;
	const climbAt = (sec) => {
		const tsec = Math.max(0, Math.min(climbD, Number(sec) || 0));
		if (tsec <= 0) return { ...p0 };
		if (tsec >= climbD) return clampPose({ ...rp });
		const u = tsec / climbD;
		const sm = u * u * (3 - 2 * u);
		const x = _hermiteValue(p0.x, rp.x, orbitEndSlopes[0], 0, climbD, u);
		const z = _hermiteValue(p0.z, rp.z, orbitEndSlopes[2], 0, climbD, u);
		const pitch = _hermiteValue(p0.pitchDeg, rp.pitchDeg, orbitEndSlopes[4], 0, climbD, u);
		const y = Math.exp(Math.log(p0.y) * (1 - sm) + Math.log(rp.y) * sm);
		const heading = p0.headingDeg + (rp.headingDeg - p0.headingDeg) * sm;
		return clampPose({ x, y, z, headingDeg: heading, pitchDeg: pitch });
	};
	const climbVel = (sec) => {
		const tsec = Math.max(0, Math.min(climbD, Number(sec) || 0));
		if (tsec <= 0) return orbitEndSlopes.slice();
		if (tsec >= climbD) return [0, 0, 0, 0, 0];
		const u = tsec / climbD;
		const dsm = (6 * u - 6 * u * u) / climbD;
		const sm = u * u * (3 - 2 * u);
		const y = Math.exp(Math.log(p0.y) * (1 - sm) + Math.log(rp.y) * sm);
		return [
			_hermiteDeriv(p0.x, rp.x, orbitEndSlopes[0], 0, climbD, u),
			y * (Math.log(rp.y) - Math.log(p0.y)) * dsm,
			_hermiteDeriv(p0.z, rp.z, orbitEndSlopes[2], 0, climbD, u),
			(rp.headingDeg - p0.headingDeg) * dsm,
			_hermiteDeriv(p0.pitchDeg, rp.pitchDeg, orbitEndSlopes[4], 0, climbD, u),
		];
	};
	const track = {
		kind: "opening", profile, restView, restTarget, center,
		durationS: totalD,
		restPose: { ...rp },
		restVec: poseVec(rp),
		ts: [...keys.map((k) => k.t), totalD],
		endSlopes: orbitEndSlopes,
		phaseAt(t) {
			if (t < OPENING_APPROACH_END_S) return "approach";
			if (t < OPENING_CLOSE_END_S) return "close-pass";
			return "climb-out";
		},
		gateS: OPENING_GATE_S,
		gatePose: null,
		at(t) {
			const tt = Math.max(0, Math.min(totalD, Number(t) || 0));
			if (tt <= 0) return orbitTrack.at(0);
			if (tt <= OPENING_CLOSE_END_S) return orbitTrack.at(tt);
			if (tt >= totalD) return clampPose({ ...rp });
			return climbAt(tt - OPENING_CLOSE_END_S);
		},
		velocity(t) {
			const tt = Number(t) || 0;
			if (tt <= 0) return orbitTrack.velocity(0);
			if (tt < OPENING_CLOSE_END_S) return orbitTrack.velocity(tt);
			if (tt >= totalD) return [0, 0, 0, 0, 0];
			return climbVel(tt - OPENING_CLOSE_END_S);
		},
	};
	track.gatePose = track.at(OPENING_GATE_S);
	return track;
}
export function makeRedirectPath(fromPose, fromVelocity, toPose, durationS = 3.4, opts = {}) {
	const duration = Math.max(1.2, Number(durationS) || 3.4);
	const from = clampPose(fromPose);
	const to = clampPose(toPose);
	const a = poseVec(from), b = poseVec(to);
	let dh = b[3] - a[3];
	while (dh > 180) dh -= 360;
	while (dh < -180) dh += 360;
	b[3] = a[3] + dh;
	const vel = [0, 1, 2, 3, 4].map((i) => {
		const v = Array.isArray(fromVelocity) ? Number(fromVelocity[i]) : 0;
		return Number.isFinite(v) ? v : 0;
	});
	const m0 = vel.slice();
	const m1 = [0, 0, 0, 0, 0];
	const at = (t) => {
		const tt = Number(t) || 0;
		if (tt <= 0) return { ...from };
		if (tt >= duration) return { ...to };
		const u = tt / duration;
		const v = [0, 1, 2, 3, 4].map((c) => _hermiteValue(a[c], b[c], m0[c], m1[c], duration, u));
		return clampPose(vecPose(v));
	};
	const velocity = (t) => {
		const tt = Number(t) || 0;
		if (tt <= 0) return vel.slice();
		if (tt >= duration) return [0, 0, 0, 0, 0];
		const u = tt / duration;
		return [0, 1, 2, 3, 4].map((c) => _hermiteDeriv(a[c], b[c], m0[c], m1[c], duration, u));
	};
	return { kind: "redirect", targetView: opts.targetView || null, durationS: duration, at, velocity, restPose: { ...to }, restVec: poseVec(to), fromPose: { ...from } };
}
export function openingPinRise(altitudeM, profile = "desktop") {
	const band = OPENING_PIN_ALT[profile] || OPENING_PIN_ALT.desktop;
	const alt = Number.isFinite(Number(altitudeM)) ? Number(altitudeM) : band.start;
	return Math.max(0, Math.min(1, (band.start - alt) / (band.start - band.end)));
}
export function projectWorldToScreen(pose, x, y, z, width, height, fovDeg = FOV_DEG) {
	const p = pose;
	const h = rad(p.headingDeg), pitch = rad(p.pitchDeg);
	const cp = Math.cos(pitch), sp = Math.sin(pitch);
	const fx = Math.sin(h) * cp, fy = sp, fz = -Math.cos(h) * cp;
	const rx = Math.cos(h), ry = 0, rz = Math.sin(h);
	const ux = -Math.sin(h) * sp, uy = cp, uz = Math.cos(h) * sp;
	const relx = x - p.x, rely = y - p.y, relz = z - p.z;
	const cx = relx * rx + rely * ry + relz * rz;
	const cy = relx * ux + rely * uy + relz * uz;
	const cz = relx * fx + rely * fy + relz * fz;
	const aspect = width / Math.max(1, height);
	const tv = Math.tan(fovDeg * Math.PI / 360);
	const th = tv * aspect;
	const behind = cz <= 0.001;
	const ndcX = behind ? 0 : cx / (cz * th);
	const ndcY = behind ? 0 : cy / (cz * tv);
	const sx = (ndcX * 0.5 + 0.5) * width;
	const sy = (1 - (ndcY * 0.5 + 0.5)) * height;
	return { x: sx, y: sy, ndcX, ndcY, z: cz, behind, onScreen: !behind && sx >= 0 && sx <= width && sy >= 0 && sy <= height, distance: Math.hypot(relx, rely, relz) };
}
export function createOpeningController(opts = {}) {
	const profile = opts.profile === "phone" ? "phone" : "desktop";
	const state = {
		active: false, phase: "idle", startedAt: 0, pausedAt: null, waitingAt: null,
		path: null, pathOffsetS: 0, redirectKey: null, baseShot: null, restPose: null, restView: opts.restView || "city",
		durationS: 0, gateS: OPENING_GATE_S, gatePose: null, gatePassed: false,
		waiting: false, held: false, heldReason: null, interruptedBy: null, redirects: 0,
		phaseEmitted: null, pinProgress: 0, progress: 0, reducedMotion: !!opts.reducedMotion,
		completionReason: null, events: [],
	};
	function pushEvent(type, info = {}) { state.events.push({ type, ...info }); }
	function elapsedAt(now) {
		const base = state.waiting ? state.waitingAt : (state.pausedAt != null ? state.pausedAt : now);
		return Math.max(0, (base - state.startedAt) / 1000);
	}
	// The flight clock (startedAt -> durationS) is absolute and never reset by a redirect.
	// A redirect path is anchored at the elapsed instant it replaced the shot, so path time
	// is absolute elapsed minus that anchor: pose and velocity stay continuous in place.
	function pathElapsed(elapsed) {
		const local = elapsed - (state.pathOffsetS || 0);
		return Math.max(0, Math.min(state.path ? state.path.durationS : 0, local));
	}
	function pathAt(elapsed) {
		if (!state.path) return state.restPose ? { ...state.restPose } : null;
		return state.path.at(pathElapsed(elapsed));
	}
	function pathVelocity(elapsed) {
		if (!state.path) return [0, 0, 0, 0, 0];
		return state.path.velocity(pathElapsed(elapsed));
	}
	function poseAtElapsed(elapsed) {
		return pathAt(elapsed);
	}
	function snapshot(extra = {}) {
		const now = extra.now != null ? extra.now : Date.now();
		const elapsed = state.active || state.held || state.phase === "end" ? Math.min(state.durationS || 0, elapsedAt(now)) : 0;
		return {
			active: state.active,
			phase: state.phase,
			elapsedS: state.phase === "end" ? state.durationS : Math.round(elapsed * 1000) / 1000,
			durationS: state.durationS,
			progress: state.phase === "end" ? 1 : (state.durationS ? Math.max(0, Math.min(1, elapsed / state.durationS)) : 0),
			waitingForScenery: state.waiting,
			held: state.held,
			heldReason: state.heldReason,
			interruptedBy: state.interruptedBy,
			pinProgress: state.pinProgress,
			pinsVisible: state.pinProgress > 0.01,
			restView: state.restView,
			redirects: state.redirects,
			paused: state.pausedAt != null || extra.hidden === true,
			reducedMotion: state.reducedMotion,
			events: state.events.slice(-12),
		};
	}
	function start({ shot, restView, now = 0 }) {
		state.baseShot = shot;
		state.path = shot;
		state.pathOffsetS = 0;
		state.redirectKey = null;
		state.restPose = { ...shot.restPose };
		state.restView = restView || shot.restView || opts.restView || "city";
		state.durationS = shot.durationS;
		state.gateS = shot.gateS != null ? shot.gateS : OPENING_GATE_S;
		state.gatePose = shot.gatePose || shot.at(state.gateS);
		state.startedAt = now;
		state.pausedAt = null;
		state.waitingAt = null;
		state.waiting = false;
		state.gatePassed = false;
		state.held = false;
		state.heldReason = null;
		state.interruptedBy = null;
		state.redirects = 0;
		state.phase = "approach";
		state.phaseEmitted = null;
		state.pinProgress = 0;
		state.progress = 0;
		state.reducedMotion = opts.reducedMotion != null ? !!opts.reducedMotion : state.reducedMotion;
		state.events = [];
		if (state.reducedMotion) {
			state.active = false;
			state.phase = "end";
			state.pinProgress = 0;
			state.completionReason = "reduced-motion";
			state.progress = 1;
			return { pose: { ...state.restPose }, done: true, reducedMotion: true, events: [] };
		}
		state.active = true;
		pushEvent("opening-start", { durationS: state.durationS, restView: state.restView, profile });
		const events = state.events.slice();
		state.events = [];
		return { pose: { ...poseAtElapsed(0) }, active: true, events };
	}
	function setReducedMotion(value) { state.reducedMotion = !!value; }
	function setHidden(hidden, now = 0) {
		if (hidden) {
			if (state.active && state.pausedAt == null) state.pausedAt = now;
			return;
		}
		if (state.pausedAt != null) {
			const delta = Math.max(0, now - state.pausedAt);
			state.startedAt += delta;
			state.pausedAt = null;
			if (state.waiting && state.waitingAt != null) state.waitingAt = now;
		}
	}
	function finish(now, reason) {
		state.active = false;
		state.waiting = false;
		state.phase = "end";
		state.progress = 1;
		state.completionReason = reason || "complete";
		state.pinProgress = 0;
		pushEvent("opening-end", { durationS: state.durationS, restView: state.restView, reason: state.completionReason });
		return { ...state.restPose };
	}
	function frame(input = {}) {
		const now = input.now != null ? input.now : 0;
		const hidden = !!input.hidden;
		const events = [];
		const flush = () => { if (state.events.length) { events.push(...state.events); state.events = []; } };
		if (!state.active) { flush(); return { active: false, pose: null, events, opening: snapshot({ now, hidden }) }; }
		if (state.reducedMotion) {
			const pose = finish(now, "reduced-motion");
			flush();
			return { active: false, pose, done: true, events, opening: snapshot({ now, hidden }) };
		}
		if (hidden) {
			if (state.pausedAt == null) state.pausedAt = now;
			const pose = poseAtElapsed(elapsedAt(now));
			flush();
			return { active: true, pose, waiting: state.waiting, events, opening: snapshot({ now, hidden }) };
		}
		if (state.pausedAt != null) {
			const delta = Math.max(0, now - state.pausedAt);
			state.startedAt += delta;
			state.pausedAt = null;
			if (state.waiting && state.waitingAt != null) state.waitingAt = now;
		}
		if (state.waiting) {
			if (input.priorityReady) {
				const delta = Math.max(0, now - (state.waitingAt != null ? state.waitingAt : now));
				state.startedAt += delta;
				state.waiting = false;
				state.waitingAt = null;
			} else {
				if (input.stalled || input.failedPriority) {
					state.active = false; state.waiting = false; state.held = true; state.heldReason = input.failedPriority ? "failed-priority" : "stalled"; state.phase = "held";
					pushEvent("opening-held", { reason: state.heldReason, elapsedS: state.gateS, phase: "approach" });
					flush();
					return { active: false, pose: { ...state.gatePose }, held: true, heldReason: state.heldReason, events, opening: snapshot({ now }) };
				}
				const pose = { ...state.gatePose };
				flush();
				return { active: true, waiting: true, pose, events, opening: snapshot({ now }) };
			}
		}
		let elapsed = elapsedAt(now);
		// Scenery gate: never advance into close missing ground; hold a coherent broader view.
		if (!state.gatePassed && elapsed >= state.gateS) {
			if (!input.priorityReady) {
				if (input.stalled || input.failedPriority) {
					state.active = false; state.waiting = false; state.held = true; state.heldReason = input.failedPriority ? "failed-priority" : "stalled"; state.phase = "held";
					pushEvent("opening-held", { reason: state.heldReason, elapsedS: Math.round(state.gateS * 1000) / 1000, phase: "approach" });
					flush();
					return { active: false, pose: { ...state.gatePose }, held: true, heldReason: state.heldReason, events, opening: snapshot({ now }) };
				}
				state.waiting = true;
				state.waitingAt = now;
				state.gatePassed = false;
				const pose = { ...state.gatePose };
				flush();
				return { active: true, waiting: true, pose, events, opening: snapshot({ now }) };
			}
			state.gatePassed = true;
		}
		if (elapsed >= state.durationS) {
			const pose = finish(now, "complete");
			flush();
			return { active: false, done: true, pose, events, opening: snapshot({ now }) };
		}
		const path = state.path;
		const phase = path.kind === "opening" ? path.phaseAt(pathElapsed(elapsed)) : "redirect";
		if (phase !== state.phase && phase !== state.phaseEmitted) {
			state.phase = phase;
			state.phaseEmitted = phase;
			pushEvent("opening-phase", { phase, elapsedS: Math.round(elapsed * 1000) / 1000 });
		} else if (phase !== state.phase) {
			state.phase = phase;
		}
		const pose = pathAt(elapsed);
		state.progress = elapsed / state.durationS;
		state.pinProgress = openingPinRise(pose.y, profile);
		flush();
		return { active: true, pose, elapsedS: elapsed, events, opening: snapshot({ now }) };
	}
	function redirect(input = {}) {
		if (!state.active) return { redirected: false, opening: snapshot({ now: input.now || 0 }) };
		const now = input.now != null ? input.now : 0;
		const elapsed = Math.min(state.durationS, elapsedAt(now));
		const targetPose = clampPose(input.targetPose);
		const targetView = input.targetView || state.restView;
		const redirectKey = `${targetView}|${Math.round(targetPose.x * 10)}|${Math.round(targetPose.y * 10)}|${Math.round(targetPose.z * 10)}`;
		// A repeated request for the target already being flown is a no-op: re-anchoring
		// the path would reset the flight clock and emit a second redirect for one selection.
		if (state.phase === "redirect" && state.redirectKey === redirectKey) {
			return { redirected: false, duplicate: true, pose: pathAt(elapsed), durationS: state.durationS, opening: snapshot({ now }) };
		}
		const fromPhase = state.phase;
		const fromPose = state.waiting ? { ...state.gatePose } : pathAt(elapsed);
		const fromVel = state.waiting ? [0, 0, 0, 0, 0] : pathVelocity(elapsed);
		const remaining = state.baseShot ? Math.max(2.2, state.baseShot.durationS - elapsed) : 4;
		const dist = Math.hypot(targetPose.x - fromPose.x, targetPose.y - fromPose.y, targetPose.z - fromPose.z);
		const speed = Math.hypot(fromVel[0], fromVel[1], fromVel[2]);
		const autoDur = speed > 1 ? Math.max(2.2, (2 * dist) / speed) : remaining;
		const dur = Math.min(remaining, Math.max(Number(input.durationS) || 0, autoDur));
		const path = makeRedirectPath(fromPose, fromVel, targetPose, dur, { targetView });
		state.path = path;
		state.pathOffsetS = elapsed;
		state.redirectKey = redirectKey;
		state.restPose = { ...path.restPose };
		state.restView = targetView;
		// Keep the absolute flight clock: the redirect resumes from the elapsed instant in
		// place, so elapsedS never regresses and the camera has no pose/velocity jump.
		state.durationS = elapsed + path.durationS;
		state.phase = "redirect";
		state.phaseEmitted = "redirect";
		state.redirects++;
		state.waiting = false;
		state.waitingAt = null;
		state.gateS = elapsed + Math.min(path.durationS * 0.45, 2.0);
		state.gatePose = path.at(Math.min(path.durationS * 0.45, 2.0));
		state.gatePassed = false;
		state.held = false;
		state.heldReason = null;
		state.progress = state.durationS ? elapsed / state.durationS : 0;
		state.pinProgress = openingPinRise(fromPose.y, profile);
		pushEvent("opening-redirect", { toView: state.restView, elapsedS: Math.round(elapsed * 1000) / 1000, durationS: path.durationS, fromPhase });
		return { redirected: true, pose: { ...fromPose }, durationS: path.durationS, opening: snapshot({ now }) };
	}
	function interrupt(input = {}) {
		if (!state.active) return { interrupted: false, pose: null, opening: snapshot({ now: input.now || 0 }) };
		const now = input.now != null ? input.now : 0;
		const elapsed = Math.min(state.durationS, elapsedAt(now));
		const fromPose = state.waiting ? { ...state.gatePose } : pathAt(elapsed);
		const phase = state.phase;
		state.active = false;
		state.waiting = false;
		state.waitingAt = null;
		state.interruptedBy = input.reason || "input";
		state.phase = "interrupted";
		state.completionReason = state.interruptedBy;
		pushEvent("opening-interrupted", { reason: state.interruptedBy, elapsedS: Math.round(elapsed * 1000) / 1000, phase });
		const events = state.events.slice();
		state.events = [];
		return { interrupted: true, pose: { ...fromPose }, phase, events, opening: snapshot({ now }) };
	}
	function snapToRest(input = {}) {
		if (!state.active) return { pose: state.restPose ? { ...state.restPose } : null, events: [] };
		const now = input.now != null ? input.now : 0;
		const pose = finish(now, input.reason || "snap");
		const events = state.events.slice();
		state.events = [];
		return { pose, events, opening: snapshot({ now }) };
	}
	return {
		start, frame, redirect, interrupt, snapToRest, setHidden, setReducedMotion,
		isActive: () => state.active,
		isWaiting: () => state.waiting,
		isHeld: () => state.held,
		getState: (now = 0, hidden = false) => snapshot({ now, hidden }),
		getPose: (now = 0) => poseAtElapsed(Math.min(state.durationS, elapsedAt(now))),
		getVelocity: (now = 0) => pathVelocity(Math.min(state.durationS, elapsedAt(now))),
	};
}

// ------------------------------------------------------------------ Tulum-local world clock (P2)
// Solar/moon equations copied from front/src/designs/atlas/lib/sun.mjs (R9 clock conventions):
// one fixed place, Tulum 20.2110 N, 87.4657 W, America/Cancun (UTC-5 all year). The shared
// clock below drives the sun/moon light, sky/horizon/fog palette, water palette/glints, warm
// windows and ambient life; review URLs can freeze it at canonical Tulum-local moments.
export const TULUM = { lat: 20.211, lon: -87.4657, utcOffsetMinutes: -300, timeZone: "America/Cancun" };
const RAD = Math.PI / 180;
const norm360 = (deg) => ((deg % 360) + 360) % 360;
function julianDay(year, month, day, utcHours) {
	let y = year, m = month;
	if (m <= 2) { y -= 1; m += 12; }
	const a = Math.floor(y / 100);
	const b = 2 - a + Math.floor(a / 4);
	return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + b - 1524.5 + utcHours / 24;
}
/** @returns {{azimuth:number, elevation:number, declination:number, equationOfTime:number}} */
export function solarPosition(date, lat = TULUM.lat, lon = TULUM.lon) {
	const jd = julianDay(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600);
	const t = (jd - 2451545) / 36525;
	const l0 = norm360(280.46646 + t * (36000.76983 + t * 0.0003032));
	const m = 357.52911 + t * (35999.05029 - 0.0001537 * t);
	const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
	const c = Math.sin(m * RAD) * (1.914602 - t * (0.004817 + 0.000014 * t)) + Math.sin(2 * m * RAD) * (0.019993 - 0.000101 * t) + Math.sin(3 * m * RAD) * 0.000289;
	const trueLong = l0 + c;
	const omega = 125.04 - 1934.136 * t;
	const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * RAD);
	const eps0 = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
	const epsilon = eps0 + 0.00256 * Math.cos(omega * RAD);
	const declination = Math.asin(Math.sin(epsilon * RAD) * Math.sin(lambda * RAD)) / RAD;
	const y = Math.tan((epsilon * RAD) / 2) ** 2;
	const equationOfTime = (4 * (y * Math.sin(2 * l0 * RAD) - 2 * e * Math.sin(m * RAD) + 4 * e * y * Math.sin(m * RAD) * Math.cos(2 * l0 * RAD) - 0.5 * y * y * Math.sin(4 * l0 * RAD) - 1.25 * e * e * Math.sin(2 * m * RAD))) / RAD;
	const utcMinutes = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
	const trueSolarMinutes = utcMinutes + equationOfTime + 4 * lon;
	const hourAngle = trueSolarMinutes / 4 - 180;
	const cosZenith = Math.sin(lat * RAD) * Math.sin(declination * RAD) + Math.cos(lat * RAD) * Math.cos(declination * RAD) * Math.cos(hourAngle * RAD);
	const zenith = Math.acos(Math.min(1, Math.max(-1, cosZenith))) / RAD;
	const elevation = 90 - zenith;
	const azimuth = norm360(Math.atan2(Math.sin(hourAngle * RAD), Math.cos(hourAngle * RAD) * Math.sin(lat * RAD) - Math.tan(declination * RAD) * Math.cos(lat * RAD)) / RAD + 180);
	return { azimuth, elevation, declination, equationOfTime };
}
/** Low-precision moon position (Meeus ch. 47 first terms), as used by the R9 clock. */
export function moonPosition(date, lat = TULUM.lat, lon = TULUM.lon) {
	const jd = julianDay(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600);
	const t = (jd - 2451545) / 36525;
	const Lm = norm360(218.316 + 481267.881 * t);
	const Mm = norm360(134.963 + 477198.867 * t);
	const F = norm360(93.272 + 483202.017 * t);
	const D = norm360(297.85 + 445267.111 * t - 0.001881 * t * t);
	const Ms = norm360(357.529 + 35999.05 * t);
	const lambda = Lm + 6.289 * Math.sin(Mm * RAD) + 1.274 * Math.sin((2 * D - Mm) * RAD) + 0.658 * Math.sin(2 * D * RAD) + 0.214 * Math.sin(2 * Mm * RAD) - 0.186 * Math.sin(Ms * RAD) - 0.114 * Math.sin(2 * F * RAD);
	const beta = 5.128 * Math.sin(F * RAD) + 0.281 * Math.sin((Mm + F) * RAD) - 0.278 * Math.sin((F - Mm) * RAD) - 0.173 * Math.sin((2 * D - F) * RAD);
	const eps = (23.439291 - 0.0130042 * t) * RAD;
	const lr = lambda * RAD;
	const ra = Math.atan2(Math.sin(lr) * Math.cos(eps) - Math.tan(beta * RAD) * Math.sin(eps), Math.cos(lr));
	const dec = Math.asin(Math.sin(beta * RAD) * Math.cos(eps) + Math.cos(beta * RAD) * Math.sin(eps) * Math.sin(lr));
	const raDeg = norm360(ra / RAD), decDeg = dec / RAD;
	const gmst = norm360(280.46061837 + 360.98564736629 * (jd - 2451545) + 0.000387933 * t * t);
	const lst = gmst + lon;
	const hourAngle = norm360(lst - raDeg);
	const cosZenith = Math.sin(lat * RAD) * Math.sin(decDeg * RAD) + Math.cos(lat * RAD) * Math.cos(decDeg * RAD) * Math.cos(hourAngle * RAD);
	const elevation = 90 - Math.acos(Math.min(1, Math.max(-1, cosZenith))) / RAD;
	const azimuth = norm360(Math.atan2(Math.sin(hourAngle * RAD), Math.cos(hourAngle * RAD) * Math.sin(lat * RAD) - Math.tan(decDeg * RAD) * Math.cos(lat * RAD)) / RAD + 180);
	const sunLon = solarPosition(date, lat, lon);
	const sunEcliptic = norm360(280.46646 + (jd - 2451545) * 0.98564736);
	const phaseAngle = Math.acos(Math.min(1, Math.max(-1, -Math.cos((lambda - sunEcliptic) * RAD) * Math.cos(beta * RAD))));
	const fraction = (1 + Math.cos(phaseAngle)) / 2;
	return { azimuth, elevation, declination: decDeg, fraction, phaseAngle: phaseAngle / RAD, sunEcliptic: sunLon.azimuth * 0 + sunEcliptic };
}
/** One celestial light: sun above the horizon, else the moon scaled by illuminated fraction, else dim ambient. */
export function celestialLight(date, lat = TULUM.lat, lon = TULUM.lon) {
	const sun = solarPosition(date, lat, lon);
	const moon = moonPosition(date, lat, lon);
	const sunUp = sun.elevation > -0.5;
	const moonUp = moon.elevation > 1;
	const moonUsable = moonUp && moon.fraction > 0.06 && !sunUp;
	const source = sunUp ? "sun" : moonUsable ? "moon" : "ambient";
	const intensityScale = source === "sun" ? 1 : source === "moon" ? 0.10 + 0.30 * moon.fraction : 0.14;
	const azimuth = source === "sun" ? sun.azimuth : source === "moon" ? moon.azimuth : 0;
	const elevation = source === "sun" ? sun.elevation : source === "moon" ? moon.elevation : 72;
	return { sun, moon, source, azimuth, elevation, intensityScale, sunUp, moonUp, moonUsable };
}
export function tulumClockToUtc(year, month, day, hours, minutes = 0) {
	return new Date(Date.UTC(year, month - 1, day, hours, minutes) - TULUM.utcOffsetMinutes * 60000);
}
export function parseClock(text) {
	const m = /^(\d{1,2}):(\d{2})$/.exec(String(text ?? "").trim());
	if (!m) return null;
	const hours = Number(m[1]), minutes = Number(m[2]);
	if (hours > 23 || minutes > 59) return null;
	return { hours, minutes };
}
export function tulumNow(now = new Date()) {
	try {
		const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TULUM.timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
		const get = (type) => Number(parts.find((p) => p.type === type)?.value);
		return { year: get("year"), month: get("month"), day: get("day"), hours: get("hour"), minutes: get("minute") };
	} catch (_) {
		const local = new Date(now.getTime() + TULUM.utcOffsetMinutes * 60000);
		return { year: local.getUTCFullYear(), month: local.getUTCMonth() + 1, day: local.getUTCDate(), hours: local.getUTCHours(), minutes: local.getUTCMinutes() };
	}
}
/** Canonical reproducible Tulum-local review moments (17 Dec 2026). */
export const WORLD_TIME_PRESETS = {
	day: { key: "day", label: "Day 10:30", date: "2026-12-17", time: "10:30" },
	sunset: { key: "sunset", label: "Sunset 17:45", date: "2026-12-17", time: "17:45" },
	night: { key: "night", label: "Night 21:00", date: "2026-12-17", time: "21:00" },
};
/** Resolve `?clock=day|sunset|night|live`, `?t=HH:MM`, `?date=YYYY-MM-DD`, `?advance=1`. */
export function resolveWorldClock(search = "", now = new Date()) {
	const params = new URLSearchParams(search);
	const clock = String(params.get("clock") || "").toLowerCase();
	const tParam = parseClock(params.get("t"));
	const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(params.get("date") || "");
	const live = clock === "live";
	let year, month, day, hours, minutes, mode = "preset", preset = "day";
	if (live) {
		const cur = tulumNow(now);
		year = cur.year; month = cur.month; day = cur.day; hours = cur.hours; minutes = cur.minutes;
		mode = "live";
	} else if (tParam || dateMatch) {
		const p = WORLD_TIME_PRESETS[WORLD_TIME_PRESETS[clock] ? clock : "day"];
		year = Number(dateMatch ? dateMatch[1] : p.date.slice(0, 4));
		month = Number(dateMatch ? dateMatch[2] : p.date.slice(5, 7));
		day = Number(dateMatch ? dateMatch[3] : p.date.slice(8, 10));
		hours = tParam ? tParam.hours : parseClock(p.time).hours;
		minutes = tParam ? tParam.minutes : parseClock(p.time).minutes;
		mode = "fixed";
		preset = null;
	} else {
		const key = WORLD_TIME_PRESETS[clock] ? clock : "day";
		const p = WORLD_TIME_PRESETS[key];
		preset = key;
		year = Number(p.date.slice(0, 4)); month = Number(p.date.slice(5, 7)); day = Number(p.date.slice(8, 10));
		hours = parseClock(p.time).hours; minutes = parseClock(p.time).minutes;
	}
	const utc = tulumClockToUtc(year, month, day, hours, minutes);
	return {
		mode, preset, live, advance: live || params.get("advance") === "1",
		year, month, day, hours, minutes, utcMs: utc.getTime(),
		label: `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")} ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")} Tulum (UTC-5)`,
	};
}

// ------------------------------------------------------------------ P2 trial ambient routes
// Both routes come from archive geometry (no invented routes). The road is the exact mapped
// centreline of road-0753 Avenida Cobá (major_road / tertiary, 687.7 m). The boat loop is a
// nearshore lane derived from the archive ocean polygon (work/ocean.json) offset seaward along
// the coastline; every lane point is validated inside the polygon and on the CoastField ocean
// mask (see evidence/p2-living-world/routes.json for the validation report).
export const AMBIENT_ROUTES = {
	boat: {
		id: "boat-neashore-loop", kind: "water", closed: true, speedMps: 6.0,
		source: "work/ocean.json polygon ring; nearshore loop 140 m/340 m seaward; validated inside ocean polygon + CoastField ocean mask (sea distance >= 110 m)",
		points: [[2412.2, -400], [2152.4, 0], [1982.4, 400], [1850.8, 800], [1720.6, 1200], [1920.6, 1200], [2050.8, 800], [2182.4, 400], [2352.4, 0], [2612.2, -400]],
	},
	colectivo: {
		id: "colectivo-avenida-coba", kind: "road", roadId: "road-0753", roadName: "Avenida Cobá", closed: false, pingPong: true, speedMps: 8.0,
		source: "work/roads.json road-0753 Avenida Cobá (major_road / tertiary, mapped centreline, 687.72 m)",
		points: [[-255.75, -451.67], [-239.77, -440.52], [-231.92, -437.46], [-221.27, -437.46], [-220.71, -437.46], [-205.85, -442.75], [-203.33, -455.57], [-197.44, -456.13], [-193.51, -457.24], [-177.54, -461.14], [-76.05, -495.7], [-48.86, -504.62], [-29.52, -510.75], [333.24, -633.92], [348.94, -638.94], [351.47, -639.5], [357.91, -641.73], [358.76, -642.0], [359.88, -642.0], [368.29, -631.69], [381.18, -631.69]],
	},
};
export function routeLength(route) {
	let len = 0;
	const p = route.points;
	for (let i = 1; i < p.length; i++) len += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
	if (route.closed) len += Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]);
	return len;
}
/** Deterministic position + heading (rotation.y for a +X-forward mesh) along a route at distance s metres. */
export function sampleAmbientRoute(route, s) {
	const p = route.points;
	const L = routeLength(route);
	let d, dir = 1;
	if (route.pingPong) {
		const span = L * 2;
		let m = ((s % span) + span) % span;
		if (m > L) { m = span - m; dir = -1; }
		d = m;
	} else {
		d = route.closed ? ((s % L) + L) % L : Math.max(0, Math.min(L, s));
	}
	const n = p.length;
	const segCount = route.closed ? n : n - 1;
	let acc = 0, ax = p[0][0], az = p[0][1], bx = p[0][0], bz = p[0][1], t = 0;
	for (let i = 0; i < segCount; i++) {
		const a = p[i], b = p[(i + 1) % n];
		const seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
		if (d <= acc + seg || i === segCount - 1) {
			t = seg > 0 ? Math.max(0, Math.min(1, (d - acc) / seg)) : 0;
			ax = a[0]; az = a[1]; bx = b[0]; bz = b[1];
			break;
		}
		acc += seg;
	}
	const dx = (bx - ax) * dir, dz = (bz - az) * dir;
	const headingRad = Math.atan2(-dz, dx);
	return { x: ax + (bx - ax) * t, z: az + (bz - az) * t, headingRad, headingDeg: headingRad * 180 / Math.PI, distanceAlong: d, routeLength: L, dir };
}
