// Fixture test for how the front reads listing photos, with the real shape the platform stored on
// staging (costa-atlas-824e) for the test-media listings:
//   gallery = [{ image: { id, provider: "local", alt, caption }, caption }]  (manifest order)
//   cover   = gallery[0].image;  data.media is NOT stored.
// The engine writes meta.storageKey into every local image at write time and reads return it as
// stored; the front builds /_emdash/api/media/file/<storageKey> (kit `resolveMedia`: src first, then
// the key). An image with only an id has no address (`/file/<id>` is a 404): it is skipped, and a
// listing with no usable image shows the no-photos state.
// Entries below are copied from the platform's media-test verify-result.json (ids, order), its
// media-map.json (storage keys, mime types) and its fixture manifest (alt, caption, size).
// Read-only: the only network use is GET of image URLs the resolver produces (--offline skips it).
// Needs Node >= 22.18 and esbuild (bundles the front's TypeScript for Node).
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const front = join(here, "..", "front");
const require = createRequire(join(front, "package.json"));
const { build } = require("esbuild");
const work = mkdtempSync(join(tmpdir(), "atlas-listing-media-"));
const entry = join(work, "entry.ts");
writeFileSync(entry, `
export { normalizeListing } from ${JSON.stringify(join(front, "src/designs/atlas/lib/model.ts"))};
export { detailPhotos, buildListingDetail } from ${JSON.stringify(join(front, "src/designs/atlas/lib/listing-detail.ts"))};
export { renderListingDetail } from ${JSON.stringify(join(front, "src/designs/atlas/lib/listing-detail-html.ts"))};
export { copy } from ${JSON.stringify(join(front, "src/designs/atlas/lib/copy.ts"))};
export { resolveMedia, MEDIA_PREFIX } from ${JSON.stringify(join(front, "src/kit/media.ts"))};
`);
const out = join(work, "bundle.mjs");
await build({ entryPoints: [entry], bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error" });
const { normalizeListing, detailPhotos, buildListingDetail, renderListingDetail, copy, resolveMedia, MEDIA_PREFIX } = await import(pathToFileURL(out).href);

let failed = 0;
let total = 0;
const check = (ok, name, detail = "") => {
	total++;
	if (!ok) failed++;
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
};
const offline = process.argv.includes("--offline");
const SITE = "https://costa-atlas-824e.weareheadless.site";

const FIXTURE = {
 "ensamble/en": {
  "rowId": "01MA5GXBFHA2PS10C3BNRT30C2",
  "total": 6,
  "items": [
   {
    "id": "01MA7KK33DMK2DR6J890JZMZHF",
    "storageKey": "01MA7KK2S0ZZ4PV45QS6KJ9SCM.webp",
    "mimeType": "image/webp",
    "alt": "Ensamble — Architectural render of a pool and bedroom area",
    "caption": "Architectural render of a pool and bedroom area",
    "width": 1600,
    "height": 900
   },
   {
    "id": "01MA7KK43K70K27HKK4AZN7W0Q",
    "storageKey": "01MA7KK3S3FKYHBGRVP30WR629.webp",
    "mimeType": "image/webp",
    "alt": "Ensamble — White terraced building exterior with stairs and lush vegetation",
    "caption": "White terraced building exterior with stairs and lush vegetation",
    "width": 1600,
    "height": 900
   },
   {
    "id": "01MA7KK58K6HVK2PFV1NT1JGB5",
    "storageKey": "01MA7KK4Y1XREVA8J5KTHCN0BV.webp",
    "mimeType": "image/webp",
    "alt": "Ensamble — Furnished living room with wooden shelving and television",
    "caption": "Furnished living room with wooden shelving and television",
    "width": 1600,
    "height": 1000
   }
  ]
 },
 "uxul/es": {
  "rowId": "01MA5H777FYCA18PRGEAX0519H",
  "total": 6,
  "items": [
   {
    "id": "01MA7KM0V7HZ7R6G31BG7DQ1CW",
    "storageKey": "01MA7KM0GE45YQFWX8N4HQZ4CH.webp",
    "mimeType": "image/webp",
    "alt": "Uxul — Modern house exterior with pool and lounge chairs",
    "caption": "Modern house exterior with pool and lounge chairs",
    "width": 1600,
    "height": 800
   },
   {
    "id": "01MA7KM1SBHKPA12XTFEQRXPGC",
    "storageKey": "01MA7KM1GK540419AS2S4JX69Y.webp",
    "mimeType": "image/webp",
    "alt": "Uxul — Furnished dining area with wooden table and pendant lights",
    "caption": "Furnished dining area with wooden table and pendant lights",
    "width": 900,
    "height": 1600
   },
   {
    "id": "01MA7KM2WPZBFYKZEHAAZT5PY9",
    "storageKey": "01MA7KM2G384FEQRAT7145NEK9.webp",
    "mimeType": "image/webp",
    "alt": "Uxul — Rendered kitchenette and dining nook with bench seating",
    "caption": "Rendered kitchenette and dining nook with bench seating",
    "width": 1600,
    "height": 1200
   }
  ]
 }
};

const baseRow = (slug) => ({ title: slug, source_id: slug, town: "Tulum", town_slug: "tulum", price_from: 224000, currency: "USD" });
/** The stored shape: only { id, provider, alt, caption } per image, caption again on the row. */
const stored = (slug, entry) => {
	const gallery = entry.items.map((it) => ({ image: { id: it.id, provider: "local", alt: it.alt, caption: it.caption }, caption: it.caption }));
	return { ...baseRow(slug), gallery, cover: gallery[0].image };
};
/** What the engine's loader hands the front: the same image, hydrated with its media row (normalizeMediaValue). */
const hydrated = (slug, entry) => {
	const gallery = entry.items.map((it) => ({
		image: { id: it.id, provider: "local", alt: it.alt, caption: it.caption, width: it.width, height: it.height, mimeType: it.mimeType, meta: { storageKey: it.storageKey } },
		caption: it.caption,
	}));
	return { ...baseRow(slug), gallery, cover: gallery[0].image };
};

const strings = { back: "Back", kicker: "Listing", gallery: "Gallery", noPhotos: "No photos published yet", noPhotosNote: "", overview: "Overview", brief: "Brief", verdict: "Verdict", rating: "Rating", price: "Price", range: "Range", from: "From", priceList: "Price list", freshness: "Freshness", asOf: "As of", updated: "Updated", facts: "Facts", amenities: "Amenities", history: "History", full: "Full", precision: "Precision", photoWord: "Photo", compareAdd: "Add to compare", compareIn: "In compare" };
const detailOf = (slug, photos) => ({ slug, title: slug, summary: [], brief: null, verdict: null, rating: null, price: { display: null, isFrom: false, range: null, source: null, state: "unknown", stateLabel: "Unknown", sheetDate: null, freshnessAsOf: null, updatedAt: null, secondary: null, perArea: null }, facts: [], amenities: [], history: null, photos, hrefs: { back: "/", detail: `/listings/${slug}` } });

for (const [key, entry] of Object.entries(FIXTURE)) {
	const slug = key.split("/")[0];
	const keys = entry.items.map((i) => i.storageKey);

	// ---- an entry with storageKey resolves (the shape the engine stores), data.media ignored
	const withDecoy = { ...hydrated(slug, entry), media: [{ url: "https://decoy.invalid/media.jpg", alt: "decoy", order: 0 }] };
	const listing = normalizeListing(withDecoy, slug, true);
	check(!("media" in listing), `${key}: the model has no media field (data.media is ignored)`);
	const photos = detailPhotos(listing, SITE);
	check(photos.length === entry.items.length && photos.every((p) => !/decoy/.test(`${p.src} ${p.alt}`)), `${key}: photos come from cover + gallery only (the decoy data.media is not used)`, JSON.stringify(photos.map((p) => p.src)));
	check(photos.every((p, i) => decodeURIComponent(p.src).includes(`${MEDIA_PREFIX}${keys[i]}`)), `${key}: an entry with meta.storageKey resolves to /_emdash/api/media/file/<storageKey>`, photos[0]?.src);
	check(photos.map((p) => p.alt).join("|") === entry.items.map((i) => i.alt).join("|"), `${key}: gallery order is the manifest order and alt text is used`, photos.map((p) => p.alt).join("|"));
	check(photos.map((p) => p.caption).join("|") === entry.items.map((i) => i.caption).join("|"), `${key}: captions are used`, photos.map((p) => p.caption).join("|"));
	check(photos.length === entry.items.length && photos[0].alt === entry.items[0].alt, `${key}: cover (= gallery[0].image) is the lead photo and is not shown twice`);
	// The engine's resize keeps the photo's own ratio: any h= it is given is w / the photo's ratio, so cover crops nothing.
	check(photos.every((p, i) => { const u = new URL(decodeURIComponent(p.src), SITE); const w = Number(u.searchParams.get("w")); const h = u.searchParams.get("h"); return w > 0 && (h === null || Math.abs(w / Number(h) - entry.items[i].width / entry.items[i].height) < 0.02); }), `${key}: resized in the photo's own ratio (never cropped or stretched to a fixed shape)`, photos.map((p) => p.src).join(" "));
	check(photos.every((p, i) => p.width === entry.items[i].width && p.height === entry.items[i].height), `${key}: stored sizes keep each photo's real ratio`);
	const html = renderListingDetail(detailOf(slug, photos), strings);
	check(/loading="eager"/.test(html) && !/loading="lazy"/.test(html) && /fetchpriority="high"/.test(html) && html.includes(`alt="${entry.items[0].alt.replace(/&/g, "&amp;")}"`), `${key}: rendered with eager loading, high-priority lead photo and alt text`);

	// ---- an entry with only an id is skipped: gallery of [id-only, keyed, id-only, keyed]
	const mixed = hydrated(slug, entry);
	mixed.gallery = mixed.gallery.map((g, i) => (i % 2 === 0 ? { ...g, image: { id: g.image.id, provider: "local", alt: g.image.alt, caption: g.image.caption } } : g));
	mixed.cover = mixed.gallery[0].image;
	const mixedPhotos = detailPhotos(normalizeListing(mixed, slug, true), SITE);
	const expectedKept = entry.items.filter((_, i) => i % 2 === 1);
	check(mixedPhotos.length === expectedKept.length && mixedPhotos.every((p, i) => decodeURIComponent(p.src).includes(`${MEDIA_PREFIX}${expectedKept[i].storageKey}`)), `${key}: an entry with only an id is skipped, keyed entries keep their order`, JSON.stringify(mixedPhotos.map((p) => p.alt)));
	check(mixedPhotos.every((p) => !p.src.includes(entry.items[0].id) && !p.src.endsWith(`/${entry.items[0].id}`)), `${key}: no URL is ever built from a bare id`);

	// ---- every image lacks storageKey: the honest no-photos state, no <img> at all
	const none = normalizeListing(stored(slug, entry), slug, true);
	const nonePhotos = detailPhotos(none, SITE);
	const noneHtml = renderListingDetail(detailOf(slug, nonePhotos), strings);
	check(nonePhotos.length === 0 && /data-photo-count="0"/.test(noneHtml) && /No photos published yet/.test(noneHtml) && !/<img\b/.test(noneHtml), `${key}: a listing whose images all lack storageKey shows the no-photos state (no image, no broken URL)`, `photos=${nonePhotos.length}`);

	if (!offline && key === "ensamble/en") {
		// ---- read-only GET of the URLs the resolver produces on the staging site
		const direct = `${SITE}${MEDIA_PREFIX}${keys[0]}`;
		const res = await fetch(direct);
		const ct = res.headers.get("content-type") ?? "";
		const buf = Buffer.from(await res.arrayBuffer());
		check(res.status === 200 && ct.startsWith("image/") && buf.length > 1000, `${key}: GET media route URL -> 200 image (${ct}, ${buf.length} bytes)`, `${res.status} ${ct}`);
		const resized = photos[0].src.startsWith("/") ? SITE + photos[0].src : photos[0].src;
		const r2 = await fetch(resized);
		const ct2 = r2.headers.get("content-type") ?? "";
		check(r2.status === 200 && ct2.startsWith("image/"), `${key}: GET the resolver's own src (${resized.slice(0, 60)}...) -> 200 image (${ct2})`, `${r2.status} ${ct2}`);
	}
}

// ============ /listings/<slug> gallery: Photo asks the kit for a width only, so a portrait keeps its ratio
{
	const portrait = { id: "p", provider: "local", meta: { storageKey: "portrait.webp" }, width: 900, height: 1600 };
	const r = resolveMedia(portrait, 1200, undefined, undefined, SITE);
	const u = new URL(decodeURIComponent(r.src), SITE);
	check(u.searchParams.get("w") === "1200" && u.searchParams.get("h") === "2133", "listing page: a portrait cover asked for at width 1200 is resized to 1200x2133 (its own ratio), not the old 1200x750 frame", r.src);
	check(r.width === 1200 && r.height === 2133, "listing page: the kit reports the portrait's native-ratio size (1200x2133)", `${r.width}x${r.height}`);
	const landscape = resolveMedia({ ...portrait, width: 1600, height: 900 }, 1200, undefined, undefined, SITE);
	check(landscape.height === 675, "listing page: a landscape photo keeps 16:9 (1200x675)", String(landscape.height));
}

// ======================================================== extra listing facts (shared schema c85789d)
// bathrooms (shared, halves), lot_area_m2_min/max ("Land"/"Terreno", a range like size),
// financing_plan and unit_types (translatable text, null in ES -> hidden, never English).
const detailFor = (raw, locale, { units = "mxn", translated = locale === "es" } = {}) =>
	buildListingDetail({ listing: normalizeListing({ ...baseRow("sands-tulum"), ...raw }, "sands-tulum", translated), locale, units, fx: null, t: copy(locale), townMedianUsd: null, signals: [], origin: SITE, detailHref: "/listings/sands-tulum", backHref: "/explore" });
const factOf = (detail, key) => detail.facts.find((f) => f.key === key) ?? null;
const NEW_KEYS = ["unit-types", "baths", "land", "financing"];
{
	const none = detailFor({ bathrooms: null, lot_area_m2_min: null, lot_area_m2_max: null, financing_plan: null, unit_types: null }, "en");
	check(NEW_KEYS.every((k) => !factOf(none, k)), "facts: every new field is hidden when null (no empty rows)", JSON.stringify(none.facts.map((f) => f.key)));
	const absent = detailFor({}, "en");
	check(NEW_KEYS.every((k) => !factOf(absent, k)), "facts: fields missing from the row are hidden too");

	const en = detailFor({ bathrooms: 2.5 }, "en");
	check(factOf(en, "baths")?.value === "2.5" && factOf(en, "baths")?.label === "Bathrooms", "facts: bathrooms 2.5 shows as 2.5 (EN)", JSON.stringify(factOf(en, "baths")));
	check(factOf(detailFor({ bathrooms: 3 }, "en"), "baths")?.value === "3", "facts: a whole bathroom count has no decimal (baikal 3)");
	const es = detailFor({ bathrooms: 2.5 }, "es");
	check(factOf(es, "baths")?.label === "Baños" && factOf(es, "baths")?.value === "2.5", "facts: bathrooms in ES keep the half (2.5, the site's number format) under the label Baños", JSON.stringify(factOf(es, "baths")));

	const lot = detailFor({ lot_area_m2_min: 4200, lot_area_m2_max: 9800 }, "en");
	check(factOf(lot, "land")?.label === "Land" && factOf(lot, "land")?.value === "4,200 – 9,800 m²", "facts: lot size is a range labelled Land (EN), like size", JSON.stringify(factOf(lot, "land")));
	const lotEs = detailFor({ lot_area_m2_min: 4200, lot_area_m2_max: 9800 }, "es");
	check(factOf(lotEs, "land")?.label === "Terreno" && /m²/.test(factOf(lotEs, "land")?.value ?? ""), "facts: lot size label is Terreno in ES", JSON.stringify(factOf(lotEs, "land")));
	const lotUsd = detailFor({ lot_area_m2_min: 1000, lot_area_m2_max: 1000 }, "en", { units: "usd" });
	check(factOf(lotUsd, "land")?.value === "10,764 ft²" && factOf(lotUsd, "land")?.note === "1,000 m²", "facts: a single lot value shows once and follows the size unit (ft², with the m² source)", JSON.stringify(factOf(lotUsd, "land")));
	check(!/plot|per unit|por unidad/i.test(JSON.stringify([factOf(lot, "land"), factOf(lotEs, "land")])), "facts: land is never labelled as a per-unit plot");

	const text = detailFor({ financing_plan: "Pagos 30-30-40", unit_types: "1, 2 & 3 Bedroom" }, "en");
	check(factOf(text, "financing")?.value === "Pagos 30-30-40" && factOf(text, "unit-types")?.value === "1, 2 & 3 Bedroom", "facts: financing plan is plain text and unit types is one label, not a list", JSON.stringify([factOf(text, "financing"), factOf(text, "unit-types")]));
	const html = renderListingDetail(text, strings);
	check(/data-fact="financing"/.test(html) && /Pagos 30-30-40/.test(html) && /data-fact="unit-types"/.test(html) && /1, 2 &amp; 3 Bedroom/.test(html), "facts: rendered in the existing facts list, text escaped");

	// ES row with null text: nothing, never the English text
	const esNull = detailFor({ bathrooms: 3, financing_plan: null, unit_types: null }, "es", { translated: true });
	check(!factOf(esNull, "financing") && !factOf(esNull, "unit-types") && factOf(esNull, "baths")?.value === "3", "facts: ES with null financing_plan / unit_types shows nothing for them (bathrooms still shows)");
	// an ES page whose row fell back to the English row (not translated) must not show English text
	const esFallback = detailFor({ financing_plan: "Payments 30-30-40", unit_types: "1, 2 & 3 Bedroom" }, "es", { translated: false });
	check(!factOf(esFallback, "financing") && !factOf(esFallback, "unit-types"), "facts: ES never falls back to the English financing text or unit label");
	const esReal = detailFor({ financing_plan: "Pagos 30-30-40", unit_types: "1, 2 y 3 recámaras" }, "es", { translated: true });
	check(factOf(esReal, "financing")?.value === "Pagos 30-30-40" && factOf(esReal, "unit-types")?.label === "Tipos de unidad", "facts: genuine Spanish text is shown (label Financiamiento / Tipos de unidad)", JSON.stringify(esReal.facts.map((f) => f.label)));
}

console.log(`\n${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
