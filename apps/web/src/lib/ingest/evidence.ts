/**
 * The platform JSON evidence bucket (`wh-ingest-evidence`, binding INGEST_EVIDENCE).
 *
 * Isolated by `sites/<siteId>/` prefix for every tenant; nothing here is public and no route
 * serves objects directly. Only canonical JSON/evidence bodies live here — never media bytes
 * or intake/staging bytes (those live in the receiving site's own R2 bucket).
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";

import { canonicalJson } from "./canonical";

export type EvidenceBucket = {
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string | ReadableStream,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  get(key: string): Promise<{ text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(key: string): Promise<unknown>;
  list(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<{
    objects: { key: string; size?: number; uploaded?: string | Date }[];
    truncated?: boolean;
    cursor?: string;
  }>;
};

export class EvidenceUnavailableError extends Error {
  constructor(message = "evidence storage is not configured") {
    super(message);
    this.name = "EvidenceUnavailableError";
  }
}

export async function evidenceBucket(): Promise<EvidenceBucket> {
  let env: Record<string, unknown>;
  try {
    const context = await getCloudflareContext({ async: true });
    env = context.env as unknown as Record<string, unknown>;
  } catch {
    env = process.env as unknown as Record<string, unknown>;
  }
  const bucket = env.INGEST_EVIDENCE as EvidenceBucket | undefined;
  if (!bucket) throw new EvidenceUnavailableError();
  return bucket;
}

export function evidenceKeys(siteId: string, source: string) {
  const base = `sites/${siteId}/${source}`;
  return {
    base,
    revision: (year: string, month: string, semanticHash: string) => `${base}/${year}/${month}/${semanticHash}.json`,
    batch: (batchId: string) => `${base}/batches/${batchId}.json`,
    rejectedBatch: (batchId: string) => `${base}/batches/${batchId}-rejected.json`,
  };
}

export async function putEvidenceJson(key: string, value: unknown): Promise<void> {
  const bucket = await evidenceBucket();
  const body = canonicalJson(value);
  await bucket.put(key, body, { httpMetadata: { contentType: "application/json" } });
}

export async function putEvidenceText(key: string, text: string): Promise<void> {
  const bucket = await evidenceBucket();
  await bucket.put(key, text, { httpMetadata: { contentType: "application/json" } });
}

export async function getEvidenceText(key: string): Promise<string | null> {
  const bucket = await evidenceBucket();
  const object = await bucket.get(key);
  return object ? object.text() : null;
}

export async function deleteEvidenceKey(key: string): Promise<void> {
  const bucket = await evidenceBucket();
  await bucket.delete(key);
}

export async function listEvidenceKeys(prefix: string): Promise<string[]> {
  const bucket = await evidenceBucket();
  const keys: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 1000; page += 1) {
    const result = await bucket.list({ prefix, cursor });
    for (const object of result.objects ?? []) keys.push(object.key);
    if (!result.truncated || !result.cursor) break;
    cursor = result.cursor;
  }
  return keys;
}
