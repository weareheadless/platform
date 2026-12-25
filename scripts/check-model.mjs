/**
 * The data rules, checked without a browser.
 *
 *   node scripts/check-model.mjs
 *
 * Bundles the design's model with esbuild (the only build tool on this box) and asserts the
 * rules the site is not allowed to break: the 48-hour FX window, the three price states, the
 * m²/ft² conversion, and the top-decile coral marking on the map.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "atlas-model-"));
const out = join(dir, "model.mjs");
const seaOut = join(dir, "sea.mjs");
const instrumentOut = join(dir, "instrument.mjs");
execFileSync(
	"/home/admin/costa-atlas-spikes/map3d/node_modules/esbuild/bin/esbuild",
	["front/src/designs/atlas/lib/model.ts", "--bundle", "--format=esm", "--platform=node", `--outfile=${out}`, "--log-level=error"],
	{ cwd: repo, stdio: "inherit" },
);
execFileSync(
	"/home/admin/costa-atlas-spikes/map3d/node_modules/esbuild/bin/esbuild",
	["front/src/designs/atlas/lib/sea.ts", "--bundle", "--format=esm", "--platform=node", `--outfile=${seaOut}`, "--log-level=error"],
	{ cwd: repo, stdio: "inherit" },
);
execFileSync(
	"/home/admin/costa-atlas-spikes/map3d/node_modules/esbuild/bin/esbuild",
	["front/src/designs/atlas/lib/instrument.ts", "--bundle", "--format=esm", "--platform=node", `--outfile=${instrumentOut}`, "--log-level=error"],
	{ cwd: repo, stdio: "inherit" },
);
const model = await import(out);
const sea = await import(seaOut);
const instrument = await import(instrumentOut);

const checks = [];
const check = (name, condition, detail = "") => checks.push({ name, ok: Boolean(condition), detail });

const now = Date.now();
const freshFx = { base: "USD", rates: { MXN: 20 }, asOf: new Date(now - 60 * 60 * 1000).toISOString(), fresh: true, source: null, series: {}, change: {} };
const staleFx = { base: "USD", rates: { MXN: 20 }, asOf: new Date(now - 49 * 60 * 60 * 1000).toISOString(), fresh: false, source: null, series: {}, change: {} };

const raw = (patch) => ({
	title: "Test",
	source_id: "test",
	town: "Tulum",
	town_slug: "tulum",
	price_from: 2_000_000,
	currency: "MXN",
	freshness: "fresh",
	price_sheet_date: "2026-11-26T16:30:38.311Z",
	...patch,
});

const listing = (patch) => model.normalizeListing(raw(patch), "test", true);

// FX window
check("convert: fresh rate converts MXN to USD", Math.abs(model.convert(2_000_000, "MXN", "USD", freshFx) - 100_000) < 0.01);
check("convert: a rate older than 48 h does not convert", model.convert(2_000_000, "MXN", "USD", staleFx) === null);
check("convert: same currency needs no rate", model.convert(2_000_000, "MXN", "MXN", null) === 2_000_000);

// Price states
const fresh = model.priceView(listing({}), { units: "usd", fx: freshFx, locale: "en" });
check("fresh: amount shown in USD", fresh.state === "fresh" && fresh.display.startsWith("USD ") && fresh.converted, fresh.display);
const stale = model.priceView(listing({ freshness: "stale" }), { units: "usd", fx: freshFx, locale: "en" });
check("stale: price plus its date", stale.state === "stale" && /Price list/.test(stale.secondary ?? ""), stale.secondary);
const expired = model.priceView(listing({ freshness: "expired" }), { units: "usd", fx: freshFx, locale: "en" });
check("expired: no price, status unknown, last seen", expired.state === "expired" && expired.display === null && /Last seen/.test(expired.secondary ?? ""), expired.secondary);
const never = model.priceView(listing({ price_from: null, currency: null }), { units: "usd", fx: freshFx, locale: "en" });
check("never priced: no amount, state unknown", never.state === "unknown" && never.display === null);
const staleSource = model.priceView(listing({}), { units: "usd", fx: staleFx, locale: "en" });
check("stale rate: source currency shown, not relabelled", staleSource.currency === "MXN" && !staleSource.converted, `${staleSource.display} ${staleSource.currency}`);

// Areas
check("area: m² is canonical, ft² is a conversion", model.formatArea(100, "usd", "en") === "1,076 ft²" && model.formatArea(100, "mxn", "es") === "100 m²");

// Price per area: one unit's price over that unit's size, never the first typology alone,
// never the minimum price over the maximum size, never a terrace-sized entry pair.
const marketFx = { ...freshFx, rates: { MXN: 19.7661 } };
const town = (usdPerM2) => usdPerM2;
const perArea = (patch, townUsd, slug = "per-area") => model.listingPerArea(listing(patch), townUsd, marketFx);

const maia = perArea(
	{
		price_from: 1_766_000,
		size_m2_min: 20,
		size_m2_max: 148.04,
		price_per_sqm: { indicative: true, currency: "MXN", values: { penthouse: 30_000, price_1_bed: 75_000, price_2_bed: 100_000, studio: 70_000 } },
	},
	town(3851.08),
);
const maiaPerFt2 = model.formatMoney(model.perAreaValue(maia.usdPerM2, "usd", marketFx), "USD", "en");
check(
	"per area (Maia): median of the published typologies, not the first key",
	maia.basis === "typology" && Math.abs(maia.sourcePerM2 - 72_500) < 0.01 && maiaPerFt2 === "USD 341" && Math.abs(maia.comparisonPct + 4.76) < 0.05,
	`${maia.basis} MXN ${maia.sourcePerM2}/m² = ${maiaPerFt2} (${maia.comparisonPct.toFixed(1)}%)`,
);
check("per area (Maia): the old first-key $141 is not the figure", Math.abs(model.perAreaValue(maia.usdPerM2, "usd", marketFx) - 140.9) > 50, `$${model.perAreaValue(maia.usdPerM2, "usd", marketFx).toFixed(1)}/ft²`);

const kolmena = perArea(
	{
		price_from: 3_071_326.47,
		size_m2_min: 48.62,
		size_m2_max: 289.44,
		price_per_sqm: { indicative: true, currency: "MXN", values: { price_1_bed: 48, price_2_bed: 44, price_3_bed: 37 } },
	},
	town(3851.08),
);
check(
	"per area (Kolmena): thousands are put in full units before the median",
	kolmena.basis === "typology" && kolmena.sourcePerM2 === 44_000 && model.formatMoney(model.perAreaValue(kolmena.usdPerM2, "usd", marketFx), "USD", "en") === "USD 207",
	`MXN ${kolmena.sourcePerM2}/m² = USD ${model.perAreaValue(kolmena.usdPerM2, "usd", marketFx).toFixed(0)}/ft²`,
);

const soulam = perArea(
	{
		price_from: 9_107_903,
		size_m2_min: 32.32,
		size_m2_max: 73.85,
		price_per_sqm: { indicative: true, currency: "unknown", values: { price_2_bed: 92_400, studio: 98_531.99 } },
	},
	town(3876.07),
);
check(
	"per area (Soulam): an unknown field currency inherits the listing's",
	soulam.basis === "typology" && soulam.sourceCurrency === "MXN" && Math.abs(soulam.sourcePerM2 - 95_465.995) < 0.01 && Math.abs(soulam.comparisonPct - 24.6) < 0.2,
	`MXN ${soulam.sourcePerM2}/m² = ${soulam.comparisonPct.toFixed(1)}%`,
);

const terrace = perArea({ price_from: 2_000_000, size_m2_min: 2.44, size_m2_max: 188.35, price_per_sqm: null }, town(3851.08));
check("per area: a terrace-sized minimum (< 20 m²) is not an entry pair", terrace === null);

const entry = perArea({ price_from: 1_000_000, size_m2_min: 40, size_m2_max: 400, price_per_sqm: null }, town(2663.11));
check(
	"per area: the entry pair divides by the entry size, never the maximum",
	entry?.basis === "entry" && entry.sourcePerM2 === 25_000,
	`${entry?.sourcePerM2}/m²`,
);

const mismatched = perArea({ price_from: 9_107_903, size_m2_min: 32.32, size_m2_max: 73.85, price_per_sqm: null }, town(3876.07));
check("per area: a pair far from the town median is suppressed", mismatched === null);

// Source lines carry the code first, never "$3,071,326 MXN".
const kolmenaView = model.priceView(listing({ price_from: 3_071_326.47 }), { units: "usd", fx: marketFx, locale: "en" });
check(
	"source: code first, with the FX date",
	kolmenaView.source === `Source MXN 3,071,326 · FX ${model.formatDate(marketFx.asOf, "en")}` && !/\$[\d,.]+\s*MXN/.test(kolmenaView.source),
	kolmenaView.source,
);
const staleView = model.priceView(listing({ price_from: 3_071_326.47 }), { units: "usd", fx: staleFx, locale: "en" });
check("source: a stale rate keeps the source amount in its code", staleView.display === "MXN 3,071,326" && staleView.source?.includes("source currency"), `${staleView.display} · ${staleView.source}`);

// Photos: the cover is kept once even when the pipeline repeats it; only a source-tagged panorama is out.
const photos = model.listingPhotos(
	model.normalizeListing(
		{
			...raw({}),
			cover: { id: "cover", src: "/cover.jpg", width: 1600, height: 900, alt: "Cover" },
			gallery: [
				{ image: { id: "cover", src: "/cover.jpg", width: 1600, height: 900, alt: "Cover" } },
				{ image: { id: "pano", src: "/pano.jpg", width: 1600, height: 800, alt: "Panoramic view" }, category: "panorama", is_real_estate: true },
				{ image: { id: "room", src: "/room.jpg", width: 1600, height: 1066, alt: "Living room" } },
			],
		},
		"photos",
		true,
	),
	8,
);
check("photos: the cover is not repeated and panoramas are excluded", photos.length === 2 && photos[0].id === "cover" && photos[1].id === "room", photos.map((media) => media.id).join(","));

// Map encoding
const fixtures = [
	["a", { price_from: 5_000_000 }],
	["b", { price_from: 4_000_000 }],
	["c", { price_from: 3_000_000 }],
	["d", { price_from: 2_000_000 }],
	["e", { price_from: 1_000_000 }],
	["f", { price_from: 2_000_000, freshness: "expired" }],
	["g", { price_from: null }],
];
const listings = fixtures.map(([slug, patch], index) => ({
	...model.normalizeListing(raw(patch), slug, true),
	lat: 20 + index / 100,
	lng: -87 - index / 100,
}));
const points = model.mapPoints(listings, { units: "usd", fx: freshFx, locale: "en" });
check("map: expired and never-priced have no beam", points.filter((point) => point.price === null).length === 2 && points.find((point) => point.slug === "f")?.price === null && points.find((point) => point.slug === "g")?.price === null);
const beams = points.filter((point) => point.price !== null);
const coral = points.filter((point) => point.coral);
check("map: top tenth is coral", coral.length === Math.max(1, Math.round(beams.length * 0.1)), `${coral.length} of ${beams.length}`);
check("map: a stale rate still gives beams (a relative visual)", model.mapPoints(listings, { units: "usd", fx: staleFx, locale: "en" }).filter((point) => point.price !== null).length === 5);

// Split
const place = { slug: "tulum", title: "Tulum", summary: null, townSlug: "tulum", cover: null, translated: true, facts: { town: "Tulum", town_slug: "tulum", listings: 1, priced: 1, price_change: { median_change_pct_usd: 8 } } };
check("split: not measured without an FX series", model.currencySplit(place, { ...freshFx, series: {} }).measured === false);
const split = model.currencySplit(place, { ...freshFx, series: { MXN: [["2026-11-01", 18], ["2026-12-01", 20]] } });
check("split: measured when a series covers the window", split.measured && Math.abs(split.currency - 11.11) < 0.1 && split.developer !== null, JSON.stringify(split));

// Sea: the real marine row shape, its six-hour window, the lagoon, the calm default and the
// rough debug state.
const seaNow = new Date();
const marine = {
	version: "marine-v1",
	as_of: new Date(seaNow.getTime() - 60 * 60 * 1000).toISOString(),
	stale: false,
	stale_after_hours: 6,
	step_hours: 3,
	horizon_hours: 24,
	units: { wave_height: "m", wave_period: "s", wave_direction: "degrees (from)", wind_speed: "m/s", wind_direction: "degrees (from)", sst: "°C" },
	source: "Test source",
	attribution: "Test sea",
	licence: "Test licence",
	towns: {
		tulum: {
			point: { lat: 20.13, lng: -87.4, note: "3 km off the Tulum beach." },
			cells: { waves: { lat: 20, lng: -87 }, wind: { lat: 20, lng: -87.5 }, sst: { lat: 20.13, lng: -87.4 } },
			now: { at: "2026-12-07T06:00:00Z", sst_at: "2026-12-05T09:00:00Z", wave_height_m: 1.54, wave_period_peak_s: 8.5, wave_direction_deg: 113, wind_speed_ms: 4.07, wind_direction_deg: 117.7, sst_c: 28.7 },
			next: [],
		},
	},
};
const liveSea = sea.seaFor(marine, "tulum", seaNow, null);
check(
	"sea: a fresh row uses wave_period_peak_s / wave_direction_deg",
	liveSea.sourceKind === "data" && liveSea.waveHeight === 1.54 && liveSea.period === 8.5 && liveSea.direction === 113 && liveSea.sst === 28.7 && liveSea.attribution === "Test sea" && liveSea.licence === "Test licence",
	JSON.stringify(liveSea),
);
const flaggedSea = sea.seaFor({ ...marine, stale: true }, "tulum", seaNow, null);
check("sea: the pipeline's stale flag falls back to calm", flaggedSea.sourceKind === "calm" && flaggedSea.waveHeight === 0.3);
const staleSea = sea.seaFor({ ...marine, as_of: new Date(seaNow.getTime() - 7 * 60 * 60 * 1000).toISOString() }, "tulum", seaNow, null);
check("sea: older than 6 h falls back to calm", staleSea.sourceKind === "calm" && staleSea.waveHeight === 0.3 && staleSea.stale, JSON.stringify(staleSea));
const absentSea = sea.seaFor(null, "tulum", seaNow, null);
check("sea: absent dataset falls back to calm", absentSea.sourceKind === "calm" && absentSea.waveHeight === 0.3);
const roughSea = sea.seaFor(marine, "tulum", seaNow, "rough");
check("sea: ?sea=rough overrides the row", roughSea.sourceKind === "debug" && roughSea.waveHeight === 2.6 && roughSea.period === 11);
check("sea: compass points", sea.compass(90, "en") === "E" && sea.compass(113, "en") === "ESE" && sea.compass(45, "es") === "NE" && sea.compass(0, "es") === "N", `${sea.compass(90, "en")} ${sea.compass(113, "en")} ${sea.compass(45, "es")}`);
const seaLine = sea.seaText(absentSea, "en");
const seaLineEs = sea.seaText(absentSea, "es");
check("sea: the calm HUD line", seaLine === "Waves 0.3 m · 6 s · from E (90°) · sea 28 °C" && seaLineEs === "Oleaje 0.3 m · 6 s · del E (90°) · mar 28 °C", `${seaLine} / ${seaLineEs}`);
check("sea: the Tulum HUD line", sea.seaText(liveSea, "en") === "Waves 1.54 m · 8.5 s · from ESE (113°) · sea 28.7 °C", sea.seaText(liveSea, "en"));
const lagoonMarine = {
	...marine,
	towns: {
		bacalar: {
			point: { lat: 18.55, lng: -87.87, note: "Bacalar is inland (a lagoon, which no wave model resolves); this is the nearest open Caribbean water, about 40 km east." },
			now: { at: "2026-12-07T06:00:00Z", wave_height_m: 1.64, wave_period_peak_s: 8.7, wave_direction_deg: 103 },
		},
	},
};
const lagoon = sea.seaFor(lagoonMarine, "bacalar", seaNow, null);
check("sea: a lagoon is calm and has no wave line", lagoon.sourceKind === "lagoon" && lagoon.lagoon && lagoon.waveHeight === 0.1 && lagoon.sst === null && sea.seaText(lagoon, "en") === "Lagoon · calm", `${lagoon.sourceKind} ${sea.seaText(lagoon, "en")}`);
const lagoonSst = sea.seaFor({ ...lagoonMarine, towns: { bacalar: { ...lagoonMarine.towns.bacalar, now: { ...lagoonMarine.towns.bacalar.now, sst_c: 28.7 } } } }, "bacalar", seaNow, null);
check("sea: a lagoon temperature is labelled Caribbean", sea.seaText(lagoonSst, "en") === "Lagoon · calm · Caribbean sea 28.7 °C" && sea.seaText(lagoonSst, "es") === "Laguna · en calma · mar Caribe 28.7 °C", sea.seaText(lagoonSst, "en"));

// The instrument: the readout rail and the shareable hash
check("instrument: six readouts, in rail order", instrument.READOUTS.length === 6 && instrument.READOUTS[0] === "waves" && instrument.READOUTS[5] === "fx");
const deep = instrument.parseHash("#maia/waves");
check("instrument: a hash carries a stop and a readout", deep.stop === "maia" && deep.readout === "waves", JSON.stringify(deep));
check("instrument: an unknown readout is dropped, not guessed", instrument.parseHash("#maia/rain").readout === null && instrument.parseHash("#maia/rain").stop === "maia");
check("instrument: the hash round-trips", instrument.formatHash("maia", "waves") === "#maia/waves" && instrument.formatHash("maia", null) === "#maia" && instrument.formatHash(null, "waves") === "");
check("instrument: 1–6 step the rail and stop at the ends", instrument.nextReadout("waves", -1) === null && instrument.nextReadout("fx", 1) === null && instrument.nextReadout("sea", 1) === "sun");
check("instrument: numerals ease to their value", instrument.tickValue(0, 100, 0) === 0 && instrument.tickValue(0, 100, 1) === 100 && instrument.tickValue(0, 100, 0.5) > 50);
check("instrument: a price keeps the rendered grouping", instrument.formatLike(155384, "155,384") === "155,384" && instrument.formatLike(155384, "155.384") === "155.384");
check("instrument: the sea band needs a reading and follows it", instrument.seaBand(null) === null && instrument.seaBand(27) !== instrument.seaBand(30));

let failed = 0;
for (const item of checks) {
	if (!item.ok) failed += 1;
	console.log(`${item.ok ? "ok  " : "FAIL"}  ${item.name}${item.detail ? `  (${item.detail})` : ""}`);
}
console.log(`\n${checks.length} checks, ${failed} failed`);
process.exit(failed ? 1 : 0);
