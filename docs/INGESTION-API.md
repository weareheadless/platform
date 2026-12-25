# Ingestion API — contract (step 11)

Status: **v1 built and live for listings, 2026-12-21–22** (`98dca6a9` … `924ffbb0`, on `main`, in the live dashboard). Staging use is owner-approved; production cutover is a separate approval (§13.1). `places`, `signals` and `datasets` are not built (§11). This is the
contract external sources push data through; it is generic, versioned and identical for every
tenant. No source, consumer or tenant has a code path of its own.

Inputs: `docs/ARCHITECTURE.md` ("Step 11 inputs"), `docs/CONTENT-V2.md` (generic real-estate
collections), `docs/SITE-STANDARD.md` (collections are live data; images live in the media
library), `docs/STAGED-ASSETS.md` (step 10b, drafts only), the source proposal from
`/srv/content-platform/mcp`, and the first consumer's requirements (Costa Atlas, W6, in
`/home/admin/hp-atlas-living-light/docs/evidence/atlas-website-readiness/WEAREHEADLESS.md`).

## 1. Relationship to the existing `/api/ingest/*` routes

`POST /api/ingest/items` and `POST /api/ingest/runs`
(`apps/web/src/app/api/ingest/items/route.ts:15`, `runs/route.ts:12`) are the **collector
lane**: `headless-collector` (`collector/`) posts its lane records with `INGEST_TOKEN`, upserted
into platform D1 `items` / `runs` keyed by `(source, source_ref)` (`INGEST_TOKEN` is the
collector's credential entry in `ops/credentials.yaml`). They stay as they are.

Step 11 is **separate**: a new namespaced surface under `/api/ingest/v1/` on the same dashboard
Worker. It has its own credentials (one per source, separate from `INGEST_TOKEN`), its own D1
tables and R2 evidence, and it writes into each platform site's EmDash. It does not share tables,
tokens, idempotency rules or handlers with the collector routes. A collector route is never a
fallback for this API.

## 2. Surface and runtime placement

Base: `https://app.weareheadless.com/api/ingest/v1` (the existing `headless-platform` Worker;
version in the path; breaking semantics become `/v2/`).

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/ingest/v1/sites/{siteId}/batches` | submit a batch (replace, patch, backfill or reconcile); `dry_run=true` validates and returns receipts without writing |
| `GET` | `/api/ingest/v1/sites/{siteId}/batches/{batchId}` | batch status and counts |
| `GET` | `/api/ingest/v1/sites/{siteId}/batches/{batchId}/items` | per-item results, cursor-paged (`limit` ≤ 100) |
| `POST` | `/api/ingest/v1/sites/{siteId}/batches/{batchId}/retry` | retry failed media of this batch; same revision, no new item revision |
| `GET` | `/api/ingest/v1/sites/{siteId}/items/{externalId}` | current stored revision, semantic hash, availability and last outcome for one item |
| `PUT` | `/api/ingest/v1/media/{sha256}` | content-addressed direct upload of original bytes; requires `X-Headless-Site: <siteId>` |
| `HEAD` | `/api/ingest/v1/media/{sha256}` | presence check for already-uploaded bytes; requires `X-Headless-Site` |

Every request names the site: `{siteId}` in the path for site paths, `X-Headless-Site` for media
paths. The server resolves `sites.customer_id` and checks it against the source's allowed
tenants (§3). An optional `X-Headless-Tenant` must match when present.

**Where it runs**

- **API route:** route handlers in the dashboard Worker. They authenticate, validate the batch
  envelope and body hash, write the batch row and raw body to evidence storage, and enqueue one
  `SiteJob` on the existing queue `wh-site-jobs` (`apps/web/worker.mjs:31`,
  `apps/web/src/lib/site-jobs.ts`); new kinds `ingest-batch` and `ingest-media`. No new queue,
  Worker or service. `dry_run=true` and `reconcile` answer synchronously and enqueue nothing.
- **Batch worker (`ingest-batch`):** claims the batch lease in D1, resolves the site row, reads
  the site's own EmDash tool endpoint, writes accepted items through the site's normal content
  path, records per-item results, and enqueues media work. A crash is recovered by the existing
  every-minute cron sweep (`apps/web/worker.mjs:73`) re-enqueueing expired batch leases.
- **Media worker (`ingest-media`):** fetches allowed HTTPS originals or reads directly uploaded
  intake bytes from the receiving site's own R2 bucket, verifies SHA-256, dedupes per site,
  uploads into the site's media library, and attaches references. Retries are scheduled by
  re-enqueueing with a delay (the queue's own delivery delay), capped at 24 hours (§7).
- **Per-site write path:** the dashboard already has the generic site-to-CMS path used by
  content delivery: it resolves `sites` by `siteId`, takes the site's sealed `mcp_token` from the
  site row (`siteMcpToken`, `apps/web/src/lib/sites.ts:276`) and calls that one site's own
  `https://<siteId>.weareheadless.site/_emdash/api/mcp` (or the `workers.dev` form for
  pre-namespace sites) using `siteNames()` (`packages/sites/src/provision.ts:90`). It never
  talks to a per-site D1 or R2 binding directly. The site Worker owns its own D1 and media R2
  bucket; the ingestion worker reaches them only through the site's own MCP tools
  (`content_create`, `content_update`, `content_publish`, `content_get`, `content_delete` as
  available, `media_upload`, `media_list`). This is how a site's D1/R2 is reached with no
  per-site config, host, token or env var: site identity is the row, the URL is derived from
  the site id, and the token is stored once per site in the platform D1 row.
- **Schema:** additive fields and indexes ship in the shared seed (`site/seed/base.json`) and
  reach existing sites through the existing `syncSiteSchema` path
  (`packages/sites/src/provision.ts:395`, `site/src/lib/schema-sync.ts`), run by the fleet
  engine release upload (`packages/sites/scripts/update-sites.mjs`), never by an ordinary
  ingestion write. No per-site migration or flag. New sourced fact fields `confidence`,
  `sales_progress` and `price_position` follow this path (§10).

## 3. Sources, credentials and tenant authorization

One credential per source. Each source is an entry in the credential registry
(`/home/admin/hp-credential-registry/ops/credentials.yaml`) and one row in a new platform D1
table `ingest_sources`:

| Field | Meaning |
| --- | --- |
| `source` | stable source id, e.g. `srv-content-platform` (sent nowhere by the client; from the token) |
| `token_sha256` | SHA-256 hex of the bearer token; the plaintext token lives only in the store entry named by the registry |
| `allowed_tenants` | JSON array of customer ids this source may write; same check for every request |
| `media_allow_hosts` | JSON array of hostnames this source's media may be fetched from; a source setting, never a tenant setting |
| `scopes` | `ingest:write`, `ingest:read`, and optionally `ingest:backfill`, `ingest:media-upload` |
| `status` | `active` or `revoked`; a revoked source gets `401` |

`Authorization: Bearer <token>` is compared by SHA-256 digest in constant time
(`authorizedIngest`-style check). The token is stored in the Cloudflare Secrets Store under a
per-source entry, never in D1 plaintext, logs or responses. Rotation updates the store entry and
the digest; other sources are untouched. Adding a source is a registry entry plus a row; it is
not a tenant config key, env var or release step.

Authorization rule: the token identifies the source; the request names the site; the server
loads `sites.customer_id`; if that customer id is not in `ingest_sources.allowed_tenants`, the
request is `403 {code:"source_not_allowed_for_site"}` before any read/write. A source cannot
write to a tenant it is not allowed, and a source cannot name a different tenant in the body or
header to widen scope. The allow-list is enforced on `POST`, status, retry, media and item reads
alike. The response never includes another site's ids, counts or hashes.

## 4. Canonical wire contract

All bodies are UTF-8 JSON (except the raw bytes PUT). Unknown top-level fields and unknown item
fields are rejected, never ignored. Missing/unknown values are `null`; a number is never `0` to
mean unknown and a string is never `""` to mean unknown. Booleans are booleans. Dates are
`YYYY-MM-DD`; timestamps are UTC RFC 3339 (`2026-12-21T12:00:00Z`).

### 4.1 Batch envelope (`POST /sites/{siteId}/batches`)

```json
{
  "apiVersion": 1,
  "mode": "replace",
  "sentAt": "2026-12-21T12:00:00Z",
  "items": [ /* one or more batch items */ ]
}
```

- `apiVersion`: integer `1`.
- `mode`: `"replace" | "patch" | "backfill" | "reconcile"` — the batch's declared mode.
  - `replace`: full atomic replacement of each item's EN/ES pair (normal drip).
  - `patch`: field-level patch of an existing pair (normal drip).
  - `backfill`: full replacement under the backfill throttle limits (same item semantics as
    `replace`).
  - `reconcile`: weekly digest; compares item revisions/hashes and returns a difference report;
    writes nothing, queues nothing, never deletes or withdraws because an item is absent.
- `sentAt`: UTC RFC 3339.
- `items`: see §4.2. Size/count limits in §8.

Required header: `X-Ingest-SHA256: <lowercase hex>` = SHA-256 over the RFC 8785 canonical JSON
of the request body. The server recomputes it; mismatch is `400 body_hash_mismatch`. The batch
is idempotent on `(siteId/tenant, source, mode, bodyHash)`: replaying the same body in the same
scope returns the existing batch identity and result without creating a second batch or job;
the same key with a different body is impossible by construction (the key is the hash).

Optional `dry_run=true` as a query parameter (or `dryRun: true` in the body) returns receipts
and writes nothing (§5).

Response `202` on a newly accepted batch:

```json
{
  "batchId": "ing_01J...",
  "siteId": "costa-atlas-demo",
  "source": "srv-content-platform",
  "mode": "replace",
  "bodyHash": "…64 hex…",
  "status": "queued",
  "counts": { "received": 3 },
  "location": "/api/ingest/v1/sites/costa-atlas-demo/batches/ing_01J..."
}
```

A replay returns `200` with the existing batch summary. A `reconcile` batch returns `200` with
§4.6's report and no batch record.

### 4.2 Item: replace/backfill

