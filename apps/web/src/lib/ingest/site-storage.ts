/**
 * Direct-upload intake in the receiving site's own R2 media bucket (`<siteId>-media`).
 *
 * The platform reaches a site's bucket through the account R2 REST API (the same pattern as
 * staged assets); the bytes never touch a shared platform bucket. Intake keys are
 * `ingest-intake/<sha256>` and are consumed by the media worker into that site's EmDash media
 * library, then eligible for the 14-day intake GC.
 */
import {
  deleteSiteObject,
  getSiteObjectStream,
  headSiteObject,
  listSiteObjects,
  putSiteObject,
  siteNames,
  SiteStorageError,
} from "@platform/sites";

import { requireSetting } from "../env";
import { MAX_DIRECT_UPLOAD_BYTES } from "./schema";

export const INTAKE_PREFIX = "ingest-intake/";
export const INTAKE_MIN_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export class IngestStorageError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "IngestStorageError";
  }
}

async function account(): Promise<{ accountId: string; apiToken: string }> {
  const accountId = await requireSetting("CLOUDFLARE_ACCOUNT_ID");
  const apiToken = await requireSetting("CLOUDFLARE_SITES_TOKEN");
  return { accountId, apiToken };
}

function bucketOf(siteId: string): string {
  return siteNames(siteId).bucket;
}

function mapStorageError(error: unknown): never {
  if (error instanceof SiteStorageError) {
    const retry = error.retryAfterSeconds;
    throw new IngestStorageError(error.status === 429 ? 429 : 502, error.message, retry);
  }
  if (error instanceof IngestStorageError) throw error;
  throw new IngestStorageError(502, error instanceof Error ? error.message : "site storage unavailable");
}

export function intakeKey(sha256: string): string {
  return `${INTAKE_PREFIX}${sha256}`;
}

/** PUT one content-addressed intake object into the site's own bucket. */
export async function putIntake(siteId: string, sha256: string, bytes: Uint8Array, contentType: string): Promise<{ key: string; size: number }> {
  try {
    const creds = await account();
    const bucket = bucketOf(siteId);
    const key = intakeKey(sha256);
    const response = await putSiteObject(creds, bucket, key, {
      contentType,
      contentLength: bytes.byteLength,
      body: bytes,
    });
    if (!response.ok) {
      const retryHeader = Number(response.headers.get("retry-after") ?? "");
      await response.body?.cancel?.();
      throw new IngestStorageError(
        response.status === 429 ? 429 : 502,
        `R2 put ${key} -> ${response.status}`,
        Number.isFinite(retryHeader) && retryHeader >= 0 ? retryHeader : undefined,
      );
    }
    await response.body?.cancel?.();
    return { key, size: bytes.byteLength };
  } catch (error) {
    return mapStorageError(error);
  }
}

export async function headIntake(siteId: string, sha256: string): Promise<{ size: number } | null> {
  try {
    const creds = await account();
    const head = await headSiteObject(creds, bucketOf(siteId), intakeKey(sha256));
    return head ? { size: head.size } : null;
  } catch (error) {
    if (error instanceof SiteStorageError && error.status === 404) return null;
    return mapStorageError(error);
  }
}

/** Read intake bytes (capped at the direct-upload limit). Null when absent. */
export async function getIntake(siteId: string, sha256: string): Promise<Uint8Array | null> {
  try {
    const creds = await account();
    const stream = await getSiteObjectStream(creds, bucketOf(siteId), intakeKey(sha256));
    if (!stream) return null;
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_DIRECT_UPLOAD_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new IngestStorageError(413, "intake object exceeds the 16 MiB limit");
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  } catch (error) {
    return mapStorageError(error);
  }
}

export async function deleteIntake(siteId: string, sha256: string): Promise<boolean> {
  try {
    const creds = await account();
    return await deleteSiteObject(creds, bucketOf(siteId), intakeKey(sha256));
  } catch (error) {
    return mapStorageError(error);
  }
}

export async function listIntake(siteId: string): Promise<{ key: string; sha256: string; size: number; uploadedMs: number }[]> {
  try {
    const creds = await account();
    const listed = await listSiteObjects(creds, bucketOf(siteId), INTAKE_PREFIX);
    return listed
      .filter((object) => object.key.startsWith(INTAKE_PREFIX))
      .map((object) => ({
        key: object.key,
        sha256: object.key.slice(INTAKE_PREFIX.length),
        size: object.size,
        uploadedMs: object.uploadedMs,
      }));
  } catch (error) {
    return mapStorageError(error);
  }
}
