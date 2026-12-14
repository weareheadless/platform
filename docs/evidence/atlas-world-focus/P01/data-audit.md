# P01 data audit — asking-price comparison, provenance, precision and coverage

Audit date: 2026-12-14 (UTC). Repository: `/home/admin/hp-atlas-living-light`, branch
`feat/first-light`, HEAD `6b7ad5eaef5f8965268bab32da111be2adae4672`.

Dirty paths observed before this work (left untouched): `docs/ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md`,
`docs/ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md`, `docs/art-direction/PLAN.md`; untracked
`docs/ATLAS_WORLD_AND_DASHBOARD_PLAN.md`, `docs/art-direction/concepts/atlas-focus-unfolded.png`,
`docs/evidence/atlas-world-focus/` (P00 evidence). Available references: the approved Unfolded
PNG exists locally; P00's `refs-sha256.txt` records its SHA-256
`dc04adbccca6a6d0a9f65060e40b0c207a56f23c33f773b00876fd17217a9d1f`. The PNG is composition
reference only, never a data source.

Catalogue source: published content on
`https://wh-test-adapter-emdash.weareheadless.site`, read read-only through the content API
with the existing pipeline token file
`/home/admin/.config/costa-atlas/emdash-wh-test-adapter-emdash.token` (token value not
recorded). The same content is read by the local front (`WH_DEV_SITE`/`WH_DEV_TOKEN`). No
browser was launched; SSR was inspected with a read-only `curl` against the already-running
local dev origin on port 4348. No row, asset, site, deployment or configuration was changed.

## 1. Source chain: row → Bundle/Listing → PlaceFacts/explorerCity → SSR

| Stage | Owner / file | What it carries | What it drops or changes |
| --- | --- | --- | --- |
| Raw EmDash row (`listings`) | content API / `data.ts` | `title`, `summary`, `source_id`, `town`, `town_slug`, `lat`, `lng`, `price_from`, `price_to`, `currency`, `price_sheet_date`, `size_m2_min`, `size_m2_max`, `bedrooms_min/max`, `property_types`, `delivery_status`, `delivery_date`, `developer`, `freshness`, `freshness_as_of`, `price_per_sqm`, `amenities`, `pois`, `cover`, `gallery`, `construction`, `updated_from_source_at` (plus optional `total_units`, `brief`, `rating`, `verdict`, `memo`) | Published rows only; 286 rows in each locale (572 rows total). |
| `Bundle` | `lib/data.ts` | `locale`, `listings[]`, `places[]`, `signals[]`, `datasets` Map, `translatedListings`, `readAt` | Reads both `en` and locale rows (up to 8 × 100 rows per collection) and merges by `source_id ?? slug`; the localized row's prose wins, facts are identical across locales. FX/datasets are read in `en` only. |
| `Listing` | `lib/model.ts` `normalizeListing` | `slug`, `sourceId`, `title`, `summary`, `town`, `townSlug`, `neighbourhood`, `lat`, `lng`, `priceFrom`, `priceTo`, `currency`, `priceSheetDate`, `sizeMin`, `sizeMax`, `bedsMin/Max`, `types`, `delivery`, `deliveryDate`, `developer`, `freshness`, `freshnessAsOf`, `pricePerSqm`, `amenities`, `gallery`, `construction`, `cover`, `memo`, `verdict`, `rating`, `updatedAt`, `pois`, `translated` | `freshness` becomes `"unknown"` whenever `price_from` is absent (`state = price === null ? "unknown" : freshnessOf(raw.freshness)`), so the 13 no-price rows lose their raw fresh/stale/expired label. `priceFrom/priceTo/size/coords` become `null` for missing/non-finite values. Media is reduced to usable images. |
| `PlaceFacts` | `places[].facts` (`model.ts` type; pipeline writes it) | `town`, `town_slug`, `listings`, `priced`, `price_from_usd {min, median, p25, p75, n, missing, missing_reasons, fx_as_of, source_currency_mix}`, `price_per_sqm_usd`, `delivery_mix`, `freshness`, `price_change`, `new_this_week`, `changed_this_week`, `bounds`, `centroid`, `as_of`, `version: "place-facts-v1"` | Pipeline snapshot only; 14 town records, no region or neighbourhood facts; snapshot date differs from current rows and FX dataset. |
| `ExplorerCard` / `ExplorerCity` | `lib/explorer.ts` `cardOf`, `cityOf`, `explorerCity` | Card: `slug`, `name`, `town`, `townSlug`, `href`, `price` (formatted display), `priceAmount`, `priceCurrency`, `currency`, `state`, `delivery`, `hood`, `hoodLabel`, `lng`, `lat`, `hero`, `plan`, `beach`, `cenote`, `beachPoint`, `cenotePoint`, `pois`, `nearby`; City: `slug`, `name`, `count`, `center`, `bounds`, `hoods[{key,label,count}]`, `cards` | Card has no raw source currency, raw source price, `priceSheetDate`, `sourceId`, raw neighbourhood, or `isFrom`. `priceAmount` is already converted with the current FX/units (or null for expired/unknown); `state` is the price view state. |
| SSR workspace payload | `pages/Explore.astro` + `components/Workspace.astro` (`<script type="application/json" data-workspace-data>`) | `locale`, `units`, `fx` (as-of string only), `city`, `hood`, `homeHref`, `selected`, `cards[]` (the fields below), `bounds`, `center`, `frameNote`, `hoodPoints`, `hoods`, `poiUrl`, `poiAttribution`, `poiAsOf`, `cardsScope`, `strings` | No aggregate beyond `hoodSummaries` (`count`, `mapped`, `priced`, `centroid`, `bounds`, `range` min/max in one currency if ≥3). No median/domain/missing reasons per scope, no region benchmark, no raw price fields, no precision, no `isFrom`. When `?hood=` is active, `cards` is only that hood's rows (`cardsScope: "hood"`), not the city or regional population. |

