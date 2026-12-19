# Publication inventory — provider contract (draft)

Status: provider-side contract, draft 2026-12-18. The Platform owns it; nothing is built yet. It is
slotted in `ARCHITECTURE.md` as step **7b**. The consumer side (Editorial coverage) belongs to the
editorial-quality team. This document changes no connector or schema; it is a contract for later work.

## Purpose
This gives one scoped, read-only answer to "what has this site published, in which language, at which
revision, and how sure are we that the list is complete". Editorial coverage uses it, and so can any
later consumer. Consumers never hold CMS credentials. The Platform reads the site's own system of
record through the site connector (`apps/web/src/lib/site-connector.ts`).

## Access
- `GET /api/inventory/v1/sites/{siteId}/publications` on `app.weareheadless.com`.
- **Auth:** a service token per consumer, held in the credential registry. The tenant (`customerId`)
  is named in each request and checked against the site; a consumer allowed one tenant cannot read
  another.
- Read-only. There is no write, publish or draft access through this API.

## Snapshot-stable pagination
- The first call opens a **snapshot**: `snapshotId`, `asOf` (the instant the snapshot represents) and
  `observedAt` (when the Platform finished reading the source), with `observedAt >= asOf`.
- Each page returns `items`, `nextCursor` and the same `snapshotId`. A cursor is bound to its
  snapshot, so later edits never shift pages. Pages are ordered by `(firstPublishedAt, canonicalId)`.
- A snapshot expires after 24 h. An expired cursor returns `410 snapshot_expired`, and the consumer
  starts over. It never silently mixes snapshots.

## Item
| Field | Meaning |
| --- | --- |
| `canonicalId` | Stable id in the system of record (EmDash entry id; Wix Blog post id or Wix CMS item id) |
| `collection` | `posts`, `pages`, `guides`, … (source collection name kept in `sourceCollection`) |
| `localeGroup` | Id shared by all language versions of one publication; `locale` is BCP 47 (`en`, `es`) |
| `revision` | Canonical revision of the published version: EmDash live revision id; Wix `revision`/`_updatedDate` token. `revisionKind` says which |
| `status` | Lifecycle: `published`, `scheduled`, `draft`, `unpublished`, `deleted` (only where the source reports it) |
| `firstPublishedAt`, `lastPublishedAt`, `modifiedAt` | From the source. Null when the source has no value; never invented |
| `slug`, `url` | Public path and absolute URL on the site's canonical domain |
| `title`, `excerpt` | As published |
| `body` | Full published body: portable text, Ricos→HTML for Wix, or `bodyRef` when large |
| `bodyDigest` | `sha256` of the normalised body, so consumers compare without fetching bodies |

## Completeness: explicit, never implied
Each snapshot carries `completeness`, one of:
- `complete-current`: every **currently existing** published item is listed.
- `complete-historical`: also includes deleted, unpublished and prior revisions, because the source
  keeps that history (EmDash revisions and soft deletes).
- `unknown`: the source can't prove it (for example a list API without deletion records). The
  response says why in `completenessReason`.

A current list never proves the absence of a deleted or since-edited entry. Consumers must treat
anything short of `complete-historical` as unable to answer "was X ever published" or "what did X
say at time T".

## System of record per hosting
- `platform` (EmDash): the site's own EmDash D1 through its API, with native revisions and soft
  deletes, so `complete-historical` is possible.
- `wix`: the site's **Wix Headless project** through the tenant gateway (read-only calls only), using
  the Blog app for posts and Wix CMS collections for other content. Expected `complete-current`, with
  history `unknown` unless the Blog API proves deletions.
- `worker` (alaguillotine): `501 not_supported`, with a reason.

### Susi (verified from the repository, not live, 2026-12-18)
The system of record is the **Wix Headless project** `siteId 56c47f5c-d185-462a-9587-bccb201763a9`
(app `ae2e5568-…`), not the retired Wix Editor site:
- the Blog app holds posts and categories (EN/ES; `language` on each post);
- the CMS collections `Listings`, `CityGuides` (+ Spanish via the translation schema) and `SiteText`.

Source: `susimacdonald-headless/src/lib/cms.ts` (`loadWix`), `CMS_SOURCE=wix`. The repository also
ships `data/snapshot/*.json` as a render fallback; that copy is **not** a system of record and the
inventory never reads it. The Nov 16 replay question is answered by reading the Blog app's
`firstPublishedDate`/`lastPublishedDate` per post at snapshot time; completeness stays `unknown`
for deleted posts.

## Open items before build
- Wix Blog API: whether deleted posts or revision history can be listed (decides `complete-historical`
  for Wix).
- Locale group on Wix: posts link translations through `translationId`. Confirm on a live read.
- Body size limit and `bodyRef` retrieval route.
- Any storage needs (snapshot cursors). Prefer R2 or KV over a migration; if one is needed it takes
  0063 or later and is announced first.
