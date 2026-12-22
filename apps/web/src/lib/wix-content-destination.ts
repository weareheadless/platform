/**
 * The Wix Headless CMS destination: a `collection_entry` written into a real CMS collection.
 *
 * This is the adapter behind `content-destinations.ts`, not a second seam. It reads the
 * destination's schema from the collection itself (`GET /wix-data/v2/collections/{id}`), so the
 * slots a delivery may name are the destination's real fields rather than anything the platform
 * declared. The only per-item revision Wix has is `data._updatedDate`, so that timestamp is the
 * base revision and a changed one is a coded conflict, never an overwrite.
 *
 * What the collection can hold decides what the adapter can promise:
 *
 * - Draft Items plugin: a delivery is written into the paired `__drafts` collection, an edit to a
 *   live item is `create-draft` then a patch, and publishing is `publish-draft`.
 * - Legacy Publish plugin: an item carries a status; publishing is `items/publish`.
 * - Neither: a write is live at once. If the mapping names a BOOLEAN visibility slot, a draft
 *   write sets it unpublished and publish sets it published; with no such slot, a draft action is
 *   refused (`destination_cannot_hold_draft`) rather than silently made live.
 *
 * A missing mapping holds before any HTTP call (`destination_not_mapped`). The mapping is
 * externally issued: the authorised site reference, the collection the job names, and optionally
 * a paired drafts collection or visibility slot. Nothing here guesses one from a tenant id.
 */
import { destinationAuthorised, revisionConflict, writableSlotType, type ContentKind, type DestinationAdapter, type DestinationArtifact, type DestinationCapabilities, type DestinationReadResult, type DestinationResolve, type DestinationSchema, type DestinationTarget, type DestinationWriteInput, type DestinationWriteResult } from "./content-destinations";
import { first } from "./db";
import type { D1Database } from "./d1";
import { WixError, wixConnection, type WixCredential } from "./connectors/wix-headless";
import { wixDataClient, type WixCollection, type WixDataClient, type WixDataItem } from "./wix-data-client";

/** The externally issued mapping this adapter was authorised against. */
export type WixDestinationMapping = {
  /** The platform site row the mapping belongs to. Diagnostics and tenancy, never content. */
  siteId: string;
  /** The Wix project reference the credential belongs to. */
  siteRef: string;
  /** The collection the job names; null is a mapping hold, not a default. */
  collectionId: string | null;
  /** A paired Draft Items collection the mapping names, when it names one. */
  draftsCollectionId: string | null;
  /** A BOOLEAN slot the site renders behind, when the mapping names one. */
  visibilitySlot: string | null;
  /** The site's public origin, used only to report an entry URL. */
  domain: string | null;
};

export type WixContentDestinationOptions = {
  mapping: WixDestinationMapping;
  /** Opened by `wixConnection`; null means the site is not connected and every call holds. */
  credential: WixCredential | null;
  /** A test seam for the same credential flow; production leaves it unset. */
  baseUrl?: string;
};

type DraftSurface = "draft-items" | "visibility" | "legacy-publish";

function textOrNull(value: string | null | undefined): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed || null;
}

