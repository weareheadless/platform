/**
 * Publish the owner's declarations as a revision of the business-knowledge document.
 *
 * The platform owns these words; the knowledge document is the projection the SEO lane runs on, so
 * the owner's own save is what publishes it. Three things make that a revision rather than a value
 * that was pushed once:
 *
 * - **An identity.** `business_profiles.revision` names the declarations, not the row, and only the
 *   publisher moves it: a save that rewrites the same words is not a new revision and opens no
 *   revision in the document.
 * - **A precondition.** Every write carries `expectedRevision`. A 409 means someone else published
 *   in between, so the write is rebased onto the revision the other end reported and retried once —
 *   never resent with no precondition, which would silently overwrite a newer record.
 * - **A withdrawn list.** The write merges submitted fields and cannot remove one (the schema
 *   requires at least one field, and a list fact cannot be empty). So a field the owner cleared is
 *   named in `published_json.withdrawn`, which is the only place that removal is expressible. A
 *   consumer that reads the merged document and the platform revision together can honour it.
 *
 * What is published is only what maps exactly. Nothing is renamed into a field it does not mean:
 * `audience` describes who the buyer is and CrawlSEO has no text field for it, `topics` are
 * content topics and `competitors` are other businesses. Sending them somewhere approximate would
 * put a claim in a field a writer trusts. `facts` are the owner's own statements and map to
 * `ownerStatements`; `brandscript` is the story the owner accepted and maps to `brandscript`.
 */
import { CrawlSeoRefusal, crawlseoServicePost } from "./crawlseo";
import type { db } from "./db";
import { readProjectCredential } from "./project-credentials";
import type { Brandscript, BusinessProfile } from "./profile";
import { crawlseoSiteOf, readBindings } from "./views";

/** A knowledge document write to CrawlSEO can take longer than a read. */
const PROFILE_WRITE_TIMEOUT_MS = 25_000;

/**
 * The canonical logical document id of a project's business knowledge.
 *
 * CrawlSEO gives every live project one logical document named `business-${projectId}`; reading or
 * writing any other id is a 404 (or, on an empty project, creates a second document nobody reads).
 */
export const BUSINESS_KNOWLEDGE_PREFIX = "business-";

export function canonicalKnowledgeDocumentId(projectId: string): string {
  return `${BUSINESS_KNOWLEDGE_PREFIX}${projectId}`;
}

/**
 * The document to use for this project: a recorded id when there is one (a project published before
 * the canonical name existed keeps its own document and history), otherwise the canonical id.
 */
export function knowledgeDocumentId(recorded: string | null | undefined, projectId: string): string {
  const existing = recorded?.trim();
  return existing || canonicalKnowledgeDocumentId(projectId);
}

/**
 * A logical id that names a project must name this project. An opaque/legacy id is checked against
 * the document returned by CrawlSEO instead, because it does not carry a project id of its own.
 */
export function documentIdMatchesProject(documentId: string, projectId: string): boolean {
  if (!documentId.startsWith(BUSINESS_KNOWLEDGE_PREFIX)) return true;
  return documentId === canonicalKnowledgeDocumentId(projectId);
}

type FieldDefinition =
  | { field: string; kind: "text"; read: (profile: BusinessProfile) => string | null }
  | { field: string; kind: "list"; read: (profile: BusinessProfile) => string[] }
  | { field: string; kind: "brandscript"; read: (profile: BusinessProfile) => Brandscript | null };

/**
 * Only exact correspondences. Order is the order the fields are written in, which keeps the payload
 * — and therefore the request hash behind the idempotency receipt — stable.
 */
const FIELDS: FieldDefinition[] = [
  { field: "businessName", kind: "text", read: (profile) => profile.name },
  { field: "services", kind: "list", read: (profile) => profile.services },
  { field: "market", kind: "text", read: (profile) => profile.market },
  { field: "voice", kind: "text", read: (profile) => profile.brand_voice },
  { field: "conversionGoals", kind: "list", read: (profile) => profile.goals },
  { field: "audienceLanguages", kind: "list", read: (profile) => (profile.language ? [profile.language] : []) },
  { field: "ownerStatements", kind: "list", read: (profile) => profile.facts },
  { field: "brandscript", kind: "brandscript", read: (profile) => profile.brandscript },
];

export type FactValue = string | string[] | Brandscript;

/** One fact as the knowledge document stores it: value, provenance, and whether it may be quoted. */
type Fact = {
  value: FactValue;
  provenance: {
    kind: "owner_input";
    sourceId: string;
    originSystem: "weareheadless";
    originRecordId: string;
    originRevision: number;
    actor: { type: "owner"; id: string };
    status: "owner_confirmed";
    recordedAt: string;
    observedAt: string;
    evidenceUri: null;
  };
  publicationUse: "approved";
  locale?: string;
};

