#!/usr/bin/env node
/**
 * FX source tests for Atlas: the app-wide `fx-rates` Worker reached server-side through the
 * `FX` service binding, mapped to the existing Fx snapshot type with the shared 48-hour rule
 * measured against the Worker's own rate date.
 *
 * Covers:
 *  - binding present/fresh: real `/latest` body maps to Fx (rates, base, date, source), cached
 *    at the edge for ~1 h;
 *  - binding stale > 48 h: dated stale snapshot, no conversion;
 *  - binding missing: no snapshot from the binding, bundle falls back to the published
 *    `datasets` fx row (transition), and with neither falls through to no rate;
 *  - binding error: no snapshot from the binding, published fallback remains.
 *
 *   node scripts/test-atlas-fx-source.mjs
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

globalThis.__WH_CONTENT_CONTRACT__ = "content-v2";

const front = new URL("../front/", import.meta.url).pathname;
const require = createRequire(join(front, "package.json"));
const { build } = require("esbuild");
const work = mkdtempSync(join(tmpdir(), "atlas-fx-source-"));
const entry = join(work, "entry.ts");
const exportFrom = (file, names) => `export { ${names.join(", ")} } from ${JSON.stringify(join(front, file))};\n`;
writeFileSync(
	entry,
	exportFrom("src/designs/atlas/lib/fx-source.ts", [
		"FX_RATES_URL",
		"FX_CACHE_TTL_MS",
		"parseFxRateSnapshot",
		"createFxSource",
		"loadFxDataset",
		"resetFxSourceCache",
	]) +
		exportFrom("src/designs/atlas/lib/model.ts", ["fxOf", "convert"]) +
		exportFrom("src/designs/atlas/lib/data.ts", ["bundle"]) +
		exportFrom("src/designs/atlas/lib/atlas-explore-model.ts", ["createExploreCatalogue"]),
);
const out = join(work, "bundle.mjs");
await build({
	entryPoints: [entry],
	bundle: true,
	platform: "node",
	format: "esm",
	outfile: out,
	logLevel: "error",
	loader: { ".json": "json" },
	// Keep the cloudflare:workers import external in the test bundle; in Node the loader catches
	// the missing builtin exactly as it does in non-Worker previews.
	external: ["cloudflare:workers"],
});
const fxSource = await import(pathToFileURL(out).href);
const { FX_RATES_URL, FX_CACHE_TTL_MS, parseFxRateSnapshot, createFxSource, loadFxDataset, resetFxSourceCache, fxOf, convert, bundle: readBundle, createExploreCatalogue } = fxSource;
const { createPublishedV2Fixture } = await import("./fixtures/atlas-content-v2-published.mjs");

const ENGINE = Symbol.for("weareheadless:engine");
const FX_ENV = Symbol.for("weareheadless:fx-env");
let failed = 0;
let total = 0;
const check = (ok, name, detail = "") => {
	total += 1;
	if (!ok) failed += 1;
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
};

// Real body captured from the app-wide fx-rates Worker `/latest` endpoint (2026-12-25).
const REAL_BODY = {
	last_updated: "2026-12-25T07:00:49.031Z",
	base_code: "USD",
	rates: { MXN: 19.8813, CAD: 1.435, EUR: 0.9343 },
	source: "exchangerate-api",
	source_updated: "Fri, 25 Dec 2026 00:00:01 +0000",
};
const NOW = Date.parse("2026-12-25T14:53:11.000Z");
const RATE_DATE_ISO = "2026-12-25T00:00:01.000Z";
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// 1. Binding present and fresh: real `/latest` body maps to the existing Fx snapshot type.
{
	let nowMs = NOW;
	const calls = [];
	const source = createFxSource({
		env: { FX: { fetch: async (input) => { calls.push(input); return jsonResponse(REAL_BODY); } } },
		now: () => nowMs,
	});
	const dataset = await source.load();
	check(dataset?.slug === "fx" && dataset.asOf === RATE_DATE_ISO, "binding response maps to a bundle fx dataset", JSON.stringify(dataset));
	check(calls.length === 1 && calls[0] === FX_RATES_URL && FX_RATES_URL === "https://fx-rates/latest", "binding fetch uses the internal fx-rates URL", JSON.stringify(calls));
	const snapshot = fxOf(dataset, NOW);
	check(snapshot?.fresh === true && snapshot.base === "USD" && snapshot.rates.MXN === 19.8813 && snapshot.rates.CAD === 1.435 && snapshot.rates.EUR === 0.9343, "Fx snapshot carries fresh USD rates from the Worker body", JSON.stringify(snapshot));
	check(snapshot?.asOf === RATE_DATE_ISO && snapshot.source === "exchangerate-api", "Fx snapshot date is the Worker rate date and source is preserved", `${snapshot?.asOf} ${snapshot?.source}`);
	check(Math.abs((convert(1000, "USD", "MXN", snapshot) ?? NaN) - 19881.3) < 1e-6, "fresh snapshot converts USD to MXN at the Worker rate", String(convert(1000, "USD", "MXN", snapshot)));
	const parsed = parseFxRateSnapshot(REAL_BODY, NOW);
	check(parsed?.fresh === true && parsed.rates.MXN === 19.8813 && parsed.asOf === RATE_DATE_ISO, "parseFxRateSnapshot returns the existing Fx shape", JSON.stringify(parsed));
	check(FX_CACHE_TTL_MS === 60 * 60 * 1000, "edge cache TTL is one hour", String(FX_CACHE_TTL_MS));
	nowMs = NOW + FX_CACHE_TTL_MS - 1000;
	await source.load();
	check(calls.length === 1, "second read inside the hour reuses the cached snapshot", String(calls.length));
	nowMs = NOW + FX_CACHE_TTL_MS + 1000;
	await source.load();
	check(calls.length === 2, "read after the hour refreshes through the binding", String(calls.length));
}

// 2. Binding stale > 48 h against the Worker's own rate date: dated snapshot, no conversion.
{
	const staleNow = Date.parse("2026-12-27T00:00:02.000Z");
	const parsed = parseFxRateSnapshot(REAL_BODY, staleNow);
	check(parsed?.fresh === false && parsed?.asOf === RATE_DATE_ISO && parsed?.rates.MXN === 19.8813, "binding stale > 48 h keeps the dated snapshot but marks it not fresh", JSON.stringify(parsed));
	check(parsed && convert(1000, "USD", "MXN", parsed) === null, "stale binding snapshot never drives a conversion");
	const source = createFxSource({ env: { FX: { fetch: async () => jsonResponse(REAL_BODY) } }, now: () => staleNow });
	const dataset = await source.load();
	const read = fxOf(dataset, staleNow);
	check(dataset?.asOf === RATE_DATE_ISO && read?.fresh === false, "bundle read of a stale binding snapshot stays stale against the rate date");
	const boundary = Date.parse("2026-12-27T00:00:01.000Z");
	check(parseFxRateSnapshot(REAL_BODY, boundary)?.fresh === true, "exactly 48 h after the rate date is still within the shared rule");
}

// 3. Binding missing: loader yields null so data.ts keeps the published transition fallback.
{
	const empty = createFxSource({ env: {}, now: () => NOW });
	check((await empty.load()) === null, "no FX binding on env yields no binding snapshot");
	const nullEnv = createFxSource({ env: null, now: () => NOW });
	check((await nullEnv.load()) === null, "null env yields no binding snapshot");
	const noFetch = createFxSource({ env: { FX: {} }, now: () => NOW });
	check((await noFetch.load()) === null, "binding without fetch is treated as missing");
}

// 4. Binding error / unusable response: loader yields null without caching the failure.
{
	let attempts = 0;
	const throwing = createFxSource({
		env: { FX: { fetch: async () => { attempts += 1; throw new Error("upstream unavailable"); } } },
		now: () => NOW,
	});
	check((await throwing.load()) === null && attempts === 1, "throwing binding yields no snapshot");
	await throwing.load();
	check(attempts === 2, "a failed binding call is not cached");
	const badStatus = createFxSource({ env: { FX: { fetch: async () => jsonResponse({ error: "bad gateway" }, 502) } }, now: () => NOW });
	check((await badStatus.load()) === null, "non-OK binding response yields no snapshot");
	const invalidJson = createFxSource({ env: { FX: { fetch: async () => new Response("not json", { status: 200 }) } }, now: () => NOW });
	check((await invalidJson.load()) === null, "unparseable binding body yields no snapshot");
	const missingDate = createFxSource({ env: { FX: { fetch: async () => jsonResponse({ base_code: "USD", rates: { MXN: 19.8 } }) } }, now: () => NOW });
	check((await missingDate.load()) === null, "payload without a rate date is rejected, never assumed fresh");
	const noRates = createFxSource({ env: { FX: { fetch: async () => jsonResponse({ base_code: "USD", rates: {}, source_updated: "Fri, 25 Dec 2026 00:00:01 +0000" }) } }, now: () => NOW });
	check((await noRates.load()) === null, "payload without usable rates yields no snapshot");
}

// 5. Bundle fallback order: (1) binding, (2) published datasets fx transition, (3) no rate.
{
	const setEngine = () => {
		const fixture = createPublishedV2Fixture();
		globalThis[ENGINE] = fixture.handle;
		return fixture;
	};
	const originalNow = Date.now;
	try {
		// (1) fresh binding snapshot wins over the published stale dataset.
		Date.now = () => NOW;
		setEngine();
		globalThis[FX_ENV] = { FX: { fetch: async () => jsonResponse(REAL_BODY) } };
		resetFxSourceCache();
		const freshBundle = await readBundle("en");
		const freshFx = fxOf(freshBundle.datasets.get("fx"), NOW);
		check(freshFx?.fresh === true && freshFx.rates.MXN === 19.8813 && freshFx.source === "exchangerate-api", "bundle uses a fresh FX binding snapshot ahead of the published dataset", JSON.stringify(freshFx));

		// (2) missing binding keeps the published datasets fx row as the transition fallback.
		Date.now = originalNow;
		setEngine();
		globalThis[FX_ENV] = {};
		resetFxSourceCache();
		const fallbackBundle = await readBundle("en");
		const fallbackFx = fxOf(fallbackBundle.datasets.get("fx"));
		check(fallbackBundle.datasets.get("fx")?.slug === "fx" && fallbackFx?.rates.MXN === 19.8474, "missing FX binding falls back to the published datasets fx row", JSON.stringify(fallbackFx));
		check(fallbackFx?.fresh === false, "transition fallback still follows the 48-hour rule (stale snapshot)");

		// (2b) binding error keeps the same published transition fallback.
		setEngine();
		globalThis[FX_ENV] = { FX: { fetch: async () => { throw new Error("fx binding failed"); } } };
		resetFxSourceCache();
		const errorBundle = await readBundle("en");
		const errorFx = fxOf(errorBundle.datasets.get("fx"));
		check(errorFx?.rates.MXN === 19.8474 && errorFx?.fresh === false, "binding error falls back to the published datasets fx row", JSON.stringify(errorFx));

		// (3) neither binding nor published fx row: no snapshot, honest no-rate line.
		const emptyFixture = setEngine();
		emptyFixture.collections.datasets = emptyFixture.collections.datasets.filter((row) => row.slug !== "fx");
		globalThis[FX_ENV] = {};
		resetFxSourceCache();
		const noFxBundle = await readBundle("en");
		check(!noFxBundle.datasets.has("fx") && fxOf(noFxBundle.datasets.get("fx")) === null, "with neither binding nor published fx row there is no fx snapshot");
		const catalogue = createExploreCatalogue({ listings: noFxBundle.listings, places: noFxBundle.places, datasets: noFxBundle.datasets }, { locale: "en", units: "usd", now: NOW });
		check(catalogue.fx.fresh === false && /No current exchange rate/.test(catalogue.fx.line), "no snapshot renders the honest no-current-exchange-rate line", catalogue.fx.line);
	} finally {
		Date.now = originalNow;
		delete globalThis[FX_ENV];
		resetFxSourceCache();
		delete globalThis[ENGINE];
	}
}

rmSync(work, { recursive: true, force: true });
console.log(`\n${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
