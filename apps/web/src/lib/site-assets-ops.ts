/**
 * Staged asset operations that are not part of the upload path: retention GC (current + last
 * 10 releases, blobs unreferenced for 14 days, multipart uploads idle 24 h) and rollback
 * (reinstall an earlier front release; its blobs are still in R2, so nothing is re-uploaded).
 *
 * Everything runs through the same per-site bucket layout as site-assets.ts. Blobs are deleted
 * next to their metadata index entry; release records are kept for rollback and audit.
 */
import {
  ASSET_BLOB_PREFIX,
  PLATFORM_IDENTITY,
  assetMetaKey,
  assetReleaseKey,
  assetUploadKey,
  deleteSiteObject,
  deleteUploadSession,
  getSiteJson,
  getSiteObjectText,
  installFront,
  listReleaseRecords,
  listSiteObjects,
  planStagedAssetGc,
  readState,
  referencedBlobIds,
  siteNames,
  siteToken,
  validateFrontReleaseManifest,
  verifyStagedPresence,
  writeState,
  blobListForGc,
  type Cloudflare,
  type CloudflareAccount,
  type FrontReleaseManifest,
  type GcPlan,
  type SigningJwk,
  type StagedReleaseRecord,
  type StagedUploadSession,
} from "@platform/sites";

import type { D1Database } from "./d1";
import { all } from "./db";
import { sitesCloudflare } from "./sites";
import { releasesStore } from "./site-front";
import { writeStagedBytes } from "./site-staged-bytes";

type Fetch = typeof fetch;

export class SiteAssetOpsError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "SiteAssetOpsError";
  }
}

const fail = (status: number, code: string, message?: string): never => {
  throw new SiteAssetOpsError(status, code, message);
};

function normalizeRecord(raw: StagedReleaseRecord & { front?: string }): (StagedReleaseRecord & { front?: string }) | null {
  if (!raw || typeof raw.version !== "string" || !/^[0-9a-f]{12}$/.test(raw.version)) return null;
  let manifest: FrontReleaseManifest;
  try {
    manifest = validateFrontReleaseManifest(raw.manifest);
  } catch {
    return null;
  }
  const references = Array.isArray(raw.references) && raw.references.every((id) => typeof id === "string")
    ? raw.references
    : referencedBlobIds(manifest);
  return { ...raw, manifest, references };
}

async function abortRemoteUploadForSite(
  account: CloudflareAccount,
  siteId: string,
  jwk: SigningJwk,
  session: Pick<StagedUploadSession, "key" | "uploadId">,
  fetcher: Fetch,
): Promise<void> {
  const token = await siteToken(jwk, siteId, PLATFORM_IDENTITY);
  await fetcher(new URL("/wh-site-assets/multipart?action=abort", siteNames(siteId).url).toString(), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-weareheadless-auth": token,
      "x-emdash-request": "1",
    },
    body: JSON.stringify({ key: session.key, uploadId: session.uploadId }),
  })
    .then((response) => response.body?.cancel?.())
    .catch(() => undefined);
}

export type SiteGcResult = {
  siteId: string;
  keepReleases: string[];
  keepBlobs: number;
  deletedBlobs: string[];
  abortedUploads: string[];
};