/** What the last publication sent. `values` is compared, never the whole payload: the dates move. */
export type PublishedContext = {
  revision: number;
  documentId: string;
  values: Record<string, FactValue>;
  withdrawn: string[];
};

/** The declared values in the order `FIELDS` lists them, or null when nothing is declared yet. */
export function declarationValues(profile: BusinessProfile): Record<string, FactValue> | null {
  const values: Record<string, FactValue> = {};
  for (const definition of FIELDS) {
    const read = definition.read(profile);
    if (definition.kind === "text") {
      const text = typeof read === "string" ? read.trim() : "";
      if (text) values[definition.field] = text;
    } else if (definition.kind === "list") {
      const list = Array.isArray(read) ? read.filter((entry) => entry.trim()) : [];
      if (list.length) values[definition.field] = list;
    } else if (read) {
      values[definition.field] = read;
    }
  }
  return Object.keys(values).length ? values : null;
}

/** The write payload for one revision: the submitted fields, with the owner as its provenance. */
export function ownerChanges(
  profile: BusinessProfile,
  values: Record<string, FactValue>,
  actingOwnerId: string,
): Record<string, Fact> {
  const recordedAt = profile.updated_at;
  const changes: Record<string, Fact> = {};
  for (const definition of FIELDS) {
    const value = values[definition.field];
    if (value === undefined) continue;
    const fact: Fact = {
      value,
      provenance: {
        kind: "owner_input",
        sourceId: profile.id,
        originSystem: "weareheadless",
        originRecordId: profile.id,
        // The revision this fact was declared at. It is the platform's own counter, which is why a
        // consumer can compare it with the revision it pinned instead of guessing from timestamps.
        originRevision: profile.revision,
        actor: { type: "owner", id: actingOwnerId },
        status: "owner_confirmed",
        recordedAt,
        observedAt: recordedAt,
        evidenceUri: null,
      },
      publicationUse: "approved",
    };
    if (profile.language) fact.locale = profile.language;
    changes[definition.field] = fact;
  }
  return changes;
}

/** The fields this revision no longer declares, given what was published last. */
export function withdrawnFields(previous: Record<string, FactValue>, current: Record<string, FactValue>): string[] {
  return Object.keys(previous).filter((field) => current[field] === undefined).sort();
}

export type KnowledgeState =
  | "published"
  | "unchanged"
  | "not-connected"
  | "not-credentialed"
  | "failed";

export type KnowledgeOutcome = {
  state: KnowledgeState;
  /** The declaration revision these words are, or the one that already covered them. */
  revision: number | null;
  /** The document revision CrawlSEO reported. It counts writes, not declarations. */
  documentRevision?: number | null;
  detail?: string;
};

type KnowledgeDocument = {
  workspaceId?: string;
  projectId?: string;
  documentId: string;
  revision: number;
  acceptedRevision: number | null;
  state: "working" | "accepted";
};

/**
 * Publish one profile revision. Never throws: a publication that fails must not stop the owner's
 * save, and the state it records is what Settings shows.
 *
 * `actingOwnerId` is the account the words belong to; the write names it as the actor, because the
 * owner is who said them even when Settings saved the change.
 */