Observed SSR on 2026-12-14 for `/explore?city=tulum` (English, USD): HTML 681,357 bytes;
`data-workspace-data` JSON 189,188 bytes; 145 cards, 14 hoods, 13 hood points. The JSON's
top-level keys are exactly `locale, units, fx, city, hood, homeHref, selected, cards, bounds,
center, frameNote, hoodPoints, hoods, poiUrl, poiAttribution, poiAsOf, cardsScope, strings`.
Card keys are `slug, name, hood, hoodKey, town, price, priceAmount, priceCurrency, state,
stateNote, lng, lat, href, developer, perSqm, secondary, facts, nearby, photo`.

## 2. Field audit across the whole published catalogue

Counts below are the deduplicated English catalogue (286 published listings); Spanish adds the
same 286 translated rows. `merge` keyed by `source_id ?? slug` produced 286 unique canonical
rows: 286 unique `source_id`, 286 unique `slug`, 286 translation groups, 286/286 English rows
paired with a Spanish row, and 0 differing fact fields between the pair (`town_slug`,
`price_from`, `price_to`, `currency`, `price_sheet_date`, `lat`, `lng`, `neighbourhood`,
`freshness`, sizes and delivery status identical). Prose differs (summary translated; titles
are proper names). There are no duplicate `source_id` rows in the real catalogue; the model
still deduplicates by `source_id ?? slug` for fixture/content-safety.

### 2.1 Listing fields, units and null/missing rates