```json
{
  "externalId": "jade",
  "revision": 12,
  "withdrawn": false,
  "replacementSourceId": null,
  "facts": {
    "developer": "…",
    "propertyTypes": ["condo"],
    "townSlug": "tulum",
    "neighbourhoodSlug": "aldea-zama",
    "placeId": null,
    "locationPrecision": "place",
    "lat": 20.2114,
    "lng": -87.4298,
    "price": {
      "from": 250000,
      "to": 420000,
      "currency": "USD",
      "sheetDateMin": "2026-11-30",
      "sheetDateMax": "2026-12-15",
      "sheetDateBasis": "printed",
      "unitInventory": []
    },
    "deliveryStatus": "under_construction",
    "deliveryDate": "2027-06-30",
    "bedroomsMin": 1,
    "bedroomsMax": 3,
    "sizeM2Min": 62.0,
    "sizeM2Max": 138.0,
    "bathrooms": 2,
    "lotAreaM2Min": null,
    "lotAreaM2Max": null,
    "totalUnits": 42,
    "availability": "available",
    "unitTypes": "1, 2 & 3 Bedrooms",
    "financingPlan": "…",
    "amenities": ["pool", "gym"],
    "priceHistory": [
      { "date": "2026-04-24", "price": 240000, "priceMax": null, "currency": "USD" }
    ],
    "pricePerSqm": {
      "currency": "USD",
      "indicative": true,
      "values": { "price_1_bed": 2400 }
    },
    "confidence": {
      "level": "high",
      "reasons": ["two developer price sheets agree", "unit inventory dated 2026-12-15"],
      "reasonsEs": ["dos hojas de precios del desarrollador coinciden", "inventario de unidades fechado 2026-12-15"],
      "sourcesNewest": "2026-12-15T18:00:00Z"
    },
    "salesProgress": {
      "soldShare": 0.5,
      "unitsPrinted": 42,
      "sold": 21,
      "asOf": "2026-12-15",
      "stale": false,
      "change": { "fromShare": 0.357, "soldDelta": 6, "shareDeltaPts": 14.3, "months": 3 },
      "changeNullReason": null
    },
    "pricePosition": {
      "types": {
        "1_bed": {
          "value": 2400,
          "currency": "USD",
          "statedValue": 2400,
          "statedCurrency": "USD",
          "rateAsOf": "2026-12-15",
          "townMedian": 2100,
          "ratio": 1.143,
          "cohortSize": 18,
          "indicative": true
        }
      }
    },
    "updatedFromSourceAt": "2026-12-20T18:00:00Z"
  },
  "copy": {
    "en": { "title": "Jade", "summary": "…", "brief": "…", "notices": [] },
    "es": { "title": "Jade", "summary": "…", "brief": "…", "notices": [] }
  },
  "media": [
    {
      "sha256": "…64 hex…",
      "url": "https://static.casamigo.net/property-images/jade/fachada-jade.webp",
      "kind": "property",
      "category": "exterior",
      "is_real_estate": true,
      "score": 0.94,
      "rank": 1,
      "width": 1800,
      "height": 1200,
      "mime": "image/webp",
      "order": 0,
      "caption": { "en": "Facade", "es": "Fachada" },
      "alt": { "en": "Jade facade", "es": "Fachada de Jade" },
      "source_page": "https://evidence.example/permalink/jade/facade-2025-08",
      "captured_at": "2025-08-11T14:36:53Z",
      "captured_at_basis": "camera",
      "usage_provenance": {
        "basis": "developer_shared",
        "reviewed_mapping_ref": "developer-drive:jade:publicly_shareable:reviewed-2025-08-12",
        "shareability": "publicly_shareable_after_review",
        "reviewed_at": "2025-08-12T10:00:00Z"
      }
    }
  ],
  "coverIndex": 0,
  "constructionUpdates": [
    {
      "sha256": "…64 hex…",
      "url": "https://static.casamigo.net/property-images/jade/obra-2026-12.jpg",
      "kind": "property",
      "category": "construction",
      "is_real_estate": true,
      "score": 0.81,
      "rank": 1,
      "width": 1600,
      "height": 1200,
      "mime": "image/jpeg",
      "order": 0,
      "caption": { "en": "Construction, December 2026", "es": "Obra, diciembre de 2026" },
      "alt": { "en": "Jade under construction", "es": "Jade en construcción" },
      "source_page": "https://evidence.example/permalink/jade/obra-2026-12",
      "captured_at": "2026-12-10T16:00:00Z",
      "captured_at_basis": "source_modified",
      "usage_provenance": {
        "basis": "developer_public",
        "reviewed_mapping_ref": "developer-public:jade:obra-2026-12",
        "shareability": "public",
        "reviewed_at": "2026-12-10T18:00:00Z"
      }
    }
  ]
}
```

Field rules:

- `externalId` is the source's protected `dev_slug`; it is the CMS `source_id` and the listing
  slug in each locale. `revision` is a positive integer, strictly increasing per slug, gaps
  allowed, shared by content, media-only changes and withdrawal tombstones. `withdrawn` is a
  boolean; a tombstone sets `withdrawn: true` at a higher revision and omits facts/copy/media
  (`replacementSourceId` optional, see §6).
- **`replace` is atomic per pair:** every value the source states for the listing's EN/ES pair
  is replaced. Omitted optional fields and explicit `null` both mean "not stated / not
  published". In `replace`, a omitted field clears a previously stored value; nothing is
  inferred or carried forward from another locale or older revision. For the sourced facts
  below, a value writes it and omission or explicit `null` clears the stored value to `null`.
- **`patch`:** only fields present in `facts`, `copy.<locale>`, or `media` are changed.
  Absent means unchanged; present with `null` means not published (cleared). A present `media`
  array replaces the item's referenced media set; `media: []` clears all references; absent
  leaves media unchanged. A present `coverIndex: null` clears the cover; absent leaves it.
  Patch never fills an omitted field from a locale fallback. Either locale's `copy` object may
  be omitted in a patch (that locale's copy stays unchanged); fields inside it follow the same
  absent-vs-null rule. The sourced facts `amenities`, `priceHistory`, `pricePerSqm`,
  `confidence`, `salesProgress` and `pricePosition` follow
  the same rule inside `facts`: omitted keeps the stored value, present `null` clears it, and
  a present array/object replaces the whole value (no element-level merge).
- Shared facts are written to both locale rows (no translation). `copy.en` and `copy.es` are
  written to their own rows only. `title` is required per locale row that exists; a locale with
  only null copy may exist as a row with null values only if the site's configured locale list
  includes it; no machine translation is ever invented.
- `price.sheetDateMin` / `sheetDateMax` are listing-level observation dates (`YYYY-MM-DD`) with
  `sheetDateBasis` (`printed | drive_modified | first_seen`); per-unit dates live in
  `price.unitInventory[]` (`{unitType, bedrooms, bathrooms, sizeM2, price, currency,
  sheetDate, sheetDateBasis, availability}`), null where unknown. An aggregate is never nulled
  merely because units have different dates.
- `townSlug` is the place key; `neighbourhoodSlug` is nullable and scoped to that town.
  `placeId` is the source's optional stable place identifier (written verbatim to the listing's
  shared `place_id` field; null when the source has none), independent of `townSlug` and not a
  required foreign key to the site's `places` rows. When non-null and no published `places` row
  on the receiving site matches it (a row's `place_id`/`placeId`, `facts.placeId`/`facts.place_id`,
  slug or `town_slug`), the item is still **accepted** with the per-item warning
  `unknown_place_id` on its dry-run receipt and run item result, and counted in
  `coverage.unknownPlaceId` (§4.5, §5); it is never rejected for that reason.
  `locationPrecision` is `place | exact | none` (null only when the source states nothing).
  A place-level pin is allowed with `place`; any coordinates require an explicit
  `locationPrecision`; if `lat`/`lng` are present without one, the item is invalid rather than
  inferred. `none` requires null coordinates. An exact location is only what the source
  explicitly states; the platform never infers one. A replace/backfill (including legacy
  adoption) that clears existing coordinates or lowers the existing row's precision is still
  applied, but records the non-fatal per-item warning `location_downgrade`; other non-null
  fields that become null on a legacy adoption are listed by `field_cleared_on_adopt`
  (§4.5, §5).
- `availability` at listing level is **only** `available | sold_out | delivered | null`.
  `reserved` and `sold` exist **only** inside `unit_inventory`; a listing-level `reserved` or
  `sold` is invalid (`invalid_listing_availability`). Meanings: `available` when at least one
  unit is evidenced available in the current sheet, or the source states it at project level;
  `sold_out` when every unit is evidenced sold, or the source states it; `delivered` only when
  the source states delivery; otherwise `null`. `null` is never presented as available.
  `sold_out` and `delivered` are **not** withdrawals: they stay `200` and carry their status.
  Withdrawal is only the lifecycle flag (§6).
- **Sourced listing facts** (`facts.amenities`, `facts.priceHistory`, `facts.pricePerSqm`,
  `facts.confidence`, `facts.salesProgress`, `facts.pricePosition`):
  shared facts written to both locale rows. All come from the source only and are
  `null` when unknown; the platform never derives, estimates or guesses them and never
  computes conversions, ratios, change percentages or other derived fields. Each maps to an
  existing shared `json` field on `listings` (§10). Invalid shape rejects the item
  (`invalid_facts`); an array/object is the full value (no element-level merge):
  - `amenities`: array of at most 50 trimmed non-empty strings, each ≤ 100 characters. Sources
    **SHOULD** use stable lowercase snake_case keys where one exists (for example `pool`,
    `gym`, `rooftop`, `coworking`); this is not enforced — any trimmed non-empty string is
    accepted.
  - `priceHistory`: array of at most 200 dated asking-price points, oldest first, at most one
    point per `(date, currency)`, each `{ date, price, priceMax, currency }`: `date` is
    date-only `YYYY-MM-DD` (no time); `price` is the lowest "From" price, a finite number ≥ 0;
    `priceMax` is a finite number ≥ `price` only when the source states a range, otherwise
    `null` (or omitted); `currency` is one of `USD | MXN | CAD | EUR`. No derived fields (no
    computed change, USD conversion, point count, etc.).
  - `pricePerSqm`: one-currency object `{ currency, indicative, values }`: `currency` one of
    `USD | MXN | CAD | EUR`; `indicative` boolean or `null`; `values` object of 1–20 non-empty
    source unit-type labels mapped to finite positive numbers in that currency.
  - `confidence`: `{ level, reasons, reasonsEs, sourcesNewest }`, all required: `level` one of
    `high | medium | low`; `reasons` and `reasonsEs` arrays of at most 10 non-empty strings,
    each ≤ 300 characters (empty arrays valid when the source states no reasons);
    `sourcesNewest` a UTC RFC 3339 timestamp (`YYYY-MM-DDTHH:mm:ss[.fraction]Z`).
  - `salesProgress`: `{ soldShare, unitsPrinted, sold, asOf, stale, change, changeNullReason }`:
    required `soldShare` number 0–1; `unitsPrinted` integer ≥ 0; `sold` integer ≥ 0 and
    ≤ `unitsPrinted`; `asOf` date-only `YYYY-MM-DD`; `stale` optional boolean (defaults to
    `false`); `change` required and either `null` or `{ fromShare, soldDelta, shareDeltaPts,
    months }` with `fromShare` number 0–1, `soldDelta` integer, `shareDeltaPts` finite number
    (percentage points), `months` finite number > 0; `changeNullReason` optional non-empty
    string ≤ 300 characters or `null`, only allowed when `change` is `null`.
  - `pricePosition`: `{ types }` where `types` is an object of at most 20 unit-type keys
    (non-empty, ≤ 100 characters) mapped to `{ value, currency, statedValue?, statedCurrency?,
    rateAsOf?, townMedian, ratio, cohortSize, indicative }`: required `value` finite > 0;
    `currency` one of `USD | MXN | CAD | EUR`; `townMedian` finite > 0; `ratio` finite number;
    `cohortSize` integer ≥ 5; `indicative` boolean. Optional nullable fields:
    `statedValue` finite number or `null`; `statedCurrency` one of the supported currencies or
    `null`; `rateAsOf` date-only `YYYY-MM-DD` or `null`. Omitted optional fields normalize to
    `null`.
  Empty arrays are valid only when the source explicitly states none; otherwise send `null`.
  No POI fact exists on the wire (`pois`/`nearbyPois` are rejected as unknown facts);
  `listings.pois` remains a legacy non-contract field cleared on replace/adoption (§10).