function truncate(value: string, max = 300): string {
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function statusOf(error: unknown): number | null {
  return error instanceof WixError ? error.status : null;
}

function isMissing(error: unknown): boolean {
  return statusOf(error) === 404;
}

function isAuth(error: unknown): boolean {
  const status = statusOf(error);
  return status === 401 || status === 403;
}

function refused(error: unknown): { code: string; detail: string } {
  const status = statusOf(error);
  if (status === 401 || status === 403) {
    return { code: "destination_auth", detail: "Wix did not accept the credential for this project." };
  }
  if (status === 404) {
    return { code: "destination_setup_required", detail: "The mapped collection or item no longer exists in Wix." };
  }
  if (status !== null && status >= 400 && status < 500) {
    return { code: "destination_write_refused", detail: truncate(error instanceof Error ? error.message : "Wix refused the write.") };
  }
  return { code: "destination_write_unknown", detail: truncate(error instanceof Error ? error.message : "The write outcome is unknown.") };
}

/** The collection's own revision and real content slots, as `resolve` reports them. */
export function schemaOf(collection: WixCollection): DestinationSchema {
  return {
    schemaId: collection.id,
    schemaRevision: collection.revision === null ? null : String(collection.revision),
    // `fields[]` also lists `_id`, `_createdDate`, `_updatedDate` and `_owner` with
    // `systemField: true` (and, on the live site, `readOnly: false`). They are metadata, not
    // deliverable slots, so they are neither reported nor writable.
    slots: collection.fields
      .filter((field) => !field.systemField)
      .map((field) => ({
        slot: field.key,
        type: field.type,
        required: field.required,
        readOnly: field.readOnly,
      })),
  };
}

/** `data._updatedDate` is the only per-item revision; it arrives serialised as `{"$date": …}`. */
export function revisionOf(data: Record<string, unknown>): string | null {
  const value = data._updatedDate;
  if (typeof value === "string" && value) return value;
  if (value && typeof value === "object") {
    const date = (value as { $date?: unknown }).$date;
    if (typeof date === "string" && date) return date;
  }
  return null;
}

export function pluginOf(collection: WixCollection): "draft-items" | "legacy-publish" | null {
  for (const plugin of collection.plugins) {
    const type = String(plugin.type ?? "").toUpperCase();
    if (type === "DRAFT_ITEMS") return "draft-items";
    if (type === "PUBLISH") return "legacy-publish";
  }
  return null;
}

/** The drafts collection paired with a Draft Items collection: mapped, plugin-named, or conventional. */
function draftsCollectionOf(collection: WixCollection, target: DestinationTarget, mapping: WixDestinationMapping): string | null {
  if (pluginOf(collection) !== "draft-items") return null;
  const mapped = textOrNull(target.draftsCollection) ?? textOrNull(mapping.draftsCollectionId);
  if (mapped) return mapped;
  const plugin = collection.plugins.find((candidate) => String(candidate.type ?? "").toUpperCase() === "DRAFT_ITEMS");
  const named = textOrNull(plugin?.draftItemsOptions?.draftsCollectionId);
  return named ?? `${collection.id}__drafts`;
}

function visibilitySlotOf(target: DestinationTarget, mapping: WixDestinationMapping): string | null {
  return textOrNull(target.visibilitySlot) ?? textOrNull(mapping.visibilitySlot);
}

/** A mapped visibility slot must be a real BOOLEAN field; it is what holds the delivery back. */
function visibilityRefusal(schema: DestinationSchema, target: DestinationTarget, mapping: WixDestinationMapping): FieldRefusal | null {
  const slot = visibilitySlotOf(target, mapping);
  if (!slot) return null;
  const field = schema.slots.find((candidate) => candidate.slot === slot);
  if (!field) {
    return { ok: false, code: "destination_not_mapped", detail: `The mapped visibility slot "${slot}" is not a field of ${schema.schemaId}.` };
  }
  if (field.type.toUpperCase() !== "BOOLEAN") {
    return { ok: false, code: "destination_schema_unsupported", detail: `The mapped visibility slot "${slot}" is ${field.type}, not BOOLEAN.` };
  }
  return null;
}

function draftSurfaceOf(collection: WixCollection, target: DestinationTarget, mapping: WixDestinationMapping): DraftSurface | null {
  const plugin = pluginOf(collection);
  if (plugin === "draft-items") return "draft-items";
  // A mapping that names a drafts collection without the plugin would write somewhere the
  // platform could never publish from, so it is not a draft surface.
  if (textOrNull(target.draftsCollection) ?? textOrNull(mapping.draftsCollectionId)) return null;
  if (visibilitySlotOf(target, mapping)) return "visibility";
  if (plugin === "legacy-publish") return "legacy-publish";
  return null;
}

function coerceText(value: string, type: string): { ok: true; value: unknown } | { ok: false } {
  switch (type.toUpperCase()) {
    case "TEXT":
    case "RICH_TEXT":
    case "URL":
    case "SLUG":
    case "EMAIL":
      return { ok: true, value };
    case "NUMBER": {
      const trimmed = value.trim();
      if (!trimmed) return { ok: false };
      const parsed = Number(trimmed);
      return Number.isFinite(parsed) ? { ok: true, value: parsed } : { ok: false };
    }
    case "BOOLEAN": {
      const trimmed = value.trim();
      if (trimmed === "true") return { ok: true, value: true };
      if (trimmed === "false") return { ok: true, value: false };
      return { ok: false };
    }
    case "DATE": {
      const parsed = Date.parse(value.trim());
      return Number.isNaN(parsed) ? { ok: false } : { ok: true, value: { $date: new Date(parsed).toISOString() } };
    }
    default:
      return { ok: false };
  }
}

type FieldRefusal = { ok: false; code: string; detail: string };
type FieldSet = { ok: true; data: Record<string, unknown> };

/** The slots the artifact delivers: its own field list, else only conventional slots the schema has. */
function deliveredFields(artifact: DestinationArtifact, schema: DestinationSchema): { ok: true; fields: { slot: string; value: string }[] } | FieldRefusal {
  if (artifact.fields && artifact.fields.length) {
    return { ok: true, fields: artifact.fields.map((field) => ({ slot: String(field.slot ?? "").trim(), value: String(field.value ?? "") })) };
  }
  const slots = new Set(schema.slots.map((slot) => slot.slot));
  // The conventional fallback is only safe when the collection really has both conventional
  // slots. Writing a title and dropping the body into nothing is a partial delivery, so it is
  // refused instead; a real mapping names the destination's own slots.
  if (!slots.has("title") || !slots.has("body")) {
    return {
      ok: false,
      code: "destination_slots_unmapped",
      detail: `The entry names no slot of ${schema.schemaId}; the destination's fields are ${schema.slots.map((slot) => slot.slot).join(", ")}.`,
    };
  }
  const fields: { slot: string; value: string }[] = [
    { slot: "title", value: artifact.title },
    { slot: "body", value: artifact.body },
  ];
  // The primary locale is delivered as title/body. Every other locale in the artifact is a locale
  // the job asked for; if the collection has no slot for it, skipping it would deliver one
  // language and report success. The write is refused instead, naming the locale.
  for (const output of artifact.locales.slice(1)) {
    const title = `title_${output.locale}`;
    const body = `body_${output.locale}`;
    const absent = [title, body].filter((slot) => !slots.has(slot));
    if (absent.length) {
      return {
        ok: false,
        code: "destination_locale_unmapped",
        detail: `${output.locale} has no ${absent.join(" or ")} slot in ${schema.schemaId}, so it would not be delivered.`,
      };
    }
    fields.push({ slot: title, value: output.title }, { slot: body, value: output.body });
  }
  return { ok: true, fields };
}

/** Every delivered field must name a real, writable slot and fit its type. */
function validateFields(fields: { slot: string; value: string }[], schema: DestinationSchema): FieldSet | FieldRefusal {
  const slots = new Map(schema.slots.map((slot) => [slot.slot, slot]));
  const data: Record<string, unknown> = {};
  for (const field of fields) {
    const slot = slots.get(field.slot);
    if (!slot) {
      return { ok: false, code: "destination_unknown_slot", detail: `"${field.slot}" is not a field of ${schema.schemaId}.` };
    }
    if (slot.readOnly) {
      return { ok: false, code: "destination_readonly_slot", detail: `"${field.slot}" is read-only in ${schema.schemaId}.` };
    }
    const coerced = coerceText(field.value, slot.type);
    if (!coerced.ok) {
      return {
        ok: false,
        code: "destination_field_type",
        detail: `"${field.slot}" is a ${slot.type} slot and "${truncate(field.value, 80)}" does not fit it.`,
      };
    }
    data[field.slot] = coerced.value;
  }
  if (!Object.keys(data).length) {
    return { ok: false, code: "destination_slots_unmapped", detail: "The entry carries no fields to write." };
  }
  return { ok: true, data };
}

function visibilityValue(value: unknown): boolean {
  return value === true || value === "true";
}

/** The item's content slots, as the read result reports them. Read-only metadata is not content. */
function contentFields(data: Record<string, unknown>): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) {
    if (key.startsWith("_")) continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      fields[key] = String(value);
    } else if (value && typeof value === "object" && typeof (value as { $date?: unknown }).$date === "string") {
      fields[key] = String((value as { $date: string }).$date);
    }
  }
  return fields;
}