| Field (row → `Listing`) | Unit / meaning | Present / 286 | Missing rate | Notes / distribution |
| --- | --- | ---: | ---: | --- |
| `source_id` → `sourceId` | catalogue canonical id | 286 | 0.0% | Unique; identity for translation collapse and subject lookup. |
| `title`, `summary` | localized prose | 286 | 0.0% | Titles are proper names; summaries differ by locale. |
| `town`, `town_slug` | destination label / slug | 286 | 0.0% | 14 towns, all `town_slug` values match a published `places` record. |
| `neighbourhood` | raw source neighbourhood string | 177 | 38.1% (109) | 68 distinct raw non-empty strings; lexical `hoodKey` leaves 116 assigned to 49 town+keys (see §4). |
| `price_from` → `priceFrom` | starting ask, source currency | 273 | 4.5% (13) | All present values are finite and > 0; no zero, negative or NaN in this catalogue. 103 of the 273 are on expired rows and are withheld by the front's price state. |
| `price_to` → `priceTo` | upper ask in range, source currency | 273 | 4.5% (13) | Present iff `price_from` present; 201 rows `price_to > price_from` (range / "From"), 85 equal, 0 less. |
| `currency` | ISO code, source currency | 273 | 4.5% (13) | MXN 202 (70.6% of all rows; 74.0% of priced), USD 71 (24.8%; 26.0%); missing on exactly the 13 unpriced rows. No CAD/EUR listings. |
| `price_sheet_date` → `priceSheetDate` | ISO 8601 timestamp of source price list | 273 | 4.5% (13) | Full timestamps with ms (`2026-12-04T22:40:53.075Z` latest, `2019-06-24T15:43:02.000Z` oldest); 273 distinct values; years 2019:1, 2022:2, 2023:8, 2024:31, 2025:72, 2026:159. |
| `freshness` | raw price state | 286 | 0.0% | Raw: fresh 98 (34.3%), stale 83 (29.0%), expired 105 (36.7%). After `normalizeListing`: fresh 93, stale 77, expired 103, unknown 13 (unknown = no price). Eligibility for the comparison is fresh + stale with a valid price: 170 rows. |
| `freshness_as_of` → `freshnessAsOf` | source date (midnight UTC) | 286 | 0.0% | Range `2020-08-06` to `2026-12-04`; fresh rows range `2026-09-08`…`2026-12-04`; stale rows `2025-12-07`…`2026-09-03`. |
| `updated_from_source_at` → `updatedAt` | pipeline/source timestamp | 286 | 0.0% | Same observed range `2020-08-06`…`2026-12-04`. |
| `lat`, `lng` → `lat`, `lng` | WGS84 decimal degrees | 241 | 15.7% (45) | Both missing together (0 partial rows). Ranges: lat 18.6176468…21.5152217, lng -88.4315569…-86.7322705. See §5 precision. |
| `size_m2_min`, `size_m2_max` | square metres | 208 | 27.3% (78) | Always present/missing together; 0 bad values; 33 equal, 175 ranges; not price per area. Display converts to ft² for USD units via `formatArea`. |
| `bedrooms_min/max` | count | 239 | 16.4% (47) | Not a focus benchmark field. |
| `cover`, `gallery` | media object / array | 285 | 0.3% (1) | 285/286 have a usable cover/photo with width/height; one row has no cover/gallery. Gallery rows are `{image}` objects; media carries id/provider/filename/mimeType/width/height/alt/caption/meta.storageKey. |
| `price_per_sqm` → `pricePerSqm` | source per-area quote | 269 | 5.9% (17) | A different measure (§10.1): `price_per_sqm_usd`/`listingPerArea` are not used in the asking-price benchmark. |
| `developer` | source developer | 122 | 57.3% (164) | Optional; not a focus metric. |
| `pois` | per-listing POI metrics | 241 | 15.7% (45) | Not a focus metric. |
| `amenities` | string list | 284 | 0.7% (2) | Not a focus metric. |
| `total_units`, `brief`, `construction`, `rating`, `verdict`, `memo` | pipeline extras | 92 / 60 / 62 / 60 / 48 / 25 present | — | Not used by the focus model; no ratings/verdicts are exposed. |

### 2.2 Currency and FX

The `fx` dataset (read in canonical `en`) at audit time:

| Field | Value |
| --- | --- |
| `base` | `USD` |
| `rates` | `MXN: 19.8474`, `CAD: 1.4374`, `EUR: 0.9269` |
| `as_of` | `2026-12-14T11:15:06.990192+00:00` (≈9.5 hours old at audit time) |
| `stale` flag / `fxOf().fresh` | `false` / `true` (younger than `FX_MAX_AGE_MS` = 48 h) |
| `source` | `v6.exchangerate-api.com` |
| `series` / `change` | 8 points each for MXN/CAD/EUR; not used in the focus snapshot |

