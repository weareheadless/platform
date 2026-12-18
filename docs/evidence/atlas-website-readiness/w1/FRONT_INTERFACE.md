# W1/W2 front integration interface (front/page owner → data & renderer workers)

Date: 2026-12-18. Local only; no deploy/commit/upload/spend.

> **Landed outcome (18 Dec 2026):** this file records the early interface request. The
> authoritative landed contract is `front/src/designs/atlas/client/world-v4/INTERFACE.md`
> (path `front/src/designs/atlas/client/world-v4/`, API `mountWorldV4(container, options)`,
> `WORLD_V4_MANIFEST.base = /_front/atlas-world-v4/f149106feeb7/`), and the data model's
> landed exports are documented in `front/src/designs/atlas/lib/atlas-explore-model.ts` and
> `scripts/test-atlas-explore-model.mjs` (query keys `town`/`neighbourhood`/`type`/`state`/`beds`/`sort`/`page`
> with a page-adapter alias for legacy `city`/`hood`/`dev`). The Atlas read layer now uses the
> released-kit `emdash` surface and published content-v2 envelopes (slug vs ULID, translationGroup,
> cursor/hasMore, translations fallback, dataset slugs); proof is in
> [CONTENT-V2-READER-COMPATIBILITY.md](CONTENT-V2-READER-COMPATIBILITY.md). See [README.md](README.md).
>
> **Staging reconciliation (18 Dec 2026; documentation only):** the early
> "one upload, no chunking" wording below is **not** the managed staging contract.
> It described only the current/local Tulum single-request proof (package under
> `/_front/atlas-world-v4/f149106feeb7/`). Full V4 on the first managed Tulum
> staging requires the generic platform **step 10b staged asset delivery** draft
> (`/home/admin/headless-platform/docs/STAGED-ASSETS.md` at `c594dcd`, **nothing
> built**) before step 11 and first managed staging: a small front with a pinned
> root descriptor plus immutable heavy blobs staged through the gateway, not a
> whole-front upload. This does not change local W1/W2 work or the landed API;
> see [ATLAS_V4.md](../../../ATLAS_V4.md) W5 and
> [WEAREHEADLESS.md](../WEAREHEADLESS.md) §6.5.

## Data worker: `front/src/designs/atlas/lib/atlas-explore-model.ts`

The Explore Astro page, SSR dashboard, filter form and history controller will consume one pure,
server-safe module. Required exports (or exact equivalents reported back before changing):

```ts
export type ExploreSort = "newest" | "low" | "high" | "name";
export type ExploreFilters = {
  city: string | null;          // validated town slug; invalid -> null
  hood: string | null;          // exact catalogue hood value/key, invalid -> null
  type: string | null;          // exact listing type, invalid -> null
  state: "fresh" | "stale" | "expired" | "unknown" | null; // invalid -> null
  beds: number | null;          // >= 1 integer, invalid -> null
  sort: ExploreSort;            // invalid/absent -> "newest"
  page: number;                 // >= 1 integer, invalid -> 1
  dev: string | null;           // selected listing slug, invalid -> null
};
export type ExploreQuery = { filters: ExploreFilters; dropped: string[] };
export function parseExploreQuery(params: URLSearchParams, listings: Listing[], opts?: { cityFallback?: string | null }): ExploreQuery;

// Complete server view; all counts/coverage from complete deduplicated published rows
// (never paginated rows), using focus-metrics.ts / focus-unfolded.ts. Includes:
// - validated filters, filtered/sorted/paginated listing rows (slug + summary facts,
//   price display/state, size range, no coordinates flag, detail href)
// - total, page, pageCount, pageSize, option lists (cities, exact hoods in scope, types,
//   states, beds) and filter facets
// - price coverage per scope (region/city/neighbourhood/selected listing): total, priced,
//   withheld, missing reasons, exclusions, status, sample label, median/suppression,
//   "From/Desde" range rule, FX snapshot/date/48h freshness, EN/ES labels
// - selected listing (if valid), its real detail href (`/listings/[slug]`, `/es/listings/[slug]`)
// - canonical hrefs preserving city/hood/type/state/beds/sort/page/dev and units, locale prefix
// - SSR return/filter links that work without JavaScript
export function buildExploreModel(input: {
  listings: Listing[]; places?: Place[]; locale: Locale; units: Units; fx: Fx | null;
  params: URLSearchParams; pathname: string; pageSize?: number;
}): ExploreModel;
```

Rules: invalid filter/selection values are dropped (never guessed); exact hood match only; no
pagination count drift; expired/withdrawn prices withheld; missing price never zero; no median of
medians; FX >48 h shows source currency and suppresses converted medians; missing coordinates stay
in lists with a no-pin flag and no coordinates copied into any map payload; "listing(s)/listado(s)"
vocabulary. The model must not import Astro/DOM or the world/tile readiness.