/** Run one site's retention pass. */
export async function gcSiteStagedAssets(deps: {
  account: CloudflareAccount;
  signingJwk: SigningJwk;
  siteId: string;
  database?: D1Database;
  nowMs?: number;
  fetcher?: Fetch;
}): Promise<SiteGcResult> {
  const fetcher = deps.fetcher ?? fetch;
  const account = deps.account;
  const siteId = deps.siteId;
  const bucket = siteNames(siteId).bucket;
  const nowMs = deps.nowMs ?? Date.now();

  const state = await readState(account, bucket, fetcher);
  const rawRecords = await listReleaseRecords(account, bucket, fetcher);
  const records = rawRecords.map(normalizeRecord).filter((record): record is StagedReleaseRecord & { front?: string } => Boolean(record));

  const objectList = await listSiteObjects(account, bucket, "assets/", fetcher);
  const blobs = blobListForGc(objectList);

  const uploadKeys = await listSiteObjects(account, bucket, "assets-uploads/", fetcher);
  const uploads: StagedUploadSession[] = [];
  for (const item of uploadKeys) {
    const text = await getSiteObjectText(account, bucket, item.key, fetcher).catch(() => null);
    if (!text) continue;
    try {
      const parsed = JSON.parse(text) as Partial<StagedUploadSession>;
      if (
        parsed &&
        typeof parsed.id === "string" &&
        typeof parsed.key === "string" &&
        typeof parsed.uploadId === "string" &&
        typeof parsed.createdAt === "string" &&
        typeof parsed.partCount === "number"
      ) {
        uploads.push({
          id: parsed.id,
          key: parsed.key,
          uploadId: parsed.uploadId,
          size: typeof parsed.size === "number" ? parsed.size : 0,
          partSize: typeof parsed.partSize === "number" ? parsed.partSize : 0,
          partCount: parsed.partCount,
          createdAt: parsed.createdAt,
        });
      }
    } catch {
      // A session file that cannot be read is not aborted by guesswork.
    }
  }

  const plan: GcPlan = planStagedAssetGc({
    nowMs,
    currentFront: state.front ?? null,
    releases: records,
    blobs,
    uploads,
  });

  for (const id of plan.deleteBlobIds) {
    await deleteSiteObject(account, bucket, `assets/${id}`, fetcher).catch(() => undefined);
    await deleteSiteObject(account, bucket, assetMetaKey(id), fetcher).catch(() => undefined);
  }
  for (const upload of plan.abortUploads) {
    await abortRemoteUploadForSite(account, siteId, deps.signingJwk, upload, fetcher);
    await deleteUploadSession(account, bucket, upload.id, fetcher).catch(() => undefined);
    await deleteSiteObject(account, bucket, assetUploadKey(upload.id), fetcher).catch(() => undefined);
  }

  // The staged-bytes counter follows what the site actually holds: reset it to this listing
  // minus what was just deleted, so no upload has to list the bucket to answer the quota.
  if (deps.database) {
    const deleted = new Set(plan.deleteBlobIds);
    let kept = 0;
    for (const object of objectList) {
      if (!object.key.startsWith(ASSET_BLOB_PREFIX)) continue;
      if (deleted.has(object.key.slice(ASSET_BLOB_PREFIX.length))) continue;
      kept += object.size;
    }
    await writeStagedBytes(deps.database, siteId, kept).catch(() => undefined);
  }

  return {
    siteId,
    keepReleases: plan.keepReleases,
    keepBlobs: plan.keepBlobIds.length,
    deletedBlobs: plan.deleteBlobIds,
    abortedUploads: plan.abortUploads.map((upload) => upload.id),
  };
}

export type SiteGcSweepResult = {
  sites: number;
  deletedBlobs: number;
  abortedUploads: number;
  failures: { siteId: string; error: string }[];
};