- `media` is the ordered marketing/typed media list. Every entry carries:
  `kind` (`property | unit | floor_plan | document | video`; day one accepts `property` and
  `floor_plan` only; `unit` and `video` come later; `document` is never accepted),
  `category` (`construction | showroom | interior | exterior | amenity | floor_plan | render`),
  `is_real_estate` (boolean), `score` (number), `rank` (positive integer), `captured_at`
  (UTC RFC 3339), **required `captured_at_basis`**, edge dimensions, `mime`, `order`, `sha256`,
  evidence-only `source_page`, structured `usage_provenance`, and `caption`/`alt` objects with
  `en` and `es` keys (values may be null,
  keys present; **Spanish `alt` and `caption` may arrive null** because source vision is
  English-only today and that is valid; the platform never translates or infers either).
  - **`captured_at_basis`** is generic and not tied to the source: `camera` (EXIF, only with
    real camera data and a resolvable timezone), `source_modified` (the source's own
    modification time, e.g. the Drive modified time), or `first_seen` (when the source first
    observed it). The source picks the best available, in that order. A re-sync time is never
    valid. `captured_at` is UTC. The same enum and rule apply to `constructionUpdates[]`.
    Marketing media may use any of the three bases (including `first_seen`).
  - **`source_page`** is a stable evidence permalink controlled by the source (for example an
    MCP evidence URL), optionally non-public, durable and resolvable by operators. It is stored
    for evidence and **never rendered** to visitors. It must not expose Drive IDs, signed links
    or secrets: Drive and Google Docs hosts (`drive.google.com`, `docs.google.com`) and any URL
    with credential-looking query parameters are rejected (`media_source_page_not_allowed`).
  - **`usage_provenance`** is a structured record, not a string:
    `{ "basis": "developer_public" | "developer_shared" | "licensed" | "own",
    "reviewed_mapping_ref": string|null, "shareability": string|null,
    "reviewed_at": RFC 3339|null }`. All four keys are present; `reviewed_mapping_ref` holds
    strings such as `developer-drive:<dev_slug>:publicly_shareable:reviewed-<date>`, and for
    that case `basis` is `developer_shared`. Under that rule those items count as full-rule
    covers for staging. The owner accepted these rights for production on 2026-12-21 for
    `developer_shared` and `developer_public` (production gate met; see §13 "Production
    gates"); staging accepts the recorded basis as-is, and the platform records the structured
    record and never invents a basis. An invalid shape rejects that media entry
    (`media_provenance_invalid`); a missing `captured_at_basis` or unknown value rejects it
    (`media_captured_at_basis_invalid`).
  `category` is one of `showroom | render | interior | exterior | amenity`
  for marketing `property` media, or `floor_plan` for `kind: "floor_plan"`. The source never
  sends `document`, `other`, or `is_real_estate: false`; the platform rejects those media
  entries (`media_category_not_allowed`, `media_not_real_estate`). `construction` belongs only
  in `constructionUpdates[]`; if it arrives in `media[]` it is rejected
  (`construction_belongs_in_construction_updates`). `floor_plan` is accepted as typed media
  day one (stored in the site media library with its category), though a front may leave it
  unused on day one. `video` and `unit` kinds are not accepted yet (`media_kind_not_enabled`).
  The **marketing gallery** is `media[]` filtered to `category` in `showroom | render |
  interior | exterior | amenity`, ordered by `order` (which the source derives from `score` /
  `rank`); `coverIndex` must point at a `showroom | render | exterior` entry. If it points at
  another category or a rejected media entry, the listing is still accepted with `cover: null`
  and the reason recorded (`cover_index_not_cover_eligible`). `media` entries require either a
  `url` (public HTTPS locator on the source allow-list) or reference to bytes already uploaded
  via `PUT /api/ingest/v1/media/{sha256}`; bytes uploaded directly are still referenced by
  `sha256`. A media entry with no public original (URL or direct upload) and no provenance does
  not ship at all; there are no placeholder images. EN/ES alt and caption come only from the
  source's vision step (or the source's reviewed metadata); the platform never infers or
  machine-translates a missing one, and a null Spanish value stays null.
- `constructionUpdates` is a separate ordered array per listing of `category: "construction"`,
  `is_real_estate: true` media entries with the same identity/media/provenance fields, a
  **required** `captured_at`, and the required `captured_at_basis`. They may carry any of the
  three bases, but only `camera` or `source_modified` advance `last_activity_at`; `first_seen`
  is stored and may be displayed as "received", but never advances freshness. They are never
  part of `media[]`/gallery/cover; they are stored in the site's media library with their
  `category` kept and referenced by the additive `construction_updates` listing field (ordered
  entries with date, basis, media id/storageKey and hashes). Each stored entry keeps its
  per-locale caption and alt objects (`caption: { en, es }`, `alt: { en, es }`, values may be
  null) beside `usage_provenance`; they are never dropped or merged into a single-language
  string. Dropping a construction update unrefs it; nothing is deleted immediately.
- `updatedFromSourceAt` is UTC RFC 3339.

### 4.3 Item: patch

Same fields as §4.2, with only the changed subtrees present. `withdrawn` may only be set to
`true` on a tombstone at a higher revision; withdrawal is never expressed by omission.

### 4.4 Item: reconcile digest

`mode: "reconcile"` items are `{ "externalId": "jade", "revision": 12, "semanticHash": "…" }`
(or a full listing without media/copy is accepted and hashed the same way as its semantic item;
the source may send revision + semantic hash for the weekly digest). The platform compares
against its current stored revision/hash per item and answers `200`:

```json
{
  "report": {
    "siteId": "…", "source": "…", "generatedAt": "…",
    "counts": { "digestItems": 2, "platformItems": 3, "matching": 1, "missing": 0, "stale": 1, "ahead": 0, "extra": 1 },
    "missing": [{ "externalId": "…", "revision": 4 }],
    "stale": [{ "externalId": "…", "digestRevision": 5, "platformRevision": 4 }],
    "ahead": [{ "externalId": "…", "digestRevision": 3, "platformRevision": 4 }],
    "extra": [{ "externalId": "…", "platformRevision": 2, "availability": "available" }]
  }
}
```

- **missing:** in the digest, no platform record for that source/external id.
- **stale:** platform stored revision is lower than the digest revision (or same revision with a
  different semantic hash), so the source should resend.
- **ahead:** platform revision is higher than the digest revision; report only.
- **extra:** platform has a record the digest does not mention; report only — **never deleted,
  never withdrawn**. A reconcile never queries media URLs and never writes.

### 4.5 Batch and item status (`GET …/batches/{batchId}`, `…/items`)

Batch status: `queued | processing | completed | partial | failed`. Counts cover `received`,
`accepted`, `noop`, `stale`, `conflict`, `invalid`, `withdrawn`, `media_pending`,
`media_failed`, plus a `coverage` block for accepted listings in the batch:
`{ "listings": n, "withCover": n, "awaitingPhotos": n, "unknownPlaceId": n,
"locationDowngrade": n, "fieldClearedOnAdopt": n,
"withCoverByBasis": { "usage": {
"developer_public": n, "developer_shared": n, "licensed": n, "own": n }, "capturedAt": {
"camera": n, "source_modified": n, "first_seen": n } } }`. `withCover` counts accepted listings
whose cover media is attached; `awaitingPhotos` counts accepted listings with no eligible
cover (including cover-index rejection, media pending/failed or no media); `unknownPlaceId`
counts accepted listings whose non-null `place_id` matched no published `places` row (the
per-item `unknown_place_id` warning); `locationDowngrade` counts accepted listings whose
`location_downgrade` warning was recorded; `fieldClearedOnAdopt` counts accepted listings whose
`field_cleared_on_adopt` warning was recorded; during processing
`media_pending` is tracked separately. Coverage counts covers by both bases (usage/rights basis
and captured-at basis) so blocked and full-rule covers can be told apart. Display holds remain
the front's decision: the platform stores and publishes the data; a consumer may hide a
listing with no eligible cover and derive "awaiting photos" from the absence of a cover.

Per-item result (cursor-paged, ordered by input index):

```json
{
  "index": 0,
  "externalId": "jade",
  "revision": 12,
  "outcome": "accepted",
  "reason": null,
  "semanticHash": "…64 hex…",
  "writtenRevision": 12,
  "warnings": [],
  "cms": { "listingId": "…", "rows": { "en": "…", "es": "…" } },
  "media": {
    "status": "complete",
    "results": [
      { "order": 0, "sha256": "…", "outcome": "uploaded", "mediaId": "…", "storageKey": "…" },
      { "order": 1, "sha256": "…", "outcome": "rejected", "reason": "media_hash_mismatch" }
    ]
  },
  "error": null
}
```

`warnings` is a per-item string array (`[]` when none). Warnings are non-fatal and never block
a write: the item stays `accepted` and replace semantics still apply. Warning values:
- `unknown_place_id`: an accepted item whose non-null `place_id` matched no published `places`
  row.
- `location_downgrade`: a replace or backfill (including a legacy adoption) cleared `lat`/`lng`,
  or lowered the `location_precision` (`exact` > `place` > `none`), that the existing row had.
- `field_cleared_on_adopt:<field>[,<field>…]`: on an adopted legacy row, the sorted field names
  of non-null contract-relevant fields that became null in the write (identity/lifecycle keys
  `source`, `source_id`, `title`, `withdrawn`, `withdrawn_at`, `replacement_source_id` are
  excluded). Emitted once per item with a comma-separated list. `amenities`, `price_history`,
  `price_per_sqm`, `confidence`, `sales_progress` and `price_position` are contract fields
  now: on a replace/backfill adoption, when the item
  supplies a value they are written and not listed; they appear only when the item omits or
  `null`s them and a non-null legacy value becomes null (patch never emits this warning and
  keeps omitted fields). `pois` remains a non-contract field and still appears when its legacy
  value is cleared.

Item outcomes: `accepted`, `noop` (same revision, same semantic hash), `stale` (older revision;
reply carries current revision in `currentRevision`), `conflict` (same revision, different hash,
or a site row identity conflict: `reason` is `other_source_conflict`, `legacy_row_ambiguous` or
`identity_conflict`; nothing is written for that item), `invalid`, `withdrawn`, `media_failed`.
`invalid` and `conflict` are per-item and do not reject
the rest of the batch. Media outcomes: `uploaded`, `already_present`, `pending`, `rejected`
(e.g. `media_hash_mismatch`, `media_kind_not_enabled`, `media_provenance_missing`,
`media_provenance_invalid`, `media_captured_at_basis_invalid`,
`media_source_page_not_allowed`, `media_host_not_allowed`, `media_category_not_allowed`,
`media_not_real_estate`, `construction_belongs_in_construction_updates`), `failed` (retry
window exhausted → item `media_failed`).

`GET …/batches/{batchId}/items?cursor=<opaque>&limit=<1..100>` returns
`{ items, nextCursor, hasMore }`; page order is input index; cursor is stable for the batch.

### 4.6 Item state (`GET …/items/{externalId}`)

Returns `{ externalId, revision, semanticHash, availability, withdrawn, replacementSourceId,
updatedAt, lastOutcome }`, or `404 item_not_found`. This is a metadata read used by a source to
resume or check reconciliation; it never returns media bytes or another tenant's data.