/** The site's public URL for an entry, from the slug the item actually stored. */
function itemUrl(data: Record<string, unknown>, domain: string | null): string | null {
  const slug = data.slug ?? data.Slug;
  if (!domain || typeof slug !== "string" || !slug.trim()) return null;
  const origin = /^https?:\/\//i.test(domain) ? domain.replace(/\/$/, "") : `https://${domain.replace(/\/$/, "")}`;
  return `${origin}/${slug.trim().replace(/^\//, "")}`;
}

class WixContentDestination implements DestinationAdapter {
  readonly name = "wix-headless-cms";
  private readonly client: WixDataClient | null;

  constructor(private readonly options: WixContentDestinationOptions) {
    this.client = options.credential ? wixDataClient(options.credential, { baseUrl: options.baseUrl }) : null;
  }

  capabilities(target: DestinationTarget): DestinationCapabilities {
    // Synchronous by the seam, so only the mapping is available without a read. A visibility
    // slot is a mapping fact and a real draft surface on its own; a Draft Items plugin can only
    // be seen from the collection, so `resolve` refines `draft` from the plugin state.
    const declaredDraft = Boolean(visibilitySlotOf(target, this.options.mapping));
    return {
      draft: declaredDraft,
      update: true,
      publish: true,
      readback: true,
      revalidate: false,
      rollback: false,
    };
  }