Current eligible rows: 170 = 135 MXN + 35 USD. With no usable FX snapshot (missing or stale),
USD rows still convert without a rate and 135 MXN rows become `no_fx`; the model does not
assume parity and falls back the display axis to USD (`displayUsd` + `formatMoneyHonest`), so
currencies are never mixed on one axis. `PlaceFacts.price_from_usd.fx_as_of` is
`2026-12-06T22:37:52.044394` for every town — a different snapshot from the live `fx`
dataset.

### 2.3 Row semantics and labelling

A `listings` row is a published development/listing entry (developer, delivery status,
`price_from`…`price_to` range, `size_m2_min`…`size_m2_max`, multiple typologies/units), not an
individual unit and not necessarily an individual home. `price_from` is the published
**starting ask** of its listed range; 201/273 priced rows have a range (`price_to >
price_from`), so "From" applies, and 85 are a single stated ask. Counts in the focus model are
therefore labelled **listings / listados** (published listings with a price vs total
listings), never units, and the metric is `published-starting-ask`, not price per m²,
transaction price or estimated value.

## 3. Complete-population coverage and denominators

### 3.1 Is complete aggregation possible?

From the server `Bundle`, yes: `all()` pages up to 8 × 100 = 800 rows; the site publishes 286
listings per locale, so all 286 canonical rows are present in the server bundle (14 towns, 0
unassigned `town_slug`, 45 unlocated rows and 170 rows without a canonical neighbourhood are
still in the bundle). Aggregation over the whole published population is therefore possible
server-side without a browser-wide fetch or a viewport/paginated subset.

From the current SSR payload alone, **no**: `explorerCity` builds one city's cards and the
serialized `cards` array may be hood-filtered; the payload has no region benchmark, no
neighbourhood medians, no raw source price/currency/date/isFrom/precision, and no missing
reasons. P03 must extend the compact server payload or compute from the server Bundle (see
§6 and §8).

### 3.2 Eligibility rule implemented in `focus-metrics.ts`

One row is counted in `total` when it is in the deduplicated filtered published inventory and
matches the scope; `total` includes unlocated rows and rows without a neighbourhood. A row is
`priced` only when:

1. raw/normalized price state is not `expired` (withdrawn prices are not a published ask);
2. `priceFrom` is a finite positive number;
3. `currency` is stated;
4. `freshness` is `fresh` or `stale` (raw `fresh`/`stale`; normalized rows with no price are
   `unknown`);
5. conversion to USD succeeds using one compatible fresh FX snapshot: USD needs no rate,
   other currencies need a fresh rate (`convert`; never parity).

Every non-priced row gets exactly one reason: `no_price`, `expired`, `unknown_freshness`,
`invalid_price`, `no_currency`, `no_fx`, `unconvertible_currency`. Invariants required and
tested: `0 ≤ priced ≤ total` and `sum(missing) = total − priced`. `medianUsd` is the numeric
median over the converted eligible rows (even counts average the central pair); no median of
medians. `asOf` is the latest `priceSheetDate` among the eligible priced rows (source list
date of the sample), `null` when none; it is not an "updated" or trend date.

### 3.3 Region and town results (current live catalogue, FX 2026-12-14)

Region (all 14 towns, including unlocated and neighbourhood-unassigned rows):

| Scope key | total | priced | medianUsd | missing (model reasons) | asOf |
| --- | ---: | ---: | ---: | --- | --- |
| `region` | 286 | 170 | 176,600.85 | `no_price: 13`, `expired: 103`, all other reasons 0 | 2026-12-04T22:40:53.075Z |

Per-town comparison against pipeline `PlaceFacts` (medians shown to 2 decimals; the model
keeps unrounded values):

