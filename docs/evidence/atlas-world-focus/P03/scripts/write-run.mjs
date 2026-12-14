#!/usr/bin/env node
/**
 * Assemble docs/evidence/atlas-world-focus/P03/run.json from the final P03 artifacts.
 * Reads only files already written under this checkout and prints no secrets.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const evidence = "docs/evidence/atlas-world-focus/P03";
const abs = (relative) => path.resolve(root, relative);
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const json = (relative) => JSON.parse(readFileSync(abs(relative), "utf8"));

const walk = (dir) => {
	const out = [];
	for (const entry of readdirSync(abs(dir)).sort()) {
		const relative = path.join(dir, entry);
		const stat = statSync(abs(relative));
		if (stat.isDirectory()) out.push(...walk(relative));
		else out.push(relative);
	}
	return out;
};

const verify = json(`${evidence}/verify/verify.json`);
const capture = json(`${evidence}/shots/capture.json`);
const defaultCheck = json(`${evidence}/control/default-ssr-check.json`);
const cssScope = readFileSync(abs(`${evidence}/logs/css-scope-check.log`), "utf8");
const suitesLog = readFileSync(abs(`${evidence}/logs/suites.log`), "utf8");
const gitDiffCheck = readFileSync(abs(`${evidence}/logs/git-diff-check.log`), "utf8");
const builtClientCheck = readFileSync(abs(`${evidence}/logs/built-client-check.log`), "utf8");

const codeFiles = {
	modified: [
		"front/src/designs/atlas/Shell.astro",
		"front/src/designs/atlas/components/Region.astro",
		"front/src/designs/atlas/components/Workspace.astro",
		"front/src/designs/atlas/lib/copy.ts",
		"front/src/designs/atlas/pages/Explore.astro",
	],
	created: [
		"front/src/designs/atlas/components/FocusScale.astro",
		"front/src/designs/atlas/design-focus.css",
		"front/src/designs/atlas/lib/focus-flag.ts",
		"front/src/designs/atlas/lib/focus-unfolded.ts",
		"scripts/test-atlas-focus-view.mjs",
		"scripts/verify-atlas-focus-p03.mjs",
	],
};

const artifacts = [];
for (const relative of [...walk(evidence), ...codeFiles.modified, ...codeFiles.created].sort()) {
	if (relative === `${evidence}/run.json`) continue;
	const stat = statSync(abs(relative));
	artifacts.push({ path: relative, bytes: stat.size, sha256: sha256(abs(relative)) });
}

const commands = [
	{
		step: "pure focus/metrics/state/view/arrival/journey suites",
		command:
			"node scripts/test-atlas-focus.mjs && node scripts/test-atlas-focus-view.mjs && node scripts/test-atlas-workspace-state.mjs && node scripts/test-atlas-discovery-state.mjs && node scripts/test-atlas-discovery-view.mjs && node scripts/test-atlas-arrival.mjs && node scripts/test-atlas-journey.mjs",
		exit: 0,
		produced: "logs/suites.log",
		note: "all suites passed; test-atlas-focus-view.mjs covers flag whitelist, complete dedupe, medians/denominators/exclusions, unknown precision, From/unavailable, EN/ES/MXN, no-FX, shared hood keys, geometry, stale population/revision cancellation",
	},
	{
		step: "normal production build",
		command: "npm --prefix front run build",
		exit: 0,
		produced: "logs/front-build.log",
		note: "dist/client file list identical to pre-P03 baseline (74 files); no focus marker/import in dist/client",
	},
	{
		step: "production-equivalent preview build with local engine shim",
		command:
			"cd front && WH_DEV_SITE=https://wh-test-adapter-emdash.weareheadless.site WH_DEV_TOKEN=<token file path, value never printed> WH_DEV_ASSETS=<local map assets> WH_DEV_POI=<local poi assets> WH_DEV_TITLE='Costa Atlas' WH_DEV_TAGLINE='Riviera Maya, measured.' ./node_modules/.bin/astro build --config scripts/atlas-dev/atlas.dev.config.mjs",
		exit: 0,
		produced: "logs/preview-build.log",
		note: "served locally via wrangler dev on 127.0.0.1:4360 behind front/scripts/atlas-dev/preview-proxy.mjs on 127.0.0.1:4361; logs/preview-server.log and logs/preview-proxy.log",
	},
	{
		step: "production-preview verification",
		command: "xvfb-run -a node scripts/verify-atlas-focus-p03.mjs http://127.0.0.1:4361 docs/evidence/atlas-world-focus/P03/verify",
		exit: 0,
		produced: "verify/verify.json, logs/verify.log, verify/phone-*.jpg",
		note: `${verify.summary.passed}/${verify.summary.total} assertions passed, ${verify.summary.failed} failed; HTTP/SSR text/payload/canonical/flag links, no-JS browser matrix, direct URL/back-forward, keyboard/ARIA, map/controls retained, overflow/touch stress, photo delay, default route`,
	},
	{
		step: "production-preview visual captures",
		command:
			"rm -f docs/evidence/atlas-world-focus/P03/shots/*.jpg docs/evidence/atlas-world-focus/P03/shots/capture.json && xvfb-run -a node docs/evidence/atlas-world-focus/P03/scripts/capture-focus.mjs http://127.0.0.1:4361 docs/evidence/atlas-world-focus/P03/shots all",
		exit: 0,
		produced: "shots/*.jpg, shots/capture.json, logs/capture.log",
		note: `headed Chromium ${capture.browserVersion} under xvfb-run/SwiftShader; ${capture.results.length} route/viewport captures (desktop 1440x900, resized phone 390x844 DPR1, EN/ES/MXN, default control); day routes pin t=12:30&date=2026-12-12 and homeNight pins t=21:00&date=2026-12-12 (America/Cancun); plus scrolled phone sheet views`,
	},
	{
		step: "default dev SSR before/after comparison",
		command:
			"curl http://127.0.0.1:4348/<route> for /explore, ?city=tulum, ?city=tulum&hood=aldea+zama, ...&dev=muwan; sha256 before(control/before-*.html) vs after",
		exit: 0,
		produced: "logs/default-ssr-check.log, control/default-ssr-check.json, control/before-*.html",
		note: "4/4 byte-identical; default route never receives focus markup/CSS/payload",
	},
	{
		step: "focus CSS selector scoping check",
		command: "python3 selector-scope audit over front/src/designs/atlas/design-focus.css (script inline in logs/css-scope-check.log header)",
		exit: 0,
		produced: "logs/css-scope-check.log",
		note: cssScope.trim().split("\n").join("; "),
	},
	{
		step: "normal build client isolation check",
		command:
			"find front/dist/client -type f | sort > after.txt && diff -u before.txt after.txt; grep -RIl 'focus-unfolded|focusExperiment|data-focus-panel|design-focus|cf__sheet' front/dist/client",
		exit: 0,
		produced: "logs/built-client-check.log",
		note: builtClientCheck.trim().split("\n").join("; "),
	},
	{
		step: "whitespace check",
		command: "git diff --check",
		exit: 0,
		produced: "logs/git-diff-check.log",
		note: gitDiffCheck.trim() || "exit 0, no whitespace errors",
	},
];

const suitesPassed =
	suitesLog.includes("focus metrics: medians") &&
	suitesLog.includes("test-atlas-focus-view: all assertions passed") &&
	suitesLog.includes("workspace state:") &&
	suitesLog.includes("journey assertions passed") &&
	!suitesLog.includes("AssertionError");

const run = {
	schema: "atlas-world-focus/P03/run/1",
	generatedUtc: new Date().toISOString(),
	scope:
		"P03 / A Unfolded SSR comparison scale and phone sheet: reversible default-off ?focus=unfolded experiment using existing map/controls/data. No P04 selection/camera/gesture/motion, no world/renderer/assets, no upload/deploy/spend/commit; pre-existing dirty docs/P00-P02 evidence untouched.",
	checkout: {
		branch: "feat/first-light",
		head: "c8d97e4b0a97555ef9fe7dc20b02e68a25a3481d",
		dirtyOnEntry: [
			"M docs/ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md",
			"M docs/ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md",
			"M docs/art-direction/PLAN.md",
			"?? docs/ATLAS_WORLD_AND_DASHBOARD_PLAN.md",
			"?? docs/art-direction/concepts/atlas-focus-unfolded.png",
			"?? docs/evidence/atlas-world-focus/P00/",
			"?? docs/evidence/atlas-world-focus/P02/",
		],
		dirtyHandling: "Pre-existing dirty docs/P00/P02 left untouched; only the P03 application/test changes and new P03 evidence are added/untracked.",
		workingTreeNote: "No commit made (as authorized); all P03 source/test/evidence changes remain uncommitted on feat/first-light.",
	},
	codeChanges: codeFiles,
	flagIsolation: {
		value: "focus=unfolded",
		parsedOnceIn: "front/src/designs/atlas/pages/Explore.astro (Astro.url.searchParams)",
		helper: "front/src/designs/atlas/lib/focus-flag.ts",
		persistent: false,
		canonicalContainsFlag: false,
		retainedAcrossSamePageLinks: true,
		retainedAcrossLanguageAndCurrencySwitch: true,
		defaultRouteUnchanged: defaultCheck,
		normalClientBuildIsolated: builtClientCheck.trim().split("\n"),
	},
	dataProvenance: {
		source: "complete deduplicated published Bundle passed into buildFocusUnfoldedView() server-side",
		committedRules: "front/src/designs/atlas/lib/focus-metrics.ts",
		notUsed: ["PlaceFacts", "hood-filtered SSR cards as denominator", "concept PNG values", "browser catalogue fetches", "second catalogue JSON block"],
		populationKeys: {
			enUsd: "focus-v1-6f8b1175-286",
			esMxn: "focus-v1-c489563f-286",
			enMxn: "focus-v1-05b38a68-286",
		},
		verifiedValues: {
			region: { priced: 170, total: 286, medianUsdDisplay: "$176,601", excludes: "13 No price published · 103 Price withdrawn", priceListsThrough: "4 Dec 2026" },
			cityTulum: { priced: 66, total: 145, medianUsdDisplay: "$167,551", excludes: "7 No price published · 72 Price withdrawn", priceListsThrough: "25 Nov 2026" },
			neighbourhoodAldeaZama: { priced: 10, total: 22, medianUsdDisplay: "$230,607", excludes: "12 Price withdrawn", priceListsThrough: "19 Nov 2026", precision: "Location precision unknown · no verified rooftop point" },
			homeMuwan: { askUsdDisplay: "$145,485", isFrom: false, delta: "-36.9% below neighbourhood median", n: "10 (22 total)", sourceAsk: "Price list 17 Sept 2026 · MXN 2,887,500", esAsk: "$2,887,500 MXN", esPriceList: "Lista de precios 17 sep 2026 · MXN 2,887,500" },
			homeItzaSelva2: { askUsdDisplay: "From $265,000", isFrom: true, delta: "+14.9% above neighbourhood median", esAsk: "Desde $5,259,561", sourceAsk: "Price list 14 Apr 2026 · USD 265,000–395,000" },
		},
		fxSnapshot: { asOf: "2026-12-14T11:15:06.990192+00:00", display: "FX snapshot 14 Dec 2026 11:15 UTC · 1 USD = 19.8474 MXN" },
		knownDomainDifference: "P03 region/city show visible benchmark rows only (axis 0-$200,000); neighbourhood/home include eligible visible Aldea Zama sibling asks (axis 0-$500,000, matching P02 Tulum/Aldea Zama/Muwan values). P02 storyboard used fixed 0-$500,000 across depths.",
	},
	leadReviewCorrection: {
		issue:
			"Original P03 day routes (region/city/hood/home/homeEs/homeMxn/homeNoFlag) omitted explicit t/date; the capture ran at 18:18 local Tulum time and therefore rendered dusk/night palette despite being labelled day.",
		fix:
			"capture-focus.mjs now pins t=12:30&date=2026-12-12 for all day routes and keeps t=21:00&date=2026-12-12 for homeNight (America/Cancun); stale JPEGs and capture.json were removed before re-capture; capture.json schema capture/3 records sceneClock and per-capture clock; report.md and run.json updated; no application source changed.",
		commands: [
			{ command: "cd front && WH_DEV_SITE=... WH_DEV_TOKEN=<token path> WH_DEV_ASSETS=... WH_DEV_POI=... WH_DEV_TITLE='Costa Atlas' WH_DEV_TAGLINE='Riviera Maya, measured.' ./node_modules/.bin/astro build --config scripts/atlas-dev/atlas.dev.config.mjs", exit: 0, note: "preview build log overwritten; exit 0" },
			{ command: "rm -f docs/evidence/atlas-world-focus/P03/shots/*.jpg docs/evidence/atlas-world-focus/P03/shots/capture.json && xvfb-run -a node docs/evidence/atlas-world-focus/P03/scripts/capture-focus.mjs http://127.0.0.1:4361 docs/evidence/atlas-world-focus/P03/shots all", exit: 0, note: "15 route/viewport captures + 7 scrolled phone views; day 12:30, night 21:00" },
			{ command: "npm --prefix front run build", exit: 0, note: "restored normal build in dist; logs/front-build.log" },
			{ command: "find front/dist/client -type f | sort > after.txt && diff -u before.txt after.txt", exit: 0, note: "74/74 identical, 0 focus markers" },
			{ command: "git diff --check", exit: 0, note: "no whitespace errors" },
		],
		dayRoutes: ["region", "city", "hood", "home", "homeEs", "homeMxn", "homeNoFlag"],
		nightRoutes: ["homeNight"],
		applicationSourceChanged: false,
	},
	composition: {
		cssLoadedOnlyWithFlag: true,
		allFocusSelectorsScoped: cssScope.trim().split("\n").join("; "),
		localGradientsNoBlurNoOpaquePanel: true,
		onePxRules: true,
		warmAccentOnlySelection: true,
		noCardsShadowsRadiiBadges: true,
		noConnectorLine: true,
		existingMapControlsDataRetained: true,
		oldDockHiddenByCssOnlyOnFocus: true,
		r7RevealAndR9NightSourceUntouched: true,
		regionUsesExistingStaticOverviewLikeDefaultRegion: true,
	},
	verification: {
		verify: {
			total: verify.summary.total,
			passed: verify.summary.passed,
			failed: verify.summary.failed,
			artifact: "verify/verify.json",
			log: "logs/verify.log",
		},
		suites: {
			passed: suitesPassed,
			artifact: "logs/suites.log",
			scripts: [
				"scripts/test-atlas-focus.mjs",
				"scripts/test-atlas-focus-view.mjs",
				"scripts/test-atlas-workspace-state.mjs",
				"scripts/test-atlas-discovery-state.mjs",
				"scripts/test-atlas-discovery-view.mjs",
				"scripts/test-atlas-arrival.mjs",
				"scripts/test-atlas-journey.mjs",
			],
		},
		defaultSsrIdentical: defaultCheck.allIdentical,
		gitDiffCheckExit: 0,
		captureCount: capture.results.length,
		captureSceneClock: capture.sceneClock ?? null,
		captures: capture.results.map((entry) => ({
			key: entry.key,
			viewport: entry.viewport,
			file: entry.file,
			scrolledFile: entry.scrolledFile ?? null,
			depth: entry.metrics.panelDepth,
			clock: entry.metrics.clock ?? null,
			overflowX: entry.metrics.overflowX,
			headings: entry.metrics.headings,
			oldRailVisible: entry.metrics.railVisible,
			oldContextVisible: entry.metrics.contextVisible,
			mapPresent: entry.metrics.mapPresent ?? null,
			mapLive: entry.metrics.mapLive ?? null,
			pageErrors: entry.pageErrors,
		})),
	},
	commands,
	artifacts,
	unverified: [
		"P04 selection transaction, in-place map/lantern selection sync with focus panel, measured-layout camera target solving, clear-frame padding, gesture arbitration, interruptions/reverse motion, focus browser/recording tests and STOP B motion review.",
		"Physical iOS Safari / Android Chrome, touch latency, GPU frame pacing, thermal/memory behavior, production font pipeline/fallback.",
		"Production deployment, edge TTFB/cache, production content freshness beyond snapshot timestamp; preview uses local dev engine shim and local range assets.",
		"Region/city axis 0-$200,000 vs P02 storyboard fixed 0-$500,000 is a recorded P03 population-domain choice; unifying it belongs to a follow-up/P04 decision if required.",
		"Automated contrast measurement beyond P02 study; P03 retains approved local scrim tone and visual readability.",
		"Night captures cover the home depth at t=21:00&date=2026-12-12; other depths verified in day.",
	],
	p04Boundary:
		"Stop after P03. Do not implement P04 selection transaction rewrite, measured-layout camera target solving, gesture arbitration, interruption/reverse motion or world/renderer/assets work; wait for lead review.",
};

writeFileSync(abs(`${evidence}/run.json`), `${JSON.stringify(run, null, 2)}\n`);
console.log(`wrote ${evidence}/run.json (${artifacts.length} artifacts, verify ${verify.summary.passed}/${verify.summary.total}, captures ${capture.results.length})`);