  async resolve(target: DestinationTarget, kind: ContentKind): Promise<DestinationResolve> {
    if (kind !== "collection_entry") {
      return {
        state: "schema_unsupported",
        code: "destination_kind_unsupported",
        detail: `A Wix CMS collection holds collection_entry; it cannot hold ${kind}.`,
      };
    }
    const client = this.client;
    const collectionId = textOrNull(target.collection) ?? this.options.mapping.collectionId;
    if (!client || !collectionId) {
      return {
        state: "setup_required",
        code: "destination_not_mapped",
        detail: "This job names no collection this destination is mapped to.",
      };
    }

    let collection: WixCollection;
    try {
      collection = await client.getCollection(collectionId);
    } catch (error) {
      if (isMissing(error) || isAuth(error)) {
        return { state: "setup_required", code: "destination_setup_required", detail: `Collection ${collectionId} is not readable with this credential.` };
      }
      return { state: "setup_required", code: "destination_unavailable", detail: truncate(error instanceof Error ? error.message : "Wix did not answer.") };
    }

    const schema = schemaOf(collection);
    const unsupported = schema.slots.filter((slot) => slot.required && !writableSlotType(slot.type));
    if (unsupported.length) {
      return {
        state: "schema_unsupported",
        code: "destination_schema_unsupported",
        detail: `The collection requires ${unsupported.map((slot) => `${slot.slot} (${slot.type})`).join(", ")}, which a text entry cannot fill.`,
      };
    }

    const surface = draftSurfaceOf(collection, target, this.options.mapping);
    if (surface === "visibility") {
      const refusal = visibilityRefusal(schema, target, this.options.mapping);
      if (refusal) {
        return refusal.code === "destination_schema_unsupported"
          ? { state: "schema_unsupported", code: refusal.code, detail: refusal.detail }
          : { state: "setup_required", code: refusal.code, detail: refusal.detail };
      }
    }
    const drafts = draftsCollectionOf(collection, target, this.options.mapping);

    let entry: { id: string; revision: string | null } | null = null;
    if (target.entryId) {
      try {
        const item = await client.getItem(collection.id, target.entryId);
        entry = { id: item.id, revision: revisionOf(item.data) };
      } catch (error) {
        if (isMissing(error) && surface === "draft-items" && drafts) {
          // An unpublished delivery under Draft Items exists only in the paired collection.
          try {
            const item = await client.getItem(drafts, target.entryId);
            entry = { id: item.id, revision: revisionOf(item.data) };
          } catch (draftError) {
            if (isMissing(draftError)) {
              return { state: "setup_required", code: "destination_entry_missing", detail: `Entry ${target.entryId} does not exist in ${collection.id}.` };
            }
            return { state: "setup_required", code: "destination_unavailable", detail: truncate(draftError instanceof Error ? draftError.message : "Wix did not answer.") };
          }
        } else if (isMissing(error)) {
          return { state: "setup_required", code: "destination_entry_missing", detail: `Entry ${target.entryId} does not exist in ${collection.id}.` };
        } else if (isAuth(error)) {
          return { state: "setup_required", code: "destination_setup_required", detail: `Entry ${target.entryId} is not readable with this credential.` };
        } else {
          return { state: "setup_required", code: "destination_unavailable", detail: truncate(error instanceof Error ? error.message : "Wix did not answer.") };
        }
      }
    }

    return {
      state: "ready",
      capabilities: { ...this.capabilities(target), draft: surface !== null },
      schema,
      entry,
    };
  }