| Town `town_slug` | total | price present | eligible (model priced) | model missing (`no_price` / `expired`) | PlaceFacts `listings` / `priced` | PlaceFacts `median` USD | model `medianUsd` |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| tulum | 145 | 138 | 66 | 7 / 72 | 145 / 66 | 168,239.76 | 167,550.61 |
| playa-del-carmen | 101 | 97 | 74 | 4 / 23 | 101 / 75 | 161,257.83 | 160,913.73 |
| puerto-morelos | 9 | 9 | 9 | 0 / 0 | 9 / 9 | 210,839.72 | 209,976.07 |
| cancun | 8 | 8 | 7 | 0 / 1 | 8 / 7 | 560,902.76 | 558,605.16 |
| tulum-country | 4 | 4 | 2 | 0 / 2 | 4 / 2 | 418,651.70 | 417,711.21 |
| tankah | 4 | 4 | 3 | 0 / 1 | 4 / 3 | 595,000.00 | 595,000.00 |
| cozumel | 4 | 4 | 3 | 0 / 1 | 4 / 3 | 253,211.31 | 252,174.09 |
| bacalar | 4 | 4 | 3 | 0 / 1 | 4 / 3 | 310,000.00 | 310,000.00 |
| puerto-aventuras | 2 | 1 | 1 | 1 / 0 | 2 / 1 | 199,837.09 | 199,018.51 |
| chemuyil | 1 | 1 | 1 | 0 / 0 | 1 / 1 | 171,632.24 | 170,929.19 |
| isla-mujeres | 1 | 1 | 1 | 0 / 0 | 1 / 1 | 1,687,218.00 | 1,687,218.00 |
| soliman | 1 | 1 | 0 | 0 / 1 | 1 / 0 | null | null |
| holbox | 1 | 0 | 0 | 1 / 0 | 1 / 0 | null | null |
| mahahual | 1 | 1 | 0 | 0 / 1 | 1 / 0 | null | null |
| **Total** | **286** | **273** | **170** | **13 / 103** | **286 / 171** | — | — |

**PlaceFacts cannot be reused as the focus median.** `PlaceFacts` sums to `priced: 171`
whereas the current rows yield `170`; the sole count mismatch is Playa del Carmen
(`facts.priced: 75`, model `74`; `facts.source_currency_mix` MXN 66/USD 9 vs current eligible
MXN 65/USD 9), consistent with one row moving to expired after the pipeline snapshot. Every
town has `facts.as_of: 2026-12-05T22:04:48.655325+00:00`,
`price_from_usd.fx_as_of: 2026-12-06T22:37:52.044394`, while the live `fx.as_of` is
`2026-12-14T11:15:06.990192+00:00`; medians differ by the rate snapshot too. `PlaceFacts`'
`missing_reasons` also has different names/counts: `no_price` is always 0 in all 14 records;
`withheld_freshness` (sum 104) counts raw expired rows including the 2 with no price;
`withheld_price_review` (sum 11) counts raw fresh/stale rows with no price;
`unconvertible_currency` is 0; `facts.missing` sums to 115 = 286 − 171. Per §10.3 rule 3,
the focus model computes medians once over the complete eligible rows with one fresh FX
snapshot and records `fxAsOf`; if the pipeline later wants its medians reused, it must first
prove identical population, filtering, units and FX provenance.

## 4. Scope coverage, keys and redacted examples

### 4.1 Scope keys and membership

- Region: key `region`; all filtered deduplicated rows (including unlocated and
  neighbourhood-unassigned rows), label from caller/copy (default "The coast / La costa").
- City: key `city:<townSlug>`; rows whose `town_slug` equals that slug. Rows with empty or
  unknown town count only at region. All 14 published town slugs match `places`.
- Neighbourhood: key `hood:<townSlug>:<hoodKey>`; rows in that town whose lexical
  `hoodKey(neighbourhood, town)` equals the canonical key. The town is always in the key
  because shared names exist across towns in the real catalogue: `aldea zama` in
  `tulum` and `cozumel`, `centro` in `playa-del-carmen` and `holbox`, `tankah bay` in
  `tulum` and `tankah`. Within-town collisions are lexical only (`Region 15`, `Región 15`,
  `Region 15, Tulum`, `Región 15 (Tulum)`, `Región 15, Tulum` collapse; `Holistika`,
  `Holistika Tulum`, `Holistika, Tulum` collapse; etc.). Unmerged spelling variants such as
  `5a Avenida` / `5ta Avenida` / `5th Avenue`, `Mirador` / `El Mirador`, `Zazil Ha` /
  `Zazil-ha`, and `Centro Urbano` vs `Centro` remain distinct; the model never invents
  aliases. A label that is only the town (`Tulum`, `Cancún`, `Playa del Carmen`, etc.) or
  blank yields no neighbourhood key.