## 5. Dry run

`POST …/batches?dry_run=true` validates the whole batch and answers `200` (or a `4xx` for an
envelope/auth error) with per-item receipts and writes nothing: no D1 batch/evidence row, no R2
object, no content write, no queue message, no media fetch, no count against rate limits.
Receipts are:

```json
{
  "dryRun": true,
  "siteId": "…", "source": "…", "mode": "replace", "bodyHash": "…",
  "items": [
    { "index": 0, "externalId": "jade", "outcome": "accepted", "wouldWriteRevision": 12,
      "semanticHash": "…", "reason": null, "warnings": [],
      "media": [ { "order": 0, "sha256": "…", "outcome": "accepted", "reason": null } ] },
    { "index": 1, "externalId": "old", "outcome": "stale", "wouldWriteRevision": null,
      "reason": "current_revision:15", "warnings": [] },
    { "index": 2, "externalId": "bad", "outcome": "invalid", "reason": "lat_without_location_precision", "warnings": [] }
  ]
}
```

Outcomes are `accepted | noop | stale | conflict | invalid` (plus `withdrawn` for a tombstone
that would be accepted), each with a reason and a `warnings` array. Dry-run receipts carry the
same non-fatal per-item warnings as live results: `unknown_place_id` when a non-null `place_id`
matches no published `places` row, `location_downgrade` when the replace/adoption would clear
existing `lat`/`lng` or lower the existing row's `location_precision`, and
`field_cleared_on_adopt:<fields>` listing the non-null legacy-row fields that would become null
on adoption (§4.5). The item still validates and would be accepted; warnings never block a
write. A dry run checks the site rows for the same
identity/adoption plan a live write uses: an item that would adopt legacy rows reports
`accepted`, and one that would hit `other_source_conflict`, `legacy_row_ambiguous` or
`identity_conflict` reports `conflict` with that reason and writes nothing. Dry run checks
schema/field syntax, revision comparison against current stored state, semantic hash equality,
and for media only syntax,
category/is_real_estate/kind allow rules, and whether the host is on the source's allow-list
(and whether a direct-upload hash is referenced syntactically). It does **not** fetch media,
does not check media byte hashes or dimensions against downloaded bytes, and does not
check/require the bytes to be present for a URL entry. For `mode: "reconcile"`, `dry_run` is
unnecessary because reconcile already writes nothing.

## 6. Revisions, idempotency, patch semantics and withdrawal

### 6.1 Revision and hash rules (per `(siteId, source, externalId)`)

- `revision` is a positive integer strictly increasing per external id; gaps are allowed.
- `semanticItemHash` = SHA-256 over RFC 8785 canonical JSON of the declared item with **transport
  URLs excluded** (every `media[].url` and `constructionUpdates[].url`; direct-upload references
  use `sha256` and remain in the hash). Provenance, category, is_real_estate, score/rank,
  captions/alt, order, kind, dimensions, mime, revision, facts and copy are included,
  including `facts.amenities`, `facts.priceHistory`, `facts.pricePerSqm`, `facts.confidence`,
  `facts.salesProgress` and `facts.pricePosition` (values, array
  order, dates, priceMax, currencies and reasons). Changing any of them requires a higher
  `revision`; different content at the same revision is `conflict`. A changed media locator URL
  with the same `sha256` is not a semantic change.
- Incoming `revision > stored`: accept; write the item (and evidence).
- Incoming `revision == stored` and same `semanticItemHash`: `noop`; no content or the media is
  touched (a replay of the same batch is a no-op end-to-end).
- Incoming `revision == stored` and different `semanticItemHash`: `conflict` per item; nothing
  is written, the source must use a higher revision. The response includes `currentRevision`.
- Incoming `revision < stored`: `stale` per item; nothing is written; response includes
  `currentRevision` and `currentSemanticHash`.
- A batch-level replay is keyed by `(siteId/tenant, source, mode, bodyHash)` and returns the
  existing batch with no second job, even if its items are now stale.
- All writes for an item are ordered by revision. A media-only change and a withdrawal both
  consume a higher revision from the same unified per-slug sequence.

### 6.2 Patch semantics (precisely)

For both `patch` and replace-bearing field maps:

| Input | Meaning |
| --- | --- |
| field absent in a `patch` | unchanged; the stored value stays as it is (including null) |
| field present with value `null` | **not published**; stored as null and served as absent/unknown |
| field present with real value | stored and served |
| field absent or `null` in a `replace` | not published; a previously stored value is cleared |
| media absent in a `patch` | existing media references unchanged |
| media present as `[]` in a `patch` | all media references cleared (unreferenced, not deleted) |
| media present as a list in a `patch` | replaces the ordered media reference set for the item |
| media present as a list in a `replace` | replaces the set; omitted media clears it |
| `constructionUpdates` follow the same absent/null/list rules as `media` |
| sourced facts (`amenities`, `priceHistory`, `pricePerSqm`, `confidence`, `salesProgress`, `pricePosition`) | absent in a `patch` keeps the stored value; `null` clears; a present array/object replaces the whole value; absent or `null` in a `replace` clears |
| `coverIndex` absent in a `patch` | unchanged; `null` clears; a number re-points within the list |

A cleared value never falls back to a previous revision or another locale; the front may apply
its own display fallback (as the content contract states). Empty string is invalid for nullable
string fields; `0` is valid only where zero is a real fact (e.g. a count) and never means
unknown.

### 6.3 Withdrawal lifecycle

- A withdrawal is an explicit item at a **higher revision** with `withdrawn: true` (a tombstone),
  optionally `replacementSourceId` naming another listing from the same source/site that must
  exist and be active to be referenced (unique verified replacement); otherwise the field is
  null. Absence from a batch or reconcile never withdraws a listing.
- On acceptance the listing rows stay in the site's D1 as evidence with `withdrawn = true`,
  `withdrawn_at = acceptedAt`, `availability` kept at its stored value, and any
  `replacement_source_id`; the public path answers **HTTP 410 Gone** for both locales with a
  small localized human page ("No longer listed" / "Ya no está publicado") and a link to its
  town/place page (`town_slug`). **No redirect**: a 410 is the answer even when a replacement is
  named; the page may link to the replacement listing. The tombstone write **merges** into the
  stored row: it sets only `withdrawn`, `withdrawn_at`, `availability` and
  `replacement_source_id` and keeps every other stored field (`town_slug` above all, plus copy,
  price/place facts, `place_id`, gallery/cover and metadata), so the 410 keeps its town link and
  the tombstone remains inspectable evidence.
- Withdrawn rows leave every public listing read (`content-v2` `entries` excludes them by
  default; `translations` excludes them), every sitemap (`/sitemap-*.xml`), and any listing
  feed. Public detail rendering sees the withdrawn tombstone only to produce the 410 page and
  never a listing card. Direct `entry` lookups by slug retain enough to answer 410; the engine
  gate answers 410 before the front's 404.
- A later higher revision with `withdrawn: false` (or omitted in a replace) restores the listing
  (200, back in sitemaps). A replay of the withdraw at the same revision is `noop`; a stale
  withdraw is `stale` and does not change state.
- Availability states are independent: `sold_out` and `delivered` rows stay 200 and keep their
  status; `withdrawn` is never stored in the availability enum.

## 7. Media flow