  async write(input: DestinationWriteInput): Promise<DestinationWriteResult> {
    if (input.kind !== "collection_entry") {
      return { state: "unsupported", code: "destination_kind_unsupported", detail: `A Wix CMS collection cannot hold ${input.kind}.` };
    }
    const client = this.client;
    const collectionId = textOrNull(input.target.collection) ?? this.options.mapping.collectionId;
    if (!client || !collectionId) {
      return { state: "unsupported", code: "destination_not_mapped", detail: "This job names no collection this destination is mapped to." };
    }

    let collection: WixCollection;
    try {
      collection = await client.getCollection(collectionId);
    } catch (error) {
      if (isMissing(error) || isAuth(error)) {
        return { state: "unsupported", code: "destination_setup_required", detail: `Collection ${collectionId} is not readable with this credential.` };
      }
      return { state: "unknown", code: "destination_write_unknown", detail: truncate(error instanceof Error ? error.message : "Wix did not answer.") };
    }

    const schema = schemaOf(collection);
    const unsupportedRequired = schema.slots.filter((slot) => slot.required && !writableSlotType(slot.type));
    if (unsupportedRequired.length) {
      return {
        state: "unsupported",
        code: "destination_schema_unsupported",
        detail: `The collection requires ${unsupportedRequired.map((slot) => `${slot.slot} (${slot.type})`).join(", ")}, which a text entry cannot fill.`,
      };
    }
    const delivered = deliveredFields(input.artifact, schema);
    if (!delivered.ok) return { state: "unsupported", code: delivered.code, detail: delivered.detail };
    const validated = validateFields(delivered.fields, schema);
    if (!validated.ok) return { state: "unsupported", code: validated.code, detail: validated.detail };

    const surface = draftSurfaceOf(collection, input.target, this.options.mapping);
    const wantsDraft = input.action === "draft";
    if (wantsDraft && !surface) {
      return {
        state: "unsupported",
        code: "destination_cannot_hold_draft",
        detail: `Collection ${collection.id} has no unpublished surface: no Draft Items plugin, no visibility slot and no legacy publish plugin.`,
      };
    }

    if (surface === "visibility") {
      const refusal = visibilityRefusal(schema, input.target, this.options.mapping);
      if (refusal) return { state: "unsupported", code: refusal.code, detail: refusal.detail };
    }
    const visibility = surface === "visibility" ? visibilitySlotOf(input.target, this.options.mapping) : null;
    const data: Record<string, unknown> = { ...validated.data };
    if (visibility) data[visibility] = wantsDraft ? false : true;

    const drafts = draftsCollectionOf(collection, input.target, this.options.mapping);
    const existingId = textOrNull(input.target.entryId);
    if (!existingId) {
      // A create must fill every required writable slot; Wix would otherwise reject the insert
      // with an opaque 400 naming none of what is missing.
      const missingRequired = schema.slots
        .filter((slot) => slot.required && !slot.readOnly && !(slot.slot in data))
        .map((slot) => slot.slot);
      if (missingRequired.length) {
        return {
          state: "unsupported",
          code: "destination_required_slot_missing",
          detail: `The entry does not fill ${missingRequired.join(", ")}, which ${collection.id} requires.`,
        };
      }
    }
    let existingIsDraft = false;
    if (existingId) {
      // Conflict first: a different `_updatedDate` on the primary is a coded conflict. Under
      // Draft Items an item that has not been published yet exists only in the drafts
      // collection, and that draft's timestamp is then the revision to compare.
      let current: WixDataItem;
      try {
        current = await client.getItem(collection.id, existingId);
      } catch (error) {
        if (isMissing(error) && surface === "draft-items" && drafts) {
          try {
            current = await client.getItem(drafts, existingId);
            existingIsDraft = true;
          } catch (draftError) {
            if (isMissing(draftError)) {
              return { state: "unsupported", code: "destination_entry_missing", detail: `Entry ${existingId} no longer exists in ${collection.id}.` };
            }
            return { state: "unknown", code: "destination_write_unknown", detail: truncate(draftError instanceof Error ? draftError.message : "The current draft could not be read.") };
          }
        } else if (isMissing(error)) {
          return { state: "unsupported", code: "destination_entry_missing", detail: `Entry ${existingId} no longer exists in ${collection.id}.` };
        } else if (isAuth(error)) {
          return { state: "unsupported", code: "destination_auth", detail: "Wix did not accept the credential for this project." };
        } else {
          return { state: "unknown", code: "destination_write_unknown", detail: truncate(error instanceof Error ? error.message : "The current item could not be read.") };
        }
      }
      if (revisionConflict(input.expectedBaseRevision, revisionOf(current.data))) {
        return {
          state: "conflict",
          code: "destination_revision_conflict",
          detail: `Expected revision ${input.expectedBaseRevision}, found ${revisionOf(current.data) ?? "none"}.`,
        };
      }
    }

    try {
      if (wantsDraft) {
        if (surface === "draft-items" && drafts) {
          if (existingId && !existingIsDraft) await client.createDraft(collection.id, existingId);
          const updated = existingId
            ? await client.updateItem(drafts, existingId, data)
            : await client.insertItem(drafts, data);
          return { state: "written", entryId: updated.id, revision: revisionOf(updated.data), live: false };
        }
        // A visibility slot or the legacy publish plugin keeps the item in the collection but
        // not live: the slot is false, or the item is simply not published yet.
        const item = existingId
          ? await client.updateItem(collection.id, existingId, data)
          : await client.insertItem(collection.id, data);
        return { state: "written", entryId: item.id, revision: revisionOf(item.data), live: false };
      }

      if (surface === "draft-items" && drafts) {
        let id = existingId;
        if (id) {
          if (!existingIsDraft) await client.createDraft(collection.id, id);
          await client.updateItem(drafts, id, data);
        } else {
          const inserted = await client.insertItem(drafts, data);
          id = inserted.id;
        }
        await client.publishDraft(collection.id, id);
        return this.published(client, collection.id, id, null);
      }

      if (surface === "legacy-publish") {
        const item = existingId
          ? await client.updateItem(collection.id, existingId, data)
          : await client.insertItem(collection.id, data);
        await client.publishItem(collection.id, item.id);
        return this.published(client, collection.id, item.id, item);
      }

      // No plugin, or a visibility slot: the write is the live item.
      const item = existingId
        ? await client.updateItem(collection.id, existingId, data)
        : await client.insertItem(collection.id, data);
      return { state: "written", entryId: item.id, revision: revisionOf(item.data), live: true };
    } catch (error) {
      const refusal = refused(error);
      if (refusal.code === "destination_write_unknown") return { state: "unknown", code: refusal.code, detail: refusal.detail };
      return { state: "unsupported", code: refusal.code, detail: refusal.detail };
    }
  }