- Coverage of canonical neighbourhoods: 116/286 rows (40.6%) map to 49 `town+hood` keys;
  170/286 (59.4%) have no canonical hood (109 empty/absent raw neighbourhood + 61 raw labels
  that reduce to blank/town-only) and count at city/region only. There are 49 hood
  benchmarks: 38 have a median, 27 of those are one-observation samples and 11 are unpriced.
- Existing `hoodSummaries` in SSR is a different object: `count`/`mapped`/`priced` plus a
  min–max `range` only with ≥3 current prices in one display currency; it has no median,
  no missing-reason totals and no population-level FX/provenance date.

### 4.2 Redacted examples (one per scope)

Values are real from the audit snapshot; identifiers and coordinates are redacted.

**Region** (redacted contributing row and derived aggregate): a row in an unnamed town with
`{sourceId:"<redacted>", townSlug:"<redacted>", neighbourhood:"<redacted>",
priceFrom:2887500, priceTo:2887500, currency:"MXN", priceSheetDate:"2026-09-17T22:55:48.864Z",
freshness:"fresh", lat:<present, 7dp>, lng:<present, 7dp>, size_m2_min/max:29/29}` converts
to `askUsd: 145,485.05`; region aggregate is `total: 286, priced: 170, medianUsd:
176,600.85, missing: {no_price:13, expired:103}, asOf: "2026-12-04T22:40:53.075Z"`. Region
has no `PlaceFacts` record in the catalogue; the value is computed from the full bundle.

**City** (redacted Tulum `PlaceFacts`): `{townSlug:"tulum", facts.listings:145,
facts.priced:66, facts.price_from_usd:{n:66, median:168239.76, missing:79,
missing_reasons:{no_price:0, withheld_freshness:74, withheld_price_review:5,
unconvertible_currency:0}, fx_as_of:"2026-12-06T22:37:52.044394",
source_currency_mix:{MXN:52, USD:14}}, facts.as_of:"2026-12-05T22:04:48.655325+00:00",
facts.version:"place-facts-v1", facts.centroid:{lat:<redacted>, lng:<redacted>}}`. Computed
model at current FX: `total:145, priced:66, medianUsd:167550.61, missing:{no_price:7,
expired:72}, asOf:"2026-11-25T20:19:22.808Z"`. City SSR has 145 cards, 14 hoods; note
`facts.listings` matches bundle total but `facts.priced/median` are the older snapshot.

**Neighbourhood** (redacted `Aldea Zama` in Tulum): key `hood:tulum:aldea zama`,
`total:22, mapped:17, priced:10, medianUsd:230607.03, missing:{no_price:0, expired:12},
asOf:"2026-11-19T02:01:29.216Z"`. Existing SSR hood summary: `count:22, mapped:17,
priced:10, range:{min:102037.66, max:327498.82, currency:"USD", n:10}`; no median/missing
reasons in SSR. Example redacted row in this hood: `{sourceId:"<redacted>", townSlug:"tulum",
neighbourhood:"Aldea Zama", priceFrom:2887500, priceTo:2887500, currency:"MXN",
priceSheetDate:"2026-09-17T22:55:48.864Z", freshness:"fresh", size_m2_min/max:29/29,
bedrooms_min/max:1/2, lat:<present,7dp>, lng:<present,7dp>, cover:{provider:"local",
width:1600, height:902}}`.

**Home** (redacted selected subject, same example row): `{slug:"<redacted>",
sourceId:"<redacted>", askUsd:145485.05, isFrom:false, precision:"unknown",
areaKey:"hood:tulum:aldea zama", photoKey:"<media-id-redacted>", priceSheetDate:
"2026-09-17T22:55:48.864Z", sizeMin/Max:29/29, bedsMin/Max:1/2, freshness:"fresh"}`;
`focusDelta(askUsd, neighbourhood medianUsd)` = `-36.9% below neighbourhood median`. The
concept PNG shows -33.8% / $219,876 for this place at a different reference snapshot;
the concept is not a data source and those figures are not contract values. An expired home
yields `askUsd:null` (reason `expired`), never zero; a row with no photo yields
`photoKey:null`.

## 5. Location precision

