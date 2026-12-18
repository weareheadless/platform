# Staged asset delivery — design (draft)

Status: draft 2026-12-18. Slotted as step **10b** in `ARCHITECTURE.md`, a front-release dependency
that comes before step 11 and before the first managed Costa Atlas (Tulum) staging. Nothing is built.
It is generic: the same for every platform site, with no tenant flag.

## Why
Today a front release is one JSON body (base64) that the dashboard Worker buffers whole. The Tulum
set is ~61.74 MB as an encoded request (45.13 MB of unique static bytes, of which 36.63 MB is a raw
world). The dashboard Worker can't take that: it has a 128 MB isolate, a request-body limit, and
buffering. A grant lasts at most 10 minutes, which also can't cover a slow upload.

## Model
- **Blob:** an immutable file stored once in the site's own R2 at `assets/<blake3-raw>` (full 64-hex BLAKE3 of the stored bytes), keyed by the
  hash of the **stored bytes** (see hashing below). The same bytes in a later release are not
  uploaded again.
- **Asset set:** the list of blobs a front release needs.
- **Front manifest:** a small versioned JSON inside the front release. Each entry has
  `{path, blake3, size, contentType, contentEncoding?, sourceBlake3?}`.

## Flow
1. **Pre-stage (no grant needed).** From the container, through the tenant gateway only:
   - **Small blobs** (≤ 16 MB): one streamed `PUT /api/internal/site-assets/{siteId}/{blake3}`.
     The dashboard streams it to R2 without buffering, hashing while it streams, and rejects a
     mismatch. Several can run in parallel within a per-site cap.
   - **Large blobs** (> 16 MB): R2 multipart in 16–32 MB parts, each part streamed and length-checked,
     then completed with the whole-object hash verified. An upload can resume, and an abandoned one
     is aborted after 24 h.
   - `HEAD` on a hash answers "already present", so known blobs are skipped.
2. **Commit (owner's single-use grant, bound to the commit).** Only the small front release with its
   manifest is uploaded. Before installing, the dashboard validates the manifest within fixed bounds:
   - at most N entries (initial 20 000);
   - manifest size at most 2 MB;
   - per-blob size cap;
   - total set size cap per release;
   - paths normalised, no `..`, unique;
   - content types from an allowlist.

   Every hash must exist in R2 with the declared size, checked in bounded batches against an R2
   metadata index, not by reading objects. Any failure refuses the whole release and installs nothing.
3. **Install.** This marks the blobs as referenced by the release (the reference list sits next to
   the release record). Visitors see only what an installed manifest references.

## Hashing
- `blake3` = the hash of the bytes **as stored and served**. For a precompressed file (`.br`/`.gz`
  served with `Content-Encoding`), that is the hash of the encoded bytes. `sourceBlake3` optionally
  records the hash of the decoded file, so a build can be traced back to its source.
- **Two different identities; never compare them.** An existing front file is named by
  `assetDigest` (`packages/sites/src/front-artifact.ts` and `scripts/build-store.mjs` `readAssets`):
  BLAKE3 over `base64(bytes) + extension`, truncated to 32 hex characters. A staged blob is named by
  BLAKE3 over its raw stored bytes, at full length (64 hex). The same file has a different id under
  each scheme. Nothing may assume they are equal, or derive one from the other without the bytes.
  - Manifest entries carry the scheme explicitly: `{"id": "<hex>", "scheme": "blake3-raw"}` for
    staged blobs. Front files keep their own `front-asset-v1` names. A manifest that mixes schemes
    in one entry is refused.
  - Moving a file from the front artifact into the asset set changes its identity, and the new
    release references it by its `blake3-raw` id.
  - Tests:
    - one file hashed under both schemes, asserting the two ids differ and that each is accepted
      only by its own verifier;
    - a manifest that reuses a `front-asset-v1` id as a blob id is refused;
    - truncated ids are never accepted as `blake3-raw`.

## Serving
- `/_assets/<blake3>` (and `/_assets/<blake3>.<ext>`) is same-origin, served by the engine with
  `Cache-Control: public, max-age=31536000, immutable`, Range/206, and `Content-Encoding` when
  declared.
- Front paths that the manifest maps to a hash are served from the blob.
- **Staging is invisible:** a blob that the site's installed manifest doesn't reference returns 404
  on `/_assets`, front paths, **and** EmDash media routes (`/_emdash/api/media/*`, `/media/*`). The
  `assets/` prefix is never a media key, and media routes refuse it. The engine checks references
  against the installed release, not against R2 existence.

## Rollback and retention
- Rollback reinstalls an earlier front release. Its manifest's blobs are still in R2, so nothing is
  re-uploaded.
- GC removes blobs that neither the current release nor the last 10 releases reference, once they are
  older than 14 days, and aborts multipart uploads that stay unstaged after 24 h.

## Credentials and limits
No new credential: the container reaches only the dashboard through the gateway. The dashboard
writes to the site's R2 through its existing binding. Per-site staging quota and rate limit are the
same for every site.