  async read(input: { target: DestinationTarget; entryId: string }): Promise<DestinationReadResult> {
    const client = this.client;
    const collectionId = textOrNull(input.target.collection) ?? this.options.mapping.collectionId;
    if (!client || !collectionId) {
      return { state: "failed", code: "destination_not_mapped", detail: "This destination has no mapped collection." };
    }

    let item: WixDataItem;
    try {
      item = await client.getItem(collectionId, input.entryId);
    } catch (error) {
      if (isMissing(error)) {
        // Under Draft Items, a delivery that is not published yet lives in the paired collection.
        let drafts = textOrNull(input.target.draftsCollection) ?? this.options.mapping.draftsCollectionId;
        if (!drafts) {
          try {
            drafts = draftsCollectionOf(await client.getCollection(collectionId), input.target, this.options.mapping);
          } catch {
            /* the published read already failed; a schema read is best effort here */
          }
        }
        if (drafts) {
          try {
            const draft = await client.getItem(drafts, input.entryId);
            return {
              state: "ok",
              entryId: draft.id,
              revision: revisionOf(draft.data),
              live: false,
              url: itemUrl(draft.data, this.options.mapping.domain),
              fields: contentFields(draft.data),
            };
          } catch (draftError) {
            if (!isMissing(draftError)) {
              return { state: "failed", code: "destination_read_failed", detail: truncate(draftError instanceof Error ? draftError.message : "The draft could not be read.") };
            }
          }
        }
        return { state: "missing", code: "entry_missing" };
      }
      if (isAuth(error)) return { state: "failed", code: "destination_auth", detail: "Wix did not accept the credential for this project." };
      return { state: "failed", code: "destination_read_failed", detail: truncate(error instanceof Error ? error.message : "Wix did not answer.") };
    }

    const visibility = visibilitySlotOf(input.target, this.options.mapping);
    return {
      state: "ok",
      entryId: item.id,
      revision: revisionOf(item.data),
      live: visibility ? visibilityValue(item.data[visibility]) : true,
      url: itemUrl(item.data, this.options.mapping.domain),
      fields: contentFields(item.data),
    };
  }