The catalogue has `lat` and `lng` only: 241/286 rows (84.3%) have both, 45/286 (15.7%) have
neither, and 0 have one without the other. Decimal place counts vary (lat 4–7 digits, lng
4–14 digits; lat 212 at 7dp, 24 at 6dp, 3 at 5dp, 2 at 4dp; lng 202 at 7dp, 28 at 6dp, 9 at
14dp, 2 at 4dp), but decimal count is not precision evidence. No precision/confidence/source
field exists in the raw listing row, `PlaceFacts`, `ExplorerCard`, the SSR payload or the
current code. `hoodKey` gives area membership for 116 rows; 170 rows have no canonical
neighbourhood. Per §10.1/§3 the focus subject therefore defaults to `precision:"unknown"` for
every real row; `FocusListing.locationPrecision` is reserved for a future authoritative
source and is never inferred. P02/P03 must frame/label unknown/approximate locations and omit
an exact rooftop connector until that source exists. Unlocated rows remain in price totals
and medians (a price without coordinates is still a published asking price).

## 6. SSR payload trace and gaps

`Workspace.astro` serializes `workspace` into `<script type="application/json"
data-workspace-data>`: `cards` are `ExplorerCard`-derived display records (see §1). Example
redacted expired card: `{slug:"<redacted>", name:"<redacted>", hood:null, hoodKey:null,
town:"Tulum", price:"Status unknown", priceAmount:null, priceCurrency:null,
state:"expired", stateNote:"Expired", lng:<present>, lat:<present>, href:"<redacted>",
developer:"<redacted>", perSqm:"$247", secondary:"Last seen MXN 2,738,000 · 1 Dec 2025",
facts:[{label:"Size",value:"2,241 ft²"},{label:"Bedrooms",value:"1"},
{label:"Delivery",value:"Ready now"}], nearby:8, photo:"<redacted-url>"}`. For a fresh/stale
MXN row, `price`/`priceAmount`/`priceCurrency` are already converted to the units toggle
(or left in source currency with an honest code when FX is stale/absent).

Consequences for P03:

- Raw `priceFrom`, `priceTo` (`isFrom`), source `currency`, `priceSheetDate`, `sourceId`,
  neighbourhood key/raw name and location precision are absent from the serialized card;
  the model needs them from `Listing` on the server (or a compact extension to the payload).
- `cards` is hood-filtered when a hood is open; it must never be used as the city/region
  denominator. Use the full `Bundle` or server-computed benchmarks.
- No region/city/hood median, missing reasons, FX as-of, populationKey or domainUsd exists
  in the payload today. The pure model in `front/src/designs/atlas/lib/focus-metrics.ts` can
  build these from `Bundle.listings` + `fxOf(datasets.get("fx"))` without a new store or
  browser-wide fetch. SSR and hydration must render the same initial text, widths and order.
- `PlaceFacts.price_per_sqm_usd` / `listingPerArea` remain separate labelled measures, never
  mixed into this axis.

## 7. Entitlement to use data and assets

- Data read here is published public catalogue content from the site's own content contract
  v2 through an existing read-only pipeline token; no unpublished/draft rows, private
  coordinates or operator data were accessed or will be serialized. Examples in this audit
  are redacted. No upload, deployment, schema write, content write or production change was
  performed.
- Listing photographs/renders are the site's published media records (provider `local` in
  the sample; served through the existing media resolver). 285/286 rows have usable media;
  one row has none and must use the stable placeholder. No new images or assets were
  generated or downloaded; the reference Unfolded PNG is a local concept reference with P00
  checksum, not a data or asset source.
- Map/world attribution and licences are unchanged and must remain visible: OpenStreetMap
  contributors (ODbL), Overture Maps Foundation (CDLA-Permissive-2.0; Google Open Buildings
  CC BY 4.0, Microsoft ML Buildings ODbL), Foursquare Open Source Places (Apache-2.0), ESA
  WorldCover (CC BY 4.0), INEGI roof-palette required source line, and WRI/Meta High
  Resolution Canopy Height Maps (CC BY 4.0). Google/Esri/Mapbox/Nearmap/Maxar imagery must
  not be cached, traced or used; no scraping or runtime inference.
