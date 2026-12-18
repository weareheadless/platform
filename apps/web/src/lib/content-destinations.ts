/**
 * Where a content job's artifact may be delivered, and what that destination can actually do.
 *
 * The seam is deliberately small and explicit: a destination describes its capabilities before
 * anything is generated (`draft`, `update`, `publish`, `readback`, `revalidate`, `rollback`), the
 * job refuses a kind or a schema it does not support, and a write names the base revision it
 * expects so an owner's intervening edit is a coded conflict rather than an overwrite.
 *
 * The real Wix Headless CMS adapter lives in `wix-content-destination.ts` and the EmDash
 * platform-site adapter (draft posts on platform hosting) in `emdash-content-destination.ts`;
 * `content-destination-registry.ts` chooses by the site's hosting. This file stays the seam they
 * implement, so a second CMS adds a file rather than a branch here.
 * `destinationAuthorised` is the one production piece that keeps a destination reference inside
 * the tenant that owns its mapping.
 */
import type { D1Database } from "./d1";

/** The content kinds a job may ask for. Kept here so the adapter seam has no import cycle. */
export const CONTENT_KINDS = ["article", "collection_entry", "social", "newsletter"] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];

export type DestinationCapabilities = {
  draft: boolean;
  update: boolean;
  publish: boolean;
  readback: boolean;
  revalidate: boolean;
  rollback: boolean;
};

export const NO_CAPABILITIES: DestinationCapabilities = {
  draft: false,
  update: false,
  publish: false,
  readback: false,
  revalidate: false,
  rollback: false,
};

export type DestinationTarget = {
  /** The externally issued mapping the job names (a site or tenant reference). */
  reference: string;
  /** For a collection entry: the collection/template the CMS actually exposes. */
  collection: string | null;
  /** An existing entry to update; null means create. */
  entryId: string | null;
  /** The revision the artifact was written against. Delivery refuses a different current value. */
  baseRevision: string | null;
  /**
   * The paired drafts collection, when the destination's externally issued mapping names one.
   * Absent means "read it from the live collection's Draft Items plugin, if it has one".
   */
  draftsCollection?: string | null;
  /**
   * A BOOLEAN slot the site renders behind (for example `published`). When the mapping names one,
   * a draft write sets it unpublished; when it names none, an unpublished delivery has no surface.
   */
  visibilitySlot?: string | null;
};

/** One real slot of a destination schema. A delivered field must name one of these. */
export type DestinationSlot = {
  slot: string;
  type: string;
  required: boolean;
  readOnly: boolean;
};

/** What `resolve` read from the destination: the collection, its revision and its real slots. */
export type DestinationSchema = {
  schemaId: string;
  schemaRevision: string | null;
  slots: DestinationSlot[];
};

/**
 * The value types a plain text entry can fill. Kept at the seam because two callers need the
 * same answer: the brief names only slots Editorial can write, and an adapter refuses a field it
 * cannot coerce. A `IMAGE`/`REFERENCE`/`MULTI_REFERENCE` slot is never one of them.
 */
const WRITABLE_SLOT_TYPES = new Set(["TEXT", "RICH_TEXT", "URL", "SLUG", "EMAIL", "DATE", "NUMBER", "BOOLEAN"]);

export function writableSlotType(type: string): boolean {
  return WRITABLE_SLOT_TYPES.has(type.trim().toUpperCase());
}

/**
 * The slots of a schema a text entry may fill, in the destination's own names. Read-only and
 * system metadata are excluded (an adapter does not report system fields at all).
 */
export function writableSlots(schema: DestinationSchema): DestinationSlot[] {
  return schema.slots.filter((slot) => !slot.readOnly && writableSlotType(slot.type));
}

/** The SEO pair an article carries (Editorial's meta_title/meta_description). */
export type DestinationSeo = { title?: string; description?: string };

/** A featured image an article carries, downloaded and uploaded to the destination's media library. */
export type DestinationImage = { url: string; alt?: string; credit?: string };

/**
 * One locale's output. `title`/`body` are the common core; an article also carries its slug,
 * excerpt, SEO pair and featured image, so a destination never has to reconstruct them.
 */
