/**
 * P07d lifecycle + Stop D evidence package checks for scripts/test-atlas-world.mjs.
 * Pure CPU/deterministic: validates the captured lifecycle proofs, §6 visual comparison
 * records, budget ledger/UNVERIFIED honesty, rollback/default isolation, film/artifact hashes,
 * and deterministic UV/seed geometry return. Browser measurements live in the P07d evidence.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { execFileSync } from "node:child_process";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const finiteArray = (a, minLen = 1) => (Array.isArray(a) || a instanceof Float32Array || a instanceof Uint32Array) && a.length >= minLen && Array.from(a).every((v) => typeof v === "number" && Number.isFinite(v));

export async function validateP07dSuite(ctx) {
	const { check, unverified, ROOT, readJson } = ctx;
	const P06 = path.join(ROOT, "docs/evidence/atlas-world-focus/P06");
	const P07D = path.join(ROOT, "docs/evidence/atlas-world-focus/P07d");
	const lib = path.join(ROOT, "front/src/designs/atlas/lib");
	const mapClientSrc = readFileSync(path.join(lib, "map-client.ts"), "utf8");
	const adapterSrc = readFileSync(path.join(lib, "world-shared/adapter.ts"), "utf8");
	const capture = readJson(path.join(P07D, "capture.json"));
	const comparison = readJson(path.join(P07D, "comparison.json"));
	const run = readJson(path.join(P07D, "run.json"));
	const budgets = readJson(path.join(P07D, "checks/budgets.json"));
	const lifecycleJson = readJson(path.join(P07D, "checks/lifecycle.json"));
	const visualMetrics = readJson(path.join(P07D, "checks/visual-metrics.json"));
	const report = readFileSync(path.join(P07D, "report.md"), "utf8");
	const readme = readFileSync(path.join(P07D, "README.md"), "utf8");

	// ---- P07d wiring / lifecycle source contract
	check("P07d: map-client lifecycle helpers wired (remove/reinsert/lifecycle/ensureSharedAfterDisruption)",
		/const worldSharedRemove = \(\) =>/.test(mapClientSrc) && /const worldSharedReinsert = async \(\) =>/.test(mapClientSrc) &&
		/const retireSharedLayer = \(reason: string\) =>/.test(mapClientSrc) && /const ensureSharedAfterDisruption = \(reason: "style-reload" \| "context-restore"\)/.test(mapClientSrc) &&
		/const recoverCoastStyle = \(\) =>/.test(mapClientSrc) && /map\.on\("style\.load"/.test(mapClientSrc) &&
		/hasLayer: \(\) =>/.test(mapClientSrc) && /remove: \(\) => worldSharedRemove\(\)/.test(mapClientSrc) && /reinsert: \(\) => worldSharedReinsert\(\)/.test(mapClientSrc) &&
		/sharedLifecycle: \{ adds: worldSharedLifecycle\.adds/.test(mapClientSrc),
		"map-client lifecycle wiring");
	check("P07d: diagnostic clay/albedo-only/lit modes are lazy shared-adapter diagnostics exposed on world.shared",
		/uniform float u_diagMode;/.test(adapterSrc) && /setDiagnosticMode\(mode: string = "lit"\)/.test(adapterSrc) &&
		/getDiagnosticMode\(\)/.test(adapterSrc) && /setDiagnosticMode: \(mode: string\)/.test(mapClientSrc) &&
		/getDiagnosticMode: \(\) =>/.test(mapClientSrc) && /u_diagMode: \{ value: 0 \}/.test(adapterSrc) &&
		!/worldEnh[^\n]*u_diagMode|diagMode[^\n]*window\.location/.test(adapterSrc),
		"diagnostic modes wiring");
	check("P07d: adapter disposal once via tracked objects/doubleDispose, removes listener/controller and never forces context loss or private loop",
		/function disposeSceneResources\(\)/.test(adapterSrc) && /disposed\.doubleDispose \+= 1/.test(adapterSrc) &&
		/for \(const g of state\.geometries \?\? \[\]\) \{ once\(g, \(\) => g\.dispose\(\)\); disposed\.geometries \+= 1; \}/.test(adapterSrc) &&
		/state\.controller\?\.abort\?\.\(\)/.test(adapterSrc) && /state\.onRemoveCount \+= 1/.test(adapterSrc) &&
		!/\.forceContextLoss\s*\(/.test(adapterSrc) && !/\.setAnimationLoop\s*\(/.test(adapterSrc) &&
		!/requestAnimationFrame\s*\(/.test(adapterSrc),
		"adapter disposal/listener/no-forced-loss contract");

	// ---- lifecycle capture assertions
	const lc = capture.sections?.lifecycle;
	check("P07d: lifecycle section present with all checks passing (46+ checks)",
		Boolean(lc) && Array.isArray(lc.checks) && lc.checks.length >= 46 && lc.checks.every((c) => c.ok === true) &&
		Array.isArray(lifecycleJson.checks) && lifecycleJson.checks.length === lc.checks.length && lifecycleJson.checks.every((c) => c.ok === true),
		{ n: lc?.checks?.length, failed: (lc?.checks ?? []).filter((c) => !c.ok).map((c) => c.id) });
	check("P07d: remove/reinsert disposes owned resources once, no double dispose/forceContextLoss, no leaked draws",
		lc?.remove?.api?.record?.disposedOnce === true && lc?.remove?.api?.record?.after?.disposed?.doubleDispose === 0 &&
		lc?.remove?.api?.record?.after?.disposed?.total >= 20 && lc?.remove?.api?.record?.after?.context?.onRemoveCount === 1 &&
		lc?.remove?.api?.record?.after?.forbiddenCalls?.forceContextLoss === 0 && lc?.remove?.api?.record?.after?.forbiddenCalls?.newContext === 0 &&
		lc?.remove?.api?.record?.after?.forbiddenCalls?.setAnimationLoop === 0 && lc?.remove?.noLeak?.framesStayed === true &&
		lc?.remove?.after?.hasSharedLayer === false && lc?.remove?.after?.world?.ownership?.masked === false && lc?.remove?.after?.world?.coarseTreesDisabled === false,
		{ disposed: lc?.remove?.api?.record?.after?.disposed, noLeak: lc?.remove?.noLeak });
	check("P07d: reinsert restores ownership mask/order/R7 reveal/labels/picking/coarse trees + GL boundary and sentinel",
		lc?.reinsert?.ready === true && lc?.reinsert?.after?.world?.ownership?.masked === true && lc?.reinsert?.after?.world?.coarseTreesDisabled === true &&
		lc?.reinsert?.after?.layerIx >= 0 && lc?.reinsert?.after?.layerIx < lc?.reinsert?.after?.flatIx &&
		JSON.stringify(lc?.reinsert?.after?.order) === JSON.stringify(lc?.baseline?.order) &&
		JSON.stringify(lc?.reinsert?.after?.layers?.labels) === JSON.stringify(lc?.baseline?.layers?.labels) &&
		lc?.reinsert?.after?.reveal?.open === true && lc?.reinsert?.after?.reveal?.card?.slug === "muwan" && lc?.reinsert?.after?.reveal?.lantern?.slug === "muwan" &&
		lc?.reinsert?.after?.picking?.ok === true && lc?.reinsert?.after?.picking?.slug === "muwan" &&
		lc?.reinsert?.sentinel?.ok === true && lc?.reinsert?.sentinel?.match?.match === true && lc?.reinsert?.after?.shared?.glState?.passed === true &&
		lc?.reinsert?.after?.shared?.glState?.totalMismatches === 0 && lc?.reinsert?.after?.shared?.framebuffer?.failbacks === 0 &&
		lc?.reinsert?.after?.frame?.sha256 === lc?.baseline?.frameSha256,
		{ ready: lc?.reinsert?.ready, orderEq: JSON.stringify(lc?.reinsert?.after?.order) === JSON.stringify(lc?.baseline?.order), sentinel: lc?.reinsert?.sentinel });
	check("P07d: full style reload recovers shared layer, retires stale instance once, restores state and frame",
		lc?.styleReload?.ready === true && lc?.styleReload?.after?.world?.sharedLifecycle?.styleRecoveries >= 1 &&
		lc?.styleReload?.staleRecord?.disposedOnce === true && lc?.styleReload?.staleRecord?.after?.disposed?.doubleDispose === 0 &&
		lc?.styleReload?.staleRecord?.after?.context?.onRemoveCount === 1 &&
		JSON.stringify(lc?.styleReload?.after?.order) === JSON.stringify(lc?.baseline?.order) &&
		JSON.stringify(lc?.styleReload?.after?.layers?.labels) === JSON.stringify(lc?.baseline?.layers?.labels) &&
		lc?.styleReload?.after?.reveal?.open === true && lc?.styleReload?.after?.reveal?.card?.slug === "muwan" &&
		lc?.styleReload?.after?.picking?.ok === true && lc?.styleReload?.after?.picking?.slug === "muwan" &&
		lc?.styleReload?.sentinel?.ok === true && lc?.styleReload?.after?.shared?.glState?.passed === true &&
		lc?.styleReload?.after?.frame?.sha256 === lc?.baseline?.frameSha256,
		{ ready: lc?.styleReload?.ready, orderEq: JSON.stringify(lc?.styleReload?.after?.order) === JSON.stringify(lc?.baseline?.order), order: lc?.styleReload?.after?.order, baseline: lc?.baseline?.order });
	const decode = lc?.decodeLoss ?? [];
	check("P07d: context loss during fixture and texture decode both observed in loading-data, disposed once, restored with GL/sentinel/R7/picking/labels/order",
		decode.length === 2 && decode.every((d) => ["fixture", "texture"].includes(d.kind) && d.loading === true && d.preLossPhase === "loading-data" &&
			d.lost?.shared?.context?.onRemoveCount === 1 && d.lost?.shared?.disposed?.doubleDispose === 0 && d.lost?.shared?.forbiddenCalls?.forceContextLoss === 0 &&
			d.lost?.hasSharedLayer === false && d.lost?.world?.ownership?.masked === false && d.lost?.world?.coarseTreesDisabled === false &&
			d.restored?.ready === true && d.restored?.glState?.passed === true && d.restored?.glState?.totalMismatches === 0 && d.restored?.framebuffer?.failbacks === 0 &&
			d.restored?.sentinel?.ok === true && d.after?.world?.ownership?.masked === true && d.after?.world?.coarseTreesDisabled === true &&
			d.after?.reveal?.open === true && d.after?.picking?.ok === true && JSON.stringify(d.after?.order) === JSON.stringify(lc?.baseline?.order) &&
			JSON.stringify(d.after?.layers?.labels) === JSON.stringify(lc?.baseline?.layers?.labels) &&
			d.after?.apiLifecycle?.removes === 1 && d.after?.apiLifecycle?.history?.[0]?.disposedOnce === true &&
			(d.unexpectedPageErrors ?? []).length === 0),
		decode.map((d) => ({ kind: d.kind, loading: d.loading, phase: d.preLossPhase, onRemove: d.lost?.shared?.context?.onRemoveCount, disposed: d.lost?.shared?.disposed, restored: d.restored?.ready, sentinel: d.restored?.sentinel?.ok, orderEq: JSON.stringify(d.after?.order) === JSON.stringify(lc?.baseline?.order), errors: d.unexpectedPageErrors?.length })));
	const contexts = lc?.loops?.contexts ?? [];
	const allLoops = contexts.flatMap((c) => (c.loops ?? []).map((l) => ({ ...l, context: c.id, device: c.device, clock: c.clock, reduced: c.reduced })));
	check("P07d: ten journey loops across desktop/phone day/night reduced + normal motion all pass invariants with zero unexpected errors",
		allLoops.length === 10 && allLoops.every((l) => l.ok === true && l.invariants?.ok === true && (l.unexpectedPageErrors ?? 0) === 0 && (l.consoleErrors ?? 0) === 0) &&
		allLoops.some((l) => l.device === "desktop") && allLoops.some((l) => l.device === "phone") &&
		allLoops.some((l) => l.clock === "day") && allLoops.some((l) => l.clock === "night") &&
		allLoops.some((l) => l.reduced === true) && allLoops.some((l) => l.reduced === false) &&
		allLoops.filter((l) => l.reduced === true).every((l) => l.reducedMotion?.paused === "reduced-motion" && l.reducedMotion?.running === false && l.reducedMotion?.ticks === 0 && l.reducedMotion?.settledRenderEvents === 0) &&
		allLoops.filter((l) => l.reduced === false).every((l) => l.normalMotion?.ambientTimeAdvanced === true && l.normalMotion?.framesAdvanced === true) &&
		allLoops.every((l) => l.invariants?.snapshot?.canvasCount <= 2 && l.invariants?.snapshot?.sharedLayersInOrder === 1 && l.invariants?.snapshot?.apiLifecycle?.adds === 1 && l.invariants?.snapshot?.apiLifecycle?.removes === 0),
		{ n: allLoops.length, failed: allLoops.filter((l) => !l.ok).map((l) => ({ context: l.context, index: l.index, error: l.error, inv: l.invariants?.ok })), normal: allLoops.filter((l) => !l.reduced).map((l) => l.normalMotion) });
	check("P07d: lifecycle unexpected page errors zero (known MapLibre context-race tracked separately)",
		(lc?.unexpectedPageErrors ?? []).length === 0, lc?.unexpectedPageErrors);

	// ---- controls / rollback
	const controls = capture.sections?.controls;
	check("P07d: rollback default SSR 4/4 identical vs committed 1851c34",
		controls?.ssr?.allIdentical === true && controls.ssr.rows?.length === 4 && controls.ssr.rows.every((r) => r.identical === true && r.status === 200 && r.controlStatus === 200),
		controls?.ssr?.rows);
	check("P07d: default route and native A request zero Three.js/adapter; default world preview off",
		controls?.defaultRoute?.state?.worldOn === false && controls?.defaultRoute?.network?.threeRequests === 0 && controls?.defaultRoute?.network?.adapterRequests === 0 &&
		(controls?.defaultRoute?.errors?.length ?? 1) === 0 && (controls?.defaultRoute?.consoleErrors?.length ?? 1) === 0 &&
		controls?.nativeARoute?.state?.worldOn === true && controls?.nativeARoute?.state?.worldMode === "both" &&
		controls?.nativeARoute?.network?.threeRequests === 0 && controls?.nativeARoute?.network?.adapterRequests === 0 &&
		(controls?.nativeARoute?.errors?.length ?? 1) === 0,
		{ def: controls?.defaultRoute?.network, a: controls?.nativeARoute?.network });
	check("P07d: rollback documentation present (remove B adapter + vendored Three.js; keep default/control unchanged)",
		/rollback/i.test(report) && /vendor\/three-0\.180\.0/i.test(report) && /map-client/.test(report) && /world=shared/.test(report) &&
		/rollback/i.test(readme),
		"report rollback section");

	// ---- comparison schema + required §6 visual checks
	const requiredFields = ["variant", "fixtureHash", "device", "shot", "expected", "observed", "unit", "controlDelta", "verdict", "artifact", "limitation"];
	const checksArr = comparison.checks ?? [];
	const schemaOk = checksArr.length >= 40 && checksArr.every((c) => requiredFields.every((f) => f in c && c[f] !== undefined && c[f] !== null && c[f] !== "")) &&
		checksArr.every((c) => ["pass", "fail", "UNVERIFIED"].includes(c.verdict)) &&
		checksArr.every((c) => c.fixtureHash === capture.fixtureHash) &&
		checksArr.every((c) => (Array.isArray(c.artifact) ? c.artifact.length >= 1 : typeof c.artifact === "string") && (Array.isArray(c.artifact) ? c.artifact : [c.artifact]).every((a) => existsSync(path.isAbsolute(a) ? a : path.join(P07D, a))));
	check("P07d: comparison.json has one complete record per check with all required fields and existing artifacts",
		schemaOk && comparison.fields?.length === requiredFields.length, { n: checksArr.length, bad: checksArr.filter((c) => !requiredFields.every((f) => f in c && c[f] !== undefined && c[f] !== null && c[f] !== "") || !["pass", "fail", "UNVERIFIED"].includes(c.verdict) || !(Array.isArray(c.artifact) ? c.artifact : [c.artifact]).every((a) => existsSync(path.isAbsolute(a) ? a : path.join(P07D, a)))).map((c) => c.id).slice(0, 12) });
	check("P07d: comparison matrix has zero failing checks; UNVERIFIED kept separate and not converted to pass",
		checksArr.every((c) => c.verdict !== "fail") && run.summary?.fail === 0 && (run.failures?.length ?? 1) === 0 && checksArr.some((c) => c.verdict === "UNVERIFIED"),
		{ fail: run.summary?.fail, failures: run.failures?.slice(0, 5), verdicts: checksArr.reduce((m, c) => { m[c.verdict] = (m[c.verdict] ?? 0) + 1; return m; }, {}) });
	const byId = (prefix) => checksArr.filter((c) => c.id === prefix || c.id.startsWith(prefix));
	const need = [
		["coast-horizon/A", "coast-horizon/A"], ["coast-horizon/B", "coast-horizon/B"],
		["diagnostic-replay-stationary/A", "diagnostic-replay-stationary/A"], ["diagnostic-replay-stationary/B", "diagnostic-replay-stationary/B"],
		["city-to-block-lod/A", "city-to-block-lod/A"], ["city-to-block-lod/B", "city-to-block-lod/B"],
		["close-side/two-buildings-two-bearings-two-crown-families", "close-side/two-buildings-two-bearings-two-crown-families"],
		["dashboard-open/desktop-day", "dashboard-open/desktop-day"], ["dashboard-open/phone-day", "dashboard-open/phone-day"],
		["dashboard-open/desktop-night", "dashboard-open/desktop-night"], ["dashboard-open/phone-night", "dashboard-open/phone-night"],
		["reverse-interruption/determinism", "reverse-interruption/determinism"],
		["night-reduced-motion/R9-R7", "night-reduced-motion/R9-R7"],
	];
	const missingVisual = need.filter(([id]) => !checksArr.some((c) => c.id === id && c.verdict === "pass"));
	check("P07d: all §6 required visual checks present and passing (coast, LOD tracking, clay/albedo/lit close+side, dashboard 4 cells, reverse, night/reduced R9/R7)",
		missingVisual.length === 0 && checksArr.filter((c) => /^close-side\//.test(c.id)).length >= 7,
		{ missing: missingVisual.map((x) => x[0]), close: checksArr.filter((c) => c.id.startsWith("close-side/")).map((c) => [c.id, c.verdict]) });
	const closeCheck = checksArr.find((c) => c.id === "close-side/two-buildings-two-bearings-two-crown-families");
	check("P07d: close/side proof includes two distinct buildings + two crown families at two bearings, clay/albedo/lit crops and geometry on/off difference",
		closeCheck?.verdict === "pass" && closeCheck.observed?.twoBuildingsOk === true && closeCheck.observed?.twoCrownsOk === true &&
		Boolean(closeCheck.observed?.foliageStats?.broadleaf > 0 && closeCheck.observed?.foliageStats?.palm > 0) &&
		Object.keys(closeCheck.observed?.bearingDiffs ?? {}).length === 3 &&
		existsSync(path.join(P07D, "frames/close/crops/buildingA_bearing1-clay.jpg")) && existsSync(path.join(P07D, "frames/close/crops/buildingB_bearing1-lit.jpg")),
		closeCheck?.observed);
	const dashChecks = checksArr.filter((c) => c.id.startsWith("dashboard-open/"));
	check("P07d: dashboard open checks desktop+phone day+night with complete beacon bounds inside P04 clear frame and matching area/price/revision",
		dashChecks.length === 4 && dashChecks.every((c) => c.verdict === "pass" && c.observed?.insideOk === true && c.observed?.matchOk === true && c.observed?.A?.inside === true && c.observed?.B?.inside === true),
		dashChecks.map((c) => ({ id: c.id, v: c.verdict, obs: c.observed })));
	check("P07d: reverse/interruption returns same parts/UVs/seeds at matched frozen pose with zero camera correction",
		checksArr.find((c) => c.id === "reverse-interruption/determinism")?.verdict === "pass" &&
		checksArr.find((c) => c.id === "reverse-interruption/determinism")?.observed?.partsSameI === true &&
		checksArr.find((c) => c.id === "reverse-interruption/determinism")?.observed?.foliageSameR === true &&
		checksArr.find((c) => c.id === "reverse-interruption/determinism")?.observed?.poseSameR === true,
		checksArr.find((c) => c.id === "reverse-interruption/determinism")?.observed);
	check("P07d: night/reduced R9+R7 zero ambient repaints, B hides day surfaces at 21:00, R7 reveal intact, matches native A night",
		checksArr.find((c) => c.id === "night-reduced-motion/R9-R7")?.verdict === "pass" &&
		checksArr.find((c) => c.id === "night-reduced-motion/R9-R7")?.observed?.ambientOk === true &&
		checksArr.find((c) => c.id === "night-reduced-motion/R9-R7")?.observed?.dayHiddenOk === true &&
		checksArr.find((c) => c.id === "night-reduced-motion/R9-R7")?.observed?.revealOk === true,
		checksArr.find((c) => c.id === "night-reduced-motion/R9-R7")?.observed);

	// ---- matched A/B journey comparisons + unlabelled side-by-sides + films
	const journeyChecks = checksArr.filter((c) => c.id.startsWith("journey/"));
	const journeyStages = ["region", "city", "hood", "home-open", "dashboard-closed", "baktun-open", "reverse-muwan", "coast-out"];
	const cells = ["desktop-day", "phone-day", "desktop-night", "phone-night"];
	const missingPairs = [];
	for (const cell of cells) for (const stage of journeyStages) {
		const rel = `frames/comparison/${cell}-${stage}-ab.jpg`;
		if (!existsSync(path.join(P07D, rel))) missingPairs.push(rel);
	}
	check("P07d: matched A/B side-by-side composition frames exist for every journey stage across desktop/phone day/night (no labels burned)",
		missingPairs.length === 0 && journeyChecks.length >= 32 && journeyChecks.every((c) => c.verdict === "pass" && /unlabelled/.test(c.variant)) &&
		comparison.note?.includes("no burned renderer names"),
		{ missing: missingPairs.slice(0, 8), n: journeyChecks.length });
	check("P07d: journey cover includes region/city/hood/home + dashboard open/close + Baktun + reverse + coast for all four cells",
		cells.every((cell) => journeyStages.every((stage) => Boolean(capture.sections?.journey?.runs?.find((r) => r.cell === cell && r.variant === "B" && r.frames?.[stage])))),
		"journey stages");
	const films = run.films ?? [];
	check("P07d: four 1x side-by-side journey films outside git under stable hashed paths; all stages covered without burned names",
		films.length === 4 && cells.every((cell) => films.some((f) => f.cell === cell)) &&
		films.every((f) => path.isAbsolute(f.path) && !path.resolve(f.path).startsWith(ROOT) && existsSync(f.path) && statSync(f.path).size === f.bytes &&
			sha256(readFileSync(f.path)) === f.sha256 && f.labelled === false && f.fps > 0 && f.durationSec > 0 && f.stagedFrames > 0 &&
			journeyStages.every((stage) => (f.stageInfo ?? []).some((s) => s.stage === stage))),
		films.map((f) => ({ cell: f.cell, path: f.path, bytes: f.bytes, dur: f.durationSec, stages: f.stageInfo?.map((s) => s.stage) })));
	check("P07d: film files are referenced in comparison checks and run.json with hashes",
		films.every((f) => checksArr.some((c) => c.id === `journey-film/${f.cell}` && c.verdict === "pass" && (Array.isArray(c.artifact) ? c.artifact : [c.artifact]).includes(f.path))),
		"film check references");

	// ---- budgets + UNVERIFIED honesty
	const budgetChecks = checksArr.filter((c) => c.id.startsWith("budget/"));
	const keys = ["desktop-day", "phone-day", "desktop-night", "phone-night"];
	for (const type of ["frame-times", "cold-transfer", "resident-memory"]) {
		for (const key of keys) {
			check(`P07d: budget measured ${type}/${key} with UNVERIFIED device/production verdict`,
				budgetChecks.some((c) => c.id === `budget/${type}/${key}` && c.verdict === "UNVERIFIED") &&
				Boolean(budgets.samples?.[key]?.A && budgets.samples?.[key]?.B),
				{ key, samples: Boolean(budgets.samples?.[key]?.A && budgets.samples?.[key]?.B) });
		}
	}
	check("P07d: budget recovery measured and passing; hardware GPU + physical-phone budgets explicitly UNVERIFIED (never a device pass)",
		budgetChecks.some((c) => c.id === "budget/recovery" && c.verdict === "pass") &&
		budgetChecks.some((c) => c.id === "budget/device-unverified" && c.verdict === "UNVERIFIED") &&
		/unverified/i.test(JSON.stringify(run.unverified)) && /UNVERIFIED/.test(report) && /hardware GPU/i.test(report) && /physical[- ]phone/i.test(report),
		{ recovery: budgetChecks.find((c) => c.id === "budget/recovery")?.verdict, device: budgetChecks.find((c) => c.id === "budget/device-unverified")?.verdict });
	check("P07d: recommendation per §6 is A, B or neither; Stop D owner verdict NOT recorded and decision.md absent/empty",
		["A", "B", "neither"].includes(run.recommendation?.answer) && typeof run.recommendation?.rationale === "string" && run.recommendation.rationale.length > 80 &&
		run.stopD?.claimed === false && /NOT RECORDED/i.test(run.stopD?.ownerVerdict ?? "") &&
		(!existsSync(path.join(P07D, "decision.md")) || readFileSync(path.join(P07D, "decision.md"), "utf8").trim().length === 0) &&
		/recommend/i.test(report) && /Stop D/i.test(report) && /decision\.md/i.test(report),
		{ rec: run.recommendation?.answer, stopD: run.stopD });

	// ---- artifact hash manifest
	const hashes = run.artifactHashes ?? {};
	const hashEntries = Object.entries(hashes);
	const stale = hashEntries.filter(([rel, info]) => { const p = path.join(P07D, rel); return !existsSync(p) || sha256(readFileSync(p)) !== info.sha256 || statSync(p).size !== info.bytes; });
	check("P07d: run.json artifact hashes match all package files (comparison/stills/crops/checks/logs; films hashed outside git)",
		hashEntries.length >= 40 && stale.length === 0 && Object.keys(hashes).includes("comparison.json") && Object.keys(hashes).includes("capture.json") &&
		Object.keys(hashes).includes("checks/budgets.json") && Object.keys(hashes).includes("checks/lifecycle.json") && run.contactSheet?.sha256 === sha256(readFileSync(path.join(P07D, run.contactSheet.file))),
		{ entries: hashEntries.length, stale: stale.map(([r]) => r).slice(0, 10) });

	// ---- pure CPU deterministic geometry/UV/seed return (same inputs after interruption/rebuild)
	const fixtureNames = ["seam-block-real.json", "courtyard.json", "multipart.json", "gable.json"];
	const docs = fixtureNames.map((f) => readJson(path.join(P06, "geometry/fixtures", f)));
	const baseFixture = docs[0];
	let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
	const includeBounds = (b) => { if (!Array.isArray(b) || b.length < 4) return; minLon = Math.min(minLon, Number(b[0])); minLat = Math.min(minLat, Number(b[1])); maxLon = Math.max(maxLon, Number(b[2])); maxLat = Math.max(maxLat, Number(b[3])); };
	for (const doc of docs) {
		includeBounds(doc.boundsLonLat);
		for (const feat of doc.features ?? []) {
			for (const ring of feat.ringsLonLat ?? []) for (const pt of ring) { minLon = Math.min(minLon, Number(pt[0])); minLat = Math.min(minLat, Number(pt[1])); maxLon = Math.max(maxLon, Number(pt[0])); maxLat = Math.max(maxLat, Number(pt[1])); }
			for (const poly of feat.polygons ?? []) for (const ring of [poly.exterior, ...(poly.holes ?? [])]) for (const pt of ring ?? []) { minLon = Math.min(minLon, Number(pt[0])); minLat = Math.min(minLat, Number(pt[1])); maxLon = Math.max(maxLon, Number(pt[0])); maxLat = Math.max(maxLat, Number(pt[1])); }
		}
	}
	const eps = 1e-9;
	const combined = { ...baseFixture, fixtureId: "p07d-reverse-uv-seed-check", boundsLonLat: [minLon - eps, minLat - eps, maxLon + eps, maxLat + eps], blockBoundsLonLat: baseFixture.boundsLonLat, features: docs.flatMap((doc) => doc.features ?? []), p07dFixtureSources: fixtureNames };
	const G = await import("../front/src/designs/atlas/lib/world-shared/geometry.ts");
	const M = await import("../front/src/designs/atlas/lib/world/mesh.ts");
	const meshA = M.buildWorldMesh(combined, { expectedKitVersion: combined.kitVersion, expectedHashes: combined.contentHashes });
	const meshB = M.buildWorldMesh(combined, { expectedKitVersion: combined.kitVersion, expectedHashes: combined.contentHashes });
	const archA = G.buildSharedArchitectureByMaterial(meshA, combined), archB = G.buildSharedArchitectureByMaterial(meshB, combined);
	const trimA = G.buildSharedRecessTrim(meshA, combined), trimB = G.buildSharedRecessTrim(meshB, combined);
	const snapshot = (arch, trim) => ({
		uv: arch.batches.map((b) => Array.from(b.attrs.a_uv ?? [])),
		pos: arch.batches.map((b) => Array.from(b.attrs.position ?? [])),
		meta: arch.batches.map((b) => Array.from(b.attrs.a_meta ?? [])),
		props: arch.props.map((p) => ({ kind: p.kind, seed: p.seed, matrix: Array.from(p.matrix) })),
		trimUV: trim ? Array.from(trim.attrs.a_uv ?? []) : null,
		trimPos: trim ? Array.from(trim.attrs.position ?? []) : null,
	});
	const sA = snapshot(archA, trimA), sB = snapshot(archB, trimB);
	const uvOk = sA.uv.length >= 5 && sA.uv.every((arr, i) => arr.length > 0 && finiteArray(arr, 2) && JSON.stringify(arr) === JSON.stringify(sB.uv[i]));
	const posOk = sA.pos.every((arr, i) => JSON.stringify(arr) === JSON.stringify(sB.pos[i])) && sA.pos.every((arr) => finiteArray(arr, 3));
	const metaOk = sA.meta.every((arr, i) => JSON.stringify(arr) === JSON.stringify(sB.meta[i])) && sA.meta.every((arr) => finiteArray(arr, 4));
	const seedOk = sA.props.length >= 3 && sA.props.every((p, i) => Number.isFinite(p.seed) && p.seed === sB.props[i].seed && JSON.stringify(p.matrix) === JSON.stringify(sB.props[i].matrix) && p.kind === sB.props[i].kind);
	const trimOk = Boolean(trimA && trimB && trimA.attrs.a_uv?.length > 0 && JSON.stringify(sA.trimUV) === JSON.stringify(sB.trimUV) && JSON.stringify(sA.trimPos) === JSON.stringify(sB.trimPos) && finiteArray(trimA.attrs.a_uv, 2));
	check("P07d: deterministic reverse/rebuild returns identical parts, UVs, meta seeds and prop seeds/transforms (pure CPU, frozen P06 fixtures)",
		uvOk && posOk && metaOk && seedOk && trimOk && archA.batches.length === archB.batches.length && archA.props.length === archB.props.length &&
		archA.batches.length >= 5 && trimA.triangles === trimB.triangles && trimA.triangles > 0,
		{ uvOk, posOk, metaOk, seedOk, trimOk, batches: archA.batches.length, props: archA.props.length, trimTris: trimA?.triangles });
	check("P07d: visual metrics artifact records all §6 checks and no failing required visual verdict",
		visualMetrics.checks?.length >= 14 && visualMetrics.checks.every((c) => c.verdict === "pass"),
		{ n: visualMetrics.checks?.length, failed: visualMetrics.checks?.filter((c) => c.verdict !== "pass").map((c) => c.id) });
	check("P07d: package docs present (README/report) and explicitly state Stop D not called passed, software-only limits, inherited defects and recommendation",
		readme.length > 1200 && report.length > 6000 &&
		/Stop D/i.test(readme) && /NOT CLAIMED|not claimed|open/i.test(readme) && /UNVERIFIED/.test(report) &&
		/roofscape|repeated motif/i.test(report) && /vent/i.test(report) && /setMaxZoom\(22\)/.test(report) &&
		/Coast and horizon/i.test(report) && /Close and side bearing/i.test(report) && /Dashboard open/i.test(report) && /Reverse and interruption/i.test(report) && /Night and reduced motion/i.test(report),
		{ readme: readme.length, report: report.length });
	unverified.push("P07d browser measurements are headed Chromium 145 + SwiftShader software WebGL2 only; hardware GPU and physical-phone FPS/VRAM/thermal/network budgets remain UNVERIFIED.");
	return { capture, comparison, run, budgets };
}