  /** Read the published item back after a publish; a stale read must not turn a publish into a failure. */
  private async published(client: WixDataClient, collectionId: string, id: string, fallback: WixDataItem | null): Promise<DestinationWriteResult> {
    try {
      const item = await client.getItem(collectionId, id);
      return { state: "written", entryId: item.id, revision: revisionOf(item.data), live: true };
    } catch {
      return { state: "written", entryId: id, revision: fallback ? revisionOf(fallback.data) : null, live: true };
    }
  }
}

/** Build the adapter for one authorised destination mapping. */
export function wixContentDestination(options: WixContentDestinationOptions): DestinationAdapter {
  return new WixContentDestination(options);
}

type SiteRow = { id: string; provider: string; url: string; domain: string | null };

/**
 * The production registry: the destination reference must belong to this account, and the site
 * it names must be a connected Wix Headless project. Anything else is null (a visible setup
 * hold), never another tenant's mapping and never a guessed site.
 */
export async function wixDestinationFor(database: D1Database, customerId: string, target: DestinationTarget): Promise<DestinationAdapter | null> {
  if (!customerId || !target.reference) return null;
  if (!(await destinationAuthorised(database, customerId, target.reference))) return null;

  const byId = await first<SiteRow>(
    database.prepare("SELECT id, provider, url, domain FROM sites WHERE customer_id = ?1 AND id = ?2 LIMIT 1").bind(customerId, target.reference),
  );
  // A `wix_site` binding issued by the other app carries the site row id as its value.
  const byBinding =
    byId ??
    (await first<SiteRow>(
      database
        .prepare(
          `SELECT s.id, s.provider, s.url, s.domain
             FROM sites s JOIN bindings b ON b.customer_id = s.customer_id AND b.value = s.id
            WHERE b.customer_id = ?1 AND b.system = 'wix_site' AND b.value = ?2 LIMIT 1`,
        )
        .bind(customerId, target.reference),
    ));
  if (!byBinding || byBinding.provider !== "wix") return null;

  const connection = await wixConnection(database, byBinding.id);
  if (!connection) return null;

  return wixContentDestination({
    mapping: {
      siteId: byBinding.id,
      siteRef: connection.siteRef,
      collectionId: textOrNull(target.collection),
      draftsCollectionId: textOrNull(target.draftsCollection),
      visibilitySlot: textOrNull(target.visibilitySlot),
      domain: textOrNull(byBinding.domain) ?? textOrNull(byBinding.url),
    },
    credential: connection.credential,
  });
}
