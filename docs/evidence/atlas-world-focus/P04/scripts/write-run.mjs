#!/usr/bin/env node
/** Assemble run.json from the real verification/capture/log outputs of P04. */
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const out = process.argv[2] ?? "docs/evidence/atlas-world-focus/P04";
const readJson = (file) => JSON.parse(readFileSync(path.join(out, file), "utf8"));
const readText = (file) => (existsSync(path.join(out, file)) ? readFileSync(path.join(out, file), "utf8") : "");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

const verify = existsSync(path.join(out, "verify/verify.json")) ? readJson("verify/verify.json") : null;
const capture = existsSync(path.join(out, "frames/capture.json")) ? readJson("frames/capture.json") : null;
const logs = {};
for (const name of ["front-build.log", "preview-build.log", "verify.log", "capture.log", "capture-media-check.log", "capture.stdout.log", "preview-server.log", "preview-proxy.log", "suites.log", "git-diff-check.log", "default-ssr-check.log", "css-scope-check.log", "built-client-check.log"]) {
	const text = readText(`logs/${name}`);
	logs[name] = { present: Boolean(text) || existsSync(path.join(out, "logs", name)), bytes: text.length, tail: text.split("\n").filter(Boolean).slice(-8) };
}
const frames = capture?.frames ?? [];
const frameList = frames.map((f) => ({ file: f.file, name: f.name, scene: f.scene, viewport: f.viewport, phase: f.phase, depth: f.state?.depth, title: f.state?.title, clock: f.state?.clock, mapLive: f.state?.mapLive, markerInClear: f.state?.markerInClear, overlaps: f.state?.markerOverlaps, pad: f.state?.pad, clear: f.state?.clear, target: f.state?.target, projected: f.state?.projected, overflowX: f.state?.overflowX }));
const payload = {
	schema: "atlas-world-focus/P04/run/1",
	generatedUtc: new Date().toISOString(),
	scope: "P04 wire the reversible, default-off ?focus=unfolded experiment's selection transaction, measured clear-frame camera target, in-place history, interruption/reverse motion, gesture arbitration, reduced motion, focus/ARIA and evidence on the existing world. No P05+ world/renderer/assets/art redesign, no upload/deploy/spend/commit.",
	checkout: {
		branch: git("rev-parse", "--abbrev-ref", "HEAD"),
		head: git("rev-parse", "HEAD"),
		dirtyOnEntry: [
			"M docs/ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md",
			"M docs/ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md",
			"M docs/art-direction/PLAN.md",
			"?? docs/ATLAS_CINEMATIC_WORLD_BUILD.md",
			"?? docs/ATLAS_WORLD_AND_DASHBOARD_PLAN.md",
			"?? docs/art-direction/concepts/atlas-focus-unfolded.png",
			"?? docs/evidence/atlas-world-focus/P00/",
			"?? docs/evidence/atlas-world-focus/P02/",
		],
		dirtyHandling: "Pre-existing dirty docs/P00/P02 and their P03 committed baseline left untouched; no commit made; all P04 source/test/evidence changes remain uncommitted on feat/first-light.",
	},
	codeChanges: {
		modified: [
			"front/src/designs/atlas/components/FocusScale.astro",
			"front/src/designs/atlas/components/Region.astro",
			"front/src/designs/atlas/components/Workspace.astro",
			"front/src/designs/atlas/design-focus.css",
			"front/src/designs/atlas/lib/journey.ts",
			"front/src/designs/atlas/lib/map-client.ts",
			"front/src/designs/atlas/lib/region.ts",
			"front/src/designs/atlas/lib/workspace.ts",
		],
		created: [
			"front/src/designs/atlas/components/FocusBoot.astro",
			"front/src/designs/atlas/lib/focus-layout.ts",
			"front/src/designs/atlas/lib/focus-motion.ts",
			"front/src/designs/atlas/lib/focus-view.ts",
			"scripts/test-atlas-focus-motion.mjs",
			"scripts/verify-atlas-focus-p04.mjs",
			"docs/evidence/atlas-world-focus/P04/**",
		],
		mapClientChange: {
			file: "front/src/designs/atlas/lib/map-client.ts",
			kind: "minimal non-style camera padding clamp allowance for the focus experiment only",
			detail: "clampPad uses 0.78/0.92 width/height caps for [data-focus-experiment='unfolded']; default routes keep 0.46/0.82 unchanged. No style/styleFor/data-layer/asset changes.",
		},
		sharedControllerHooks: "workspace.ts adds optional __atlasViewHooks, atlas:workspace-state/command/measure/mounted/settled events, snapshot API, duration/velocity redirect hooks and generic reframe command; default paths with no hooks are unchanged.",
	},
	flagIsolation: {
		value: "focus=unfolded",
		defaultDevSsrByteIdentical: readText("logs/default-ssr-check.log").includes("allIdentical=true"),
		defaultPreviewNoFocusMarkersOrScripts: verify ? verify.results.filter((r) => r.id.startsWith("http.default") || r.id === "http.built-client-isolation" || r.id === "browser.default-route").map((r) => ({ id: r.id, status: r.status })) : [],
		lazyChunks: ["FocusBoot.astro_astro_type_script_index_0_lang.*.js", "focus-view.*.js"],
		defaultRouteBehavior: "Default SSR HTML is byte-identical on the dev server; the production preview default routes contain no focus panel/CSS/query/FocusBoot/focus-view script reference and the browser default context makes no focus request and has no view hooks.",
	},
	verification: verify ? { schema: verify.schema, total: verify.total, passed: verify.passed, failed: verify.failed, failedIds: verify.results.filter((r) => r.status === "FAIL").map((r) => r.id), results: verify.results.map((r) => ({ id: r.id, status: r.status, expected: r.expected })) } : null,
	captures: capture ? { schema: capture.schema, browser: capture.browser, dayClock: capture.dayClock, nightClock: capture.nightClock, frameCount: frames.length, frames: frameList, clips: (capture.clips ?? []).map((clip) => ({ name: clip.name, viewport: clip.viewport, scene: clip.scene, phase: clip.phase, frameCount: clip.frameCount })), journeys: { desktopDay: { viewport: capture.journeys?.desktopDay?.viewport, clock: capture.journeys?.desktopDay?.clock, poseSamples: capture.journeys?.desktopDay?.poses?.length ?? 0, errors: capture.journeys?.desktopDay?.errors ?? [] }, phoneDay: { viewport: capture.journeys?.phoneDay?.viewport, clock: capture.journeys?.phoneDay?.clock, poseSamples: capture.journeys?.phoneDay?.poses?.length ?? 0, errors: capture.journeys?.phoneDay?.errors ?? [] } }, interruptions: capture.interruptions, failures: capture.failures } : null,
	logs,
	unverified: [
		"Physical iOS Safari / Android Chrome touch, screen-reader hardware and real GPU frame pacing/60fps were not tested; browser evidence is headed Chromium under Xvfb/SwiftShader.",
		"Browser interruption timings are wall-clock observed under SwiftShader; the pure suite scripts/test-atlas-focus-motion.mjs proves exact 10/50/90% splice continuity (Hermite position/velocity, no snap/stale commit) and the browser records the observed wall fraction, live journey state and final state for each redirect.",
		"Reduced-motion and hidden-tab checks run in the headed browser by emulation (prefers-reduced-motion media and visibilitychange/visibilityState shims) rather than OS-level settings or a real backgrounded tab.",
		"Region/city slow-notice path was exercised by the slow SwiftShader map load: the still now completes its handover automatically when the map arrives after the 12 s notice window instead of remaining stacked over the live workspace.",
		"City -> region breadcrumb stays a normal full-navigation fallback to the existing region document (region -> city is in-place); not an in-place swap.",
		"Production deployment/edge TTFB/cache and real device night color calibration were not run; night frames use explicit t=21:00&date=2026-12-12 against the local preview.",
		"Default route shared JS chunks (workspace/region/journey/map-client) changed with generic hooks/conditional focus support; the default route loads no FocusBoot/focus-view chunk, focus CSS, focus markup or focus hooks, and its dev-SSR HTML is byte-identical, but shared client bytes are not identical to P03. map-client.ts changed only its focus-only clampPad caps and reports that boundary explicitly.",
		"Recording clips are CDP Page.startScreencast JPEG frame sequences captured from the live compositor at whatever frame rate SwiftShader sustained (not fixed 60 fps video); timing/jank assessments on real GPU hardware remain owner motion review.",
	],
};
writeFileSync(path.join(out, "run.json"), JSON.stringify(payload, null, 2));
console.log(JSON.stringify({ run: "written", verify: payload.verification ? `${payload.verification.passed}/${payload.verification.total}` : null, frames: frames.length, captureFailures: capture?.failures?.length ?? null }, null, 2));