## Renderer worker: `front/src/client/world-v4/` + packaging

Front orchestration needs a lazy, dependency-free mount boundary that is only imported on user
engagement (never during SSR or on `/listings/*` detail). Required public API (or exact equivalent
reported back):

```ts
export type WorldV4Listing = { slug: string; title: string; lat: number | null; lng: number | null; neighbourhood?: string | null; state?: string; priceLabel?: string };
export type WorldV4Pose = { lng: number; lat: number; altitude?: number; bearing?: number; pitch?: number; [k: string]: unknown };
export type WorldV4MountOptions = {
  container: HTMLElement;                  // sized stage element; canvas created inside
  assetBase: string;                       // same-site path emitted by packaging (e.g. /_front/atlas-world-v4/ or /atlas-world-v4/)
  locale: "en" | "es";
  city: string;                            // town slug, e.g. "tulum"
  selectedSlug?: string | null;
  hoodKey?: string | null;                 // exact canonical hood key (nullable)
  listings: WorldV4Listing[];              // real published rows for selection/pins; rows without coords never get a pin
  pose?: WorldV4Pose | null;               // restored camera pose from history/session
  reducedMotion?: boolean;
};
export type WorldV4Handle = {
  ready: Promise<void>;                    // resolves when first coherent view painted
  select(slug: string | null, opts?: { hoodKey?: string | null; pose?: WorldV4Pose | null }): void;
  setScope(scope: { hoodKey?: string | null; selectedSlug?: string | null }): void;
  getPose(): WorldV4Pose | null;
  retry(): Promise<void>;                  // bounded recovery after failure/context loss
  destroy(): void;                         // removes canvas, listeners, loops, GPU resources
};
export type WorldV4EventHandlers = {
  onSelect?: (slug: string) => void;       // pin/area click asks orchestration to update URL/history
  onPose?: (pose: WorldV4Pose) => void;    // throttled; orchestration persists in history/session, never loops
  onReady?: () => void;
  onError?: (error: { kind: string; message: string; recoverable?: boolean }) => void;
};
export async function mountWorldV4(options: WorldV4MountOptions, handlers?: WorldV4EventHandlers): Promise<WorldV4Handle>;
```

Also required from renderer/packaging:
- Deterministic content-addressed package; report its byte budget and every same-site URL
  base. The old **“one upload, no chunking”** requirement applies **only** to the
  current/local single-request Tulum proof: local estimates are **61.74 MB** as an
  encoded whole-front JSON request (including **48.86 MB** encoded V4), **45.13 MB**
  unique static bytes, **36.63 MB** raw V4 world and **30.45 MB** tiles; these are not
  regional or visitor measurements, and being below a nominal request cap does not make
  whole-body buffering in a 128 MB isolate safe. **Managed full-V4 staging must use the
  generic step 10b draft** (`STAGED-ASSETS.md` at `c594dcd`, nothing built): small front
  (code/styles/SSR fallback/pinned root descriptor) + immutable site-R2
  `assets/<blake3-raw>` sets with deterministic root → destination → cell/LOD manifests
  and shared boundaries; gateway-only pre-grant staging (≤16 MB streamed PUT or 16–32 MB
  multipart parts, resume, no whole buffering, no Cloudflare credential); bounded
  preflight; single-use commit-bound owner grant ≤10 min for the small manifest/install;
  same-origin `/_assets/<blake3>`; unreferenced blobs 404 on asset/front/media routes.
  The local package id is not a platform id (`front-asset-v1` and `blake3-raw` are
  distinct named schemes); do not compare or alias them. See
  [ATLAS_V4.md](../../../ATLAS_V4.md) W5 and [WEAREHEADLESS.md](../WEAREHEADLESS.md) §6.5.
- Static same-site asset routes for all tiles/modules/Three/sky/materials in the current
  local proof; the local proxy should serve the same paths so `/explore?city=tulum` loads
  with zero external requests. Managed delivery uses the step 10b reference-gated
  same-origin route; the proposal does not change the landed `assetBase` API.
- Fallback/retry contract: no blank screen; context loss/failed assets surface `onError` and
  `retry()`/internal bounded recovery while HTML/selection/links stay usable.
- No second renderer: one camera/scene/render cycle; `select` never creates a new loop.

Front will render a server-side static stage/plate plus all dashboard/selection/filter/detail
links as HTML, and mount `world-v4` only after the visitor presses the world engagement control
(or an explicit restored interaction), preserving SSR no-JS and no-WebGL journeys.
