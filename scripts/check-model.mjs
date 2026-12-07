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

const dir = mkdtempSync(join(tmpdir(), "atlas-model-"));
const out = join(dir, "model.mjs");
execFileSync(
	"/home/admin/costa-atlas-spikes/map3d/node_modules/esbuild/bin/esbuild",
	["front/src/designs/atlas/lib/model.ts", "--bundle", "--format=esm", "--platform=node", `--outfile=${out}`, "--log-level=error"],
	{ cwd: "/home/admin/hp-atlas", stdio: "inherit" },
);
const model = await import(out);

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
check("fresh: amount shown in USD", fresh.state === "fresh" && fresh.display.startsWith("$") && fresh.converted, fresh.display);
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
	maia.basis === "typology" && Math.abs(maia.sourcePerM2 - 72_500) < 0.01 && maiaPerFt2 === "$341" && Math.abs(maia.comparisonPct + 4.76) < 0.05,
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
	kolmena.basis === "typology" && kolmena.sourcePerM2 === 44_000 && model.formatMoney(model.perAreaValue(kolmena.usdPerM2, "usd", marketFx), "USD", "en") === "$207",
	`MXN ${kolmena.sourcePerM2}/m² = $${model.perAreaValue(kolmena.usdPerM2, "usd", marketFx).toFixed(0)}/ft²`,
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

// Photos: the cover is kept once even when the pipeline repeats it, panoramas are out.
const photos = model.listingPhotos(
	model.normalizeListing(
		{
			...raw({}),
			cover: { id: "cover", src: "/cover.jpg", width: 1600, height: 900, alt: "Cover" },
			gallery: [
				{ image: { id: "cover", src: "/cover.jpg", width: 1600, height: 900, alt: "Cover" } },
				{ image: { id: "pano", src: "/pano.jpg", width: 1600, height: 800, alt: "Panoramic view" } },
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

let failed = 0;
for (const item of checks) {
	if (!item.ok) failed += 1;
	console.log(`${item.ok ? "ok  " : "FAIL"}  ${item.name}${item.detail ? `  (${item.detail})` : ""}`);
}
console.log(`\n${checks.length} checks, ${failed} failed`);
process.exit(failed ? 1 : 0);
