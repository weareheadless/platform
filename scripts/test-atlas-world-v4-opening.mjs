#!/usr/bin/env node
/**
 * Focused W3 opening-flight checks — Node only, no Chromium, no dev server, no network.
 *
 * Samples the generated same-site package's locations.mjs (the exact flight/controller code
 * shipped in runtime.mjs) at 60 fps for desktop and phone 390 px, proves flight-direction
 * continuity/constraints, warm/cold equality, hidden pause, stall gate/hold, reduced motion,
 * early/late redirect pose+velocity continuity and real-anchor pin rise/projection.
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
	poseForView, groundTargetFromPose, clampPose, normalizeHeading, OPENING_DURATION_S, OPENING_APPROACH_END_S, OPENING_CLOSE_END_S,
} = loc;

let assertions = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); assertions++; };
const near = (a, b, tol, msg) => { const d = Math.abs(a - b); assert.ok(d <= tol, `${msg} (${a} vs ${b}, tol ${tol})`); assertions++; };
const dist2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const headingDelta = (a, b) => Math.abs(normalizeHeading(a - b));
const hdiff = (a, b) => normalizeHeading(a - b);
const deg2 = (d) => d * Math.PI / 180;
const FPS = 60;
const DT = 1 / FPS;

function speedXZ(p, t, shot) {
	const a = shot.at(Math.max(0, t - 0.005)), b = shot.at(Math.min(shot.durationS, t + 0.005));
	const span = Math.min(shot.durationS, t + 0.005) - Math.max(0, t - 0.005);
	return { xz: Math.hypot(b.x - a.x, b.z - a.z) / span, alt: (b.y - a.y) / span, heading: (b.headingDeg - a.headingDeg) / span, pitch: (b.pitchDeg - a.pitchDeg) / span };
}
function targetOf(p) { return groundTargetFromPose(p); }
function targetSpeed(p0, p1, dt) { const a = targetOf(p0), b = targetOf(p1); return Math.hypot(b.x - a.x, b.z - a.z) / dt; }
function comparePose(a, b, tol = 1e-3) {
	return Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol && Math.abs(a.z - b.z) <= tol
		&& headingDelta(a.headingDeg, b.headingDeg) <= Math.max(tol, 0.01) && Math.abs(a.pitchDeg - b.pitchDeg) <= Math.max(tol, 0.01);
}

function verifyShot(profile, restPose, restView, report) {
	const shot = makeOpeningShot(profile, restPose, { restView });
	ok(shot.durationS === OPENING_DURATION_S && Math.abs(shot.durationS - 15.6) < 1e-9, `${profile}: finite bounded opening duration 15.6 s`);
	const first = shot.at(0), at5 = shot.at(5), end = shot.at(shot.durationS);
	ok(comparePose(end, restPose, 0.002), `${profile} ${restView}: ends on the resting frame exactly`);
	const endVel = shot.velocity(shot.durationS);
	ok(endVel.every((v) => Math.abs(v) < 1e-6), `${profile}: zero velocity at finite end (gentle deceleration, no idle loop)`);
	ok(first.y >= 2200, `${profile}: starts high (${first.y} m alt)`);
	ok(Math.abs(first.pitchDeg) <= 17, `${profile}: starts shallow (pitch ${first.pitchDeg})`);
	ok(at5.y < first.y * 0.35 && at5.y > 56, `${profile}: descends into town over the first five seconds (${first.y} -> ${at5.y} m)`);

	// Sample full shot at 60 fps; record telemetry.
	const samples = [];
	let prev = null, maxStepXZ = 0, maxStepDeg = 0, maxZoomRate = 0, maxZoomAt = 0, maxAltJump = 0;
	for (let i = 0; i <= Math.round(shot.durationS * FPS); i++) {
		const t = i / FPS;
		const p = shot.at(t);
		const tg = targetOf(p);
		const s = { t: Math.round(t * 1000) / 1000, x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), headingDeg: +p.headingDeg.toFixed(3), pitchDeg: +p.pitchDeg.toFixed(3), targetX: +tg.x.toFixed(1), targetZ: +tg.z.toFixed(1) };
		samples.push(s);
		if (prev) {
			maxStepXZ = Math.max(maxStepXZ, Math.hypot(p.x - prev.x, p.z - prev.z));
			maxStepDeg = Math.max(maxStepDeg, headingDelta(p.headingDeg, prev.headingDeg), Math.abs(p.pitchDeg - prev.pitchDeg));
			const rate = Math.abs(Math.log2(p.y / prev.y)) * FPS;
			if (rate > maxZoomRate) { maxZoomRate = rate; maxZoomAt = t; }
			maxAltJump = Math.max(maxAltJump, Math.abs(p.y - prev.y));
		}
		prev = p;
	}
	ok(maxStepXZ < 60, `${profile}: no position jump between frames (max ${maxStepXZ.toFixed(2)} m/frame)`);
	ok(maxStepDeg < 1.2, `${profile}: heading/pitch continuous per frame (max ${maxStepDeg.toFixed(3)} deg/frame)`);
	ok(maxZoomRate <= 1.2, `${profile}: zoom never steps (max ${maxZoomRate.toFixed(3)} level/s at ${maxZoomAt.toFixed(2)} s ~ about <=1 level/s)`);

	// Ground travels from the first second; early pitch remains low and motion is translation.
	const p0 = shot.at(0), p1 = shot.at(1), p15 = shot.at(1.5), p3 = shot.at(3);
	ok(dist2(p0, p1) > 500, `${profile}: ground travels from the first second (${dist2(p0, p1).toFixed(0)} m camera xz in 1 s)`);
	ok(Math.hypot(targetOf(p1).x - targetOf(p0).x, targetOf(p1).z - targetOf(p0).z) > 100, `${profile}: ground target advances in first second`);
	ok(Math.abs(p15.pitchDeg) <= 17 && Math.abs(p1.pitchDeg) <= 16, `${profile}: pitch stays low early (${p1.pitchDeg} / ${p15.pitchDeg} deg)`);
	const earlyRate = Math.abs(Math.log2(p1.y / p0.y)) / 1;
	const midRate = Math.abs(Math.log2(shot.at(5).y / shot.at(3).y)) / 2;
	ok(earlyRate < midRate, `${profile}: zoom slower at start (${earlyRate.toFixed(2)}) than middle (${midRate.toFixed(2)} level/s)`);
	ok(Math.abs(Math.log2(p15.y / p0.y)) < 1, `${profile}: does not drop multiple zoom levels in 1.5 s (${Math.abs(Math.log2(p15.y / p0.y)).toFixed(2)} levels)`);

	// No interior stop / no pause at waypoints: camera xz or heading keeps moving before final decel.
	let minCombined = Infinity, minCombinedT = 0;
	for (let t = 0.1; t <= shot.durationS - 0.8; t += 1 / FPS) {
		const sp = speedXZ(null, t, shot);
		const combined = Math.max(sp.xz, Math.abs(sp.heading) * 0.25);
		if (combined < minCombined) { minCombined = combined; minCombinedT = t; }
	}
	ok(minCombined > 1.5, `${profile}: no interior stop before final deceleration (min combined motion ${minCombined.toFixed(2)} at ${minCombinedT.toFixed(2)} s)`);
	// Velocity continuity across interior keys: finite-difference velocity close to spline velocity.
	let maxVelErr = 0;
	for (let t = 1; t < shot.durationS - 0.2; t += 0.35) {
		const eps = 0.002;
		const a = shot.at(t - eps), b = shot.at(t + eps);
		const fd = { x: (b.x - a.x) / (2 * eps), y: (b.y - a.y) / (2 * eps), z: (b.z - a.z) / (2 * eps), h: (b.headingDeg - a.headingDeg) / (2 * eps), p: (b.pitchDeg - a.pitchDeg) / (2 * eps) };
		const v = shot.velocity(t);
		const rel = Math.max(Math.abs(fd.x - v[0]) / (Math.abs(v[0]) + 10), Math.abs(fd.y - v[1]) / (Math.abs(v[1]) + 10), Math.abs(fd.z - v[2]) / (Math.abs(v[2]) + 10), Math.abs(fd.h - v[3]) / (Math.abs(v[3]) + 5), Math.abs(fd.p - v[4]) / (Math.abs(v[4]) + 5));
		maxVelErr = Math.max(maxVelErr, rel);
	}
	ok(maxVelErr < 0.03, `${profile}: position/zoom/pitch/heading velocity continuous across interior waypoints (max rel err ${maxVelErr.toFixed(4)})`);

	// Approach descent curve: heading changes modestly in one continuous sweep (no compass spin).
	const approachTurn = Math.abs(hdiff(shot.at(OPENING_APPROACH_END_S).headingDeg, shot.at(0).headingDeg));
	ok(approachTurn >= 12 && approachTurn <= 30, `${profile}: approach is a broad shallow curve (${approachTurn.toFixed(1)} deg)`);

	// Close pass: roof height, steep pitch, slow shallow orbit with heading change.
	const closeStart = shot.at(OPENING_APPROACH_END_S), closeEnd = shot.at(OPENING_CLOSE_END_S);
	const roofLimit = profile === "phone" ? 95 : 80;
	for (let t = OPENING_APPROACH_END_S; t <= OPENING_CLOSE_END_S; t += 0.2) {
		const p = shot.at(t);
		ok(p.y <= roofLimit, `${profile}: close pass roof height at ${t.toFixed(1)} s (${p.y.toFixed(1)} m)`);
		ok(p.pitchDeg <= -44, `${profile}: close pass steep pitch at ${t.toFixed(1)} s (${p.pitchDeg.toFixed(1)} deg)`);
	}
	const orbitTurn = hdiff(closeEnd.headingDeg, closeStart.headingDeg);
	ok(Math.abs(orbitTurn) >= 25, `${profile}: close pass changes heading >=25 deg (${orbitTurn.toFixed(1)} deg, same buildings seen from more than one side)`);
	const radii = [OPENING_APPROACH_END_S, (OPENING_APPROACH_END_S + OPENING_CLOSE_END_S) / 2, OPENING_CLOSE_END_S].map((t) => { const p = shot.at(t); const tg = targetOf(p); return Math.hypot(p.x - tg.x, p.z - tg.z); });
	const rMean = radii.reduce((a, b) => a + b, 0) / radii.length;
	const rSpread = Math.max(...radii) - Math.min(...radii);
	ok(rSpread / rMean < 0.06, `${profile}: close pass is a shallow orbit at roughly constant radius (${radii.map((r) => r.toFixed(1)).join("/")} m, spread ${(100 * rSpread / rMean).toFixed(1)}%)`);
	ok(dist2(closeStart, closeEnd) > 10, `${profile}: orbit keeps moving in position (${dist2(closeStart, closeEnd).toFixed(1)} m)`);
	let minHeadingSpeed = Infinity;
	for (let t = OPENING_APPROACH_END_S + 0.15; t <= OPENING_CLOSE_END_S - 0.15; t += 1 / FPS) minHeadingSpeed = Math.min(minHeadingSpeed, Math.abs(speedXZ(null, t, shot).heading));
	ok(minHeadingSpeed > 5, `${profile}: close-pass beat never stops (min heading speed ${minHeadingSpeed.toFixed(1)} deg/s)`);

	// Climb-out: real ground speed, further heading change >=25 deg, not a centre-static zoom.
	const climbStart = closeEnd, climbEnd = end;
	const climbTurn = hdiff(climbEnd.headingDeg, climbStart.headingDeg);
	ok(Math.abs(climbTurn) >= 25, `${profile}: climb-out adds >=25 deg further heading change (${climbTurn.toFixed(1)} deg)`);
	ok(climbEnd.y > climbStart.y * 3, `${profile}: climb-out widens by flying away/climbing (${climbStart.y.toFixed(0)} -> ${climbEnd.y.toFixed(0)} m)`);
	const climbTarget0 = targetOf(shot.at(OPENING_CLOSE_END_S));
	const climbTarget1 = targetOf(end);
	const climbTargetTravel = Math.hypot(climbTarget1.x - climbTarget0.x, climbTarget1.z - climbTarget0.z);
	ok(climbTargetTravel > 60, `${profile}: climb-out centre travels, never static while zoom changes (${climbTargetTravel.toFixed(0)} m)`);
	let minClimbGround = Infinity, minClimbTarget = Infinity;
	for (let t = OPENING_CLOSE_END_S + 0.05; t <= shot.durationS - 0.6; t += 1 / FPS) {
		const a = shot.at(t), b = shot.at(t + 1 / FPS);
		const xz = Math.hypot(b.x - a.x, b.z - a.z) * FPS;
		const tg = targetSpeed(a, b, 1 / FPS);
		if (xz < minClimbGround) minClimbGround = xz;
		if (tg < minClimbTarget) minClimbTarget = tg;
	}
	ok(minClimbGround > 3, `${profile}: real ground speed through the pull-back (min ${minClimbGround.toFixed(1)} m/s)`);
	ok(minClimbTarget > 0.5, `${profile}: centre moves throughout the climb-out (min ${minClimbTarget.toFixed(2)} m/s)`);
	// Gentle final deceleration: last 1 s speed decreases and reaches zero at rest.
	const tailTimes = [shot.durationS - 1.4, shot.durationS - 1.0, shot.durationS - 0.6, shot.durationS - 0.05];
	const tailSpeeds = tailTimes.map((t) => Math.hypot(shot.at(t + 0.01).x - shot.at(t).x, shot.at(t + 0.01).z - shot.at(t).z) / 0.01);
	ok(tailSpeeds[0] > tailSpeeds[2] && tailSpeeds[2] > tailSpeeds[3] && tailSpeeds[3] < 20, `${profile}: one gentle deceleration onto the rest frame (tail xz speeds ${tailSpeeds.map((s) => s.toFixed(0)).join(" -> ")} m/s)`);

	// Pin rise + real-anchor projection.
	ok(openingPinRise(first.y, profile) === 0, `${profile}: pins absent at high start`);
	ok(openingPinRise(180, profile) > 0 && openingPinRise(180, profile) < 1, `${profile}: pins rise during the approach as ground becomes readable`);
	ok(openingPinRise(closeStart.y, profile) === 1, `${profile}: pins visible at close pass`);
	const realAnchor = [-175, -290];
	const closePos = projectWorldToScreen(closeStart, realAnchor[0], 0.2, realAnchor[1], profile === "phone" ? 390 : 1280, profile === "phone" ? 844 : 800);
	ok(!closePos.behind && closePos.onScreen && closePos.x > 0 && closePos.y > 0, `${profile}: real coordinate pin projects on-screen at close pass`);
	const farPose = { x: -9000, y: 2300, z: -6000, headingDeg: 128, pitchDeg: -15 };
	const farProj1 = projectWorldToScreen(farPose, realAnchor[0], 0.2, realAnchor[1], 1280, 800);
	const farPose2 = { ...farPose, x: farPose.x + 40 };
	const farProj2 = projectWorldToScreen(farPose2, realAnchor[0], 0.2, realAnchor[1], 1280, 800);
	ok(farProj1.z !== farProj2.z || farProj1.x !== farProj2.x, `${profile}: pin projection is anchored to real coordinates, not screen-fixed`);

	const summary = {
		profile, restView, durationS: shot.durationS, startAlt: first.y, alt5: at5.y, endAlt: end.y,
		endPoseDiff: Math.hypot(end.x - restPose.x, end.y - restPose.y, end.z - restPose.z),
		maxZoomRate: +maxZoomRate.toFixed(3), maxZoomAtS: +maxZoomAt.toFixed(2), maxStepXZ: +maxStepXZ.toFixed(2), maxStepDeg: +maxStepDeg.toFixed(3),
		earlyZoomRate: +earlyRate.toFixed(3), midZoomRate: +midRate.toFixed(3), approachTurnDeg: +approachTurn.toFixed(1),
		orbitTurnDeg: +orbitTurn.toFixed(1), orbitRadiiM: radii.map((r) => +r.toFixed(1)), climbTurnDeg: +climbTurn.toFixed(1),
		climbTargetTravelM: +climbTargetTravel.toFixed(1), minClimbGroundMs: +minClimbGround.toFixed(1), minCombinedMotion: +minCombined.toFixed(2),
		maxVelocityContinuityRelErr: +maxVelErr.toFixed(5), tailSpeedsMs: tailSpeeds.map((v) => +v.toFixed(1)),
		pinRiseAt180: +openingPinRise(180, profile).toFixed(2), closePinScreen: { x: +closePos.x.toFixed(1), y: +closePos.y.toFixed(1) },
	};
	report.shots[`${profile}-${restView}`] = { summary, samples };
	return shot;
}

const report = { schema: "atlas-w3-opening-telemetry/1", at: new Date().toISOString(), browser: "none (Node 60fps sample of shipped package locations.mjs; no Chromium/WebGL run)", packageHash: hash, shots: {}, assertions: 0, checks: {} };

// 1. Full shot desktop + phone -> city rest; and destination rest views (deep links).
const desktopRest = poseForView("city", "desktop");
const phoneRest = poseForView("city", "phone");
const desktopShot = verifyShot("desktop", desktopRest, "city", report);
const phoneShot = verifyShot("phone", phoneRest, "city", report);
for (const [profile, restPose] of [["desktop", poseForView("neighbourhood", "desktop")], ["phone", poseForView("neighbourhood", "phone")], ["desktop", poseForView("listing", "desktop")]]) {
	const shot = makeOpeningShot(profile, restPose, { restView: restPose === restPose ? (restPose === poseForView("listing", profile) ? "listing" : "neighbourhood") : "city" });
	ok(comparePose(shot.at(shot.durationS), restPose, 0.002), `${profile} deep link ends on requested rest view pose`);
	ok(shot.at(0).y >= 2200, `${profile} deep link still starts high`);
}

// 2. Warm/cold: identical full opening every normal visit (no cache-dependent short shot or skip).
{
	const cold = makeOpeningShot("desktop", desktopRest, { restView: "city" });
	const warm = makeOpeningShot("desktop", desktopRest, { restView: "city" });
	let maxDiff = 0;
	for (let t = 0; t <= cold.durationS; t += 0.25) { const a = cold.at(t), b = warm.at(t); maxDiff = Math.max(maxDiff, Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z), Math.abs(a.headingDeg - b.headingDeg), Math.abs(a.pitchDeg - b.pitchDeg)); }
	ok(maxDiff === 0, "warm and cold normal visits get the identical full 15.6 s shot");
	const ctlCold = createOpeningController({ profile: "desktop", restView: "city" });
	const ctlWarm = createOpeningController({ profile: "desktop", restView: "city" });
	const r0 = ctlCold.start({ shot: cold, restView: "city", now: 0 });
	const r1 = ctlWarm.start({ shot: warm, restView: "city", now: 0 });
	ok(r0.active && r1.active && comparePose(r0.pose, r1.pose, 1e-9), "controller starts the full shot for both cold and warm mounts");
	report.checks.warmCold = { identicalMaxDiff: maxDiff, durationS: cold.durationS, fullStartAlt: r0.pose.y };
}

// 2b. Event queue: one opening emits exactly one opening-start across start + frames; a new deliberate opening emits one new one.
{
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	const startRes = ctl.start({ shot: desktopShot, restView: "city", now: 0 });
	ok(startRes.events.filter((e) => e.type === "opening-start").length === 1, "controller start emits exactly one opening-start");
	const starts = [];
	for (let t = 1 / 60; t <= desktopShot.durationS * 1000 + 100; t += 1000 / 60) {
		const frameRes = ctl.frame({ now: t, priorityReady: true });
		for (const e of frameRes.events) if (e.type === "opening-start") starts.push(e);
		if (frameRes.done) break;
	}
	ok(starts.length === 0, "first frame and later frames do not re-emit the queued opening-start");
	const replay = ctl.start({ shot: desktopShot, restView: "city", now: 0 });
	ok(replay.events.filter((e) => e.type === "opening-start").length === 1, "a deliberate new opening emits exactly one new opening-start");
	ok(ctl.frame({ now: 1000 / 60, priorityReady: true }).events.filter((e) => e.type === "opening-start").length === 0, "deliberate replay opening-start is not re-emitted on its first frame");
	report.checks.singleOpeningStart = { firstStart: 1, frameStarts: 0, replayStart: 1 };
}

// 3. Reduced motion: no travel/sway, settled destination immediately.
{
	const ctl = createOpeningController({ profile: "desktop", restView: "city", reducedMotion: true });
	const shot = makeOpeningShot("desktop", desktopRest, { restView: "city" });
	const res = ctl.start({ shot, restView: "city", now: 0 });
	ok(res.done === true && comparePose(res.pose, desktopRest, 0.002), "reduced motion goes directly to the settled resting composition");
	ok(ctl.isActive() === false && res.events.length === 0, "reduced motion has no automatic travel/event loop");
	report.checks.reducedMotion = { pose: res.pose, active: ctl.isActive() };
}

// 4. Hidden tab: no progression while hidden; resumes from same pose after visible.
{
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	ctl.start({ shot: desktopShot, restView: "city", now: 0 });
	let res = ctl.frame({ now: 2000, priorityReady: true });
	const before = { ...res.pose };
	ok(res.active && res.opening.progress > 0, "opening active before hidden");
	ctl.setHidden(true, 2000);
	const hiddenPose1 = ctl.frame({ now: 4000, hidden: true, priorityReady: true }).pose;
	const hiddenPose2 = ctl.frame({ now: 9000, hidden: true, priorityReady: true }).pose;
	ok(comparePose(before, hiddenPose1, 1e-9) && comparePose(before, hiddenPose2, 1e-9), "hidden tab does not advance or move the opening pose");
	ctl.setHidden(false, 9000);
	res = ctl.frame({ now: 9166, priorityReady: true });
	const expected = desktopShot.at(2.166);
	ok(comparePose(res.pose, expected, 0.05), "opening resumes after hidden from the paused time/pose (no skip)");
	report.checks.hidden = { before, hiddenPose1, resumedPose: res.pose, expectedElapsedS: 2.166 };
}

// 5. Network stall: wait at coherent broader gate, hold + retry on stalled/permanent failure, never fly into missing scenery.
{
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	ctl.start({ shot: desktopShot, restView: "city", now: 0 });
	let res = null;
	for (let t = 1 / 60; t <= 6.4; t += 1 / 60) res = ctl.frame({ now: t * 1000, priorityReady: false, stalled: false, failedPriority: false });
	ok(res.waiting === true && res.active, "network stall gates the shot before close scenery");
	ok(res.pose.y > 200, `gate holds a coherent broader view (${res.pose.y.toFixed(1)} m alt)`);
	const gatePose = { ...res.pose };
	for (let t = 7; t <= 12; t += 0.25) {
		res = ctl.frame({ now: t * 1000, priorityReady: false, stalled: false, failedPriority: false });
		ok(comparePose(res.pose, gatePose, 1e-9), "waiting at gate does not descend into missing scenery");
	}
	// Permanent failure / stalled -> hold + opening-held event (retry UI is runtime).
	res = ctl.frame({ now: 12500, priorityReady: false, stalled: true, failedPriority: true });
	ok(res.held === true && res.active === false && comparePose(res.pose, gatePose, 1e-9), "stalled network holds the broader view and stops the shot");
	ok(res.events.some((e) => e.type === "opening-held" && e.reason === "failed-priority"), "hold emits opening-held reason");
	// Recovery if readiness arrives before stall: resumes from gate and finishes.
	const ctl2 = createOpeningController({ profile: "phone", restView: "city" });
	const phoneShot = makeOpeningShot("phone", phoneRest, { restView: "city" });
	ctl2.start({ shot: phoneShot, restView: "city", now: 0 });
	let r2 = null;
	for (let t = 1 / 60; t <= 6.3; t += 1 / 60) r2 = ctl2.frame({ now: t * 1000, priorityReady: false });
	ok(r2.waiting === true && r2.pose.y > 200, "phone gate waits at broader view");
	let done = false;
	for (let t = 9000; t <= 32000 && !done; t += 1000 / 60) {
		r2 = ctl2.frame({ now: t, priorityReady: true });
		if (r2.done) done = true;
	}
	ok(done && comparePose(r2.pose, phoneRest, 0.002), "once scenery is ready the gated shot resumes and still finishes on the rest frame");
	report.checks.stall = { gatePose, held: res.held, heldReason: res.heldReason, resumedDone: done };
}

// 6. Interruption: deliberate input stops at current pose, no jump, no auto-replay; context loss interrupts.
{
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	ctl.start({ shot: desktopShot, restView: "city", now: 0 });
	let res = ctl.frame({ now: 3000, priorityReady: true });
	const currentPose = ctl.getPose(3000);
	const out = ctl.interrupt({ now: 3000, reason: "pointer" });
	ok(out.interrupted && out.pose.y === currentPose.y && comparePose(out.pose, currentPose, 1e-9), "gesture interrupts at current pose with no jump");
	ok(ctl.isActive() === false && out.events.some((e) => e.type === "opening-interrupted" && e.reason === "pointer"), "interrupt emits opening-interrupted and stops automatic motion");
	const after = ctl.frame({ now: 4000, priorityReady: true });
	ok(after.active === false && after.pose === null, "no auto-replay after interruption");
	const ctlLost = createOpeningController({ profile: "desktop", restView: "city" });
	ctlLost.start({ shot: desktopShot, restView: "city", now: 0 });
	ctlLost.frame({ now: 2500, priorityReady: true });
	const lost = ctlLost.interrupt({ now: 2500, reason: "context-lost" });
	ok(lost.events.some((e) => e.type === "opening-interrupted" && e.reason === "context-lost") && !ctlLost.isActive(), "context loss interrupts the opening for recovery");
	report.checks.interrupt = { pose: out.pose, reason: out.events[0]?.reason, contextLoss: true };
}

// 7. Early and late neighbourhood redirects: redirect from current pose AND velocity, no jump, one shot to target.
function verifyRedirect(label, atS, profile, restPose, shot) {
	const ctl = createOpeningController({ profile, restView: "city" });
	ctl.start({ shot, restView: "city", now: 0 });
	let res = null;
	for (let t = 1 / 60; t <= atS; t += 1 / 60) res = ctl.frame({ now: t * 1000, priorityReady: true });
	const currentPose = ctl.getPose(atS * 1000);
	const currentVel = ctl.getVelocity(atS * 1000);
	const targetPose = profile === "desktop" ? poseForView("neighbourhood", "desktop") : poseForView("neighbourhood", "phone");
	const red = ctl.redirect({ now: atS * 1000, targetPose, targetView: "neighbourhood", durationS: 3.6 });
	ok(red.redirected, `${label}: redirect accepted during active shot`);
	const at0 = ctl.getPose(atS * 1000);
	ok(comparePose(at0, currentPose, 1e-6), `${label}: redirect starts exactly at current pose (no jump)`);
	const v0 = ctl.getVelocity(atS * 1000);
	const velErr = Math.max(...v0.map((v, i) => Math.abs(v - currentVel[i])));
	ok(velErr < 1e-6, `${label}: redirect preserves current velocity (max component err ${velErr})`);
	let done = false, prev = at0, maxStep = 0, minSpeed = Infinity;
	for (let t = atS * 1000; t <= atS * 1000 + red.durationS * 1000 + 120 && !done; t += 1000 / 60) {
		res = ctl.frame({ now: t, priorityReady: true });
		if (res.done) { done = true; break; }
		if (res.pose) {
			maxStep = Math.max(maxStep, Math.hypot(res.pose.x - prev.x, res.pose.y - prev.y, res.pose.z - prev.z));
			const elapsedMs = t - atS * 1000;
			if (elapsedMs > 200 && elapsedMs < 3000) minSpeed = Math.min(minSpeed, Math.hypot(res.pose.x - prev.x, res.pose.z - prev.z) * 60);
			prev = res.pose;
		}
	}
	ok(done && comparePose(res.pose, targetPose, 0.002), `${label}: redirected single shot finishes on neighbourhood rest frame`);
	ok(maxStep < 35, `${label}: redirect has no frame jump (max ${maxStep.toFixed(2)} m/frame)`);
	ok(minSpeed > 0.5, `${label}: redirect keeps moving (min ${minSpeed.toFixed(2)} m/s) rather than parking/replaying`);
	ok(ctl.getState(atS * 1000 + red.durationS * 1000 + 200).restView === "neighbourhood" && ctl.getState(atS * 1000 + red.durationS * 1000 + 200).redirects === 1, `${label}: exactly one redirect recorded, rest view updated`);
	report.checks[label] = { atS, currentPose, currentVel, targetPose, redirectDurationS: red.durationS, maxStepM: +maxStep.toFixed(2), minSpeedMs: +minSpeed.toFixed(2) };
}
verifyRedirect("earlyRedirect", 1.5, "desktop", desktopRest, desktopShot);
verifyRedirect("lateRedirect", 10.0, "desktop", desktopRest, desktopShot);
verifyRedirect("phoneMidRedirect", 7.8, "phone", phoneRest, phoneShot);

// 7b. Redirect idempotence and flight-clock continuity: one selection = one redirect,
// and a redirect (or a re-target) resumes in place without resetting the clock.
{
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	ctl.start({ shot: desktopShot, restView: "city", now: 0 });
	for (let t = 1 / 60; t <= 1.4; t += 1 / 60) ctl.frame({ now: t * 1000, priorityReady: true });
	const atS = 1.4;
	const poseBefore = ctl.getPose(atS * 1000);
	const targetPose = poseForView("listing", "desktop");
	const first = ctl.redirect({ now: atS * 1000, targetPose, targetView: "listing", durationS: 3.6 });
	const afterFirst = ctl.getState(atS * 1000);
	ok(first.redirected && afterFirst.redirects === 1, "one selection issues exactly one opening redirect");
	ok(comparePose(ctl.getPose(atS * 1000), poseBefore, 1e-6), "redirect resumes at the pose it interrupted (no jump)");
	ok(Math.abs(afterFirst.elapsedS - atS) < 0.002, `redirect keeps the flight clock (elapsedS ${afterFirst.elapsedS} at ${atS}s, no reset to zero)`);
	ok(Math.abs(afterFirst.durationS - (atS + first.durationS)) < 1e-6, "redirect extends the absolute duration instead of restarting the shot");
	// A second client update for the same target (queued during assembly) must be a no-op.
	const dup = ctl.redirect({ now: (atS + 0.2) * 1000, targetPose, targetView: "listing", durationS: 3.6 });
	const afterDup = ctl.getState((atS + 0.2) * 1000);
	ok(dup.redirected === false && dup.duplicate === true, "repeated redirect to the target already flown is ignored");
	ok(afterDup.redirects === 1 && Math.abs(afterDup.durationS - afterFirst.durationS) < 1e-6, "ignored duplicate keeps one redirect and one unchanged clock");
	const dupEvents = ctl.getState((atS + 0.2) * 1000).events.filter((e) => e.type === "opening-redirect");
	ok(dupEvents.length === 1, `one selection emits one opening-redirect event (got ${dupEvents.length})`);
	let done = false, prev = poseBefore, maxStep = 0, regressions = 0, prevElapsed = -1;
	for (let t = atS; t <= atS + first.durationS + 0.3 && !done; t += 1 / 60) {
		const res = ctl.frame({ now: t * 1000, priorityReady: true });
		const op = ctl.getState(t * 1000);
		if (op.elapsedS + 1e-4 < prevElapsed) regressions++;
		prevElapsed = op.elapsedS;
		if (res.pose) {
			maxStep = Math.max(maxStep, Math.hypot(res.pose.x - prev.x, res.pose.y - prev.y, res.pose.z - prev.z));
			prev = res.pose;
		}
		if (res.done) done = true;
	}
	ok(done, "redirected opening still finishes on its own");
	ok(regressions === 0, `flight clock never runs backwards through a redirect (${regressions} regressions)`);
	ok(maxStep < 35, `redirected opening has no frame jump (max ${maxStep.toFixed(2)} m/frame)`);
	report.checks.redirectClock = { atS, redirectDurationS: first.durationS, elapsedAfter: afterFirst.elapsedS, durationAfter: afterFirst.durationS, duplicateIgnored: dup.redirected === false, regressions, maxStepM: +maxStep.toFixed(2) };
}
{
	// Re-target mid-redirect: the second target is a real change, so it re-anchors at the
	// current pose/velocity but keeps the absolute clock (no elapsed regression, no jump).
	const ctl = createOpeningController({ profile: "desktop", restView: "city" });
	ctl.start({ shot: desktopShot, restView: "city", now: 0 });
	for (let t = 1 / 60; t <= 3.0; t += 1 / 60) ctl.frame({ now: t * 1000, priorityReady: true });
	ctl.redirect({ now: 3000, targetPose: poseForView("city", "desktop"), targetView: "city", durationS: 2.5 });
	for (let t = 3.0; t <= 4.2; t += 1 / 60) ctl.frame({ now: t * 1000, priorityReady: true });
	const poseBefore = ctl.getPose(4200);
	const velBefore = ctl.getVelocity(4200);
	const retarget = ctl.redirect({ now: 4200, targetPose: poseForView("neighbourhood", "desktop"), targetView: "neighbourhood", durationS: 3.0 });
	const op = ctl.getState(4200);
	ok(retarget.redirected && op.redirects === 2, "a different target during a redirect is a real second redirect");
	ok(Math.abs(op.elapsedS - 4.2) < 0.002, `re-target keeps the absolute flight clock (elapsedS ${op.elapsedS} at 4.2s)`);
	ok(comparePose(ctl.getPose(4200), poseBefore, 1e-6), "re-target resumes at the current pose (no jump)");
	const velErr = Math.max(...ctl.getVelocity(4200).map((v, i) => Math.abs(v - velBefore[i])));
	ok(velErr < 1e-6, `re-target keeps the current velocity (max component err ${velErr})`);
	report.checks.retargetClock = { elapsedS: op.elapsedS, redirects: op.redirects, velErr };
}

// 8. Direct makeRedirectPath geometry: exact endpoint velocities and finite end.
{
	const a = desktopShot.at(9.0), v = desktopShot.velocity(9.0), target = poseForView("neighbourhood", "desktop");
	const path = makeRedirectPath(a, v, target, 3.2, { targetView: "neighbourhood" });
	ok(comparePose(path.at(0), a, 1e-6), "redirect path at(0) equals current pose");
	ok(comparePose(path.at(path.durationS), target, 0.002), "redirect path at(duration) equals target");
	const eps = 0.0005;
	const fd = { x: (path.at(eps).x - path.at(0).x) / eps, y: (path.at(eps).y - path.at(0).y) / eps, z: (path.at(eps).z - path.at(0).z) / eps };
	ok(Math.abs(fd.x - v[0]) < 2 && Math.abs(fd.y - v[1]) < 2 && Math.abs(fd.z - v[2]) < 2, "redirect path initial derivative matches incoming velocity");
	const p1 = path.at(1.6), p2 = path.at(1.6 + 1 / 60);
	ok(Math.hypot(p2.x - p1.x, p2.z - p1.z) * 60 > 0.5, "redirect path is below no interior stop");
}

report.assertions = assertions;
const reportIdx = process.argv.indexOf("--report");
if (reportIdx > -1 && process.argv[reportIdx + 1]) {
	const out = resolve(process.argv[reportIdx + 1]);
	mkdirSync(dirname(out), { recursive: true });
	writeFileSync(out, JSON.stringify(report, null, 2));
}
console.log(`test-atlas-world-v4-opening: ${assertions} assertions passed (${hash}; desktop+phone 60fps samples; no Chromium)`);
