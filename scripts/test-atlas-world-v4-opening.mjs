#!/usr/bin/env node
/**
 * First-light opening-flight checks — Node only, no Chromium, no dev server, no network.
 *
 * Samples the generated same-site package's locations.mjs (the exact flight/controller code
 * shipped in runtime.mjs) for desktop and phone: one continuous monotone descent toward
 * Tulum, up to three ~2.5 s latest-home holds, a finite <=12 s end on the resting frame, no
 * interior pause >150 ms, no altitude increase, no heading/pitch reversal, input interrupt at
 * the current pose, hidden-tab pause, pre-roll hold/timeout (descent starts only when the runtime
 * reports path sectors ready), stall gate hold, redirect pose/velocity continuity and reduced
 * motion hold-then-snap. Card content (photos, prices, real dates) is asserted against the page
 * payload in scripts/verify-atlas-first-light.mjs.
 *
 *   node scripts/test-atlas-world-v4-opening.mjs [--report path.json]
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const manifestText = readFileSync(resolve(ROOT, "front/src/designs/atlas/client/world-v4/manifest.generated.ts"), "utf8");
const hash = /"hash":\s*"([0-9a-f]{12})"/.exec(manifestText)?.[1];
assert.ok(hash, "world package hash present in manifest.generated.ts");
const loc = await import(pathToFileURL(resolve(ROOT, `front/public/_front/atlas-world-v4/${hash}/locations.mjs`)).href);
const {
	makeOpeningShot, makeRedirectPath, createOpeningController, openingPinRise, projectWorldToScreen,
	poseForView, groundTargetFromPose, clampPose, normalizeHeading, OPENING_DURATION_S, OPENING_HOLD_S,
	OPENING_MAX_STOPS, OPENING_GATE_S, OPENING_PIN_ALT, OPENING_HOLD_CAP_S,
} = loc;

let assertions = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); assertions++; };
const near = (a, b, tol, msg) => { const d = Math.abs(a - b); assert.ok(d <= tol, `${msg} (${a} vs ${b}, tol ${tol})`); assertions++; };
const comparePose = (a, b, tol = 1e-3) => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol && Math.abs(a.z - b.z) <= tol
	&& Math.abs(normalizeHeading(a.headingDeg - b.headingDeg)) <= Math.max(tol, 0.01) && Math.abs(a.pitchDeg - b.pitchDeg) <= Math.max(tol, 0.01);
const hdiff = (a, b) => normalizeHeading(a - b);
const targetOf = (p) => groundTargetFromPose(p);
const FPS = 60;
const dt = 1 / FPS;

// Real in-world latest listings (same order the page payload supplies: Sands, Hygge, Ensamble).
const STOPS = [
	{ slug: "sands-tulum", name: "Sands Tulum", anchor: [-1740, -55] },
	{ slug: "hygge", name: "Hygge", anchor: [-1967, -522] },
	{ slug: "ensamble", name: "Ensamble", anchor: [-470, 1736] },
];

function verifyShot(profile, restView, stops, report) {
	const restPose = poseForView(restView, profile);
	const shot = makeOpeningShot(profile, restPose, { restView, stops });
	const n = Math.min(stops.length, OPENING_MAX_STOPS);
	const expectedDuration = n === 0 ? 5.5 : Math.round((1.8 + n * OPENING_HOLD_S + Math.max(0, n - 1) * 0.35 + 2.0) * 1000) / 1000;
	ok(shot.durationS <= 12.0001 && Math.abs(shot.durationS - expectedDuration) < 1e-9, `${profile} ${restView}: finite bounded opening duration ${expectedDuration} s (<=12 s)`);
	if (n === 3) ok(shot.durationS === OPENING_DURATION_S && Math.abs(OPENING_DURATION_S - 12) < 1e-9, `${profile}: three latest homes fill the 12 s budget`);
	ok(shot.stopCount === n && shot.stops.length === n, `${profile}: ${n} hold windows present`);
	const first = shot.at(0), end = shot.at(shot.durationS);
	ok(comparePose(end, restPose, 0.002), `${profile} ${restView}: ends on the resting frame exactly`);
	ok(shot.velocity(shot.durationS).every((v) => Math.abs(v) < 1e-6), `${profile}: zero velocity at finite end`);
	ok(first.y >= 2200, `${profile}: starts high over the coast (${first.y} m alt)`);
	ok(Math.abs(first.pitchDeg) <= 17, `${profile}: starts shallow (pitch ${first.pitchDeg})`);
	ok(Math.abs(shot.at(shot.durationS * 0.5).y - restPose.y) > 0, `${profile}: still descending at mid-shot`);

	// Hold windows: ~2.5 s each, in stop order, real anchors as centres.
	for (let i = 0; i < n; i++) {
		const h = shot.stops[i];
		near(h.endS - h.startS, OPENING_HOLD_S, 0.001, `${profile}: hold ${i} lasts ${OPENING_HOLD_S} s`);
		ok(shot.holdIndexAt((h.startS + h.endS) / 2) === i && shot.holdIndexAt(h.startS + 0.02) === i && shot.holdIndexAt(h.startS - 0.02) !== i, `${profile}: hold ${i} bounds match the controller window`);
		const atCentre = shot.at(h.centerS);
		const tg = targetOf(atCentre);
		near(tg.x, h.anchor[0], 0.5, `${profile}: hold ${i} centres on the real anchor x`);
		near(tg.z, h.anchor[1], 0.5, `${profile}: hold ${i} centres on the real anchor z`);
		// The listing pin projects on screen during its hold (the floating card has an in-world pin).
		const W = profile === "phone" ? 375 : 1440, H = profile === "phone" ? 667 : 900;
		const q = projectWorldToScreen(atCentre, h.anchor[0], 0.5, h.anchor[1], W, H);
		ok(!q.behind && q.onScreen, `${profile}: hold ${i} real anchor projects on screen`);
	}

	// 60 fps telemetry: monotone descent, heading/pitch monotone, no reversal, no interior pause.
	const dt = 1 / FPS;
	let prev = shot.at(0);
	let maxAltIncrease = 0, maxStepXZ = 0, maxStepY = 0, headingSignReversals = 0, pitchSignReversals = 0, altSignReversals = 0;
	let lastHeadingSlope = 0, lastPitchSlope = 0, lastAltSlope = 0;
	let pauseMs = 0, maxPauseMs = 0, maxPauseAt = 0;
	let maxSpeed = 0;
	const samples = [];
	const phases = new Set();
	for (let i = 0; i <= Math.round(shot.durationS * FPS); i++) {
		const t = i * dt;
		const p = shot.at(t);
		phases.add(shot.phaseAt(t));
		const tg = targetOf(p);
		samples.push({ t: +t.toFixed(3), x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), headingDeg: +p.headingDeg.toFixed(3), pitchDeg: +p.pitchDeg.toFixed(3), targetX: +tg.x.toFixed(1), targetZ: +tg.z.toFixed(1), holdIndex: shot.holdIndexAt(t) });
		if (i > 0) {
			const dxz = Math.hypot(p.x - prev.x, p.z - prev.z);
			const dy = p.y - prev.y;
			maxAltIncrease = Math.max(maxAltIncrease, dy);
			maxStepXZ = Math.max(maxStepXZ, dxz);
			maxStepY = Math.max(maxStepY, Math.abs(dy));
			const speed = Math.hypot(dxz, Math.abs(dy)) * FPS;
			maxSpeed = Math.max(maxSpeed, speed);
			const hSlope = hdiff(p.headingDeg, prev.headingDeg);
			const pSlope = p.pitchDeg - prev.pitchDeg;
			const aSlope = dy;
			if (Math.abs(hSlope) > 1e-6 && lastHeadingSlope !== 0 && Math.sign(hSlope) !== Math.sign(lastHeadingSlope)) headingSignReversals++;
			if (Math.abs(pSlope) > 1e-6 && lastPitchSlope !== 0 && Math.sign(pSlope) !== Math.sign(lastPitchSlope)) pitchSignReversals++;
			if (Math.abs(aSlope) > 1e-6 && lastAltSlope !== 0 && Math.sign(aSlope) !== Math.sign(lastAltSlope)) altSignReversals++;
			if (Math.abs(hSlope) > 1e-6) lastHeadingSlope = hSlope;
			if (Math.abs(pSlope) > 1e-6) lastPitchSlope = pSlope;
			if (Math.abs(aSlope) > 1e-6) lastAltSlope = aSlope;
			// A pause is any run of frames with no camera movement on any channel; only before the final pose.
			const moved = Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z) > 0.05 || Math.abs(hdiff(p.headingDeg, prev.headingDeg)) > 0.001 || Math.abs(p.pitchDeg - prev.pitchDeg) > 0.001;
			if (t < shot.durationS - 0.35) {
				pauseMs = moved ? 0 : pauseMs + dt * 1000;
				if (pauseMs > maxPauseMs) { maxPauseMs = pauseMs; maxPauseAt = t; }
			}
		}
		prev = p;
	}
	ok(maxAltIncrease <= 1e-6, `${profile}: camera altitude never increases during the descent (max increase ${maxAltIncrease})`);
	ok(end.y < first.y, `${profile}: overall descent from sky to city (${first.y.toFixed(0)} -> ${end.y.toFixed(0)} m)`);
	ok(altSignReversals === 0, `${profile}: altitude has no reversal`);
	ok(headingSignReversals === 0, `${profile}: heading has no reversal (${headingSignReversals} sign changes)`);
	ok(pitchSignReversals === 0, `${profile}: pitch has no reversal (${pitchSignReversals} sign changes)`);
	ok(maxPauseMs <= 150, `${profile}: no pause >150 ms before the final pose (max ${maxPauseMs.toFixed(0)} ms at ${maxPauseAt.toFixed(2)} s)`);
	ok(maxStepXZ < 45, `${profile}: no position jump between frames (max ${maxStepXZ.toFixed(2)} m/frame at 60 fps)`);
	ok(maxStepY < 20, `${profile}: altitude step stays smooth (max ${maxStepY.toFixed(2)} m/frame)`);
	ok(maxSpeed < 3500, `${profile}: finite bounded speed (max ${maxSpeed.toFixed(0)} m/s)`);
	ok(phases.has("descent") && phases.has("finish") && (n === 0 || (phases.has("hold") && (n === 1 || phases.has("transit")))), `${profile}: phases cover the expected descent/hold/transit/finish stages`);

	// Velocity continuity across interior keys (spline joins, no jump in speed/heading/pitch).
	// Pose channels are rounded to 0.001 m / 0.0001 deg by clampPose, so compare absolute
	// finite-difference vs spline velocity per channel (position m/s, angles deg/s).
	let maxVelErr = 0;
	for (let t = 0.5; t < shot.durationS - 0.2; t += 0.31) {
		const eps = 0.002;
		const a = shot.at(t - eps), b = shot.at(t + eps);
		const fd = { x: (b.x - a.x) / (2 * eps), y: (b.y - a.y) / (2 * eps), z: (b.z - a.z) / (2 * eps), h: hdiff(b.headingDeg, a.headingDeg) / (2 * eps), p: (b.pitchDeg - a.pitchDeg) / (2 * eps) };
		const v = shot.velocity(t);
		maxVelErr = Math.max(maxVelErr, Math.abs(fd.x - v[0]), Math.abs(fd.y - v[1]), Math.abs(fd.z - v[2]), Math.abs(fd.h - v[3]) * 2, Math.abs(fd.p - v[4]) * 2);
	}
	ok(maxVelErr < 6, `${profile}: velocity continuous across interior joins (max channel err ${maxVelErr.toFixed(2)})`);

	// Gentle final deceleration + zero end slope.
	const endVel = shot.velocity(shot.durationS);
	ok(endVel.every((v) => Math.abs(v) < 1e-6), `${profile}: decelerates to zero at the final pose`);

	// Pin rise: visible through the holds and fully up at city level.
	const riseAtFirstHold = n > 0 ? openingPinRise(shot.at(shot.stops[0].startS).y, profile) : 0;
	const riseAtLastHold = n > 0 ? openingPinRise(shot.at(shot.stops[shot.stops.length - 1].endS).y, profile) : 0;
	if (n > 0) {
		ok(riseAtFirstHold > 0.001, `${profile}: listing pins begin rising for the first hold (${riseAtFirstHold.toFixed(2)})`);
		ok(riseAtLastHold >= riseAtFirstHold, `${profile}: pins rise monotonically through the holds`);
	}
	ok(openingPinRise(restPose.y, profile) === 1, `${profile}: pins fully risen at the resting city view`);
	ok(openingPinRise(first.y, profile) < 1 && first.y > (OPENING_PIN_ALT[profile] || OPENING_PIN_ALT.desktop).end, `${profile}: pins start rising as the ground becomes readable`);

	const summary = {
		profile, restView, durationS: shot.durationS, stopCount: n, startAlt: first.y, endAlt: end.y,
		maxAltIncrease, maxSpeedMs: +maxSpeed.toFixed(1), maxPauseMs: +maxPauseMs.toFixed(1), maxPauseAtS: +maxPauseAt.toFixed(2),
		maxStepXZ: +maxStepXZ.toFixed(2), maxStepY: +maxStepY.toFixed(2), maxVelocityContinuityErr: +maxVelErr.toFixed(2),
		headingSignReversals, pitchSignReversals, altSignReversals, pinRiseAtFirstHold: +riseAtFirstHold.toFixed(2),
		holds: shot.stops.map((h) => ({ slug: h.slug, startS: h.startS, endS: h.endS, centerS: h.centerS })),
	};
	report.shots[`${profile}-${restView}-${n}stops`] = { summary, samples };
	return { shot, summary, restPose };
}

const report = { schema: "atlas-first-light-opening/1", at: new Date().toISOString(), browser: "none (Node 60 fps sample of shipped package locations.mjs; no Chromium/WebGL run)", packageHash: hash, shots: {}, assertions: 0, checks: {} };

// 1. Desktop + phone full three-stop opening.
const desktop = verifyShot("desktop", "city", STOPS, report);
const phone = verifyShot("phone", "city", STOPS, report);
verifyShot("desktop", "neighbourhood", [], report);
verifyShot("phone", "listing", [], report);
verifyShot("desktop", "city", STOPS.slice(0, 1), report);
verifyShot("desktop", "city", STOPS.slice(0, 2), report);

// 2. Controller: hold windows/card state, stops emitted once per hold, front card changes.
{
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	const start = ctl.start({ shot: desktop.shot, restView: "city", now: 0 });
	ok(start.events.filter((e) => e.type === "opening-start").length === 1 && start.active, "controller start emits exactly one opening-start");
	ok(ctl.getState(0).preRoll === true && ctl.getState(0).preRollReason === null && ctl.isPreRoll() === true, "controller starts held in pre-roll before the descent");
	const held = ctl.frame({ now: 0, priorityReady: false });
	ok(held.active && held.preRoll === true && held.pose && comparePose(held.pose, desktop.shot.at(0), 1e-9), "pre-roll holds the first frame of the opening path until pathReady");
	const released = ctl.frame({ now: 0, pathReady: true, priorityReady: true });
	ok(released.opening && released.opening.preRoll === false && released.opening.preRollReason === "ready", "explicit pathReady releases the pre-roll hold (reason ready)");
	ok(ctl.isPreRoll() === false && released.pose && comparePose(released.pose, desktop.shot.at(0), 1e-9), "released shot starts at the first path pose without a jump");
	const holds = [];
	const cardWindows = new Map();
	let done = false;
	for (let t = dt; t <= desktop.shot.durationS + 0.5 && !done; t += dt) {
		const res = ctl.frame({ now: t * 1000, pathReady: true, priorityReady: true });
		for (const e of res.events) {
			if (e.type === "opening-start") assert.fail("opening-start re-emitted during frames");
			if (e.type === "opening-stop") holds.push(e);
		}
		const op = res.opening;
		if (op && op.holdIndex != null) {
			const slug = op.holdSlug;
			const w = cardWindows.get(slug) ?? { start: null, end: null, samples: 0 };
			if (w.start === null) w.start = t;
			w.end = t;
			w.samples++;
			cardWindows.set(slug, w);
		}
		if (res.done) { done = true; ok(comparePose(res.pose, desktop.restPose, 0.002), "controller ends on the resting frame"); }
	}
	ok(done, "controller finishes on its own <=12 s");
	ok(holds.filter((e) => e.active).length === 3 && holds.filter((e) => !e.active).length === 3, "three holds open and close (opening-stop events)");
	const ordered = holds.filter((e) => e.active).map((e) => e.slug);
	ok(ordered.join(",") === "sands-tulum,hygge,ensamble", `holds follow the latest-home payload order (${ordered.join(",")})`);
	for (const slug of ["sands-tulum", "hygge", "ensamble"]) {
		const w = cardWindows.get(slug);
		ok(w && w.samples > 100, `floating card state is set for the full hold of ${slug} (${w?.samples ?? 0} frames)`);
		near(w.end - w.start + dt, OPENING_HOLD_S, 0.05, `${slug}: card hold ~2.5 s`);
	}
	report.checks.holds = { holds: ordered, framesBySlug: Object.fromEntries([...cardWindows].map(([k, v]) => [k, v.samples])) };
	// Replay emits one fresh opening-start and no leftover state.
	const replay = ctl.start({ shot: desktop.shot, restView: "city", now: 0 });
	ok(replay.active && replay.events.filter((e) => e.type === "opening-start").length === 1, "deliberate replay emits exactly one new opening-start");
}

// 3. Interrupt: input stops synchronously at the current pose; no auto-replay.
for (const atS of [0.4, 2.8, 5.5, 8.9, 11.4]) {
	const shot = desktop.shot;
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	ctl.start({ shot, restView: "city", now: 0 });
	ctl.frame({ now: 0, pathReady: true, priorityReady: true });
	ctl.frame({ now: atS * 1000, priorityReady: true });
	const current = ctl.getPose(atS * 1000);
	const out = ctl.interrupt({ now: atS * 1000, reason: "pointer" });
	ok(out.interrupted && comparePose(out.pose, current, 1e-9), `input at ${atS} s stops at the exact current pose (no jump)`);
	ok(ctl.isActive() === false && out.events.some((e) => e.type === "opening-interrupted" && e.reason === "pointer"), `input at ${atS} s emits opening-interrupted`);
	const after = ctl.frame({ now: (atS + 1) * 1000, priorityReady: true });
	ok(after.active === false && after.pose === null, `no auto-replay after interrupt at ${atS} s`);
	ok(Math.abs(out.opening.elapsedS - atS) < 0.002, `interrupted snapshot keeps elapsed time at ${atS} s`);
}
{
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	ctl.start({ shot: desktop.shot, restView: "city", now: 0 });
	ctl.frame({ now: 0, pathReady: true, priorityReady: true });
	ctl.frame({ now: 2500, priorityReady: true });
	const lost = ctl.interrupt({ now: 2500, reason: "context-lost" });
	ok(lost.events.some((e) => e.type === "opening-interrupted" && e.reason === "context-lost") && !ctl.isActive(), "context loss interrupts the opening for recovery");
}

// 4. Reduced motion: hold the first frame with the progress line, then snap to settled city.
for (const profile of ["desktop", "phone"]) {
	const ctl = createOpeningController({ profile, restView: "city", reducedMotion: true });
	const shot = makeOpeningShot(profile, poseForView("city", profile), { restView: "city", stops: STOPS });
	const restPose = poseForView("city", profile);
	const start = ctl.start({ shot, restView: "city", now: 0 });
	ok(start.active === true && start.done !== true && ctl.getState(0).preRoll === true, `${profile}: reduced motion enters the pre-roll hold instead of snapping at start`);
	ok(start.events.some((e) => e.type === "opening-start" && e.preRoll === true && e.reducedMotion === true), `${profile}: reduced motion start emits opening-start preRoll`);
	const held = ctl.frame({ now: 1000, reducedMotion: true, pathReady: false, priorityReady: false });
	ok(held.active === true && held.preRoll === true && held.pose && comparePose(held.pose, shot.at(0), 1e-9), `${profile}: reduced motion stays still on the first frame while the world builds`);
	const res = ctl.frame({ now: 2000, reducedMotion: true, pathReady: true });
	ok(res.done === true && comparePose(res.pose, restPose, 0.002), `${profile}: once ready reduced motion snaps to the settled city pose (no descent animation)`);
	ok(ctl.isActive() === false && res.events.some((e) => e.type === "opening-end" && e.reason === "reduced-motion"), `${profile}: reduced motion finishes with opening-end reason reduced-motion`);
	const ctlT = createOpeningController({ profile, restView: "city", reducedMotion: true, holdCapMs: 1500 });
	ctlT.start({ shot, restView: "city", now: 0 });
	const timed = ctlT.frame({ now: 1600, reducedMotion: true, pathReady: false });
	ok(timed.active === true && timed.preRoll === true && comparePose(timed.pose, shot.at(0), 1e-9), `${profile}: reduced motion keeps waiting for the finished world past the motion hold cap`);
	const degraded = ctlT.frame({ now: 1700, reducedMotion: true, pathReady: false, stillDegraded: true });
	ok(degraded.done === true && !degraded.events.some((e) => e.type === "opening-hold-timeout") && comparePose(degraded.pose, restPose, 0.002), `${profile}: reduced motion finishes on a degraded load without a motion timeout`);
}

// 5. Hidden tab: paused, no progress while hidden, resumes from the same pose/time.
{
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	ctl.start({ shot: desktop.shot, restView: "city", now: 0 });
	ctl.frame({ now: 0, pathReady: true, priorityReady: true });
	const res = ctl.frame({ now: 2000, priorityReady: true });
	const before = { ...res.pose };
	ctl.setHidden(true, 2000);
	const hidden1 = ctl.frame({ now: 4000, hidden: true, priorityReady: true }).pose;
	const hidden2 = ctl.frame({ now: 9000, hidden: true, priorityReady: true }).pose;
	ok(comparePose(before, hidden1, 1e-9) && comparePose(before, hidden2, 1e-9), "hidden tab does not advance or move the opening pose");
	ctl.setHidden(false, 9000);
	const resumed = ctl.frame({ now: 9166, priorityReady: true });
	ok(comparePose(resumed.pose, desktop.shot.at(2.166), 0.05), "opening resumes after hidden from the paused time/pose (no skip)");
}

// 6. Scenery gate: waits at a coherent broader view; stall/failure holds; recovery finishes.
{
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	ctl.start({ shot: desktop.shot, restView: "city", now: 0 });
	ctl.frame({ now: 0, pathReady: true, priorityReady: true });
	let res = null;
	for (let t = dt; t <= OPENING_GATE_S + 0.4; t += dt) res = ctl.frame({ now: t * 1000, priorityReady: false });
	ok(res.waiting === true && res.active, "scenery gate waits before descending into missing ground");
	ok(res.pose.y > desktop.restPose.y, `gate holds a coherent broader view (${res.pose.y.toFixed(1)} m alt)`);
	const gatePose = { ...res.pose };
	for (let t = OPENING_GATE_S + 1; t <= 11; t += 0.25) {
		res = ctl.frame({ now: t * 1000, priorityReady: false });
		ok(comparePose(res.pose, gatePose, 1e-9), "waiting at gate does not descend into missing scenery");
	}
	res = ctl.frame({ now: 12000, priorityReady: false, stalled: true, failedPriority: true });
	ok(res.held && !res.active && comparePose(res.pose, gatePose, 1e-9), "stalled/failed network holds the broader view and stops the shot");
	ok(res.events.some((e) => e.type === "opening-held" && e.reason === "failed-priority"), "hold emits opening-held reason");
	const ctl2 = createOpeningController({ profile: "phone", restView: "city" });
	ctl2.start({ shot: phone.shot, restView: "city", now: 0 });
	ctl2.frame({ now: 0, pathReady: true, priorityReady: true });
	let r2 = null;
	for (let t = dt; t <= OPENING_GATE_S + 0.2; t += dt) r2 = ctl2.frame({ now: t * 1000, priorityReady: false });
	ok(r2.waiting === true && r2.pose.y > phone.restPose.y, "phone gate waits at a broader view");
	let done = false;
	for (let t = 8000; t <= 30000 && !done; t += dt * 1000) {
		r2 = ctl2.frame({ now: t, priorityReady: true });
		if (r2.done) done = true;
	}
	ok(done && comparePose(r2.pose, phone.restPose, 0.002), "once scenery is ready the gated shot resumes and finishes on the rest frame");
}

// 7. Redirects preserve pose+velocity and keep one shot and the absolute clock.
function verifyRedirect(label, atS, profile, shotObj, restPose) {
	const ctl = createOpeningController({ profile, restView: "city" });
	ctl.start({ shot: shotObj, restView: "city", now: 0 });
	ctl.frame({ now: 0, pathReady: true, priorityReady: true });
	for (let t = dt; t <= atS; t += dt) ctl.frame({ now: t * 1000, priorityReady: true });
	const currentPose = ctl.getPose(atS * 1000);
	const currentVel = ctl.getVelocity(atS * 1000);
	const targetPose = poseForView("neighbourhood", profile);
	const red = ctl.redirect({ now: atS * 1000, targetPose, targetView: "neighbourhood", durationS: 3.4 });
	ok(red.redirected, `${label}: redirect accepted during active shot`);
	const at0 = ctl.getPose(atS * 1000);
	ok(comparePose(at0, currentPose, 1e-6), `${label}: redirect starts exactly at current pose (no jump)`);
	const velErr = Math.max(...ctl.getVelocity(atS * 1000).map((v, i) => Math.abs(v - currentVel[i])));
	ok(velErr < 1e-6, `${label}: redirect preserves current velocity (max component err ${velErr})`);
	const dup = ctl.redirect({ now: atS * 1000 + 200, targetPose, targetView: "neighbourhood", durationS: 3.4 });
	ok(dup.redirected === false && dup.duplicate === true, `${label}: repeated redirect to the same target is ignored`);
	let done = false, prev = at0, maxStep = 0, prevElapsed = -1, regressions = 0;
	for (let t = atS * 1000; t <= atS * 1000 + red.durationS * 1000 + 300 && !done; t += dt * 1000) {
		const res = ctl.frame({ now: t, priorityReady: true });
		const op = ctl.getState(t);
		if (op.elapsedS + 1e-4 < prevElapsed) regressions++;
		prevElapsed = op.elapsedS;
		if (res.done) { done = true; ok(comparePose(res.pose, targetPose, 0.002), `${label}: redirected shot finishes on the target rest frame`); break; }
		if (res.pose) { maxStep = Math.max(maxStep, Math.hypot(res.pose.x - prev.x, res.pose.y - prev.y, res.pose.z - prev.z)); prev = res.pose; }
	}
	ok(done && regressions === 0, `${label}: clock never runs backwards and the shot completes`);
	ok(maxStep < 40, `${label}: no frame jump (max ${maxStep.toFixed(2)} m/frame)`);
	report.checks[label] = { atS, redirectDurationS: red.durationS, velErr, maxStepM: +maxStep.toFixed(2), regressions };
}
verifyRedirect("earlyRedirect", 1.5, "desktop", desktop.shot, desktop.restPose);
verifyRedirect("lateRedirect", 8.5, "desktop", desktop.shot, desktop.restPose);
verifyRedirect("phoneMidRedirect", 6.2, "phone", phone.shot, phone.restPose);

// 8. makeRedirectPath direct geometry.
{
	const a = desktop.shot.at(6.0), v = desktop.shot.velocity(6.0), target = poseForView("neighbourhood", "desktop");
	const path = makeRedirectPath(a, v, target, 3.2, { targetView: "neighbourhood" });
	ok(comparePose(path.at(0), a, 1e-6), "redirect path at(0) equals current pose");
	ok(comparePose(path.at(path.durationS), target, 0.002), "redirect path at(duration) equals target");
	const eps = 0.0005;
	const fd = { x: (path.at(eps).x - path.at(0).x) / eps, y: (path.at(eps).y - path.at(0).y) / eps, z: (path.at(eps).z - path.at(0).z) / eps };
	ok(Math.abs(fd.x - v[0]) < 2 && Math.abs(fd.y - v[1]) < 2 && Math.abs(fd.z - v[2]) < 2, "redirect path initial derivative matches incoming velocity");
}

// 9. Pre-roll hold semantics: path stays at at(0), hold timeout starts anyway and logs, hidden
// pauses the hold clock, immediate controller bypasses travel, getPathPoses samples the full shot.
{
	ok(OPENING_HOLD_CAP_S > 0 && Number.isFinite(OPENING_HOLD_CAP_S), `default hold cap exported (${OPENING_HOLD_CAP_S} s)`);
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	const startDefault = ctl.start({ shot: desktop.shot, restView: "city", now: 0 });
	ok(ctl.getState(0).holdCapS === OPENING_HOLD_CAP_S && startDefault.active, "default controller uses the exported measured hold cap");
	ctl.interrupt({ now: 100, reason: "test" });
}
{
	const ctl = createOpeningController({ profile: "desktop", restView: "city", holdCapMs: 1200 });
	const start = ctl.start({ shot: desktop.shot, restView: "city", now: 0 });
	ok(ctl.getState(0).holdCapS === 1.2, "holdCapMs override is reported in the opening snapshot");
	const a = ctl.frame({ now: 500, priorityReady: true });
	const b = ctl.frame({ now: 1000, priorityReady: true });
	ok(a.preRoll === true && b.preRoll === true && comparePose(a.pose, desktop.shot.at(0), 1e-9) && comparePose(b.pose, desktop.shot.at(0), 1e-9), "pre-roll stays on the opening path first pose while not ready");
	ok(b.opening.elapsedS === 0 && b.opening.progress === 0 && ctl.isPreRoll() === true, "pre-roll reports zero elapsed/progress and isPreRoll true");
	ok(ctl.getVelocity(1000).every((v) => Math.abs(v) < 1e-9), "pre-roll velocity is zero");
	const paths = ctl.getPathPoses(25);
	ok(paths.length === 25 && comparePose(paths[0], desktop.shot.at(0), 1e-6) && comparePose(paths[24], desktop.shot.at(desktop.shot.durationS), 1e-3), "getPathPoses samples the full shot from first to rest frame");
	const timedOut = ctl.frame({ now: 1300, priorityReady: true });
	ok(timedOut.preRoll !== true && timedOut.opening && timedOut.opening.preRoll === false && timedOut.opening.preRollReason === "timeout", "hold cap releases pre-roll with reason timeout");
	ok(timedOut.events.some((e) => e.type === "opening-hold-timeout" && e.capS === 1.2 && e.holdS >= 1.29), "hold timeout emits opening-hold-timeout with cap/hold seconds");
	const moved = ctl.frame({ now: 1600, priorityReady: true });
	ok(moved.active === true && moved.pose && !comparePose(moved.pose, desktop.shot.at(0), 1e-6), "after timeout the shot starts and advances along the existing path");
}

{
	const ctl = createOpeningController({ profile: "desktop", restView: "city", holdCapMs: 1200 });
	ctl.start({ shot: desktop.shot, restView: "city", now: 0 });
	const at1000 = ctl.frame({ now: 1000, priorityReady: true });
	ok(at1000.preRoll === true, "pre-roll active before hidden");
	ctl.setHidden(true, 1000);
	const hidden = ctl.frame({ now: 5000, hidden: true, priorityReady: true });
	ok(hidden.preRoll === true && comparePose(hidden.pose, desktop.shot.at(0), 1e-9), "hidden tab pauses pre-roll at the first frame");
	ok(hidden.opening.preRollElapsedS >= 0.99 && hidden.opening.preRollElapsedS <= 1.01, "hidden pre-roll elapsed freezes at the hidden moment");
	ctl.setHidden(false, 5000);
	const beforeCap = ctl.frame({ now: 5100, priorityReady: true });
	ok(beforeCap.preRoll === true && !beforeCap.events.some((e) => e.type === "opening-hold-timeout"), "hidden time does not count toward the hold cap");
	const afterCap = ctl.frame({ now: 5300, priorityReady: true });
	ok(afterCap.preRoll !== true && afterCap.events.some((e) => e.type === "opening-hold-timeout" && e.holdS >= 1.29 && e.holdS <= 1.31), "hold cap counts only visible pre-roll time");
}

{
	const ctl = createOpeningController({ profile: "desktop", restView: "city", immediate: true, reducedMotion: true });
	const res = ctl.start({ shot: desktop.shot, restView: "city", now: 0 });
	ok(res.done === true && res.immediate === true && comparePose(res.pose, desktop.restPose, 0.002) && ctl.isActive() === false, "immediate controller option keeps the old one-shot rest branch for replayOpening({immediate:true})");
}

{
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	ctl.start({ shot: desktop.shot, restView: "city", now: 0 });
	const red = ctl.redirect({ now: 300, targetPose: poseForView("neighbourhood", "desktop"), targetView: "neighbourhood", durationS: 3.0 });
	const op = ctl.getState(300);
	ok(red.redirected === true && op.preRoll === false && op.phase === "redirect", "redirect during pre-roll releases the hold into the redirect without an invalid phase");
}

report.assertions = assertions;
const reportIdx = process.argv.indexOf("--report");
if (reportIdx > -1 && process.argv[reportIdx + 1]) {
	const out = resolve(process.argv[reportIdx + 1]);
	mkdirSync(dirname(out), { recursive: true });
	writeFileSync(out, JSON.stringify(report, null, 2));
}
console.log(`test-atlas-world-v4-opening: ${assertions} assertions passed (${hash}; desktop+phone 60fps samples; no Chromium)`);
