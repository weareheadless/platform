# Atlas website readiness — real listing browse/detail

Date: 2026-12-18 (local read-path proof added 15:10 UTC; narrow default-surface fixes and HTTP re-verification added 15:25 UTC). Repo: `/home/admin/hp-atlas-living-light` (HEAD `0aba887`, pre-existing dirty tree left untouched). No Chromium, deploy, commit, spend, shared-infrastructure edit or source change outside the front Atlas default surfaces below; this evidence file plus those uncommitted Atlas files are the only changes from this task. The scratch read-only projection stack remains running locally.

> **Current status and crosslinks (18 Dec 2026, documentation only):** the sole
> active plan is [ATLAS_V4.md](../../ATLAS_V4.md), sequenced **W1–W7** with
> **owner-agreed W1/W2 next, documentation first**. This file remains the local
> read-path evidence record. Its "Executable handoff" below is retained as
> historical local-projection guidance and reconciled to the active sequence:
> production data connection / remote source restoration is **W6** (parallel
> when the agreed step 11 API is available, with one credential per source and
> tenant checked); the internal presentation adapter over the local
> reconstructed **286** rows is **W1**; the working bilingual Tulum
> browse/filter/price-coverage dashboard + selection, real detail, approximate/
> no-pin and SSR fallback is **W2**; opening/SEO/enquiry/recovery is **W3**;
> real full-screen phone/Safari + desktop acceptance is **W4**; regional
> preparation is **W5**; managed-site recovery/staging/launch is **W7**. See
> [WEAREHEADLESS.md](WEAREHEADLESS.md) for hosting facts, the shared source
> credential, unsettled schema and owner gates. No implementation, deploy,
> commit or spend was made by this status update. Counts in this file are dated;
> remeasured 18 Dec counts and known blockers are recorded in
> [ATLAS_V4.md](../../ATLAS_V4.md).

> **W1/W2 local implementation landed (18 Dec 2026, uncommitted, local only):**
> see [w1/README.md](w1/README.md) for the front-convention/adapter/same-site
> world package reconciliation and [w2/README.md](w2/README.md) for the
> bilingual Tulum Explore dashboard, filters/coverage/detail-return/progressive
> world evidence (`verify-atlas-w2-ssr` 61/61, `verify-atlas-w2-journey` 78/78
> on package `f149106feeb7` in Chromium headless + SwiftShader software diagnostic
> (renderer tile-metric + native in-place retry recheck included), model 481 assertions;
> not a real-device/GPU pass). Content-v2 read layer reconciled locally to the published
> contract (released kit, published envelopes/fixture 84 assertions, published-shape dev shim;
> see [w1/CONTENT-V2-READER-COMPATIBILITY.md](w1/CONTENT-V2-READER-COMPATIBILITY.md); shared
> managed schema, real engine/D1, route-level locale/hreflang remain pending) and confirmed
> step 10b `/home/admin/headless-platform/docs/STAGED-ASSETS.md` (gateway
> pre-stage to site R2 + grant-bound manifest, before step 11) are not built;
> single-request Tulum packaging is transitional only (61.74 MB estimated
> request; nothing uploaded). Plan/resume: [ATLAS_V4.md](../../ATLAS_V4.md).

## Verdict

**The real listing browse/detail website already exists in the front Atlas SSR flow; it does not depend on `experiments/miniature/v4/city`.** Shortest path is to keep `/listings`, `/listings/[slug]`, `/towns/[slug]` and `/explore` as the delivered surface, restore their local read/asset path, and apply two narrow honesty fixes. **Those two fixes are now applied in the uncommitted working tree and re-verified over HTTP against the local projection.** Treat V4 as an optional later enhancement (P4), not a prerequisite.

Why the current front flow qualifies:

- **Real catalogue, not snapshot:** `front/src/designs/atlas/lib/data.ts` reads every published `listings`/`places`/`signals`/`datasets` row from content contract v2 (up to 8×100 per collection) in both `en` and the requested locale (286 listings, 14 towns in the audited Dec-14 bundle). Spanish rows win where present; English is the fallback; untranslated prose is hidden rather than labelled. Facts are never translated.
- **Published price contract:** `Price.astro` + `priceView` in `lib/model.ts`: published starting ask, `From`/`Desde` only when `priceTo !== priceFrom`, fresh/stale/expired/unknown states, expired = “Status unknown” with last-seen source amount, no price = unknown, one 48-hour FX rule (`fxOf`/`convert`), source currency code kept when FX is absent/stale, source price-list and FX dates; no missing price rendered as zero.
- **Published price comparison contract (optional route):** `?focus=unfolded` uses `focus-metrics.ts` and `focus-unfolded.ts` over the complete deduplicated bundle (published-starting-ask, priced/total, missing reasons, exclusions, one FX snapshot, EN/ES, “listings/listados” not units). It is opt-in, SSR-readable and already tested; it is not required for browse/detail and remains P03/P04 scope.
- **EN/ES + units:** `/es/...` paths via `designs/router.ts`; `request.ts` defaults EN→USD/ft², ES→MXN/m² with `?units=` cookie; all listing/town/spec labels live in `lib/copy.ts`.
- **Sizes (listing areas) — fixed across default surfaces:** `lib/model.ts` normalises `size_m2_min/max` and now exports shared `formatAreaRange(min, max, units, locale)`; it renders `min – max` when both bounds differ, a single bound when equal, and `null` when neither is published (one-sided rows keep the available bound). `Row.astro`, `PropertyCard.astro`, `Workspace.astro`, `FocusScale.astro` and `discovery-data.ts` (`cardOf`/`factsOf`/API) now use it; `ListingView.astro` keeps its existing detail range/source-m² note. Missing sizes are omitted, never zero/placeholder.
- **Unknown precision and missing coordinates — fixed across default surfaces:** `lib/copy.ts` composes `locationPrecisionNote(t)` from the existing `focus.precision.unknown` and `focus.noVerifiedRooftop` labels (`Location precision unknown · no verified rooftop point` / `Precisión de ubicación desconocida · sin techo verificado`). It is rendered (with `data-location-precision="unknown"`) on Listings, listing detail, town map/area, explore landing and city workspace stage/hero (including the dynamic hero-caption update in `lib/workspace.ts`), `/map` and home; rows/cards with no coordinates carry the existing no-pin/no-location wording, and no synthetic location or verified-rooftop claim was added.
- **Usable fallback:** pages are full SSR HTML and links; listing/town/listings pages are usable without JavaScript, and listing pages request no map library. `Plate.astro` is a server-rendered pre-rendered still with HTML pins; missing individual plate falls back for town pages (`plateFor`), and a listing with no plate still renders its copy/facts/price. `/map` and homepage live maps are progressive enhancement (`MapLibre` loads only on consent/scrub; Save-Data/reduced motion keep still).
- **V4 prototype is not the listing surface:** `experiments/miniature/v4/city/dist/` is a standalone WebGL canvas built from the frozen P02 `snapshot.json` (Muwan / Aldea Zama, fixed prices/labels), with no server listings/pricing, no content-API reader, no SSR listing detail, and no HTML/no-JS fallback (its `fallback/` is low-res ground coverage only). P4 integration is not done.

## Local read-path proof (2026-12-18 15:10 UTC)

### What is proven, and what it is not

The existing SSR pages were rendered locally over HTTP from a **genuine read-only projection** of the canonical MCP catalog in scratch storage. This is **not** a current response from `wh-test-adapter-emdash` and **not** an existing content-v2 cache: no pre-existing full content-v2 cache, mirror or export was found on this host. It is a local projection built from real catalog rows and real written prose, with explicit omissions noted below.

