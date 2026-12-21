/**
 * Read one dated ingestion evidence record by its citation tuple
 * `(siteId, source, externalId, revision, semanticHash)` (docs/INGESTION-API.md §9, §12 #11).
 *
 * Internal platform callers only. The caller names the tenant as well: the site's customer
 * is resolved from `sites`, or from `ingest_site_deletions` while evidence is retained after
 * deletion, and a different tenant gets the same not-found answer as an absent record.
 */
import type { D1Database } from "../d1";
import { getEvidenceText } from "./evidence";

export type EvidenceCitation = {
  evidenceId: string;
  siteId: string;
  source: string;
  externalId: string;
  revision: number;
  semanticHash: string;
  asOf: string;
};

export type EvidenceRecordView = EvidenceCitation & {
  tenantId: string;
  contentHash: string;
  observedAt: string;
  acceptedAt: string;
  availability: string | null;
  withdrawn: boolean;
  withdrawnAt: string | null;
  replacementSourceId: string | null;
  evidenceKey: string | null;
};

export type ReadEvidenceInput = {
  tenantId: string;
  siteId: string;
  source: string;
  externalId: string;
  revision: number;
  semanticHash: string;
};

export type ReadEvidenceResult =
  | { state: "ok"; evidence: EvidenceRecordView; citation: EvidenceCitation; payload: unknown }
  | { state: "not-found" }
  | { state: "payload-unavailable" };

type RecordRow = {
  site_id: string;
  source: string;
  external_id: string;
  revision: number;
  semantic_hash: string;
  content_hash: string;
  observed_at: string;
  accepted_at: string;
  availability: string | null;
  withdrawn: number;
  withdrawn_at: string | null;
  replacement_source_id: string | null;
  payload_r2_key: string | null;
};

/** Customer that owns `siteId`, including a site whose row was deleted but whose evidence is retained. */
export async function readEvidenceTenant(database: D1Database, siteId: string): Promise<string | null> {
  const site = await database
    .prepare("SELECT customer_id FROM sites WHERE id = ?1")
    .bind(siteId)
    .first<{ customer_id: string }>();
  if (site?.customer_id) return site.customer_id;
  const deleted = await database
    .prepare("SELECT customer_id FROM ingest_site_deletions WHERE site_id = ?1")
    .bind(siteId)
    .first<{ customer_id: string }>();
  return deleted?.customer_id ?? null;
}

export async function readIngestEvidence(database: D1Database, input: ReadEvidenceInput): Promise<ReadEvidenceResult> {
  const tenant = await readEvidenceTenant(database, input.siteId);
  if (!tenant || tenant !== input.tenantId) return { state: "not-found" };

  const row = await database
    .prepare(
      `SELECT site_id, source, external_id, revision, semantic_hash, content_hash, observed_at,
              accepted_at, availability, withdrawn, withdrawn_at, replacement_source_id, payload_r2_key
         FROM ingest_records
        WHERE site_id = ?1 AND source = ?2 AND external_id = ?3 AND revision = ?4 AND semantic_hash = ?5`,
    )
    .bind(input.siteId, input.source, input.externalId, input.revision, input.semanticHash)
    .first<RecordRow>();
  if (!row) return { state: "not-found" };

  let payload: unknown = null;
  if (row.payload_r2_key) {
    let text: string | null = null;
    try {
      text = await getEvidenceText(row.payload_r2_key);
    } catch (error) {
      console.error("[ingest-evidence] payload read failed", error instanceof Error ? error.message : error);
      return { state: "payload-unavailable" };
    }
    if (text === null) return { state: "payload-unavailable" };
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      return { state: "payload-unavailable" };
    }
  }

  const revision = Number(row.revision);
  const evidenceId = `${row.site_id}:${row.source}:${row.external_id}:${revision}:${row.semantic_hash}`;
  const citation: EvidenceCitation = {
    evidenceId,
    siteId: row.site_id,
    source: row.source,
    externalId: row.external_id,
    revision,
    semanticHash: row.semantic_hash,
    asOf: row.accepted_at,
  };
  const evidence: EvidenceRecordView = {
    ...citation,
    tenantId: tenant,
    contentHash: row.content_hash,
    observedAt: row.observed_at,
    acceptedAt: row.accepted_at,
    availability: row.availability,
    withdrawn: Number(row.withdrawn) === 1,
    withdrawnAt: row.withdrawn_at,
    replacementSourceId: row.replacement_source_id,
    evidenceKey: row.payload_r2_key,
  };
  return { state: "ok", evidence, citation, payload };
}