export async function publishOwnerKnowledge(
  database: Awaited<ReturnType<typeof db>>,
  profile: BusinessProfile,
  actingOwnerId: string = profile.customer_id,
): Promise<KnowledgeOutcome> {
  const values = declarationValues(profile);
  if (!values) {
    return finish(database, profile, { state: "unchanged", revision: null });
  }

  const previous = parsePublished(profile.published_json);
  if (previous && sameValues(previous.values, values)) {
    return finish(database, profile, { state: "unchanged", revision: previous.revision });
  }

  // Exactly one project and one site, or nothing. Picking the first binding is how an article gets
  // written for one site and published for another; a binding set that cannot be resolved is a
  // failure the operator has to see.
  const bindings = await readBindings(database, profile.customer_id).catch((error) => {
    console.error("[knowledge] could not read the tenant mapping", detailOf(error));
    return null;
  });
  if (bindings === null) {
    return finish(database, profile, {
      state: "failed",
      revision: null,
      detail: "The tenant mapping could not be read.",
    });
  }
  const projects = bindings.filter((binding) => binding.system === "crawlseo_project");
  const sites = bindings.filter((binding) => binding.system === "crawlseo_site");
  const site = crawlseoSiteOf(bindings, profile.site_id);
  if (!projects.length || !sites.length) {
    return finish(database, profile, {
      state: "not-connected",
      revision: null,
      detail: "No SEO project is connected to this account yet.",
    });
  }
  if (projects.length > 1 || !site) {
    return finish(database, profile, {
      state: "failed",
      revision: null,
      detail: `This account has ${projects.length} SEO projects and no single site mapping for this profile's site; exactly one of each is required.`,
    });
  }
  const projectId = projects[0]!.value;
  const recordedDocumentId = profile.knowledge_document_id?.trim() || null;
  const documentId = knowledgeDocumentId(recordedDocumentId, projectId);
  if (!documentIdMatchesProject(documentId, projectId)) {
    return finish(database, profile, {
      state: "failed",
      revision: null,
      detail: `The recorded knowledge document belongs to a different project than ${projectId}.`,
    });
  }

  const credential = await readProjectCredential(database, projectId).catch(() => null);
  if (!credential || credential.projectId !== projectId) {
    return finish(database, profile, {
      state: "not-credentialed",
      revision: null,
      detail: `CrawlSEO has not issued a document credential for project ${projectId} yet.`,
    });
  }
  if (!credential.scopes.includes("document:write")) {
    return finish(database, profile, {
      state: "not-credentialed",
      revision: null,
      detail: `The credential for project ${projectId} does not carry document:write.`,
    });
  }

  const revision = (previous?.revision ?? profile.revision) + (previous ? 1 : 0);
  // Withdrawals accumulate until the field is declared again: the merge write cannot remove an old
  // fact, so dropping a withdrawal on the next save would resurrect a claim the owner cleared.
  const withdrawn = previous
    ? [...new Set([...previous.withdrawn, ...withdrawnFields(previous.values, values)])]
        .filter((field) => values[field] === undefined)
        .sort()
    : [];
  // Only fields whose value changed in this revision are submitted. CrawlSEO merges the submitted
  // fields into the working revision and keeps prior revisions, so resending unchanged fields would
  // overwrite facts (and their provenance/history) that other writers or acceptances settled.
  const submitted = changedValues(previous, values);
  const changes = ownerChanges({ ...profile, revision }, submitted, actingOwnerId);
  const reason = revisionReason(previous, values);

  if (Object.keys(changes).length === 0) {
    // Only a withdrawal changed: the document itself has nothing new to say, and the schema
    // requires at least one field in a write. Record the new platform revision and withdrawn list.
    return finish(database, profile, {
      state: "published",
      revision,
      detail: null,
      published: { revision, documentId: previous?.documentId ?? documentId, values, withdrawn },
    });
  }

  let expectedRevision = profile.knowledge_revision ?? 0;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const document = await crawlseoServicePost<KnowledgeDocument>(
        "/api/projects/knowledge",
        {
          schemaVersion: "business-knowledge/1",
          kind: "document_write",
          workspaceId: credential.workspaceId,
          projectId,
          documentId,
          expectedRevision,
          // Stable for this revision: a retried save, or a publication that failed after the write
          // landed, reuses the receipt instead of opening a second revision with the same words.
          idempotencyKey: `weareheadless:${profile.id}:${revision}:${contentHash(values)}`,
          reason,
          changes,
        },
        credential.token,
        PROFILE_WRITE_TIMEOUT_MS,
      );
      if (
        document.documentId !== documentId ||
        (document.projectId !== undefined && document.projectId !== projectId) ||
        (document.workspaceId !== undefined && document.workspaceId !== credential.workspaceId)
      ) {
        return finish(database, profile, {
          state: "failed",
          revision: null,
          detail: "CrawlSEO returned a knowledge document for a different project or workspace.",
        });
      }
      return finish(database, profile, {
        state: "published",
        revision,
        detail: null,
        published: { revision, documentId: document.documentId, values, withdrawn },
        document: { id: document.documentId, revision: document.revision, state: document.state },
      });
    } catch (error) {
      if (
        error instanceof CrawlSeoRefusal &&
        error.status === 409 &&
        (error.code === "REVISION_CONFLICT" || error.code === null) &&
        error.currentRevision !== null &&
        attempt === 0
      ) {
        // Someone published after we last read: rebase the precondition and try once. The merge
        // write keeps fields we did not submit and prior revisions stay in the document history.
        expectedRevision = error.currentRevision;
        continue;
      }
      return finish(database, profile, {
        state: "failed",
        revision: null,
        detail: detailOf(error),
      });
    }
  }
  return finish(database, profile, { state: "failed", revision: null, detail: "The document kept moving." });
}