**Where media lands:** in the receiving site's own EmDash media library, referenced by the
listing's `cover` / `gallery` image values (`{provider:"local", id, alt, mimeType, filename,
width, height, meta:{storageKey}}`), exactly like owner uploads. The site serves its own copy
through the existing `/_image` path with responsive widths/srcset and never hotlinks the source
or `static.casamigo.net`. This fits the site standard ("all images are in the media library";
one local image id per image) and rule 8 (content is live data). Step 10b staged assets are not
used for listing media: they are release-bound front blobs in a manifest, invisible until a
release references them, installed under an owner publish grant, and GC'd by release history;
listing images are CMS content, edited/served live and must be selectable in the media library.
**No placeholders:** a listing with no qualifying media keeps `cover: null`/empty gallery and
the front shows its honest no-photo state.

**Manifest and photo classification:** ordered `media[]` as in §4.2 with `kind`, `category`
(`construction | showroom | interior | exterior | amenity | floor_plan | render`),
`is_real_estate`, `score`, `rank`, `captured_at`, `captured_at_basis`, `sha256` identity, URL
locator, dimensions, mime, order, EN/ES caption and alt, evidence-only `source_page`,
structured `usage_provenance`, and `cover_index`; plus the separate ordered
`constructionUpdates[]` (category `construction`, required `captured_at` and
`captured_at_basis`, outside the gallery). The source never sends `document`, `other`, or
`is_real_estate: false`; those media entries are rejected. The marketing gallery is `showroom`,
`render`, `interior`, `exterior` and `amenity` ordered by score/order, and the cover points at
the best `showroom`, `render` or `exterior` image. `floor_plan` travels as typed media
(`kind: "floor_plan"`), is accepted and stored with its category, and may remain unused by a
front on day one. Construction images are stored in the site's media library with their
category kept and referenced by `construction_updates`; they never enter the gallery/cover.
All of these are kept on the site's media metadata / listing fields and in the platform's
media evidence table (`ingest_media`), including order, EN/ES alt/caption, provenance, hash
and dimensions. On the listing itself, gallery `usage_provenance` is stored as a **JSON string**
in the gallery repeater subfield because EmDash repeaters reject `json` subfields; consumers
must `JSON.parse` that string (treat null/empty as absent) and read the structured copy from
`cover_meta` or `construction_updates` when present. Captions and alt text come only from the
source's vision step; missing translations stay null and are never inferred.
**Per-locale cover localization:** each locale row's `cover` image value carries that row's
locale `alt` and `caption` (from the same locale's source entry; `null`/absent when the source
sent none, never a fallback to EN or to the media filename). `cover_meta` keeps both locales
side by side as `alt: { en, es }` and `caption: { en, es }` (null for an untranslated locale).
The shared EmDash media library record carries no alt/caption (ingestion `media_upload` omits
them), so EmDash's provider normalization never fills a missing locale from another locale.

**Freshness field `last_activity_at`:** the platform stores an indexed listing field
`last_activity_at` = **max of `price_sheet_date_max` and the newest
`constructionUpdates[].captured_at` whose `captured_at_basis` is `camera` or
`source_modified`** only. `updated_from_source_at` stays its own field and does **not** count
as activity, and a construction update with `first_seen` (or any re-sync time) never counts as
freshness. A newer qualifying construction update or a new price observation advances it; it
is recomputed on every accepted replace/patch from the merged listing facts (null when neither
input is dated). The value is always a calendar date (`YYYY-MM-DD`): a qualifying
`captured_at` instant is reduced to its date part before it can advance the field. The three
price/activity date fields (`price_sheet_date_min`, `price_sheet_date_max`,
`last_activity_at`) are EmDash **string** fields constrained by the validation pattern
`^[0-9]{4}-[0-9]{2}-[0-9]{2}$` (EmDash has no native date type); the writer always sends
`YYYY-MM-DD`. The deprecated `price_sheet_date` is a plain string with **no** pattern so
legacy rows on existing sites that hold ISO timestamps stay valid; new writes still send the
date part.

**Coverage and display holds — policy split (same for every tenant):**

- **Platform owns withdrawal and its public consequences.** The platform (ingestion + engine)
  stores and publishes the data, excludes `withdrawn = true` listings from `content-v2` lists
  and every sitemap, and serves the localized 410 tombstone page. It also reports
  `coverage.withCover` / `coverage.awaitingPhotos` and the per-basis cover counts (§4.5).
- **Front owns display holds.** The platform never hides or holds a listing for missing photos
  or any other presentation rule. The front decides display holds such as hiding a listing
  without an eligible marketing cover and deriving "awaiting photos" from the absence of a
  cover; it shows the honest no-photo state when it displays the listing.
- **No placeholders:** a listing with no qualifying media keeps `cover: null`/empty gallery and
  the front shows its honest no-photo state.

**Identity, locator and refresh:**

- Identity is the **sha256 of the original bytes**, not the URL. A URL is a locator only. The
  platform fetches a given `sha256` at most once per site; the same bytes across many listings
  or revisions dedupe to one media-library item referenced many times.
- A changed URL with the same `sha256` is not fetched again. A changed image must arrive as a
  new `sha256` in a higher revision; the platform fetches only a new hash. Paths are not assumed
  content-addressed (the source's stable `/property-images/<dev>/<name>.webp` names are readable
  naming conventions, not byte-addressed).
- Every fetch/download is verified against the declared `sha256` after download. A mismatch
  rejects **that media entry** (`media_hash_mismatch`); the rest of the item (other media and
  the listing content) is still accepted. A rejected cover leaves cover null; nothing is
  substituted or inferred. Missing or invalid provenance (`source_page`, `captured_at`,
  `captured_at_basis`, structured `usage_provenance`), a Drive/Google Docs host or
  credential-looking query in `source_page`, or no public original and no direct-upload bytes
  rejects that media entry; media with no qualifying original never ships. `source_page` is
  evidence only and is never rendered to visitors.
- Media dropped from a listing is **unreferenced, not deleted immediately**. It is collected
  later following the step-10b retention pattern: unreferenced bytes/rows are retained for a
  14-day grace period and removed by GC only when no live listing/release references them (and
  after the same bounded reference check); provenance/evidence rows stay under §9.

**Fetching and direct upload:**

- **Allow-list:** HTTPS only, hostnames from the source's `media_allow_hosts` (never per
  tenant). For `srv-content-platform` this is `static.casamigo.net` (plus stable developer
  HTTPS originals if ever approved); no Drive, no auth, no cookies. Requests to private,
  loopback, link-local or metadata addresses are refused, redirects limited to the allow-list
  (max 3 HTTPS), response size streamed with a 16 MiB per-file cap, content types
  `image/jpeg|png|webp|avif`, 20 s connect/read timeout. SSRF checks run before connect.
- **Direct upload (equivalent path, kept):** `PUT /api/ingest/v1/media/{sha256}` with
  `X-Headless-Site`, `Authorization`, `Content-Type` image/* and raw bytes streams to a
  content-addressed intake key in the **receiving site's own R2 bucket** (its media-library
  bucket, site-scoped `ingest-intake/<sha256>` prefix, reached through that site's own Worker);
  never a shared platform bucket. The worker hashes while streaming, rejects a mismatch
  (`422 media_hash_mismatch`), accepts at most 16 MiB, and makes `HEAD` answer presence.
  Replaying the same PUT is idempotent. Unreferenced intake bytes are GC'd after 14 days; a
  later accepted item references the `sha256` with the same provenance/order/metadata
  requirements as a URL entry and the bytes join that site's media library. No fetch is needed
  for these.
- **Async after acceptance:** content acceptance never waits on media. Media jobs are queued per
  accepted item/hash; retries use exponential backoff with jitter (roughly 1 m, 5 m, 15 m, 1 h,
  4 h, 12 h; honour `Retry-After`; per-origin host concurrency cap 4 and rate ~4 requests/s
  burst 8 for normal drip; backfill against `static.casamigo.net` uses concurrency 2, rate
  ~2 requests/s burst 4). Retries continue for up to **24 hours**; after that the item result is
  `media_failed`, its status stays visible on the batch and item endpoints, and the rest of the
  item remains. `POST …/batches/{batchId}/retry` retries only failed media for that batch (same
  revision; bounded attempts), never creates a second listing revision or duplicate media.
- **Schema on media library rows:** EmDash media items already carry `content_hash` (dedupe),
  `width`, `height`, `alt`, `caption` and a storage key. Shared metadata is kept in the media
  item where supported and in the listing's gallery entries (additive subfields in §10) plus
  the platform evidence metadata (all EN/ES alt/caption, order, provenance, hash, dimensions).
- **Backfill throttle:** `mode: "backfill"` is a separate throttled traffic class: at most one
  active backfill batch per source/site, ≤ 200 listings and ≤ 8,000 media references per batch,
  origin-host concurrency/rate caps above, resume from batch status + per-item results, and the
  same queue lease recovery. A sizeable backfill (e.g. ~790 listings and 15–30k images)
  proceeds batch by batch; identical hashes are never re-fetched; an interrupted batch resumes
  by re-enqueuing its pending items and retrying failed media without duplicating content or
  media. The source should keep media URLs stable long enough for retry (mirror or stable host).

## 8. Limits and rate limits

| Limit | Drip (`replace` / `patch`) | Backfill (`backfill`) | Reconcile |
| --- | --- | --- | --- |
| Items per batch | ≤ 50 | ≤ 200 | ≤ 2,000 |
| Media references per batch | ≤ 1,000 | ≤ 8,000 | 0 |
| Media references per item | ≤ 100 | ≤ 100 | 0 |
| Request body | ≤ 4 MiB | ≤ 8 MiB | ≤ 2 MiB |
| Batches per source/site | ≤ 1 accepted batch per rolling hour; typical <100 changed listings/day | ≤ 1 active backfill batch; ≤ 4 batches/hour; requires `ingest:backfill` | ≤ 1/hour (weekly practice) |
| Direct upload file | ≤ 16 MiB, streamed | ≤ 16 MiB, streamed | — |
| Dry run | does not consume batch rate; ≤ 60/hour/source | same | n/a |

Limits are enforced before writes; an over-limit request returns `413` or `429` with
`Retry-After`. Replays of the same `(tenant, source, mode, bodyHash)` do not consume rate and
return the existing batch. The source's drip client sends small changed-only batches (1–5
items typical) and a weekly reconcile digest; the weekly digest is never a bulk patch.

## 9. Evidence storage, retention and citation

Dated records are first-class evidence, not just the current CMS state:

- **Platform D1 (`headless-platform`)** new tables (migrations to be added with the build):
  `ingest_sources`, `ingest_batches` (id, source, site_id, customer_id, mode, body_hash,
  body_r2_key, status, counts_json, created_at, completed_at, lease/attempts), `ingest_batch_items`
  (batch_id, index, external_id, revision, semantic_hash, outcome, reason, cms_ids_json,
  media_json, timestamps), `ingest_records` (site_id, source, external_id, revision,
  semantic_hash, content_hash, observed_at, accepted_at, availability, withdrawn,
  replacement_source_id, payload_r2_key; unique per site/source/external/revision+hash),
  `ingest_events` (withdrawals and accepted changes with revision/hash/date/source),
  `ingest_media` (site_id, source, sha256, mime, bytes, width, height, source_page, captured_at,
  captured_at_basis, usage_provenance, media_id, storage_key, first_seen_at,
  last_referenced_at, status),
  `ingest_reconcile_reports` (optional, small reports),
  `ingest_site_deletions` (site_id, customer_id, deleted_at — the deletion tombstone used by
  the retention sweep and the post-deletion citation window).
- **Platform R2 evidence bucket** (`wh-ingest-evidence`, one account bucket, shell config same
  for every tenant; objects isolated by `sites/<siteId>/` prefix, never cross-site keys):
  immutable canonical JSON of each accepted revision/event at
  `sites/<siteId>/<source>/<yyyy>/<mm>/<semanticHash>.json`, raw accepted batch envelopes under
  `sites/<siteId>/<source>/batches/<batchId>.json`, and failed/rejected batch bodies under the
  same isolated prefix. This bucket holds **JSON evidence only**; no media bytes and no media
  staging/intake bytes are ever placed in a shared platform bucket. Media bytes and any
  intake/staging live in the receiving site's own R2 bucket (`<siteId>-media`), never here.
  Nothing in the bucket is public; no route serves it directly.
- **What evidence means:** every accepted revision (content, media-only or tombstone) keeps its
  own dated, immutable record with source, external id, revision, semantic/content hash,
  observed/accepted timestamps and payload. For current listing state, sites' EmDash holds the
  published live row (D1 + media library R2). The evidence copy is the dated record that
  research and content jobs cite.
- **Citation:** internal platform consumers query a dashboard internal read route (same
  `PLATFORM_INTERNAL_TOKEN` actor pattern, tenant checked) and reference an evidence record by
  `(siteId, source, externalId, revision, semanticHash)`; a content job's pinned manifest
  records that evidence id/hash/as-of date, so a generated piece can cite the dated record it
  read. Evidence reads are read-only and never expose another tenant.

  `GET /api/internal/platform/sites/:siteId/ingest/evidence?tenantId=<customerId>&source=<source>&externalId=<id>&revision=<n>&semanticHash=<64 hex>`
  with `Authorization: Bearer <PLATFORM_INTERNAL_TOKEN>` (app bearer only, constant-time
  digest comparison, no user session/cookie read). Returns
  `{ evidence: { evidenceId, siteId, tenantId, source, externalId, revision, semanticHash,
  contentHash, observedAt, acceptedAt, asOf, availability, withdrawn, withdrawnAt,
  replacementSourceId, evidenceKey }, citation: { evidenceId, siteId, source, externalId,
  revision, semanticHash, asOf }, payload }` with `cache-control: no-store`. Any other
  tenant, unknown tuple or absent record gets the same `404 { error: "evidence_not_found" }`;
  a missing/unreadable evidence payload is `502 { error: "evidence_payload_unavailable" }`.
  During the 90-day post-deletion retention window the tenant is resolved from
  `ingest_site_deletions`; after the sweep purges the evidence the tuple is 404.
- **Retention:**
  - Accepted listing evidence records and withdrawal events: kept for the life of the site and
    90 days after site deletion/tenant deprovisioning, then purged (including R2 objects).
  - `ingest_media` provenance metadata: same life of site + 90 days.
  - Raw batch envelopes and per-item result rows: 13 months for idempotency/audit, then purged
    (canonical accepted evidence remains under the point above). Failed/rejected raw bodies:
    90 days.
  - Site media-library bytes, intake and unreferenced staging: life of the site in the site's
    own R2 bucket until unreferenced-GC (§7) or site deletion. Never referenced intake bytes:
    14 days in that same site bucket, then GC.
  - All retention values are shell constants, identical for every tenant; no per-tenant flag.
  - **Sweep and dry-run:** the Worker's hourly scheduled tick (`minute 23`) runs
    `sweepIngestRetention` beside the existing intake/media GC: accepted evidence, withdrawal
    events, media provenance and their R2 payload objects for sites deleted more than 90 days
    ago (recorded by `ingest_site_deletions`), failed batch rows/bodies older than 90 days, and
    all other batch rows/items/bodies older than 13 calendar months; a site's evidence is never
    purged while the site exists. `GET /api/internal/platform/ingest/retention` (same internal
    bearer, `no-store`) returns the same selection counts without deleting anything:
    `{ dryRun: true, at, retention: { cutoffs, selected, removed (all zero), failures }, intake:
    { sites, candidates, failures } }`. The route never triggers the purge itself.

## 10. Exact additive schema changes (generic, same for every site)

Existing seed on the current branch already defines `listings`, `places`, `signals`,
`datasets`; the day-one fields that already exist need no schema change: `title`, `summary`,
`brief`, `memo`, `verdict`, `rating`, `source_id`, `town`, `town_slug`, `neighbourhood`, `lat`,
`lng`, `price_from`, `price_to`, `currency`, `price_sheet_date`, `size_m2_min/max`,
`bedrooms_min/max`, `property_types`, `delivery_status`, `delivery_date`, `total_units`,
`developer`, `freshness`, `freshness_as_of`, `price_per_sqm`, `price_history`, `construction`,
`amenities`, `pois`, `gallery`, `cover`, `updated_from_source_at`, `bathrooms`,
`lot_area_m2_min/max`, `financing_plan`, `unit_types`. Locale pairing is EmDash's built-in
`locale` / `translation_group`; `slug` is the external id per locale.

**New fields on `listings`** (all optional at schema level; shared/non-translatable; `null`
when unknown — never `0`/empty):

| Field | Type / validation | Purpose |
| --- | --- | --- |
| `source` | string, indexed | source key (e.g. `srv-content-platform`); identity is `(source, source_id)` per locale, with `slug` = source_id per locale. Existing `source_id` stays. |
| `place_id` | string, shared | optional source place identifier from `facts.placeId` (null when none); written verbatim, not a required foreign key to `places`; a non-null value matching no published `places` row is accepted with warning `unknown_place_id` and counted in `coverage.unknownPlaceId` |
| `neighbourhood_slug` | string, indexed | normalised neighbourhood within `town_slug`; nullable |
| `location_precision` | select `place \| exact \| none`, indexed | precision of any coordinates; null only when no precision was supplied (then coordinates null/invalid) |
| `availability` | select `available \| sold_out \| delivered`, indexed | listing-level evidenced availability only; `reserved`/`sold` exist only in `unit_inventory` and are invalid here; null unknown; never `withdrawn` (see lifecycle) |
| `withdrawn` | boolean, indexed (default `false` for existing rows) | withdrawal tombstone lifecycle; true answers 410 |
| `withdrawn_at` | datetime | when withdrawal was accepted; null otherwise |
| `replacement_source_id` | string | optional unique verified replacement external id; null otherwise (no redirect) |
| `price_sheet_date_min`, `price_sheet_date_max` | string, pattern `^[0-9]{4}-[0-9]{2}-[0-9]{2}$` (YYYY-MM-DD), indexed | listing-level observed price date bounds; front reads min/max; kept alongside per-unit dates |
| `price_date_basis` | string | `printed \| drive_modified \| first_seen` for the listing-level bound(s); per-unit basis in `unit_inventory` |
| `unit_inventory` | json | per-unit/type inventory with unit type, bedrooms, bathrooms, size, price, currency, per-unit `sheetDate`/`sheetDateBasis`, availability (`available \| reserved \| sold` or null); null when unstated |
| `notices` | json, translatable | source-stated notices per locale (list of strings); null when none |
| `construction_updates` | json, shared | ordered construction update references with date, basis and media identity: `{sha256, mediaId?, storageKey?, category:"construction", captured_at, captured_at_basis, order, source_page, caption:{en,es}, alt:{en,es}, usage_provenance}`; null when none; outside gallery/cover |
| `last_activity_at` | string, pattern `^[0-9]{4}-[0-9]{2}-[0-9]{2}$` (YYYY-MM-DD), indexed | max of `price_sheet_date_max` and the date part of newest `construction_updates[].captured_at` with `captured_at_basis` `camera` or `source_modified` only; `updated_from_source_at` and `first_seen` do **not** count; recomputed on every accepted write; null when neither is dated |
| `confidence` | json, shared | source-computed `facts.confidence`: `{level, reasons, reasonsEs, sourcesNewest}`; null when unknown (§4.2) |
| `sales_progress` | json, shared | source-computed `facts.salesProgress`: `{soldShare, unitsPrinted, sold, asOf, stale, change, changeNullReason}`; null when unknown (§4.2) |
| `price_position` | json, shared | source-computed `facts.pricePosition`: `{types: {<unitType>: {value, currency, statedValue, statedCurrency, rateAsOf, townMedian, ratio, cohortSize, indicative}}}`; null when unknown (§4.2) |

**Sourced JSON fields (`confidence`, `sales_progress`, `price_position`):** these three
optional `json` fields are declared on `listings` in `site/seed/base.json`; values are
written by the source only (`facts.confidence`, `facts.salesProgress`,
`facts.pricePosition`) and never derived by the platform. Adding them is additive: an existing
site receives them through `syncSiteSchema` (`/wh-schema-sync`) when the engine release is
uploaded with `packages/sites/scripts/update-sites.mjs`, or on a fresh site from the seed.
They are **not** added by an ordinary ingestion write to an existing site, so the engine/fleet
update must run before sources send values for them.

**Existing fields brought into the ingestion contract (no schema change):** three existing
shared `json` fields on `listings` in `site/seed/base.json` are written from source facts and
are no longer treated as legacy-only fields:

| Listing field (`site/seed/base.json`) | Schema type | Wire fact | Contract shape |
| --- | --- | --- | --- |
| `amenities` | json (shared) | `facts.amenities` | `string[]` |
| `price_history` | json (shared) | `facts.priceHistory` | `{date, price, priceMax, currency}[]` |
| `price_per_sqm` | json (shared) | `facts.pricePerSqm` | `{currency, indicative, values}` |

All three fields already exist (no seed/schema change or migration); the new part is the wire
facts, their shapes and validation in §4.2. Values are written as sent by the source and never
derived; null when unknown. Legacy rows may hold other/legacy JSON shapes in these fields; a
contract write replaces the value with the contract shape. On a replace/backfill adoption an
item that omits or nulls the fact clears the legacy value (reported by
`field_cleared_on_adopt`); a patch adoption keeps an omitted legacy value and only an explicit
`null` clears it. `pois` is not part of the contract (no wire fact) and remains a legacy
non-contract field cleared on replace/adoption (kept on patch).

**Superseded field:** the old `price_sheet_date` is deprecated. It is a plain **string with no
validation pattern** (legacy rows on existing sites hold ISO timestamps, and a pattern would
make them unreadable/unwritable; no data migration is done). It is still written equal to the
`price_sheet_date_max` date part when that is known (and null otherwise) so existing readers do
not break, and it is marked deprecated in the seed schema/docs; new consumers (including the
front) read `price_sheet_date_min` / `price_sheet_date_max` (or `price_sheet_date_max` and
`price_date_basis`). The schema sync retypes it in place from `datetime` to `string` and sets
the pattern on the three date-only fields (including sites that carried a temporary workaround
with plain string fields).

**Existing field extensions:**

- `delivery_status` option list adds `delivered` beside existing values (`ready`,
  `under_construction`, `presale`, `unknown`); null/unknown remain null/`unknown` only when the
  source states it; `delivered` remains a 200 state.
- `gallery` repeater subfields add: `alt` (string), evidence-only `source_page` (string, never
  rendered), `captured_at` (datetime), `captured_at_basis` (select: `camera | source_modified |
  first_seen`), `content_hash` (string), `width` (number), `height` (number), `category`
  (select: `showroom | render | interior | exterior | amenity`), `is_real_estate` (boolean),
  `score` (number), `rank` (integer), `usage_provenance` (text: a JSON-encoded structured
  record because EmDash repeater subfields reject `json`; consumers must `JSON.parse` it).
  Existing `image` (media value/id) and `caption` remain; order is array order. Only marketing
  categories and `is_real_estate: true` are stored in the gallery; construction and floor plans
  are not in the gallery. `construction_updates` entries keep per-locale `caption: { en, es }`
  and `alt: { en, es }` (null where untranslated) beside the structured `usage_provenance`.
- `cover` is an `image` field, **translatable on `listings`** (schema sync flips an existing
  shared field in place) so each locale row holds its own media value (`provider`, `id`, `alt`,
  `caption`, `mimeType`, `filename`, `width`, `height`, `meta.storageKey`); `alt` and `caption`
  are the current locale's values only (null/absent when the source sent none; no EN or
  filename fallback). Its provenance/hash/alt/caption in EN and ES live in `cover_meta` JSON
  shared field: `{source_page, captured_at, captured_at_basis,
  usage_provenance, content_hash, width, height, alt:{en,es}, caption:{en,es}, category,
  is_real_estate, score, rank}` (the front reads cover provenance from the collection;
  `source_page` stays evidence-only and is never rendered). Only a `showroom | render |
  exterior` media entry can be the cover.

**Ingested-row marker (consumer contract):** schema sync adds the new optional fields to an
existing site's `listings` collection, and EmDash fills schema defaults on existing rows (for
example `withdrawn = false`). A default is therefore **not** an ingestion signal. Treat a row as
an ingestion/contract row **iff `source` is non-null and non-empty** (the ingest source key, e.g.
`srv-content-platform`) **and `source_id` is non-null** (the external id, equal to `slug`); its
identity is `(source, source_id)`. The ingestion writer sets both on every row it creates or
updates (replace and patch, both locales); a withdrawal tombstone merges the stored row and
preserves them. `source` is a plain optional string with no schema default and is never written
by legacy imports or owner content. The site row stores no ingest revision: the revision
remains on the platform (`ingest_records`, `ingest_batch_items`, item result
`writtenRevision`); EmDash row `version`/`updatedAt` is not the ingest revision. Every row
without that marker is legacy/owner content: ignore its contract lifecycle fields (`withdrawn =
0` is only the schema default and harmless; do not treat it as a tombstone or as ingestion
coverage) and do not expect step-11 fields (`place_id`, price dates, `availability`,
`cover_meta`, etc.) to be populated. Never infer ingested rows from `withdrawn`, `source_id`
alone, `availability`, or any other pre-existing/defaulted field.

**Adopting legacy rows in place:** an accepted item `(source S, source_id X)` for a locale with
no row marked `(S, X)` is matched against legacy rows (`source` null or empty) in that locale.
A legacy row matches when its `slug == X` or its legacy `source_id == X`. If one row matches,
the writer updates that row in place instead of creating a row: it sets `source = S`,
`source_id = X` and the contract fields, and keeps the row `id`, `slug`, `translation_group`
and URL unchanged. Adoption happens once; the row then carries the ingested-row marker and
later writes update it normally. Rules:

- **Pair:** when legacy EN and ES rows both exist they are adopted as the pair (each keeps its
  own id/slug/group). When only one locale's legacy row exists, that row is updated first and
  the missing locale is created with `translationOf` the adopted row, joining its
  `translation_group`. When no legacy row matches, the row is created normally (with paired
  locales sharing one `translation_group`).
- **Never take over another source:** a row whose `source` is non-null and differs from `S` is
  never updated or adopted; the item is not written, with per-item outcome `conflict` and reason
  `other_source_conflict` (dry run reports the same).
- **Ambiguity is never guessed:** more than one legacy candidate row in a locale gives
  `conflict` / `legacy_row_ambiguous`; a same-source row whose `source_id` differs from `X`
  gives `conflict` / `identity_conflict`. Nothing is written for a conflicted item.
- **Replace clears legacy fields:** replace and backfill write the whole contract row, so
  legacy fields that are not part of the ingestion contract are explicitly cleared (`null`) on
  an adopted or replaced row: `construction`, `freshness`, `freshness_as_of`, `memo`,
  `neighbourhood`, `pois`, `rating`, `sold_pct`, `town`, `verdict`. The sourced contract facts
  `amenities`, `price_history`, `price_per_sqm`, `confidence`, `sales_progress` and
  `price_position` follow the mode's semantics above: on a
  replace/backfill adoption they are kept only when the item supplies non-null values and are
  cleared (still reported) when the item omits or sends `null`; on a patch adoption an omitted
  fact keeps the stored legacy value and only an explicit `null` clears it. `pois` is always
  cleared on replace/backfill as a non-contract field. Patch leaves fields the item does not
  carry untouched. Withdrawals are merges and never clear fields. Adoption emits non-fatal
  per-item receipt warnings for data dropped by the write: `location_downgrade` and
  `field_cleared_on_adopt:<fields>` listing the non-null fields that became null (§4.5, §5);
  both are counted in run status coverage.
- **Evidence:** the accepted/overwritten event detail and the dated revision evidence JSON
  record `adopted_legacy_row` keyed by locale:
  `{ "<locale>": { before: { id, slug, locale, status, translation_group, source: null,
  source_id, created_at, updated_at, published_at, data }, mode, cleared_fields } }`. `before`
  is the row snapshot taken before the in-place update; `mode` is `replace`, `backfill` or
  `patch`; `cleared_fields` lists the legacy fields that held a non-null value before and
  were cleared by the write (the remaining non-contract fields above, plus `amenities`,
  `price_history`, `price_per_sqm`, `confidence`, `sales_progress` and `price_position` only
  when a replace/backfill item does not supply them;
  empty for patch).

**Indexes to add** (through `schema-sync` / new seed): `source`, `neighbourhood_slug`,
`location_precision`, `availability`, `withdrawn`, `price_sheet_date_min`,
`price_sheet_date_max`, `last_activity_at`, and composite lookup support `(source, source_id)`
where EmDash supports it; existing listed indexes stay. `CONTENT-V2.md`'s indexed-field list
gets the added indexed fields in the same build.
- `construction_updates` is a JSON array field as listed above; `floor_plan` media is stored in
  the site media library with its category (and listing references if enabled later) without
  entering `gallery`/`cover`; no placeholder image is ever written.

**Engine/front behaviour changes (contract, additive):**

- Public `content-v2` reads exclude `withdrawn = true` rows from `entries` and `translations`
  by default; `entry` can still resolve a withdrawn row so the site answers 410. Sitemaps exclude
  withdrawn rows. A generic withdrawn gate (engine/site Worker) answers 410 for a declared
  collection detail route whose resolved row is withdrawn, with a localized page and link to
  the town/place page; no redirects. `sold_out` and `delivered` rows remain normal 200 responses.
  Withdrawal and its 410/exclusion are the platform's responsibility; display holds such as
  hiding a listing without an eligible cover are the front's decision and never a platform hide.
- `places`, `signals`, `datasets`: the first build covers **`listings` only**; `places` come
  later with the same envelope keyed by its existing `town_slug`, then `signals`/`datasets`.
  No tenant flag; no Atlas/REAI-specific field or branch.

## 11. Dry-run and source-side, consumer-side split

| Owner | Work |
| --- | --- |
| **Platform (A)** | `/api/ingest/v1/*` routes on the dashboard Worker; source credentials/registry rows and allow-list enforcement; D1 migrations and evidence tables; platform evidence JSON bucket; `wh-site-jobs` `ingest-batch` / `ingest-media` kinds with lease recovery, retries, throttles, backfill resume; site MCP content adapter writing live published listings and media via site media library/R2 (site-scoped intake, never shared bucket); hash verification/dedupe/SSRF/limits; additive seed schema/indexes and schema-sync (incl. deprecated `price_sheet_date` = max); content-v2/engine withdrawal behaviour; internal evidence read/citation; docs and tests; no per-tenant config. |
| **Source / pipeline lead (B)** | Emit batches from `/srv/content-platform/mcp`: `dev_slug` + unified positive integer revision per slug (content, media-only, tombstone), paired EN/ES full replacement (or field patches where needed); day-one fields; `price_sheet_date_min/max` + basis and per-unit dates; static.casamigo.net `/property-images/` URLs + hashes **of the bytes actually served**/dimensions/mime/order/cover_index/EN-ES captions+alt (Spanish may be null)/evidence-only `source_page` (stable non-public permalink, never Drive/Docs or credential query)/`captured_at` with required `captured_at_basis` (`camera | source_modified | first_seen`, never a re-sync time)/structured `usage_provenance` (`basis`, `reviewed_mapping_ref`, `shareability`, `reviewed_at`); source vision classification per media (`category`, `is_real_estate`, `score`, `rank`, `captured_at`), never sending document/other/false real-estate; `constructionUpdates[]` with required date; explicit withdrawal tombstones (with optional verified replacement); weekly reconcile digest; drip client default dry-run, refusing live writes from test processes, with named `siteId`; source-side dependencies for new listings recorded in §13/Q2; use direct upload into the site's intake only where a public original is unavailable. |
| **Consumer / Atlas lead (C)** | Read the generic `listings` collection through `content-v2` (no special API or per-site config; `places` later); select ingestion rows by the marker in §10 (`source` non-null and non-empty with `source_id` non-null; legacy rows with `source: null` are not contract rows and their defaulted `withdrawn: false` is harmless); map day-one fields; listing-level `availability` (`sold_out`, `delivered` stay 200; reserved/sold only in `unit_inventory`); read `price_sheet_date_min/max` (not the deprecated `price_sheet_date`); answer withdrawn listings with the localized 410 page (engine gate where supplied); render local media via `/_image` responsive srcset, never hotlink; show no-photo state honestly; derive display holds / "awaiting photos" in the front from the absence of a cover (the platform does not hide listings); show construction updates from `construction_updates` outside the gallery (first_seen shown as "received", never as freshness); handle null Spanish alt/caption; never render `source_page`; cite dated evidence where used; W6 adapter proven against the disposable site before the first live drip. Production rights for `developer_shared`/`developer_public` accepted by the owner 2026-12-21 (production gate met, §13); staging accepts the recorded basis as-is. |