export type DestinationLocaleOutput = {
  locale: string;
  title: string;
  body: string;
  slug?: string;
  excerpt?: string;
  seo?: DestinationSeo;
  image?: DestinationImage;
};

export type DestinationArtifact = {
  title: string;
  body: string;
  locale: string;
  locales: DestinationLocaleOutput[];
  hash: string;
  /** The primary locale's slug/excerpt/SEO/image, repeated at the top for destinations that read them there. */
  slug?: string;
  excerpt?: string;
  seo?: DestinationSeo;
  image?: DestinationImage;
  /**
   * The destination's own slots, in the destination's own names. When absent, the adapter may
   * derive only the conventional title/body slots it actually finds in the schema; it never
   * invents a slot name.
   */
  fields?: { slot: string; value: string }[];
  /**
   * The evidence the artifact was written from, with its gaps intact. A destination may report
   * it; the platform does not let a gap change what was written.
   */
  evidence?: { manifestId: string; manifestHash: string; gaps: { field: string; why: string }[] };
};

export type DestinationResolve =
  | {
      state: "ready";
      capabilities: DestinationCapabilities;
      entry: { id: string; revision: string | null } | null;
      /** The schema the delivery must fit. Optional so older doubles still satisfy the seam. */
      schema?: DestinationSchema;
    }
  | { state: "setup_required"; code: string; detail?: string }
  | { state: "schema_unsupported"; code: string; detail?: string };

export type DestinationWriteInput = {
  target: DestinationTarget;
  artifact: DestinationArtifact;
  kind: ContentKind;
  /** Stable for the occurrence and artifact: a retry names the same write. */
  operationKey: string;
  expectedBaseRevision: string | null;
  action: "draft" | "publish";
};

export type DestinationWriteResult =
  | { state: "written"; entryId: string; revision: string | null; live: boolean }
  | { state: "conflict"; code: string; detail?: string }
  | { state: "unsupported"; code: string; detail?: string }
  | { state: "unknown"; code: string; detail?: string };

export type DestinationReadResult =
  | { state: "ok"; entryId: string; revision: string | null; live: boolean; url: string | null; fields: Record<string, string> }
  | { state: "missing"; code: string }
  | { state: "failed"; code: string; detail?: string };

export interface DestinationAdapter {
  readonly name: string;
  capabilities(target: DestinationTarget): DestinationCapabilities;
  resolve(target: DestinationTarget, kind: ContentKind): Promise<DestinationResolve>;
  write(input: DestinationWriteInput): Promise<DestinationWriteResult>;
  read(input: { target: DestinationTarget; entryId: string }): Promise<DestinationReadResult>;
  /** Optional where the destination has a cache or build to invalidate (capabilities.revalidate). */
  revalidate?(input: { target: DestinationTarget; entryId: string }): Promise<void>;
  /** Optional where the destination keeps revisions (capabilities.rollback). */
  rollback?(input: { target: DestinationTarget; entryId: string; revision: string }): Promise<void>;
}

/**
 * Whether this destination reference is one this account holds.
 *
 * It is a binding the external app issued, or a site row the account owns. A reference that
 * belongs to another customer is not a destination: the answer is the same as "not found", so
 * an id from a form can never address another tenant's mapping.
 */
export async function destinationAuthorised(database: D1Database, customerId: string, reference: string): Promise<boolean> {
  if (!customerId || !reference) return false;
  const binding = await database
    .prepare("SELECT 1 AS ok FROM bindings WHERE customer_id = ?1 AND value = ?2 LIMIT 1")
    .bind(customerId, reference)
    .first<{ ok: number }>();
  if (binding) return true;
  const site = await database
    .prepare("SELECT 1 AS ok FROM sites WHERE customer_id = ?1 AND id = ?2 LIMIT 1")
    .bind(customerId, reference)
    .first<{ ok: number }>();
  return Boolean(site);
}

/** One rule both the adapter and its tests use: a different current revision is a conflict. */
export function revisionConflict(expected: string | null, current: string | null): boolean {
  if (expected === null) return false;
  return expected !== current;
}