- The concept/reference's "282 updates / 129 price updates" correspond numerically to the
  catalogue's 282 published `signals` rows (129 category `price`, at range
  2026-11-06…2026-12-06), but signals are not part of `published-starting-ask`, have no
  audited trend window here, and must not be presented as an "updates" metric or trend in the
  focus snapshot. `PlaceFacts.new_this_week` / `changed_this_week` and `price_change` are
  similarly not this metric.

## 8. Data dependencies and obligations for P02/P03

1. **Compute the focus benchmark server-side** from the complete deduplicated published
   `Bundle` (`286` rows), not from SSR hood-filtered cards or a viewport/paginated subset.
   Do not reuse `PlaceFacts.price_from_usd.median`: its snapshot is older, population differs
   by one row, FX provenance differs, and its missing taxonomy differs. Extend the compact
   SSR payload with `FocusSnapshot`/`FocusSubject` fields or compute them before render.
2. **One FX snapshot:** use a fresh `Fx` from `fxOf(datasets.get("fx"))` for every row;
   record `fxAsOf` (null when stale/absent) and `populationKey` (invalidates on data, filter,
   metric, FX, locale/units and label-input changes); keep navigation `revision` separate
   from `populationKey`. No browser-wide fetch, no second store.
3. **Denominators and labels:** `total` includes all published rows in scope (including
   unlocated/unassigned rows); show `priced / total`, missing reasons, one-observation flag,
   source list date (`asOf` is latest priced `priceSheetDate`, not an update date), exclusions
   (`expired` withdrawn; missing/unconvertible rows), and "From" where `priceTo !== priceFrom`.
   Use **listings/listados** counts, not homes/units. Mark unavailable/0-priced scopes as
   unavailable with the reason; never zero.
4. **Scope keys:** use `hood:<townSlug>:<hoodKey>` and the shared lexical `hoodKey` rule
   (extracted to `lib/hood-key.ts` and re-exported by `explorer.ts`); do not merge shared
   names across towns or invent aliases. Unassigned rows count at higher scopes only.
5. **Precision:** all real rows have `precision:"unknown"`; do not infer exact location from
   coordinates or decimals. Label approximate/unknown locations; no rooftop connector until
   an authoritative precision source is added to the catalogue.
6. **Axis domain:** zero-based common domain ending at the smallest `1/2/5 × 10ⁿ` tick
   strictly above the largest visible eligible sibling ask or visible benchmark median.
   Pass only the visible benchmark scopes plus visible sibling asks via `domainValues`; the
   model default of all 64 scopes includes the Holistika outlier median (≈USD 5.285M) and
   would produce a 10M domain for Tulum. Keep the domain stable across sibling homes, label
   outliers rather than clipping, keep coincident values coincident (no invented separation),
   and reformat the whole scale with `displayUsd`/`formatMoneyHonest` on currency toggle;
   never put mixed currencies on one axis.
7. **Delta:** `100 × (askUsd / neighbourhoodMedianUsd − 1)` on unrounded values, one
   decimal, no negative zero, no delta without a positive denominator or ask; explain
   "below/above/at neighbourhood median", never "discount" or expected return. One-observation
   neighbourhood comparisons must carry the single-observation label.
8. **Dates/trends:** show source price-list dates and FX as-of only; no trends, "updates",
   freshness claims or forecasts without a separate audited feed/time window. Do not hardcode
   the concept PNG's figures or the PlaceFacts medians.

## 9. Verification commands (run 2026-12-14)

```bash
node scripts/test-atlas-focus.mjs
node scripts/test-atlas-workspace-state.mjs
node scripts/test-atlas-discovery-state.mjs
node scripts/test-atlas-discovery-view.mjs
node scripts/test-atlas-arrival.mjs
node scripts/test-atlas-journey.mjs
```

All passed; the focus test covers the §10 fixtures: 4/5 median 250, sibling `[1000]` combined
median 300 (not 625), even medians, 0/N and 0/0, no FX/stale FX and currency fallback,
duplicate translations, shared hood names across towns, missing geography, extremes/domain,
equality/negative zero, unknown precision, filtered-out selected home, stale revision/filter
snapshots and EN/ES labels.
