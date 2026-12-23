/**
 * One tenant's owner context: what the owner declared here, and the knowledge document the last
 * publication landed in CrawlSEO.
 *
 * The evidence provider composes a manifest from this, and it must never hold a CrawlSEO
 * credential: the platform reads the document with the project's own `cseo_` token (the same row
 * `publishOwnerKnowledge` writes with) and hands the body back verbatim. The credential is a
 * runtime detail of the read, not something a caller passes.
 *
 * The two halves have different authority, and the response keeps them apart on purpose:
 *
 * - `declared` is the platform's record — the owner's words, with the row they came from. This is
 *   what a consumer may quote.
 * - `document` is CrawlSEO's projection. Its write merges fields and cannot remove one, so a field
 *   the owner cleared still appears there. `withdrawn` is the platform's statement about removal,
 *   and a consumer that reads both honours it.
 *
 * `profileHash` is the identity of the declarations, not of the row: it is computed over the
 * declared values only, so a save that rewrites the same words (a new `updated_at`, a different
 * insertion order) hashes the same. Two different declared maps do not.
 */
import { CrawlSeoRefusal, crawlseoServiceGet } from "./crawlseo";
import { crawlseoSiteRef, parseCrawlseoRef, readCrawlseoRefs, type CrawlseoRefs } from "./crawlseo-refs";
import type { db } from "./db";
import {
  declarationValues,
  documentIdMatchesProject,
  knowledgeDocumentId,
  parsePublished,
  type FactValue,
} from "./owner-knowledge";
import { cleanBrandscript, readProfile, type Brandscript, type BusinessProfile } from "./profile";
import { readCustomerCredential, type ProjectCredential } from "./project-credentials";

/** The body's own identity. Named here so the route and its tests agree on one string. */
export const OWNER_CONTEXT_SCHEMA = "owner-context/1";

/** One declaration, in the provenance shape the knowledge document uses for the same fact. */
export type DeclaredFact = {
  value: FactValue;
  status: "owner_confirmed";
  provenance: "owner_input";
  sourceId: string;
  publicationUse: "approved";
  observedAt: string;
  evidenceUri: null;
};

/** Why the document is absent. Short and stable: the provider branches on these, never on prose. */
export type DocumentError = "not_credentialed" | "unreachable" | "refused";

export type OwnerContextBody = {
  schemaVersion: typeof OWNER_CONTEXT_SCHEMA;
  kind: "owner_context";
  tenantId: string;
  siteId: string | null;
  projectId: string;
  profile: {
    profileId: string;
    profileRevision: number;
    profileHash: string;
    declared: Record<string, DeclaredFact>;
    withdrawn: string[];
  };
  document: unknown;
  documentHash: string | null;
  /** Present only when `document` is null. Omitted entirely on a successful read. */
  documentError?: DocumentError;
};

export type OwnerContextResult =
  /** No such project for this tenant. The caller cannot tell which half was wrong, by design. */
  | { state: "not-found" }
  /** The tenant mapping cannot be resolved to exactly one project and one site. */
  | { state: "conflict" }
  | { state: "ok"; body: OwnerContextBody };

/**
 * The CrawlSEO site ref this owner-context read names.
 *
 * An explicit reference names a dashboard site id, which has to be one CrawlSEO holds. Without
 * one, an account with one registered site (or none: the project is reached at project level)
 * resolves directly; several are resolved through the primary dashboard site: the site with a
 * verified custom domain, else the oldest ready site. An ambiguous or unmapped set is a conflict,
 * never a first-row pick.
 */
async function resolveSiteRef(
  database: Awaited<ReturnType<typeof db>>,
  customerId: string,
  refs: CrawlseoRefs,
  requested: string | null,
): Promise<{ state: "ok"; value: string | null } | { state: "conflict" }> {
  if (requested) {
    const value = refs.site(requested);
    return value && value !== crawlseoSiteRef(customerId, null) ? { state: "ok", value } : { state: "conflict" };
  }
  const direct = refs.site(null);
  if (direct) return { state: "ok", value: direct };

  const rows = (
    await database
      .prepare(
        `SELECT id, status, domain, domain_status
           FROM sites
          WHERE customer_id = ?1
          ORDER BY created_at, id`,
      )
      .bind(customerId)
      .all<{ id: string; status: string; domain: string | null; domain_status: string | null }>()
  ).results;
  const ready = (rows ?? []).filter((row) => row.status === "ready");
  const primary =
    ready.find((row) => row.domain_status === "active" && Boolean(row.domain?.trim())) ?? ready[0];
  const value = primary ? refs.site(primary.id) : null;
  return value ? { state: "ok", value } : { state: "conflict" };
}

