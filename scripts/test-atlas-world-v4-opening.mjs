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
 * motion hold-then-snap. Also checks the shipped R3 contract: segment-ordered path plan and
 * first-segment pre-roll pairs, timeline stretch (timeScale warp only), 4 ms motion work budget,
 * slow-display cadence skips, hold wire/build/pacing breakdown and sector hook task timings. Card content (photos, prices, real dates) is asserted against the page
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
	const marked = ctl.markFirstFrame(0);
	ok(start.active === true && start.done !== true && ctl.getState(0).preRoll === true && marked.marked === true, `${profile}: reduced motion enters the pre-roll hold instead of snapping at start`);
	ok(start.events.some((e) => e.type === "opening-start" && e.preRoll === true && e.reducedMotion === true), `${profile}: reduced motion start emits opening-start preRoll`);
	const held = ctl.frame({ now: 1000, reducedMotion: true, pathReady: false, priorityReady: false });
	ok(held.active === true && held.preRoll === true && held.pose && comparePose(held.pose, shot.at(0), 1e-9), `${profile}: reduced motion stays still on the first frame while the world builds`);
	const res = ctl.frame({ now: 2000, reducedMotion: true, pathReady: true });
	ok(res.done === true && comparePose(res.pose, restPose, 0.002), `${profile}: once ready reduced motion snaps to the settled city pose (no descent animation)`);
	ok(ctl.isActive() === false && res.events.some((e) => e.type === "opening-end" && e.reason === "reduced-motion"), `${profile}: reduced motion finishes with opening-end reason reduced-motion`);
	const ctlT = createOpeningController({ profile, restView: "city", reducedMotion: true, holdCapMs: 1500 });
	ctlT.start({ shot, restView: "city", now: 0 });
	ctlT.markFirstFrame(0);
	const beforeCap = ctlT.frame({ now: 1400, reducedMotion: true, pathReady: false });
	ok(beforeCap.active === true && beforeCap.preRoll === true && comparePose(beforeCap.pose, shot.at(0), 1e-9), `${profile}: reduced motion waits for reveal.complete up to the hold cap`);
	const timed = ctlT.frame({ now: 1600, reducedMotion: true, pathReady: false });
	ok(timed.done === true && comparePose(timed.pose, restPose, 0.002) && timed.events.some((e) => e.type === "opening-hold-timeout" && e.capS === 1.5 && e.holdS >= 1.59), `${profile}: reduced motion snaps at the hold cap with an opening-hold-timeout event`);
	const ctlD = createOpeningController({ profile, restView: "city", reducedMotion: true });
	ctlD.start({ shot, restView: "city", now: 0 });
	ctlD.markFirstFrame(0);
	const degraded = ctlD.frame({ now: 1000, reducedMotion: true, pathReady: false, stillDegraded: true });
	ok(degraded.done === true && !degraded.events.some((e) => e.type === "opening-hold-timeout") && comparePose(degraded.pose, restPose, 0.002), `${profile}: reduced motion finishes on a degraded load without waiting for the cap`);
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
	ok(OPENING_HOLD_CAP_S === 15 && Number.isFinite(OPENING_HOLD_CAP_S), `default hold cap exported (${OPENING_HOLD_CAP_S} s)`);
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	const startDefault = ctl.start({ shot: desktop.shot, restView: "city", now: 0 });
	ok(ctl.getState(0).holdCapS === OPENING_HOLD_CAP_S && startDefault.active, "default controller uses the exported measured hold cap");
	ok(ctl.getState(0).preRollElapsedS === 0 && ctl.getState(5000).preRollElapsedS === 0, "hold clock does not run before the first rendered frame is marked");
	const noMarkTimeout = ctl.frame({ now: 50000, priorityReady: true });
	ok(noMarkTimeout.preRoll === true && comparePose(noMarkTimeout.pose, desktop.shot.at(0), 1e-9), "no hold timeout fires before the first rendered frame is marked");
	ok(ctl.markFirstFrame(50000).marked === true && ctl.getState(50000).preRollElapsedS === 0, "markFirstFrame starts the hold clock at the first rendered frame");
	const ctinterrupt = ctl.interrupt({ now: 50000, reason: "test" });
	ok(ctinterrupt && !ctl.isActive(), "first-frame mark keeps the existing interrupt contract");
}
{
	const ctl = createOpeningController({ profile: "desktop", restView: "city", holdCapMs: 1200 });
	const start = ctl.start({ shot: desktop.shot, restView: "city", now: 0 });
	ok(ctl.markFirstFrame(0).marked === true, "hold timeout test marks the first rendered frame");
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
	ctl.markFirstFrame(0);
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
	const ctl = createOpeningController({ profile: "desktop", restView: "city", holdCapMs: 1200 });
	ctl.start({ shot: desktop.shot, restView: "city", now: 0 });
	const beforeFirst = ctl.frame({ now: 9000, priorityReady: true });
	ok(beforeFirst.preRoll === true && comparePose(beforeFirst.pose, desktop.shot.at(0), 1e-9), "pre-roll waits at the opening first pose before the first rendered frame");
	ok(ctl.markFirstFrame(9000).marked === true, "first rendered frame marks the hold start");
	const beforeCap2 = ctl.frame({ now: 10100, priorityReady: true });
	ok(beforeCap2.preRoll === true, "hold cap is measured from the first rendered frame, not controller start");
	const timeout2 = ctl.frame({ now: 10300, priorityReady: true });
	ok(timeout2.preRoll !== true && timeout2.events.some((e) => e.type === "opening-hold-timeout" && e.holdS >= 1.29 && e.holdS <= 1.31), "cap releases 1.2 s after the marked first rendered frame");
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


// 10. R3 package contract: segment plan, pre-roll first-segment restriction, timing-curve stretch,
// 4 ms motion work budget, slow-display cadence, hold breakdown and hook task timings.
{
	const pkgDir = resolve(ROOT, "front/public/_front/atlas-world-v4", hash);
	const runtimeSrc = readFileSync(resolve(pkgDir, "runtime.mjs"), "utf8");
	const sectorLayersSrc = readFileSync(resolve(pkgDir, "sector-layers.mjs"), "utf8");
	const assetSrc = (rel) => readFileSync(resolve(pkgDir, rel), "utf8");
	ok(desktop.shot.stops.map((s) => s.startS).join(",") === "1.8,4.65,7.5" && desktop.shot.durationS === 12, "opening shot keeps the three listing stops and 12 s duration");
	ok(runtimeSrc.includes("function openingShotSegments(shot)") && runtimeSrc.includes("const t = Number(st && st.startS);") && runtimeSrc.includes("bounds.push(shot.durationS);"), "plan segments split at each listing stop start and the shot end");
	ok(runtimeSrc.includes("const first = segments[0] || null;") && runtimeSrc.includes("required.sort(function (a, b) { return a.arrivalS !== b.arrivalS ? a.arrivalS - b.arrivalS : a.minD !== b.minD ? a.minD - b.minD : (a.key < b.key ? -1 : a.key > b.key ? 1 : 0); });"), "plan orders sectors by arrival along the path, then distance");
	ok(runtimeSrc.includes("state.loadOrder = firstPathKeys.concat(pathKeys, coreKeys, restKeys);") && runtimeSrc.includes("function prioritizeOpeningLoadOrder(plan, pose)"), "load order loads first-segment sectors first, then later path sectors by arrival");
	ok(runtimeSrc.includes("const __screenScore = function (s)") && runtimeSrc.includes("return Math.round((Math.min(dFrame, dTarget) + dCam * 0.22 + off * 650) * 100) / 100;") && runtimeSrc.includes("if (def.index === 0) entry.screenScore = __screenScore(s);") && runtimeSrc.includes("const holdOrder = first && first.required ? first.required.slice().sort"), "hold plan scores first-segment sectors by descent target, frame centre and edge/far-side penalty");
	ok(runtimeSrc.includes("const byHold = function (a, b)") && runtimeSrc.includes("firstPathKeys.sort(byHold);") && runtimeSrc.includes("if (plan.holdOrder) plan.holdOrder.forEach(function (k, i) { holdRank.set(k, i); });"), "base sector load order uses the screen-importance hold order first");
	ok(sectorLayersSrc.includes("if (Array.isArray(openingPlan.holdOrder)) for (let i = 0; i < openingPlan.holdOrder.length; i++) holdRank.set(openingPlan.holdOrder[i], i);") && sectorLayersSrc.includes("const rankDist = (tier === 0 && __holdRank && __holdRank.has(sector.key)) ? __holdRank.get(sector.key) : (tier === 0 ? destD : tier === 2 ? pathD : d);") && runtimeSrc.includes("const __holdRank = new Map();") && runtimeSrc.includes("if (state.openingPlan && Array.isArray(state.openingPlan.holdOrder)) state.openingPlan.holdOrder.forEach((k, i) => __holdRank.set(k, i));"), "layer attaches and held tile starts also follow the screen-importance hold order");
	ok(runtimeSrc.includes("if (name === \"coast\" || name === \"ruins\") {") && runtimeSrc.includes("if (!Number.isFinite(maxD) || minD <= maxD + 1e-6) layers.push(name);"), "plan includes a layer only when the segment path comes within that layer's own maxDistance");
	ok(sectorLayersSrc.includes("const firstPairs = new Set();") && sectorLayersSrc.includes("for (const fl of (fe.layers || [])) firstPairs.add(fl + \":\" + fe.key);") && sectorLayersSrc.includes("flightCtx.openingFirstPairs = firstPairs;"), "pre-roll first-segment required pairs come from the plan's first segment");
	ok(sectorLayersSrc.includes("const __preRollStill = !!(lastState && lastState.openingHold && lastState.openingHold.still);") && sectorLayersSrc.includes("const __preRollHold = !!(lastState && lastState.openingHold && lastState.openingHold.active && !lastState.openingHold.motion && !lastState.openingHold.quiescing && !__preRollStill);") && sectorLayersSrc.includes("if (__preRollHold && flightCtx.openingFirstPairs && flightCtx.openingFirstPairs.size && !flightCtx.openingFirstPairs.has(layer.name + \":\" + sector.key)) continue;"), "pre-roll attach starts are restricted to first-segment pairs for motion, while the reduced-motion still hold loads the whole plan");
	ok(runtimeSrc.includes("function openingSegmentReady(index)") && runtimeSrc.includes("if (typeof _atlasSectorLayerPathReady === \"function\") layerState = _atlasSectorLayerPathReady(seg.required);") && runtimeSrc.includes("ready: baseReady === seg.keys.length && !!layerState.ready,"), "segment readiness checks only that segment's base sectors and required layer pairs");
	ok(runtimeSrc.includes("function openingSegmentAtElapsed(plan, elapsedS)") && runtimeSrc.includes("const segReady = openingSegmentReady(seg.index);"), "motion stretch checks the active segment's required set at the current curve time");

	// Controller stretch: timeScale only slows the existing curve (elapsed warp), never reshapes or jumps the pose.
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	ctl.start({ shot: desktop.shot, restView: "city", now: 0 });
	ok(ctl.getState(0).timelineScale === 1 && ctl.getState(0).timelineWarpS === 0, "controller starts with timelineScale 1 and zero warp");
	ctl.frame({ now: 0, pathReady: true, priorityReady: true });
	let expectedElapsed = 0, expectedWarp = 0, prevElapsed = 0, regressions = 0, maxStepM = 0, maxPoseErr = 0, minScale = 1;
	let lastT = 0, prevPose = ctl.getPose(0);
	for (let i = 1; i <= 40; i++) {
		const t = i * 50;
		const dt = t - lastT; lastT = t;
		const scale = i <= 15 ? 0.05 + 0.95 * ((i - 1) / 14) : 1;
		expectedElapsed += (dt * scale) / 1000;
		expectedWarp += (dt * (1 - scale)) / 1000;
		const res = ctl.frame({ now: t, priorityReady: true, timeScale: scale });
		const op = ctl.getState(t);
		minScale = Math.min(minScale, op.timelineScale);
		if (op.elapsedS + 1e-4 < prevElapsed) regressions++;
		prevElapsed = op.elapsedS;
		const expPose = desktop.shot.at(expectedElapsed);
		if (res.pose) {
			maxPoseErr = Math.max(maxPoseErr, Math.hypot(res.pose.x - expPose.x, res.pose.z - expPose.z));
			maxStepM = Math.max(maxStepM, Math.hypot(res.pose.x - prevPose.x, res.pose.z - prevPose.z));
			prevPose = res.pose;
		}
	}
	const endOp = ctl.getState(2000);
	ok(regressions === 0, "stretched clock never runs backwards");
	ok(Math.abs(endOp.elapsedS - expectedElapsed) < 0.003, `stretched elapsed integrates timeScale (${endOp.elapsedS} vs ${expectedElapsed.toFixed(3)} s)`);
	ok(Math.abs(endOp.timelineWarpS - expectedWarp) < 0.05, `timeline warp accumulates only the slowed fraction (${endOp.timelineWarpS} vs ${expectedWarp.toFixed(2)} s)`);
	ok(maxPoseErr < 1.0, `stretched pose stays on the same opening curve (max curve error ${maxPoseErr.toFixed(2)} m)`);
	ok(maxStepM <= desktop.summary.maxSpeedMs * 0.05 + 2, `stretched pose advances continuously without a jump (max ${maxStepM.toFixed(2)} m per 50 ms)`);
	ok(minScale === 0.05 && endOp.timelineScale === 1, "timeline scale ramps down to 0.05 and returns to 1");
	const red = ctl.redirect({ now: 2050, targetPose: poseForView("neighbourhood", "desktop"), targetView: "neighbourhood", durationS: 3.2 });
	const redOp = ctl.getState(2050);
	ok(red.redirected === true && redOp.timelineScale === 1 && redOp.timelineWarpS === 0, "redirect resets timeline stretch scale and warp");
	ok(runtimeSrc.includes("const OPENING_TIME_STRETCH_MIN = 0.05;") && runtimeSrc.includes("const OPENING_STRETCH_RAMP_MS = 180;") && runtimeSrc.includes("if (!segReady.ready) { stretchTarget = OPENING_TIME_STRETCH_MIN; hold.holdStretchActive = true; }"), "runtime stretch target and ramp constants are shipped");
	ok(runtimeSrc.includes("if (opening && opening.phase === \"hold\") { stretchTarget = 1; stretch.scale = 1; }") && runtimeSrc.includes("stretch.scale = stretch.scale + (stretchTarget - stretch.scale) * alpha;") && runtimeSrc.includes("const openingTimeScale = opening && opening.preRoll ? 1 : stretch.scale;") && runtimeSrc.includes("timeScale: openingTimeScale,"), "runtime ramps timeScale, keeps holds unstretched and passes it to the controller without reshaping the path");

	// 4 ms motion work budget: extract the shipped budget functions and exercise the per-16 ms window.
	const budgetStart = sectorLayersSrc.indexOf("let openingMotionBudget = false;");
	const budgetEnd = sectorLayersSrc.indexOf("\nfunction nowMs()");
	ok(budgetStart > 0 && budgetEnd > budgetStart, "motion budget code block present in sector-layers");
	const budgetBlock = sectorLayersSrc.slice(budgetStart, budgetEnd);
	const budgetApi = new Function("nowMs", budgetBlock + "\nreturn { motionBudgetOk, motionBudgetSpend, setBudget(v, m) { openingMotionBudget = v; openingMotionBudgetMs = m != null ? m : openingMotionBudgetMs; motionBudgetWindow = -1; motionBudgetSpent = 0; }, getSpent() { return motionBudgetSpent; }, getBudgetMs() { return openingMotionBudgetMs; } };");
	let budgetClock = 100;
	const budget = budgetApi(() => budgetClock);
	ok(budget.getBudgetMs() === 4 && budget.motionBudgetOk() === true, "motion budget defaults to 4 ms per 16 ms window when off");
	budget.setBudget(true, 4);
	ok(budget.motionBudgetOk() === true, "budget window starts open");
	budget.motionBudgetSpend(3.5);
	ok(budget.motionBudgetOk() === true && Math.abs(budget.getSpent() - 3.5) < 1e-9, "spend below 4 ms keeps the window open");
	budget.motionBudgetSpend(1.0);
	ok(budget.motionBudgetOk() === false, "spend reaching 4 ms closes the 16 ms window");
	budgetClock = 111; ok(budget.motionBudgetOk() === false, "same 16 ms window stays closed");
	budgetClock = 116; ok(budget.motionBudgetOk() === true && budget.getSpent() === 0, "next 16 ms window resets the spend");
	budget.motionBudgetSpend(2.0);
	ok(budget.getSpent() === 2.0, "budget spend accumulates inside the open window");
	budget.setBudget(false, 4);
	budget.motionBudgetSpend(50);
	ok(budget.getSpent() === 0 && budget.motionBudgetOk() === true, "budget off resets and ignores spend, and never blocks");
	ok(runtimeSrc.includes("const OPENING_MOTION_WORK_BUDGET_MS = 4;") && runtimeSrc.includes("_atlasSetSectorLayerMotionBudget(true, OPENING_MOTION_WORK_BUDGET_MS)") && runtimeSrc.includes("_atlasSetSectorLayerMotionBudget(false, 0)"), "runtime enables the 4 ms motion budget on descent and releases it at hold end");
	ok(sectorLayersSrc.includes("export function setSectorLayerMotionPaused(paused) {") && sectorLayersSrc.includes("return setSectorLayerMotionBudget(!!paused, openingMotionBudgetMs);") && sectorLayersSrc.includes("if (lastCamera && lastState) {\n\t\t\tconst __cam = lastCamera, __st = lastState;\n\t\t\tsetTimeout(function () { if (!openingMotionBudget && __cam && __st) { try { updateSectorLayers(__cam, __st); } catch (_) {} } }, 0);"), "motion pause is a compatibility alias over the budget and release defers a layer rescan");
	ok(sectorLayersSrc.includes("motionAttachStarts++") && sectorLayersSrc.includes("motionCompileStarts++") && sectorLayersSrc.includes("motionBlocks: motionGateBlocks") && sectorLayersSrc.includes("motionPaused: false, motionBudget: openingMotionBudget, motionBudgetMs: openingMotionBudgetMs"), "motion budget counters are exposed in sectorLayerState");
	ok(runtimeSrc.includes("openingMotionPerf: { frames: [], startedAt: 0, endedAt: 0, maxOutsideMs: 0, maxRafGapMs: 0, starts: { build: 0, attach: 0, warm: 0, compile: 0 }, blocks: { build: 0, attach: 0, warm: 0, compile: 0 } },") && runtimeSrc.includes("ev(\"opening-motion-summary\", {") && runtimeSrc.includes("openingMotionStarts = { build: perf.starts.build, warm: perf.starts.warm, attach: attachStarts, compile: compileStarts }"), "motion frame gate counters and opening-motion-summary are exposed");

	ok(runtimeSrc.includes("if (typeof openingMarkFirstFrame === \"function\") { try { openingMarkFirstFrame(now()); } catch (_) {} }") && runtimeSrc.includes("function openingMarkFirstFrame(t)") && runtimeSrc.includes("hold.firstRenderedAt = at;") && runtimeSrc.includes("state.openingHold = { active: true, quiescing: false, motion: false, startedAt: null, firstRenderedAt: null, still: still,"), "first rendered frame marks the hold clock and carries the still flag into the hold state");
	ok(runtimeSrc.includes("const __openingRise = !!(state.openingHold && state.openingHold.active);") && runtimeSrc.includes("const lateArrival = !__openingRise && (state.ready || sec.attempts > 1") && runtimeSrc.includes("if (state.slowFrameDetected && !__openingRise) {") && runtimeSrc.includes("if (!__openingRise && tReady >= sec.revealAt) startSettle(sec, tReady);") && runtimeSrc.includes("startSettle(due[0], t); if (due.length > 1) animating = true; /* ATLAS-OPENING-R3: one budgeted tile start per frame, never an instant slow-held pop */") && !runtimeSrc.includes("settleNow(__dueSec, t, \"slow-held\")"), "tiles arriving during the hold, quiesce or capped motion use the budgeted rise slot and never snap in");
	ok(runtimeSrc.includes("hold.still = still;") && runtimeSrc.includes("hold.immediateRelease = !!(hold.timeout || (still && (preRollPathReady || preRollDegraded)));") && runtimeSrc.includes("preRollTimeout = hold.capS > 0 && (opening.preRollElapsedS || 0) >= hold.capS;") && runtimeSrc.includes("if (hold.immediateRelease) {"), "the hold cap releases descent immediately with whatever is ready and still mode releases on reveal.complete or the cap");
	ok(runtimeSrc.includes("function openingStillReady()") && runtimeSrc.includes("const pr = _atlasSectorLayerPathReady(state.openingPlan.required);") && runtimeSrc.includes("const pendingWork = sl ? ((sl.startQueue || 0) + (sl.compileQueue || 0) +") && runtimeSrc.includes("const complete = !!(rp && rp.complete && rp.layersPending === 0 && pendingWork === 0 && planReady);"), "reduced-motion still waits for reveal.complete, full plan layer readiness and an empty layer work queue");

	// Slow-display cadence: detection, staggered per-layer skips, timer-driven catch-up.
	ok(runtimeSrc.includes("if (rafGapMs != null && rafGapMs > 250) state.openingSlowFrame = true;") && runtimeSrc.includes("state.openingSlowFrame = false;") && runtimeSrc.includes("if (openingMotionActive()) state.openingMotionFrameIndex = (state.openingMotionFrameIndex | 0) + 1;"), "slow display detection (>250 ms rAF gap) drives openingSlowFrame and the motion frame index");
	ok(runtimeSrc.includes("if (state.openingSlowFrame && state.openingHold && state.openingHold.active && !state.openingHold.motion && !state.openingHold.quiescing && !state.openingSlowRenderNow && typeof setTimeout === \"function\")") && runtimeSrc.includes("if (!state.openingSlowRenderTimer) state.openingSlowRenderTimer = setTimeout(function () { state.openingSlowRenderTimer = 0; state.openingSlowRenderNow = true; try { requestRender(); } finally { state.openingSlowRenderNow = false; } }, 3500);"), "slow pre-roll render requests coalesce to one every 3500 ms");
	ok(runtimeSrc.includes("const __slowLoadTurn = !!(state.openingSlowFrame && typeof openingMotionActive === \"function\" && !openingMotionActive());") && runtimeSrc.includes("setTimeout(go, __slowLoadTurn ? 0 : 16);"), "slow pre-roll drains build turns via timers");
	const cadenceSeen = [
		["architecture/architecture-layer.mjs", "if (runtimeState.openingSlowFrame || ((((runtimeState.openingMotionFrameIndex | 0) + 1) & 31) !== 17)) return;", "architecture"],
		["frontages/frontages-layer.mjs", "if (runtimeState.openingSlowFrame || ((((runtimeState.openingMotionFrameIndex | 0) + 1) & 31) !== 18)) return;", "frontages"],
		["roofs/roofs-layer.mjs", "if (__roofMotionState.openingSlowFrame || (((__roofMotionState.openingMotionFrameIndex | 0) + 1) & 31) !== 19)", "roofs"],
		["canopy/canopy-city-layer.mjs", "if (stateRef.openingSlowFrame || (((stateRef.openingMotionFrameIndex | 0) + 1) & 31) !== 20) return;", "canopy"],
		["coast/coast-city-layer.mjs", "if (a.openingSlow || a.openingFrame == null || (((a.openingFrame | 0) + 1) & 31) !== 21)", "coast"],
		["people/people-layer.mjs", "if (args && args.openingMotion && (((args.openingFrame | 0) + 1) & 7) !== 6) return;", "people"],
		["vehicles/vehicles-layer.mjs", "if (args && args.openingMotion && (((args.openingFrame | 0) + 1) & 7) !== 7) return;", "vehicles"],
		["land-traffic.mjs", "if (openingMotion && (openingSlow || (((openingFrame | 0) + 1) & 3) !== 0)) return statsObj;", "land-traffic"],
		["runtime.mjs", "if (state.openingSlowFrame || ((((state.openingMotionFrameIndex | 0) + 1) & 15) !== 11)) return;", "near-detail"],
		["runtime.mjs", "if (state.openingSlowFrame || ((((state.openingMotionFrameIndex | 0) + 1) & 15) !== 13)) return;", "forest"],
	];
	for (const [rel, snippet, label] of cadenceSeen) {
		const src = rel === "runtime.mjs" ? runtimeSrc : assetSrc(rel);
		ok(src.includes(snippet), `${label}: opening motion runs on a staggered cadence (${rel})`);
	}
	ok(runtimeSrc.includes("state.openingCardSize = null;") && runtimeSrc.includes("const __cardSize = state.openingCardSize || (state.profile === \"phone\" ? { w: 218, h: 68 } : { w: 252, h: 82 });") && runtimeSrc.includes("state.openingCardSize = { w: __cardEl.offsetWidth, h: __cardEl.offsetHeight };"), "opening card measures its size once off the frame and uses the planned CSS size on the first frame");
	ok(sectorLayersSrc.includes("now - lastUpdateAt < 60000) return;") && runtimeSrc.includes("const __lc = state.lastCanvas;"), "settled rest cache and canvas-size cache cover slow display cadence");
	ok(sectorLayersSrc.includes("let taskEpoch = 0;") && sectorLayersSrc.includes("taskEpoch++;") && sectorLayersSrc.includes("+ taskEpoch + \"|\" + generation;"), "rest cache signature includes task attach/resolution revision so layer work keeps pumping");
	ok(runtimeSrc.includes("function ensureOpeningCard()") && runtimeSrc.includes("state.openingCardsPrebuilt = true;") && runtimeSrc.includes("state.openingCardParts = parts;") && runtimeSrc.includes("if (home.photo) { if (p.img.getAttribute(\"src\") !== home.photo) p.img.src = home.photo; }") && runtimeSrc.includes("if (p.btn.parentNode !== card) {"), "one opening-card node tree is built during pre-roll and updated in place; absent photo never sets an undefined image request");
	ok(assetSrc("cenotes/cenotes-layer.mjs").includes("state.__labelHiddenKey !== __hideKey") && assetSrc("cenotes/cenotes-layer.mjs").includes("return scheduleLabelTick();") && assetSrc("cenotes/cenotes-layer.mjs").includes("ATLAS-PERF-R3: at settled city view"), "cenote labels skip the per-frame scan at settled hidden city view");
	ok(runtimeSrc.includes("const __lc = state.lastCanvas;\n\t\tconst w = (__lc && __lc.w) || 1280, h = (__lc && __lc.h) || 800;"), "opening card and pin projection use the cached canvas size instead of forcing layout each frame");
	ok(runtimeSrc.includes("const __openingMotionLayer = !!(state.openingHold && state.openingHold.active && (state.openingHold.motion || state.openingHold.quiescing));") && runtimeSrc.includes("openingMotion: __openingMotionLayer, openingSlow: !!state.openingSlowFrame, openingFrame: state.openingMotionFrameIndex | 0"), "motion frame index and slow-display flag are passed to city layers");

	// Hold breakdown: wire + build + pacing, real-device estimate, source tags.
	ok(runtimeSrc.includes("function openingHoldBreakdown(t)") && runtimeSrc.includes("wireTimingSource: \"none\",") && runtimeSrc.includes("out.wireTimingSource = wireCombined > 0 ? (mainRTFound ? \"resource-timing+worker\" : \"worker+fallback\") : \"fallback\";"), "hold breakdown function and wire timing source tagging are shipped");
	ok(runtimeSrc.includes("out.pacingMs = Math.max(0, Math.round((wallMs - wireMs - buildMs) * 10) / 10);") && runtimeSrc.includes("out.overlapMs = Math.max(0, Math.round((wireMs + buildMs - wallMs) * 10) / 10);") && runtimeSrc.includes("out.realDeviceEstimateMs = Math.round((wireMs + buildMs) * 10) / 10;"), "hold breakdown splits wall into wire, build and pacing and estimates real-device hold as wire+build");
	ok(runtimeSrc.includes("openingHoldBreakdown: m.openingHoldBreakdown || null, openingHoldWireMs: m.openingHoldWireMs ?? null, openingHoldBuildMs: m.openingHoldBuildMs ?? null, openingHoldPacingMs: m.openingHoldPacingMs ?? null") && runtimeSrc.includes("wireBaseMs: breakdown.wireBaseMs, wireLayerMs: breakdown.wireLayerMs, buildBaseMs: breakdown.buildBaseMs, buildLayerMs: breakdown.buildLayerMs,") && runtimeSrc.includes("realDeviceEstimateMs: breakdown.realDeviceEstimateMs,"), "hold breakdown is exposed in metrics and opening-descent-start");
	ok(runtimeSrc.includes("function openingRecordFrameWork(tickStart, tickEnd, rafNow)") && runtimeSrc.includes("const outsideMs = Math.max(0, (tickEnd - tickStart) - renderMs);"), "frame gate measures outside-render work separately from render time");

	ok(runtimeSrc.includes("if (!state.ready && !s.core && !(state.openingPlan && state.openingPlan.keySet && state.openingPlan.keySet.has(key))) break;") && runtimeSrc.includes("pumpLoad(); /* ATLAS-OPENING-R3: first fetches follow the screen-importance hold order */"), "pre-roll first fetches follow the hold order past the core barrier");
	ok(sectorLayersSrc.includes("export function cancelSectorLayerAttaches(reason) {") && sectorLayersSrc.includes("record(\"attach-cancel\", \"*\", \"*\", { reason: why, cancelled: cancelled });") && runtimeSrc.includes("if (reason === \"reduced-motion\") {\n\t\tstate.openingStillSuspended = true;\n\t\tif (typeof _atlasCancelSectorLayerAttaches === \"function\") { try { _atlasCancelSectorLayerAttaches(\"reduced-motion\"); } catch (_) {} }") && runtimeSrc.includes("state.openingStillSuspended = false; state.openingStillSuspendTimer = 0;") && sectorLayersSrc.includes("if (lastState && lastState.openingStillSuspended) return;"), "reduced-motion still cancels pending layer attaches so none remain attaching at the snap");

	// Hook task timings.
	ok(runtimeSrc.includes("import { setSectorLayerMotionBudget as _atlasSetSectorLayerMotionBudget, sectorLayerPathReady as _atlasSectorLayerPathReady, sectorLayerTaskTimings as _atlasSectorLayerTaskTimings, cancelSectorLayerAttaches as _atlasCancelSectorLayerAttaches } from \"./sector-layers.mjs\"; /* ATLAS-OPENING-R3 */") && runtimeSrc.includes("sectorLayerTaskTimings: _atlasSectorLayerTaskTimings,"), "runtime exposes sectorLayerTaskTimings on the sector hook");
	ok(sectorLayersSrc.includes("export function sectorLayerTaskTimings() {") && sectorLayersSrc.includes("out[task.layer + \":\" + task.key] = { layer: task.layer, key: task.key, status: task.status, startedAt: task.startedAt, finishedAt: task.finishedAt || 0, ms: Math.max(0, endAt - task.startedAt), warmPending: !!task.warmPending };") && runtimeSrc.includes("if (msg && msg.timing) sec.timing = msg.timing;") && runtimeSrc.includes("for (const key of first.keys) {"), "sector layer task timings and per-sector worker timing feed the hold breakdown");

	// Fallback-first opening: all 56 fallback tiles are fetched at top priority before any
	// sector bundle, draped as a seam-feathered atlas, crossfaded to full ground and retired
	// only after the fade; the splash and progress line wait for coverage.
	ok(runtimeSrc.includes("const OPENING_FALLBACK_ATLAS_CELL = 384;") && runtimeSrc.includes("const OPENING_FALLBACK_FEATHER_PX = 10;") && runtimeSrc.includes("const OPENING_FALLBACK_FADE_MS = 480;") && runtimeSrc.includes("const OPENING_FALLBACK_GATE_MAX_MS = 12000;") && runtimeSrc.includes("const OPENING_FALLBACK_Y = -0.4;"), "fallback coverage constants shipped (384 px cells, 10 px feather, 480 ms crossfade, 12 s gate, 0.4 m drape offset)");
	ok(runtimeSrc.includes("\tsetupSections();\n\tinitWorker();\n\tif (typeof openingStartFallbackPreload === \"function\") { try { openingStartFallbackPreload(); } catch (_) {} }\n\tawait warmSceneBeforeFirstFrame();"), "fallback preload starts after view setup and before the shader warm");
	ok(runtimeSrc.includes("function openingStartFallbackPreload()") && runtimeSrc.includes("try { ensureFallback(sec, true); } catch (_) {}") && runtimeSrc.includes("ev(\"fallback-preload-start\", { total: total });") && runtimeSrc.includes("function pumpLoad() {\n\tif (!state.sectionStates) return;\n\tif (typeof openingFallbackGate === \"function\" && openingFallbackGate()) return;"), "all 56 fallback tiles request at top priority and pumpLoad holds every sector bundle behind the fallback gate");
	ok(runtimeSrc.includes("function openingBuildFallbackAtlas()") && runtimeSrc.includes("ctx.drawImage(it.rec.texture.image, col * S, row * S, S, S);") && runtimeSrc.includes("openingFeatherAtlas(ctx, W, H, cols, rows, S);") && runtimeSrc.includes("tex.colorSpace = THREE.SRGBColorSpace;\n\ttex.flipY = false;") && runtimeSrc.includes("ev(\"fallback-atlas-ready\", { meshes: meshes, cols: cols, rows: rows, cell: S, featherPx: OPENING_FALLBACK_FEATHER_PX, ms: state.metrics.fallbackAtlasMs });"), "fallback tiles assemble into one seam-feathered sRGB world atlas at 384 px cells");
	ok(runtimeSrc.includes("function openingFeatherAtlas(ctx, W, H, cols, rows, S)") && runtimeSrc.includes("for (let c = 1; c < cols; c++) featherX(c * S);") && runtimeSrc.includes("for (let r = 1; r < rows; r++) featherY(r * S);") && runtimeSrc.includes("const wt = dist >= R ? 0 : Math.min(1, (R - dist) / Math.max(1, R * 0.45));"), "atlas internal seams are feathered across tens of metres on both sides of every tile boundary");
	ok(runtimeSrc.includes("function patchGroundMaterial(mat, opts) {") && runtimeSrc.includes("shader.uniforms.uCoverFade = (opts && opts.noCoverFade) ? { value: 0.0 } : WORLD_U.uCoverFade;") && runtimeSrc.includes("diffuseColor.a *= uCoverFade > 0.0 ? smoothstep(0.0, uCoverFade, cedge) : 1.0;") && runtimeSrc.includes("patchGroundMaterial(mat, { noCoverFade: true });"), "fallback ground stays opaque across the full world extent while the cover-fade guard never darkens the tile edge");
	ok(runtimeSrc.includes("const OPENING_SKIRT_METERS = 2000;") && runtimeSrc.includes("const OPENING_SKIRT_BAND = 400;") && runtimeSrc.includes("shader.uniforms.uSkirtFade = (opts && opts.skirtMeters) ? { value: opts.skirtMeters } : { value: 0.0 };") && runtimeSrc.includes("uniform float uSkirtFade;") && runtimeSrc.includes("float skDist = max(max(uCoverBBox.x - vCityGPos.x, vCityGPos.x - (uCoverBBox.x + uCoverBBox.z)), max(uCoverBBox.y - vCityGPos.z, vCityGPos.z - (uCoverBBox.y + uCoverBBox.w)));") && runtimeSrc.includes("float skD = max(0.0, skDist);") && runtimeSrc.includes("diffuseColor.a *= uSkirtFade > 0.0 ? (1.0 - smoothstep(0.0, uSkirtFade, skD)) : 1.0;"), "a 2 km skirt beyond the world bbox (400 m mirror band) fades to the far-ground plane in the shared ground shader");
	ok(runtimeSrc.includes("uCoverBBox: { value: new THREE.Vector4(-4800, -6400, 11200, 12800) }, uCoverFade: { value: 0.0 },") && !runtimeSrc.includes("uCoverFade: { value: 0.085 }"), "settled ground runs opaque to the world extent and the skirt owns the edge fade (old cover feather retired)");
	ok(runtimeSrc.includes("float skN1 = sin(vCityGPos.x * 0.0021") && runtimeSrc.includes("float skMask = clamp(0.5 + 0.3 * skN1 + 0.2 * skN2, 0.0, 1.0);") && runtimeSrc.includes("diffuseColor.rgb *= mix(0.84, 1.12, skMask);") && runtimeSrc.includes("vec3 skAvg = textureLod(map, vMapUv, 5.0).rgb;") && runtimeSrc.includes("float skNear = skRamp * (1.0 - smoothstep(60.0, 1200.0, skD));") && runtimeSrc.includes("float skRoad = max(smoothstep(0.42, 0.92, skDev), smoothstep(0.09, 0.18, skLuma) * (1.0 - smoothstep(0.02, 0.05, skGap)));") && runtimeSrc.includes("float skRoadFade = skRoad * skRamp * (0.94 + 0.04 * skNear);") && runtimeSrc.includes("float skPostLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));"), "mirrored band breaks repetition with a low-frequency darken mask and fades contrast/road-coloured texels faster near the edge");
	ok(runtimeSrc.includes("function openingSkirtTri(d, B)") && runtimeSrc.includes("function openingSkirtSampleAxis(c, lo, hi, B)") && runtimeSrc.includes("function openingSkirtGeometry(box, flags, band, reach, y, texBox)") && runtimeSrc.includes("const segs = Math.max(1, Math.round(reach / band));") && runtimeSrc.includes("const sx0 = openingSkirtSampleAxis(x0, loX, hiX, band), sx1 = openingSkirtSampleAxis(x1, loX, hiX, band);") && runtimeSrc.includes("if (flags.w && flags.n) for (let i = 0; i < segs; i++) for (let j = 0; j < segs; j++) addQuad(") && runtimeSrc.includes("function openingBuildFallbackSkirt()") && runtimeSrc.includes("openingSkirtGeometry([-4800, -6400, 6400, 6400], { w: true, e: true, n: true, s: true }, OPENING_SKIRT_BAND, OPENING_SKIRT_METERS, OPENING_FALLBACK_Y, [-4800, -6400, 11200, 12800])") && runtimeSrc.includes("mesh.name = \"fallback-skirt\"") && runtimeSrc.includes("ev(\"fallback-skirt-ready\", { meters: OPENING_SKIRT_METERS, band: OPENING_SKIRT_BAND, quads: geom.getAttribute(\"position\").count / 4, y: OPENING_FALLBACK_Y });") && runtimeSrc.includes("try { openingBuildFallbackSkirt(); } catch (_) {}"), "opening fallback atlas is ringed by a 400 m mirrored-repeat banded skirt at the drape offset in the same patched ground material");
	ok(runtimeSrc.includes("function openingSectorSkirtFlags(sec)") && runtimeSrc.includes("function openingAttachSectorSkirt(sec, tex, group, ownGeometries, ownMaterials)") && runtimeSrc.includes("w: Math.abs(b[0] + 4800) < 1, e: Math.abs(b[2] - 6400) < 1,") && runtimeSrc.includes("n: Math.abs(b[1] + 6400) < 1, s: Math.abs(b[3] - 6400) < 1,") && runtimeSrc.includes("openingSkirtGeometry([0, 0, 1600, 1600], flags, OPENING_SKIRT_BAND, OPENING_SKIRT_METERS, 0, [0, 0, 1600, 1600])") && runtimeSrc.includes("ev(\"sector-skirt-ready\", { key: sec.key, meters: OPENING_SKIRT_METERS, band: OPENING_SKIRT_BAND, quads: geom.getAttribute(\"position\").count / 4 });") && (runtimeSrc.match(/openingAttachSectorSkirt\(sec, tex, group, ownGeometries, ownMaterials\);/g) || []).length === 2 && (runtimeSrc.match(/patchGroundMaterial\(mat, \{ noCoverFade: true, skirtMeters: OPENING_SKIRT_METERS \}\);/g) || []).length === 2, "every world-boundary sector (pinned and sliced builders) gets its own mirrored-band outward skirt from its full ground texture");
	ok(runtimeSrc.includes("if (sec.skirtMat) sec.skirtMat.opacity = e;") && runtimeSrc.includes("if (sec.skirtMat) sec.skirtMat.opacity = 1;") && runtimeSrc.includes("if (fb.skirtMesh) {") && runtimeSrc.includes("ev(\"fallback-skirt-retired\", { reason: \"atlas-disposed\" });") && runtimeSrc.includes("skirtMesh: null, skirtMaterial: null"), "sector skirt opacity follows the ground crossfade and the opening fallback skirt retires with the atlas");
	ok(runtimeSrc.includes("function openingFallbackCellGeometry(u0, v0, u1, v1)") && runtimeSrc.includes("mesh.position.set(it.b[0], OPENING_FALLBACK_Y, it.b[1]);") && runtimeSrc.includes("mesh.receiveShadow = false; mesh.castShadow = false; mesh.frustumCulled = true; mesh.renderOrder = -1;") && runtimeSrc.includes("rec.material = mat; rec.geometry = geom; rec.mesh = mesh; rec.usesAtlas = true;"), "fallback atlas cells drape below the terrain in the same patched ground material and render before full sectors");
	ok(!runtimeSrc.includes("if (!state.view || !state.fallbackRoot || !state.sectionStates || !state.ready) return;") && runtimeSrc.includes("const openingRec = !!(rec && rec.opening);") && runtimeSrc.includes("const visible = openingRec ? true : sectorInFrustum(sec, _fallbackFrustum);") && runtimeSrc.includes("const showWanted = openingRec ? true : (failed || userActive || age >= FALLBACK_PENDING_MS);"), "opening fallback coverage shows immediately during the pre-roll without waiting for ready or failure timers");
	ok(runtimeSrc.includes("beginFallbackCrossfade(sec, t, { settle: true, duration: OPENING_FALLBACK_SETTLE_MS, fromU: OPENING_FALLBACK_SETTLE_FROM_U });") && runtimeSrc.includes("if (sec.fallbackFade) updateFallbackFadeProgress(sec, t); else beginFallbackCrossfade(sec, t, { duration: OPENING_FALLBACK_FADE_MS, fromU: 0 });") && runtimeSrc.includes("updateFallbackCrossfades(t);") && runtimeSrc.includes("gm.material.opacity = e;") && runtimeSrc.includes("rec.material.opacity = 1 - e;") && runtimeSrc.includes("retireFallback(sec.key, f.settle ? \"crossfade-complete\" : \"fade-complete\");"), "full sector ground fades in over its fallback (both sides) during the rise and the fallback retires only after the fade");
	ok(!runtimeSrc.includes("\tsec.group.visible = !budget;\n\tif (__heldRise) sec.group.visible = false;\n\tretireFallback(sec.key, \"sector-visible\");") && !runtimeSrc.includes("\tsec.group.visible = true;\n\tretireFallback(sec.key, \"sector-visible\");") && !runtimeSrc.includes("\tsec.status = \"active\";\n\t\t\tretireFallback(sec.key, \"sector-visible\");") && runtimeSrc.includes("const surf = !sec.group || sec.status === \"active\" || sec.group.position.y > -0.05;"), "no reveal transition retires the fallback immediately and the fade never retires it while the full group is still underground");
	ok(runtimeSrc.includes("function openingFallbackPending()") && runtimeSrc.includes("if (typeof openingFallbackPending === \"function\" && openingFallbackPending()) state.bootHideDeferred = true;") && runtimeSrc.includes("if (state.bootHideDeferred && !(typeof openingFallbackPending === \"function\" && openingFallbackPending())) {") && runtimeSrc.includes("if (typeof openingFallbackPending === \"function\" && openingFallbackPending()) {\n\t\tif (el.textContent !== \"\") el.textContent = \"\";") && runtimeSrc.includes("if (state.openingProgressVisible) { el.classList.add(\"show\"); el.classList.remove(\"leaving\"); el.setAttribute(\"aria-hidden\", \"false\"); }"), "the splash and progress line wait for fallback coverage; the progress line counts sectors only after fallbacks are down");
	ok(runtimeSrc.includes("ev(\"fallback-cover-ready\", { loaded: fb.loaded, failed: fb.failed, total: fb.total, ms: Math.round(fb.doneAt - fb.startedAt), meshes: fb.meshes || 0, reason: fb.doneReason });") && runtimeSrc.includes("state.metrics.fallbackCoverage = { loaded: fb.loaded, failed: fb.failed, total: fb.total, ms: Math.round(fb.doneAt - fb.startedAt), meshes: fb.meshes || 0, reason: fb.doneReason };") && runtimeSrc.includes("if (state.openingPlan) { try { pumpLoad(); } catch (_) {} }"), "fallback coverage completion reports loaded/failed/total/meshes/ms and releases the sector load gate");
	ok(runtimeSrc.includes("startOpeningFlight({ hasSeedCamera: !!seedCam });\n\tstate.bootLoadGateOpen = true;\n\tpumpLoad();") && runtimeSrc.includes("else if (state.bootLoadGateOpen) { try { pumpLoad(); } catch (_) {} }"), "fallback coverage completion also releases pending sector loads when a seed camera skips the opening plan (return from detail)");
	ok(runtimeSrc.includes("settleNow(sec, now(), \"late\");") && runtimeSrc.includes("settleNow(sec, now(), \"slow-frame\");") && !runtimeSrc.includes("settleNow(sec, tReady, \"late\");"), "late and slow-frame arrivals start their fallback crossfade at build-completion time so a stale worker-response timestamp cannot expire the fade before the first frame");
}

report.assertions = assertions;
const reportIdx = process.argv.indexOf("--report");
if (reportIdx > -1 && process.argv[reportIdx + 1]) {
	const out = resolve(process.argv[reportIdx + 1]);
	mkdirSync(dirname(out), { recursive: true });
	writeFileSync(out, JSON.stringify(report, null, 2));
}
console.log(`test-atlas-world-v4-opening: ${assertions} assertions passed (${hash}; desktop+phone 60fps samples; no Chromium)`);