## 12. Test plan on a disposable tenant

Use a throwaway site created through normal intake (never a customer), e.g. a disposable tenant
such as `cust_disposable_intake`, with two source credentials: the real source allowed for that
tenant, and a second credential **not** allowed for it. Delete the throwaway site after.

1. **Auth and tenant authorization:** valid source → allowed site accepted; same token → another
   site `403 source_not_allowed_for_site`; second non-allowed credential `403`; missing/bad/
   revoked token `401`; wrong `X-Headless-Site` on media `403`; no token or plaintext in logs,
   D1 or evidence.
2. **Schema:** fresh seed creates `listings`/`places`/`signals`/`datasets` with new fields and
   indexes; existing site's `syncSiteSchema` adds only missing fields/indexes, preserves rows.
3. **Batch/idempotency/revision:** first `POST` accepted; exact replay returns same batch/id and
   no duplicate job; body hash mismatch `400`; same revision+same semantic hash `noop`; same
   revision+different hash `conflict`; older revision `stale` with current revision; newer
   revision accepted; media-only change and tombstone each advance the same revision sequence.
4. **Patch vs replace:** patch absent leaves value; patch null clears; patch present writes;
   replace omitted/null clears prior value; no fallback to old value or other locale; empty
   string invalid where nullable; `0` only as real value; unknown fields rejected per item.