/**
 * What the last publication recorded, or null when there is none.
 *
 * Exported because the owner context read (`owner-context.ts`) answers with the same
 * `withdrawn` list: it is the platform's own record of a removal, and a second parser would be a
 * second opinion on the same column.
 */
export function parsePublished(json: string | null): PublishedContext | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as Partial<PublishedContext>;
    if (typeof parsed.revision !== "number" || typeof parsed.documentId !== "string") return null;
    if (!parsed.values || typeof parsed.values !== "object") return null;
    return {
      revision: parsed.revision,
      documentId: parsed.documentId,
      values: parsed.values as Record<string, FactValue>,
      withdrawn: Array.isArray(parsed.withdrawn) ? parsed.withdrawn.filter((field) => typeof field === "string") : [],
    };
  } catch {
    return null;
  }
}

/**
 * A short digest of the declared values.
 *
 * It is in the idempotency key so that two different payloads can never share one: a retried save
 * hashes to the same key and reuses the receipt, while a save whose words changed while an earlier
 * write was in flight gets a key of its own instead of colliding with it.
 */
function contentHash(values: Record<string, FactValue>): string {
  const text = JSON.stringify(sortValues(values));
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

const sameValues = (a: Record<string, FactValue>, b: Record<string, FactValue>): boolean =>
  JSON.stringify(sortValues(a)) === JSON.stringify(sortValues(b));

const canonicalNested = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalNested);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) out[key] = canonicalNested(record[key]);
    }
    return out;
  }
  return value;
};

const sortValue = (value: FactValue | undefined): FactValue | undefined => {
  if (Array.isArray(value)) return [...value].sort();
  if (value && typeof value === "object") return canonicalNested(value) as FactValue;
  return value;
};

const sortValues = (values: Record<string, FactValue>): Record<string, FactValue> => {
  const out: Record<string, FactValue> = {};
  for (const key of Object.keys(values).sort()) {
    out[key] = sortValue(values[key]!)!;
  }
  return out;
};

function changedValues(previous: PublishedContext | null, current: Record<string, FactValue>): Record<string, FactValue> {
  if (!previous) return current;
  const changed: Record<string, FactValue> = {};
  for (const [field, value] of Object.entries(current)) {
    if (JSON.stringify(sortValue(value)) !== JSON.stringify(sortValue(previous.values[field]))) {
      changed[field] = value;
    }
  }
  return changed;
}

function revisionReason(previous: PublishedContext | null, values: Record<string, FactValue>): string {
  if (!previous) return "The owner's first declarations.";
  const changed = Object.keys(values).filter(
    (field) => JSON.stringify(sortValue(values[field])) !== JSON.stringify(sortValue(previous.values[field])),
  );
  const removed = withdrawnFields(previous.values, values);
  const parts = [
    changed.length ? `changed ${changed.join(", ")}` : "",
    removed.length ? `withdrew ${removed.join(", ")}` : "",
  ].filter(Boolean);
  return `Owner revision: ${parts.join("; ") || "the same words, re-declared"}`.slice(0, 1000);
}

const detailOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, 300);

type FinishInput = {
  state: KnowledgeState;
  revision: number | null;
  detail?: string | null;
  published?: PublishedContext;
  document?: { id: string; revision: number; state: string };
};

async function finish(
  database: Awaited<ReturnType<typeof db>>,
  profile: BusinessProfile,
  input: FinishInput,
): Promise<KnowledgeOutcome> {
  const outcome: KnowledgeOutcome = {
    state: input.state,
    revision: input.revision,
  };
  if (input.document) outcome.documentRevision = input.document.revision;
  if (input.detail) outcome.detail = input.detail;

  // The owner's save must not fail because the record of it did. What is lost is the notice, not
  // the publication: a retry recomputes the same revision and the same idempotency key.
  await database
    .prepare(
      `UPDATE business_profiles SET
         revision = ?2, published_json = ?3, knowledge_document_id = ?4, knowledge_revision = ?5,
         knowledge_state = ?6, knowledge_detail = ?7, knowledge_published_at = ?8
       WHERE id = ?1`,
    )
    .bind(
      profile.id,
      input.published?.revision ?? input.revision ?? profile.revision,
      input.published ? JSON.stringify(input.published) : profile.published_json,
      input.document?.id ?? input.published?.documentId ?? profile.knowledge_document_id,
      input.document?.revision ?? profile.knowledge_revision,
      input.state,
      input.detail ?? null,
      input.state === "published" || input.state === "unchanged" ? new Date().toISOString() : profile.knowledge_published_at,
    )
    .run()
    .catch((error) => console.error("[knowledge] could not record the publication", error));

  return outcome;
}
