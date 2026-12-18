# Frozen staging seed — content-v2 projection (18 Dec 2026)

Read-only frozen export of the local content-v2 projection used for the W1–W3
Atlas proofs. It is a **seed snapshot for staging**, not live source data and
not a deployment. The original projection lived in the scratch cache
`/home/admin/.cache/opencode-tmp/atlas-content-mirror/`; this directory is the
durable copy.

## Files

| File | What it is | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| `mirror.json` | Exact frozen copy of the projection snapshot served by the local `:4390` read-only server (upstream REST rows, collection `listings`/`places`/`signals`/`fx`/`poi`/`marine`) | 1,764,924 | `df7bfddc6d6bd88e1ab1573b8a2fe89704d8cd0cfff9924b2d1e8d105764a830` |
| `content-v2.json` | Content-v2-shaped projection normalised from `mirror.json` with `front/scripts/atlas-dev/projection-v2.mjs`: published envelopes `{ id, slug, locale, translationGroup, data }`, site locales EN/ES, and `fx` republished as the `datasets` row with envelope slug `fx` | 2,432,155 | `4ac7061eba1a48df75ac9be5de28c9f1dea9ad5a970b2f78953ebdb571474f23` |
| `provenance.json` | Machine-readable source paths, timestamps, hashes, counts and FX details | — | — |

## Provenance

- **Source catalog:** `/MCP/data/mcp_catalog.db` (read-only; never edited). The
  projection was built at 2026-12-18T10:04Z from a read-only SQLite backup copy
  of it (584,605,696 bytes, SHA-256
  `6893087427fd50259f83b50f290ef6928602cb68a70ae0c71e71a2077dd19cf9`).
  The live catalog is mutable and had a different hash when this export was
  written; `provenance.json` records both and the frozen seed is not re-read
  from the live catalog.
- **Native prose report:**
  `/home/admin/cp-es/ops/reports/native-prose-286-v6-2026-12-07.json`
  (4,424,733 bytes, SHA-256
  `6d025a6caf713b0b93998fc71785f00feb9912cc428c5f7efc65807337177837`);
  its EN/ES written prose was loaded into the backup copy's `localized_prose`
  table before the projection ran.
- **Projection:** the existing deterministic pipeline
  `/home/admin/cp-adapter/mcp/scripts/publish_emdash.py` +
  `mcp_server/emdash_site.py` (`plan_listings`, `plan_places`, `plan_signals`,
  `plan_fx`, `plan_poi_layers`, `plan_marine`), restricted to the 286 listing
  slugs in `front/src/designs/atlas/lib/plate-index.json` (the live catalog
  held 300 published at projection time). No synthetic listings were added.
- **Projection timestamp:** `builtAt` = `2026-12-18T15:04:47Z`.
- **Export timestamp:** `2026-12-18T20:30:23Z`. Files are frozen read-only
  copies; do not regenerate them in place from live sources.

## Shape (`content-v2.json`)

- `schema`: `atlas-staging-seed/content-v2/1`; `builtAt`/`source` as above;
  `site`: `{ "locales": ["en", "es"], "defaultLocale": "en" }`.
- **Listings — 286 EN + 286 ES rows (572 total).** Every row is an envelope
  `{ id, slug, locale, translationGroup, data }`. EN and ES variants share the
  listing `slug` (also `data.source_id`, the catalogue's dev_slug) and are
  paired by `translationGroup` = `projection:listings:<slug>`. Fields include
  title, town/town_slug, coordinates (`lat`/`lng`, null when unlocated),
  price_from/price_to/currency/price_sheet_date, size_m2_min/max,
  bedrooms_min/max, property_types, delivery_status/date, total_units,
  freshness/freshness_as_of, price_per_sqm, amenities, summary (plus localized
  brief/verdict/rating/memo where published).
- **Places — 14 EN rows, 0 ES rows (14 total).** Town-level place facts
  (`title`, `summary`, `town_slug`, `facts`, `bounds`); the front falls back to
  the EN row for Spanish facts/labels.
- **Signals — 272 EN + 272 ES rows (544 total).** News/activity rows
  (`headline`, `category`, `town_slug`, `listing_source_id`, `at`, optional
  `deltas`), paired EN/ES by the same listing/signal translation group.
- **Datasets / FX — 1 EN + 1 ES row (2 total).** The only dataset is `fx`
  (envelope slug `fx`, `translationGroup` `projection:datasets:fx`), published
  from the frozen P02 FX snapshot because the catalog's FX table was empty:
  `1 USD = 19.8474 MXN` (also CAD 1.4374, EUR 0.9269), `as_of`
  `2026-12-14T11:15:06.990192+00:00`. **This FX date is stale** at export
  (older than the 48-hour freshness rule), so converted medians are suppressed
  and native source-currency asks are preserved.
- **POI / marine — 0 rows each.** No POI layers or marine dataset were present
  in the projection.

`mirror.json` has the same rows in the upstream `{ id, slug, locale,
collection, data }` REST shape without `translationGroup`; it also retains the
separate `fx` collection (2 rows) from which `content-v2.json`'s `datasets`
rows are derived.

## Photos and other images

- **No listing photos are in this seed or the projection.** Media uploads were
  absent at projection time, so listing `media`/cover/gallery fields are empty
  and the front's photo strip renders no listing photograph.
- The only Atlas image assets that exist are **pre-rendered illustrative map
  plates**, stored outside this repository under
  `/home/admin/hp-plates/front/public/atlas-plates/f0a06e909cee/` (43 MB on
  disk): `manifest.json`, 301 `plate.json` entries, and 1,536 image files —
  768 WebP + 768 AVIF previews at 640/1000/1600 widths, covering 256 plates
  (1 coast, 14 town, 241 listing) plus 45 listing entries that fall back to
  their town plate. They are generated terrain/map stills for the SSR
  stage/thumbnail surfaces, **not** property photography; they live in the
  shared `ATLAS_PLATES` R2 bucket in production and are not copied here.