5. **Locale pairing:** EN/ES rows share `translation_group` and `source_id` under `source`;
   shared facts identical; copy differs per locale; null copy stays null; public reads per
   locale; sitemap hreflang pairs; no machine translation invented.
6. **Day-one fields and prices/dates/location/freshness:** all fields round-trip;
   `price_sheet_date_min/max` + basis and per-unit dates retained; `price_sheet_date` kept equal
   to `price_sheet_date_max` and marked deprecated; unknown null not 0; `place` precision with a
   place pin accepted, coordinates without precision invalid, no coordinates → `none`, no
   inferred exact location; listing-level `availability` accepts only `available|sold_out|
   delivered|null`, rejecting listing-level `reserved`/`sold`; `sold_out` and `delivered` remain
   200 with status; `last_activity_at` = max(`price_sheet_date_max`, newest construction
   `captured_at` whose basis is `camera` or `source_modified`) only, ignoring
   `updated_from_source_at` and `first_seen`; a later revision overwrites source-owned fields
   and the overwrite is recorded in evidence.
7. **Withdrawal:** higher-revision `withdrawn:true` → 410 in both locales with localized page
   and town/place link; no redirect; removed from sitemaps and `entries`; replay no-op; stale
   withdraw no-op; newer un-withdraw restores 200 and sitemap; replacement id only links when
   verified unique.
8. **Media and classification:** URL on allow-list fetched server-side, hash verified, uploaded
   into site media library (`storageKey`), deduped across listings by sha256; changed URL same
   sha256 not re-fetched; new sha256 fetched; new hash higher revision refreshes; hash mismatch
   rejects only that media, rest accepted; missing provenance/no original rejects media;
   disallowed host/SSRF/oversize/wrong-type rejected; direct `PUT /media/<sha256>` verified,
   deduped, HEAD presence; dropped media unreferenced then GC after grace; `/_image` responsive
   widths, no hotlink; no placeholders when media absent; source vision fields round-trip
   (`category`, `is_real_estate`, `score`, `rank`, `captured_at`, `captured_at_basis`);
   Drive/Docs `source_page` hosts and credential-looking query params rejected, stable
   evidence permalinks stored and never rendered; structured `usage_provenance` round-trips
   (invalid shape rejects that media; `developer_shared` mapping recorded, production rights
   acceptance remains a gate); missing/unknown `captured_at_basis` rejected; `document`/
   `other`/`is_real_estate:false` rejected; gallery only marketing categories ordered; cover
   only from showroom/render/exterior; `floor_plan` accepted as typed media and unused in
   gallery; `constructionUpdates[]` stored outside gallery with required captured_at,
   captured_at_basis and category and references in `construction_updates`;
   `last_activity_at` advances on a new price date or newer construction date with
   `camera`/`source_modified` basis only, never `first_seen`; EN/ES captions/alt only from
   source (Spanish may be null, no inference/translation, never EN/filename fallback on the
   cover; `cover_meta` holds bilingual alt and caption); a place_id matching no published
   `places` row still accepts with per-item warning `unknown_place_id` and counts in
   `coverage.unknownPlaceId`; batch coverage counts
   `withCover`/`awaitingPhotos` and per-basis cover counts so blocked and full-rule covers are
   told apart; direct upload intake bytes live in the receiving site's R2, not a shared
   platform bucket.