/** GC every platform site, or the given ones; a single site's failure never stops the fleet. */
export async function sweepSiteStagedAssets(deps: {
  database: D1Database;
  account?: CloudflareAccount;
  signingJwk?: SigningJwk;
  nowMs?: number;
  fetcher?: Fetch;
  siteIds?: string[];
}): Promise<SiteGcSweepResult> {
  let siteIds = deps.siteIds;
  if (!siteIds) {
    const rows = await all<{ id: string }>(
      deps.database.prepare("SELECT id FROM sites WHERE hosting = 'platform' ORDER BY id"),
    );
    siteIds = rows.map((row) => row.id);
  }
  let account = deps.account;
  let signingJwk = deps.signingJwk;
  if ((!account || !signingJwk) && !siteIds.length) {
    return { sites: 0, deletedBlobs: 0, abortedUploads: 0, failures: [] };
  }
  const result: SiteGcSweepResult = { sites: 0, deletedBlobs: 0, abortedUploads: 0, failures: [] };
  for (const siteId of siteIds) {
    try {
      if (!account || !signingJwk) {
        throw new Error("the Cloudflare account or site signing key is not configured");
      }
      const gc = await gcSiteStagedAssets({
        account,
        signingJwk,
        siteId,
        database: deps.database,
        nowMs: deps.nowMs,
        fetcher: deps.fetcher,
      });
      result.sites += 1;
      result.deletedBlobs += gc.deletedBlobs.length;
      result.abortedUploads += gc.abortedUploads.length;
    } catch (error) {
      result.failures.push({ siteId, error: error instanceof Error ? error.message : "failed" });
    }
  }
  return result;
}

export type SiteRollbackResult = {
  ok: true;
  siteId: string;
  from: string | null;
  front: string;
};

type ReleaseBucketLike = Parameters<typeof releasesStore>[0];

/**
 * Roll back one platform site to an earlier front release (default: the most recent installed
 * one other than the current). Every referenced blob must still exist with its declared size;
 * nothing is re-uploaded and no grant is involved (an operator action).
 */
export async function rollbackSiteFront(deps: {
  database: D1Database;
  account: CloudflareAccount;
  cf?: Cloudflare;
  releases: ReleaseBucketLike;
  signingJwk?: SigningJwk;
  siteId: string;
  front?: string;
  fetcher?: Fetch;
  nowMs?: number;
}): Promise<SiteRollbackResult> {
  const fetcher = deps.fetcher ?? fetch;
  const siteId = deps.siteId;
  if (!/^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/.test(siteId)) fail(400, "invalid_site_id", "invalid site id");
  const bucket = siteNames(siteId).bucket;
  const state = await readState(deps.account, bucket, fetcher);

  const rawRecords = await listReleaseRecords(deps.account, bucket, fetcher);
  const records = rawRecords
    .map(normalizeRecord)
    .filter((record): record is StagedReleaseRecord & { front?: string } => Boolean(record));

  let target = deps.front?.trim() ?? "";
  if (target) {
    if (!/^[0-9a-f]{12}$/.test(target)) fail(400, "invalid_front", "a front version is 12 lowercase hex characters");
  } else {
    const previous = records
      .filter((record) => record.version !== state.front)
      .sort((a, b) => Date.parse(b.installedAt) - Date.parse(a.installedAt) || b.version.localeCompare(a.version))[0];
    if (!previous) fail(409, "no_previous_release", "this site has no earlier recorded front release to roll back to");
    target = previous!.version;
  }

  const record = await getSiteJson<StagedReleaseRecord & { front?: string }>(deps.account, bucket, assetReleaseKey(target), fetcher);
  if (!record) fail(409, "release_not_recorded", `front ${target} has no staged release record on this site`);
  let manifest: FrontReleaseManifest;
  try {
    manifest = validateFrontReleaseManifest(record!.manifest);
  } catch (error) {
    void error;
    return fail(409, "release_record_invalid", `front ${target} has an invalid release record`);
  }
  const presence = await verifyStagedPresence(deps.account, bucket, manifest, fetcher);
  if (!presence.ok) {
    fail(409, presence.reason === "missing" ? "staged_asset_missing" : "staged_asset_size_mismatch", "the earlier release's blobs are no longer in the site's bucket");
  }

  const cf = deps.cf ?? (await sitesCloudflare());
  await installFront({
    store: releasesStore(deps.releases),
    cf,
    site: siteId,
    front: target,
    log: () => undefined,
  });
  await writeState(deps.account, bucket, target, fetcher);
  return { ok: true, siteId, from: state.front ?? null, front: target };
}