export async function readOwnerContext(
  database: Awaited<ReturnType<typeof db>>,
  tenantId: string,
  projectId: string,
  siteId?: string | null,
): Promise<OwnerContextResult> {
  // The caller names the project it is composing for: `platform:<tenantId>`, or the CrawlSEO
  // project id the account's credential was issued for. Anything else, including another
  // customer's ref, is the same 404.
  const named = parseCrawlseoRef(projectId);
  const credential = await readCustomerCredential(database, tenantId).catch(() => null);
  if (named ? named.customerId !== tenantId : credential?.projectId !== projectId) return { state: "not-found" };
  const refs = await readCrawlseoRefs(database, tenantId);
  if (!refs.project) return { state: "not-found" };
  const owner = { customer_id: tenantId };

  // The site may be named by its ref (what a content job's mapping carries) or by its dashboard id.
  const rawSite = siteId?.trim() || null;
  const siteRef = parseCrawlseoRef(rawSite);
  if (siteRef && siteRef.customerId !== tenantId) return { state: "not-found" };
  const requestedSite = siteRef ? siteRef.siteId : rawSite ?? named?.siteId ?? null;
  const site = await resolveSiteRef(database, tenantId, refs, requestedSite);
  if (site.state === "conflict") return { state: "conflict" };
  const resolvedSiteId = site.value;

  const profile = await readProfile(database, owner.customer_id);
  if (!profile || profile.customer_id !== owner.customer_id) return { state: "not-found" };

  const values = declarationValues(profile) ?? {};
  const declared: Record<string, DeclaredFact> = {};
  for (const [field, value] of Object.entries(values)) {
    declared[field] = {
      value,
      status: "owner_confirmed",
      provenance: "owner_input",
      sourceId: profile.id,
      publicationUse: "approved",
      observedAt: profile.updated_at,
      evidenceUri: null,
    };
  }

  const document = await readKnowledgeDocument(credential, profile.knowledge_document_id);
  const body: OwnerContextBody = {
    schemaVersion: OWNER_CONTEXT_SCHEMA,
    kind: "owner_context",
    tenantId,
    siteId: resolvedSiteId,
    projectId,
    profile: {
      profileId: profile.id,
      profileRevision: profile.revision,
      profileHash: await declarationHash(values),
      declared,
      withdrawn: parsePublished(profile.published_json)?.withdrawn ?? [],
    },
    document: document.state === "ok" ? document.body : null,
    documentHash: document.state === "ok" ? document.hash : null,
  };
  if (document.state === "missing") body.documentError = document.code;
  return { state: "ok", body };
}

/** A brandscript CrawlSEO drafted, before the owner has accepted one into their profile. */
export type BrandscriptDraft = {
  brandscript: Brandscript;
  provenance: string | null;
  status: string | null;
  revision: number | null;
};

/**
 * The working knowledge document's brandscript, when it is still a draft.
 *
 * A draft has non-owner provenance (`ai_observation` / `assumed` and the like); once the owner
 * accepts a story it lives on the profile and is published with owner provenance, so this returns
 * null then and Settings shows the owner's own version instead.
 */
export async function readDraftBrandscript(
  database: Awaited<ReturnType<typeof db>>,
  profile: BusinessProfile,
): Promise<BrandscriptDraft | null> {
  const credential = await readCustomerCredential(database, profile.customer_id).catch(() => null);
  if (!credential) return null;
  const document = await readKnowledgeDocument(credential, profile.knowledge_document_id);
  if (document.state !== "ok") return null;
  const body = document.body as { fields?: Record<string, unknown>; revision?: unknown } | null;
  const raw = body?.fields?.brandscript;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const fact = raw as { value?: unknown; provenance?: { kind?: unknown; status?: unknown } };
  const kind = typeof fact.provenance?.kind === "string" ? fact.provenance.kind : null;
  const status = typeof fact.provenance?.status === "string" ? fact.provenance.status : null;
  if (kind === "owner_input" || status === "owner_confirmed") return null;
  const brandscript = cleanBrandscript(fact.value);
  if (!brandscript) return null;
  return {
    brandscript,
    provenance: kind,
    status,
    revision: typeof body?.revision === "number" ? body.revision : null,
  };
}

type DocumentRead =
  | { state: "ok"; body: unknown; hash: string }
  | { state: "missing"; code: DocumentError };

/**
 * The knowledge document, read with the credential CrawlSEO issued for this project.
 *
 * A failure is one of three codes and never the other end's words: the provider's error text is
 * for a log, and a body that reached an evidence manifest unread is worse than a null.
 */
async function readKnowledgeDocument(
  credential: ProjectCredential | null,
  recordedDocumentId: string | null,
): Promise<DocumentRead> {
  // The document is named by the CrawlSEO project the account's credential was issued for.
  if (!credential) return { state: "missing", code: "not_credentialed" };
  const projectId = credential.projectId;
  const documentId = knowledgeDocumentId(recordedDocumentId, projectId);
  if (!documentIdMatchesProject(documentId, projectId)) return { state: "missing", code: "refused" };
  if (!credential.scopes.includes("document:read")) return { state: "missing", code: "not_credentialed" };

  const query = new URLSearchParams({
    workspaceId: credential.workspaceId,
    projectId,
    documentId,
    view: "working",
  });
  try {
    const body = await crawlseoServiceGet<unknown>(`/api/projects/knowledge?${query.toString()}`, credential.token);
    // A scalar or an array is not a document, whatever the status said.
    if (body === null || typeof body !== "object" || Array.isArray(body)) return { state: "missing", code: "refused" };
    const record = body as { documentId?: unknown; projectId?: unknown; workspaceId?: unknown };
    // A document for another project or workspace must never become an evidence pin for this one.
    if (
      (typeof record.projectId === "string" && record.projectId !== projectId) ||
      (typeof record.workspaceId === "string" && record.workspaceId !== credential.workspaceId) ||
      (typeof record.documentId === "string" && record.documentId !== documentId)
    ) {
      return { state: "missing", code: "refused" };
    }
    // The hash of the exact body returned, so a consumer can pin what it composed from without
    // holding a copy.
    return { state: "ok", body, hash: `sha256:${await sha256(JSON.stringify(body))}` };
  } catch (error) {
    return { state: "missing", code: error instanceof CrawlSeoRefusal ? "refused" : "unreachable" };
  }
}

/**
 * The content identity of the declared values.
 *
 * Canonical JSON: keys sorted recursively, no whitespace, arrays in their declared order (a
 * reordered services list is a different declaration, a different key order is not).
 */
export async function declarationHash(values: Record<string, FactValue>): Promise<string> {
  return `sha256:${await sha256(canonicalJson(values))}`;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