9. **Drip/backfill/limits/dry run:** > 50 items or > 1,000 media or > 4 MiB rejected; second
   batch within rolling hour `429` with `Retry-After`; replay not counted; backfill allows 200
   items/8k media under throttle and one active batch; per-host concurrency/backoff on
   simulated 429/5xx; 24-hour media retry then `media_failed` visible in status; retry endpoint
   retries failed media only; `dry_run=true` returns per-item accepted/noop/stale/conflict/
   invalid with would-be revision, writes nothing, fetches no media (only syntax/allow-list),
   no rate consumed.
10. **Reconcile:** digest reports missing/stale/ahead/extra accurately; writes nothing; never
    deletes or withdraws extras.
11. **Evidence and citation:** accepted revisions/tombstones are immutable dated rows/objects;
    internal evidence read returns the dated record for the right tenant and refuses another;
    content job can cite the evidence id/hash/as-of; retention jobs purge only expired batch
    bodies/failed media staging in the site's own bucket and preserve site-life evidence; site
    deletion purges site data and evidence after the stated window.
12. **End-to-end gate:** disposable-tenant proof plus the Atlas W6 adapter proven against that
    disposable site (staging is owner-approved; production is a separate approval); a small
    named live batch writes a generic bilingual listing with local media through the site's
    normal EmDash content path; second run is no-op; the site's public content-v2 reads and
    sitemap reflect it; no customer site touched.

## 13. Source readiness audit (pipeline lead, 2026-12-21)

The pipeline lead confirmed the owner's decisions and reported the following audit (2026-12-21):

| Metric (2026-12-21) | Tulum | All |
| --- | ---: | ---: |
| Listings | 145 | 791 |
| Eligible stored cover candidates | 144 | 431 |
| Exact byte match on the public wire path (`static.casamigo.net/property-images/`) | 130 | 349 |

- The 130/145 Tulum and 349/791 overall byte matches are **not full bilingual readiness**:
  public WebP candidates exist more widely (earlier report: 144/145 Tulum and 597/791 public
  candidates; 134/145 and 373/791 byte-matched to shareable MCP property images), but the
  audited exact-byte-on-public-wire figure is 130/145 and 349/791, and the classification /
  EN-ES metadata and provenance review are still incomplete.
- Today the scanner **samples five images per folder**, not the full folder, and **is stopped
  under a spend hold**. Full-folder classification is therefore a dependency on the owner
  lifting that spend hold, not a platform build item.
- Existing image paths are stable naming conventions, **not content-addressed** (wire
  filenames hash the local path, not the bytes). A changed image is a new `sha256` in a higher
  revision.
- Read-only check: `HEAD https://static.casamigo.net/property-images/jade/fachada-jade.webp`
  (listing `jade`, Tulum) answered **200**, `content-type: image/webp`,
  `content-length: 1048954`, `cache-control: public, max-age=31536000, immutable`,
  `expires: Tue, 21 Dec 2027 12:29:33 GMT`, `last-modified: Mon, 11 Aug 2025 14:36:53 GMT`,
  Cloudflare edge caching (`cf-cache-status: HIT`). The path is readable/stable, not
  content-addressed.

**Consequences for the contract:**

1. **Hash verification stays strict.** When fetched bytes do not match the declared `sha256`,
   that media entry is rejected (`media_hash_mismatch`), as in §7. Under the current audit this
   would fail roughly **15 Tulum covers** on the public wire path until the source sends the
   hash of the bytes it actually serves. That is a **source-side fix** — hash the served
   public bytes — never a reason to relax verification or to accept a locator without a matching
   hash.
2. **Listings without a verified cover still ingest.** A listing whose media is rejected,
   pending or absent is accepted as listing content; its cover stays null, and batch/run status
   counts it in `coverage.awaitingPhotos`. Display holds remain the consumer/front's decision.
3. **Full-folder classification waits on the owner's spend decision.** The scanner currently
   samples five images per folder and is stopped under the spend hold; complete classification
   (all folder images, reviewed marketing selection, construction updates, bilingual vision
   metadata) depends on the owner lifting that hold. The platform does not lift it and does not
   infer or fill missing classifications.
4. **Source-side dependencies block covers for NEW listings only; the Tulum backfill can go
   ahead.** The four recorded gaps — automatic public delivery for newly processed images, the
   selector still allowing floor plans, English-only vision captions (Spanish alt/caption may
   arrive null), and the scanner spend hold — are source-side dependencies for new-listing
   covers. Listings without a verified cover still ingest and are counted as awaiting photos, so
   the indexed Tulum backfill (with strict hash verification and the source sending hashes of
   the bytes actually served) is not blocked by those gaps.

## 13.1 Production gates

The gates below are recorded per the Atlas lead's review; the owner's decision of 2026-12-21
is quoted through the Atlas lead.

| Gate | Status | Evidence / scope |
| --- | --- | --- |
| Owner accepts the rights to use developer-supplied photos for production (`usage_provenance.basis` `developer_shared` and `developer_public`) | **Met — 2026-12-21** | Owner, relayed by the Atlas lead: "we have the rights to use them no problem." Applies to `developer_shared` and `developer_public`; the structured record and `reviewed_mapping_ref` are still required. |
| Disposable-tenant proof plus the Atlas W6 adapter proven against the disposable site before the first live staging drip | **Met — 2026-12-21** | Disposable site `proof-ingest-20261221`, source `srv-content-platform` (the same adapter the Atlas drip uses): 19 batches 16:01–19:44Z covering replace, patch, backfill and partial results; 42 records, 3 withdrawals, 12 media. The site was deleted 19:45Z (`ingest_site_deletions`), before the first live staging batch into `costa-atlas-824e` at 20:47Z. No customer site touched. |
| Owner's production cutover approval (separate from staging) | Open | Production stays a separate approval; staging is already owner-approved. |
| Source-side dependencies for new-listing covers (automatic public delivery, selector allowing floor plans, English-only captions, scanner spend hold) | Open (source-side) | Blocks covers for NEW listings only; Tulum backfill can proceed (§13, Q2). |

All other production gates are unchanged. The disposable proof and staging drip do not by
themselves approve production.

### 13.2 Deploy record

| Item | Value |
| --- | --- |
| Migrations on remote D1 (`d1_migrations`) | `0065_ingest_api` 2026-12-21 13:34Z, `0066_ingest_retention` 15:30Z, `0067_ingest_warnings` 18:46Z; `0069_reconcile_quarantine` 2026-12-23 06:53Z |
| Code | `98dca6a9` … `924ffbb0`, all ancestors of the live dashboard build |
| Route | `POST https://app.weareheadless.com/api/ingest/v1/sites/{siteId}/batches` answers 401 without a token |
| Live use (2026-12-25) | `costa-atlas-824e`: 10 `replace` batches, all `completed`, 95 records, 6016 media; `patch`, `backfill` and withdrawal have run only on the disposable tenant; `reconcile` is synchronous and leaves no batch row, so its use is not recorded |
| Rendered | `https://costa-atlas-824e.weareheadless.site/listings/hoxul` (ingested 2026-12-25 14:18Z) returns 200 with title "Hoxul — Costa Atlas"; the listing is written into the site's own CMS `listings` collection |

## 14. Cost sizing (order of magnitude)

Assumptions: a backfill of ~790 listings × 2 locales ≈ 1,580 listing rows, 15–30k images at
~200–500 KB or ~0.2–1 MB each, a handful of revisions and one weekly reconcile.

- **Site R2 media and short-lived intake:** 15–30k images × 200–500 KB ≈ 3–15 GB in each
  receiving site's own R2 at $0.015/GB-month ≈ **$0.05–0.25/month** (plus a temporary copy for
  direct uploads under the same site bucket, up to ~2× during backfill and 14-day GC). R2
  Class A uploads 15–30k/month and reads from `/_image` are small; no egress charge from R2.
- **Platform evidence R2:** raw batch JSON + canonical revision JSON is small (tens of MB)
  under **$0.05/month**. JSON evidence only; no media/staging bytes in the platform bucket.
- **D1:** 1,580 listing rows + ~30k media/evidence metadata rows + batch results ≈ tens of MB
  to ~100 MB; within a D1 paid-plan included storage allowance (beyond inclusion $0.75/GB-month);
  requests mostly on the existing Worker plan. Estimate **well under $1/month** unless retained
  image metadata is very large.
- **Workers/queue:** dashboard Worker requests (batches, status polls), `wh-site-jobs` messages
  (one per batch plus media retry messages; 15–30k media work items) and Worker seconds are
  small within the existing Workers paid plan; rough incremental **$0–5/month**. Fetching
  3–15 GB from the source origin is source-host egress; the platform's inbound traffic has no
  Cloudflare egress charge. No new service, database or queue is provisioned.

## 15. Open questions

1. **Source coverage and full readiness (pipeline lead):** audit 2026-12-21: 144/145 Tulum and
   431/791 overall eligible stored cover candidates; exact byte match on public wire path
   130/145 Tulum and 349/791 overall, not full bilingual readiness. Under strict verification
   ~15 Tulum covers would fail until the source sends the hash of the served bytes (source-side
   fix). How many of the 145 Tulum and ~790 overall will have a verified cover with complete
   classification and EN/ES metadata under the full rule, and by when? How many new images did
   the scanner classify in the last 30 days? Full-folder classification depends on the owner
   lifting the scanner spend hold (current sampling: five images per folder; scanner stopped).
2. **Source-side dependencies for new-listing covers:** automatic public delivery, selector
   allowing floor plans, English-only captions and the spend hold are recorded dependencies in
   §13; they block covers for new listings only, not the Tulum backfill. Confirm the schedule
   once the owner decides on the spend hold.
3. **Evidence citation API shape (non-blocking):** no consumer need now; leave open. The
   internal read route is described; confirm its exact path when a consumer needs it.

Resolved by the Atlas lead's review: the first live drip gate is the disposable-tenant proof
plus the Atlas W6 adapter proven against that disposable site (staging is already
owner-approved; production stays a separate approval); media and staging/intake bytes live in
the receiving site's own R2, never a shared platform bucket; first build is `listings` only
(`places` later with the same envelope); listing-level availability is
`available|sold_out|delivered|null`; `price_sheet_date` is deprecated and kept equal to
`price_sheet_date_max`; `last_activity_at` excludes `updated_from_source_at` and consumes only
construction `captured_at_basis` `camera` or `source_modified` (never `first_seen`); later
revisions overwrite source-owned fields and each overwrite is recorded in evidence; Spanish
alt/caption may be null; `source_page` is an evidence-only stable permalink (Drive/Docs hosts
and credential-looking query params rejected, never rendered); `usage_provenance` is the
structured record (`basis`, `reviewed_mapping_ref`, `shareability`, `reviewed_at`), with
`developer_shared` mapping refs counted as full-rule covers for staging and the owner's
production rights acceptance for `developer_shared`/`developer_public` met on 2026-12-21 (the
owner's words via the Atlas lead: "we have the rights to use them no problem"; all other
production gates remain open, §13.1); coverage counts covers by both
usage and captured-at basis; `captured_at_basis` is required on all media and construction
updates (`camera | source_modified | first_seen`).