- **Remote source is still down.** Read-only probes at `2026-12-18T15:07:19Z` to `https://wh-test-adapter-emdash.weareheadless.site/` and `/_emdash/api/content/listings?limit=1&page=1&locale=en` both returned **HTTP 500** (Cloudflare). Earlier read-only Cloudflare inspection found no worker in the dispatch namespace and no atlas/adapter database in the account D1 list.
- **No existing full content-v2 export/cache was found.** Checked local caches, `/tmp`, `/dev/shm`, `/srv`, `/MCP`, browser/Chrome profiles, Vite SSR caches, miniflare D1/R2/cache state, `street-assets`, and historical snapshots; the available P02 snapshot/fixtures are aggregates or one SSR capture, not full rows.
- **Projection source and reproducibility** (all under `/home/admin/.cache/opencode-tmp/atlas-content-mirror/`):
  - `/MCP/data/mcp_catalog.db` read-only SQLite backup copy `mcp_catalog.db` (584,605,696 bytes, SHA-256 `6893087427fd50259f83b50f290ef6928602cb68a70ae0c71e71a2077dd19cf9`); the catalog holds 300 currently published developments, filtered to the **286 listing slugs** in the delivered `plate-index.json` scope.
  - Executed the existing deterministic projection in `/home/admin/cp-adapter/mcp/scripts/publish_emdash.py` + `mcp_server/emdash_site.py` (`plan_listings`, `plan_places`, `plan_signals`, `plan_fx`, `plan_poi_layers`, `plan_marine`); no synthetic rows were added.
  - Written EN/ES prose loaded from `/home/admin/cp-es/ops/reports/native-prose-286-v6-2026-12-07.json` (760 prose texts inserted into the local copy's `localized_prose` table).
  - Result `mirror.json` (1,764,924 bytes, SHA-256 `df7bfddc6d6bd88e1ab1573b8a2fe89704d8cd0cfff9924b2d1e8d105764a830`): **286 EN + 286 ES listings** (572 rows), **14 EN places** (0 ES places; front falls back to EN facts/labels), **272 EN + 272 ES signals** (544 rows), **1 EN + 1 ES fx** (from the frozen P02 snapshot, 1 USD = 19.8474 MXN at `2026-12-14T11:15:06.990192+00:00`, because the catalog fx table is empty), **0 POI**, **0 marine**.
  - Differences from the Dec-14 EmDash snapshot: media uploads are absent (no cover/gallery media items; the photo strip is empty), EmDash's merge-retained fields from earlier publishes are absent, places are recomputed at projection time, Spanish places have no separate row, and freshness is recomputed on 18 Dec (90-day rule), so some listing states moved across the boundary (e.g. Muwan is now `stale`, 92 days after its 17 Sep price list, versus `fresh` in the Dec-14 snapshot). It is evidence of the front's real SSR read/render path, not a byte-identical copy of the old deployed API.
- **Temporary local stack** (read-only, outside the repo): `server.mjs` content-v2 API on `127.0.0.1:4390`; `astro dev` on `127.0.0.1:4349` with `scripts/atlas-dev/atlas.dev.config.mjs`, `WH_DEV_SITE=http://127.0.0.1:4390`, existing token file (value never printed), and `.map-assets`; existing `front/scripts/atlas-dev/preview-proxy.mjs` on `127.0.0.1:4348` with `WH_DEV_PLATES=/home/admin/hp-plates/front/public/atlas-plates`. Stack left running for local inspection; saved HTML is in `/home/admin/.cache/opencode-tmp/atlas-content-mirror/http-proof/`.

### Local asset facts

- **Plates exist, outside the repo:** `/home/admin/hp-plates/front/public/atlas-plates/f0a06e909cee/` contains **1,536/1,536 indexed image files present (0 missing)**, **38,723,422 bytes (38.72 MB; 43 MB on disk)**, covering 256 plates (1 coast, 14 town, 241 listing) plus 45 listing entries that fall back to town plates (301 index entries total). The directory also has 301 `plate.json` files and `manifest.json` (1,838 files total). Repo `front/public/atlas-plates` remains absent; `preview-proxy.mjs` serves the external directory through `WH_DEV_PLATES`, so no repo copy is needed for dev preview.
- **Map assets:** `node front/scripts/atlas-map/manifest.mjs --check --assets /home/admin/hp-atlas-living-light/.map-assets` → `map asset set 857163f0c0d1 matches the manifest (18 files)`.
- **POI still absent:** `.map-assets/poi -> /dev/shm/poi-atlas/layers` is a broken symlink (target absent), `/atlas-map/poi/tulum.json` returns 404, and the projection has 0 POI datasets. The map's POI layer and listing "what is around" remain blocked; core browse/detail SSR is not.

### HTTP SSR evidence (local projection, not current source)

All pages below returned **HTTP 200**, one `<h1>`, `lang="en"` or `lang="es"`, and listing/town pages referenced six plate URLs (verified 200 through `:4348`):

- `/listings`: `h1=Listings`, `results · 286`, 24 listing links on page 1; `/es/listings`: `h1=Listados`, `resultados · 286`.
- `/listings/muwan` EN: `h1=Muwan`, `Tulum · Aldea Zama · Condo`, `MXN 2,887,500`, `Price list 17 Sept 2026`, `Stale`, `Source MXN 2,887,500 · source currency`; ES: `h1=Muwan`, `Condominio`, `$2,887,500`, `Precio de lista 17 sep 2026`, `Desactualizado`, `Fuente MXN 2,887,500`, Spanish overview.
- `/listings/abund` EN: `MXN 7,174,440 from`, `Fresh`, `Size 473 – 1,336 ft²` / `44 – 124.1 m²`, delivery; ES: `$7,174,440 desde`, `Vigente`, `Superficie 44 – 124.1 m²` — range `From`/`Desde` proven.
- `/listings/acacia` EN: `Status unknown`, `No price published`, sizes `753 – 1,399 ft²` / `70 – 130 m²`; ES: `Estado desconocido`, `Sin precio publicado` — never-priced proven.
- `/listings/afrodita` EN: `Status unknown`, `Last seen USD 194,350 · 30 Aug 2025`, `Expired`, "The price is no longer published…"; ES: `Estado desconocido`, `Visto por última vez USD 194,350 · 30 ago 2025`, `Vencido`.
- `/listings/404-tulum` EN/ES: `USD 429,000`, `Price list 11 Jun 2026` / `Precio de lista 11 jun 2026`, size `194.4 m²`; because the frozen FX is older than 48 h, the page keeps source currency `USD` instead of quoting a converted figure.
- `/towns/tulum` EN/ES: `h1=Tulum`, `145 listings` / `145 listados`, `61 with a price` / `61 con precio`, `84 price unknown` / `84 sin precio`, `Median asking price Not measured` / `Mediana de precio no medida` (FX older than 48 h; honest behavior, not a render failure). `/towns/playa-del-carmen` EN/ES 200.
- `/explore` (`Choose a place` / `Elige un lugar`), `/pulse` (`h1=Pulse` / `Pulso`, `272 updates` / `272 cambios`, `17 Dec 2026` / `17 dic 2026`), `/method` (`Method` / `Método`): all 200 EN/ES. Homepage `/` and `/es` equivalents 200.
- Asset/range checks over `:4348`: representative plate `/atlas-plates/f0a06e909cee/plates/listing/muwan/plate-1600.webp` → 200 `image/webp`, 46,314 bytes, immutable; 21 distinct plate URLs parsed from the fetched HTML all → 200; `/atlas-map/857163f0c0d1/basemap.pmtiles` with `Range: bytes=0-1023` → 206 `bytes 0-1023/24899240`; wrong plate set → 404; `/atlas-map/poi/tulum.json` → 404.
- Observed unknown-slug status behavior: the dev server returns HTTP 200 with the correct `NotFound` markup for `/listings/not-a-real-slug`, `/towns/not-a-real-town`, and their `/es` equivalents (English/Spanish `NotFound` body, `noindex`). Direct `/404`, `/es/404`, `/es/not-real`, `/blog/not-real`, `/products/not-real` and `/totally-unknown-path` return 404. Diagnosis: the design pages are rendered as children of shared `src/pages/[...path].astro` under Astro 7 streaming. Assigning `Astro.response.status = 404` inside `Listing.astro`/`Town.astro`/`NotFound.astro` runs after the response status is captured, and `Astro.rewrite("/404")` inside the nested design page fails with `The response has already been sent to the browser and cannot be altered` (HTTP 500). Fixing status would require changing the shared catch-all/streaming path, which was left untouched as out of scope; the `/explore?city=not-real` query also remains a documentable boundary returning 200 with its own unknown-place copy. No `/atlas-map/` or `maplibre-atlas.js` reference in listing-page HTML; no browser/CLS/PSI measurements were run.

### Narrow fixes verified over HTTP (same local projection, 15:25 UTC)

All pages below returned HTTP 200 (plus NotFound cases noted) with `lang="en"` or `lang="es"`, one H1, and the requested default-surface labels; saved HTML is in `/home/admin/.cache/opencode-tmp/atlas-content-mirror/http-proof-after/`.

- **Projection counts (286 EN listing rows):** 31 no coordinates, 86 no size, 172 ranges, 28 single-size, 0 only-max; Tulum has 145 rows, 14 no coordinates, 41 no size. Counts use the fresh 18 Dec projection (90-day freshness recomputation), so they differ from the older Dec-14 snapshot's 45/78 figures.
- **Listings / rows:** `/listings`, `/es/listings` show the shared precision caveat once (EN/ES) and 286 results; sorted rows `/listings?sort=name&page=1` show `abund` as `0–3 Bedrooms 473 – 1,336 ft²` EN / `44 – 124.1 m²` ES, `akasha` as `262.5 – 295 m²` ES and `almenara` with `No coordinates: listed without a pin` / `Sin coordenadas: aparece sin pin`; no size means no size text. Rows/cards without coordinates never invent one.
- **Listing detail:** `/listings/abund` EN has `Size 473 – 1,336 ft²` / `44 – 124.1 m²`; `/es/listings/abund` has `Superficie 44 – 124.1 m²`; all detail pages show the EN/ES precision caveat. `/listings/adhonai` (no size, has coordinates) shows no size facts and `Location precision unknown · no verified rooftop point` with no pin marker; `/listings/almenara` (no coords, no size) adds `No coordinates: listed without a pin` / `Sin coordenadas: aparece sin pin` and no pin marker; `/listings/akasha` EN/ES keeps range `2,825 – 3,175 ft²` / `262.5 – 295 m²` and no pin marker.
- **Towns and default discovery:** `/towns/tulum` and `/es/towns/tulum` have the EN/ES precision caveat in the map/area section; `/towns/playa-del-carmen` EN/ES 200; `/listings` and `/towns/*` rows use the range helper. `/explore`, `/es/explore`, `/map`, `/es/map`, `/` and `/es` each render the EN/ES caveat. `/explore?city=tulum` family (EN/ES), `?dev=abund` (range), `?dev=adhonai` (no size), `?city=playa-del-carmen&dev=almenara` (no coords) return 200 with the caveat in stage meta and selected hero caption; the no-coords hero shows `Listed without a pin` / `Sin pin en el mapa` and a text fallback with no fabricated photo/location.
- **API projection checks:** `/api/atlas.json?view=inventory&city=tulum&limit=12&locale=en` returns ranges such as `1,094 – 1,406 ft²`, `152 – 2,747 ft²`; `locale=es&units=mxn` returns `101.6 – 130.7 m²`, `14.1 – 255.2 m²`; rows with no size return `area: null`.
- **Unknown slugs:** `/listings/not-a-real-slug`, `/towns/not-a-real-town`, `/es/listings/not-a-real-slug`, `/es/towns/not-a-real-town` return HTTP 200 with the localized `NotFound` page (English heading `This page is not part of the index.` / Spanish `Esta página no forma parte del índice.`), not a listing/town page. `/404` and `/es/404` return HTTP 404. This is the shared catch-all/streaming boundary noted above, not an Atlas content failure.
- **Regression checks after changes:** `scripts/test-atlas-*.mjs` 18/18 PASS; `node scripts/check-prose.mjs` 4 cases / 0 failed; `node scripts/check-model.mjs` 42 checks / 0 failed; ad-hoc `formatAreaRange` check with esbuild 7/7 passed (`473 – 1,336 ft²`, `44 – 124.1 m²`, single-bound, null, max-only, integer m²); `git diff --check` clean.

### Files changed by this task (uncommitted)

`front/src/designs/atlas/lib/model.ts` (`formatAreaRange`), `lib/copy.ts` (`locationPrecisionNote`), `lib/discovery-data.ts`, `lib/workspace.ts`; `components/Row.astro`, `components/PropertyCard.astro`, `components/FocusScale.astro`, `components/ListingView.astro`, `components/TownView.astro`, `components/Workspace.astro`, `components/Region.astro`; `pages/Listings.astro`, `pages/Home.astro`, `pages/Map.astro`; `design.css`, `design-workspace.css`, `design-entry.css`; and this evidence file. Pre-existing dirty files (`AGENTS.md`, docs plans, `lib/world-shared/*`, `lib/world/mesh.ts`, `experiments/`, other untracked docs) were not touched.

## Actual blockers (inspected 2026-12-18)

### Local / all listings

1. **Remote Content API still down; local proof is a projection.** `GET https://wh-test-adapter-emdash.weareheadless.site/` and `/_emdash/api/content/listings?...` return **HTTP 500** (Cloudflare error 1101); worker/D1 unavailable. The read-only local projection in scratch proves SSR rendering, but is **not** a refresh from the deployed source and omits media uploads/retained EmDash fields, POI and marine datasets. Latest authoritative deployed evidence remains `docs/evidence/atlas-world-focus/P01/data-audit.md` and `P02/data/snapshot.json` (2026-12-14: 286 rows, 14 towns, FX 1 USD = 19.8474 MXN at 2026-12-14T11:15:06Z).
2. **Plates exist outside the repo; repo `public/` path still absent.** `front/src/designs/atlas/lib/plate-index.json` names set `f0a06e909cee` (`/atlas-plates/f0a06e909cee/`, 301 index entries: 1 coast + 14 towns + 286 listings). All 1,536 indexed image files are present under `/home/admin/hp-plates/front/public/atlas-plates/f0a06e909cee/` (0 missing; 38.72 MB), and the existing `preview-proxy.mjs` serves them via `WH_DEV_PLATES`. `front/public/atlas-plates/` itself remains absent (no repo copy made); direct `astro dev` without the proxy returns 404 for `/atlas-plates/...`. In production these live in the shared `ATLAS_PLATES` R2 bucket (`compose/atlas.mjs`).
3. **POI layer absent locally:** `.map-assets/poi -> /dev/shm/poi-atlas/layers`, but `/dev/shm/poi-atlas` does not exist; `/atlas-map/poi/tulum.json` and town POI datasets are missing (404; projection has 0 POI rows). Listing/town pages still render from `item.pois` or omit “what is around”; live map POI overlays are empty. Live map PMTiles symlinks are otherwise present and readable locally (basemap 24.9 MB, heights 15.5 MB, roads 6.7 MB, landcover 10.1 MB, roofs 12.1 MB, `maplibre-atlas.js` 1.07 MB); `.map-assets/baked-light.pmtiles` is a missing symlink target, while `front/public/atlas-first-light/baked-light.pmtiles` exists (2.3 MB).
4. **Approximate-location honesty — local default-surface fix applied; source data still lacks precision.** The catalogue has no precision field: every real row is `locationPrecision: "unknown"` by contract. The default surfaces (`ListingView`, `Row`/`PropertyCard`, `TownView`, `Workspace`, `Listings`, `Home`, `Map`, `Region`) now show `Location precision unknown · no verified rooftop point` / `Precisión de ubicación desconocida · sin techo verificado`, built from existing `copy.ts` labels (`locationPrecisionNote`), and rows/cards without coordinates carry existing no-pin/no-location wording (`No coordinates: listed without a pin` / `Sin coordenadas: aparece sin pin`; workspace `Listed without a pin` / `Sin pin en el mapa`). No synthetic location, pin or verified rooftop is added. The remote source still needs to publish real precision/approximate-area data upstream.
5. **Rows dropped the size range — fixed locally.** `Row.astro`, `PropertyCard.astro`, `Workspace.astro`, `FocusScale.astro` and `discovery-data.ts` now use shared `formatAreaRange` from `lib/model.ts`; `ListingView` already showed min–max. Missing size stays omitted; single-bound rows show that bound.

### Tulum

- Data exists and is substantial: 145 published listings in the audited bundle; 66 priced/eligible, 72 withdrawn (expired), 7 no price; city median $167,551 (P01/P02). Aldea Zama: 22 total, 10 priced, 17 mapped, median $230,607. In the 18 Dec local projection (90-day freshness recomputation) Tulum has 145 rows, 14 without coordinates and 41 without published size; the older Dec-14 snapshot reported 45/286 and 78/286 globally and 170/286 without a canonical neighbourhood. Exact current counts await the live source API.
- All three delivery blockers for Tulum listings are local/shared-asset/readiness issues above (API, plates, POI, precision/size rendering), **not** a need for V4. The V4 Tulum preview's 56 sector tiles (~30 MB under `dist/tiles`, 36 MB dist total) are separate standalone assets; they do not serve `/listings` and include no server data.
- If V4 Tulum is later integrated (P4), it still needs a real listing/pricing adapter, hosting of its tiles/roof/shared assets behind the app, and a non-WebGL/static fallback path; none of that is required for the real listing browse/detail site now.

### Riviera (all towns)

- **Front SSR already covers the region:** 14 towns; Playa del Carmen 101 listings / 74 priced / $160,914 median; Puerto Morelos 9/9; Cancún 8/7; Tulum Country 4/2; Tankah 4/3; Cozumel 4/3; Bacalar 4/3; plus 6 small towns (P01). `/towns`, `/towns/[slug]`, `/listings?town=...` and `/es/...` work from the same bundle once API/plates/POI are available.
- **V4 is Tulum-only:** `experiments/miniature/v4/city` bakes only the Tulum sector grid (`region [-4800,-6400,6400,6400]`, Tulum origin). No Riviera V4 world/building/canopy sectors exist; regional world expansion is P6 and explicitly needs separate approval. Regional MapLibre basemap/heights/roads PMTiles cover Riviera (`basemap.pmtiles` bbox −88.5..−86.6, 18.4..21.6) and are present locally via symlinks; plates for all 14 towns are present in the external `hp-plates` directory, while POIs are missing locally.
- Same global data limitations apply region-wide: unknown location precision for every row; 109 blank + 61 town-only neighbourhoods = 170/286 without a canonical neighbourhood in the older audited snapshot (shared lexical hood names are town-keyed; variants like `5a Avenida`/`5ta Avenida` are not merged); 13 no-price + 103 expired rows excluded from price benchmarks; no region `PlaceFacts` record (compute from the bundle, never reuse town `PlaceFacts` medians — older population/FX). In the 18 Dec local projection, 31/286 rows lack coordinates and 86/286 lack published size (Tulum 14/41).

## Executable handoff (historical local-projection steps; reconciled to W1–W7 in ATLAS_V4)

> **Status:** this order is kept as evidence of the local projection work, not as
> the active backlog. [ATLAS_V4.md](../../ATLAS_V4.md) W1/W2 are next (documentation
> first): W1 defines the internal presentation adapter (local reconstructed 286
> now, bundled EmDash later) and reconciles native platform conventions/assets;
> W2 builds the working bilingual Tulum browse/filter/price coverage dashboard +
> selection, real detail, approximate/no-pin and SSR fallback. Step 1's remote
> restore/live source is **W6**, not a prerequisite for W1/W2. Keep V4 as the
> combined world progressive enhancement inside the same managed site (W1/W2),
> never a standalone Worker/app or separate hosting. Known blockers and
> remeasured counts are in ATLAS_V4.md.

1. **Restore the read path before judging any render.**
   - Bring the content site/API back (or point local dev at a read-only mirror/fixture with the same content-v2 shape). The deployed source is still down; the local projection in `/home/admin/.cache/opencode-tmp/atlas-content-mirror/` has already exercised the front's SSR read path. Verify the source with:
     ```bash
     TOKEN=$(cat /home/admin/.config/costa-atlas/emdash-wh-test-adapter-emdash.token)
     curl -sS -o /dev/null -w '%{http_code}\n' -H "authorization: Bearer $TOKEN" -H 'x-emdash-request: 1' \
       'https://wh-test-adapter-emdash.weareheadless.site/_emdash/api/content/listings?limit=1&page=1&locale=en'
     ```
     Expect 200; currently 500.
2. **Restore shared local assets (no code change).**
   - Use the existing external plate set `/home/admin/hp-plates/front/public/atlas-plates` with `WH_DEV_PLATES` and the existing `preview-proxy.mjs` (verified all 1,536 indexed files present and served); alternatively populate `front/public/atlas-plates/f0a06e909cee/`. Still populate `/dev/shm/poi-atlas/layers` (or repoint `.map-assets/poi`) with the town POI layers and restore/point `.map-assets/baked-light.pmtiles` for the dev shim. Verify a plate URL from `plate-index.json` (200) and `/atlas-map/poi/tulum.json` (currently 404).
3. **Run the existing SSR listing pages against the real bundle.**
   - Start the atlas dev harness (README command in `front/src/designs/atlas/README.md`) and check `listings` -> `listings/[slug]` -> `towns/tulum` in EN and `/es/...` in ES, including a fresh, stale, expired and no-price row, a range row (`From`/`Desde`), and a row without size/coords.
   - Acceptance: 200 + one H1; correct published price state/range/date/source and EN/ES labels; size range on detail and on rows; missing size/coords omitted, never placeholder/zero; precision/no-rooftop caveat on default surfaces; pages work with JS disabled and no map request on listing pages; plate/marker visible; unknown slug/town shows localized NotFound markup (HTTP 200 is the current shared catch-all/streaming boundary; `/404` itself returns 404); no `/map` request unless `/map` Explore is pressed.
4. **Two narrow front readiness fixes — now applied locally (uncommitted).**
   - `formatAreaRange` in `lib/model.ts` is used by rows/cards/workspace/discovery; `locationPrecisionNote` in `lib/copy.ts` is used on Listings/detail/town/explore/map/home. Keep both when committing; no schema/catalogue/shared-router change was made. Remaining unknown-slug status fix would be in the shared catch-all/streaming path, not Atlas pages.
5. **Keep V4 out of the critical path (historical wording; reconciled):** the real browse/detail site must ship without waiting on Three-world readiness. Under W1/W2 the combined world is a progressive enhancement inside the same native managed site, with the existing SSR pages as fallback; it is not optional polish and not a separate app/host. Tulum first only; regional expansion is W5 and needs separate approval.
6. **Data blockers to resolve upstream (not front code):** authoritative `locationPrecision` / approximate-area source for rows; optional surveyed neighbourhood boundaries; missing sizes/coordinates already honest and can stay missing; no-price/expired counts as documented; regional V4 world assets only if P6 is approved.

## Checks run and results

- `scripts/test-atlas-*.mjs` (18 files: arrival, discovery-state, discovery-view, focus, focus-motion, focus-view, journey, workspace-state, world, world-dynamic, world-geometry, world-materials, world-native, world-p07, world-p07c, world-p07d, world-residency, world-skysea): **18/18 PASS** (re-run 2026-12-18).
- `node scripts/check-prose.mjs`: 4 cases, 0 failed (re-run 2026-12-18).
- `node scripts/check-model.mjs`: 42 checks, 0 failed (re-run 2026-12-18; price states, 48 h FX, m²/ft², map beam, sea fallback).
- Read-only content API probe at `2026-12-18T15:07:19Z`: HTTP 500 / error 1101 (site root and listings endpoint).
- Projection build: 572 listings, 14 EN places, 544 signals, 2 frozen fx rows, 0 POI/marine (`mirror.json`, counts and hashes above).
- Local SSR HTTP proof via scratch projection + `astro dev` + `preview-proxy`: 23 EN/ES routes returned 200 with one H1 and expected EN/ES price/size/state labels; representative and parsed plate URLs 200; map PMTiles Range 206; POI 404. Saved at `/home/admin/.cache/opencode-tmp/atlas-content-mirror/http-proof/`.
- Post-fix local HTTP re-verification (same projection stack, 15:25 UTC): EN/ES Listings, detail rows (`abund`, `adhonai`, `almenara`, `akasha`), towns (`tulum`, `playa-del-carmen`), explore landing/city/`dev=abund`/`dev=adhonai`/`dev=almenara`, map, home and API inventory all returned expected 200 markup/JSON with ranges and the shared EN/ES precision caveat (1 per default page; 2 on selected explore hero + stage meta); no-size rows omit area; no-coords rows show no-pin wording and no pin marker. Unknown listing/town slugs return localized NotFound markup with HTTP 200; `/404` and `/es/404` return 404. Saved at `.../http-proof-after/`.
- Post-fix checks: `scripts/test-atlas-*.mjs` 18/18 PASS; `check-prose.mjs` 4/0; `check-model.mjs` 42/0; esbuild+node `formatAreaRange` 7/7; `git diff --check` clean.
- Asset/filesystem inspection: plate set `f0a06e909cee` indexed 301 entries, 1,536/1,536 image files present at `/home/admin/hp-plates/front/public/atlas-plates/` (38.72 MB), 45 town-fallback entries; `front/public/atlas-plates/` absent; `/dev/shm/poi-atlas` absent; map manifest check passes 18 files; PMTiles symlinks present with sizes above; V4 dist present (56 tile bundles, 36 MB) but standalone Tulum snapshot only.
- Not run (out of scope/blocked): browser captures, production build/deploy, live API SSR render (source is 500), effect/device/PSI acceptance.
