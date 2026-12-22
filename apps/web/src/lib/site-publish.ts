/**
 * Publish, undo and discard on a hosted site: one call to the site's own EmDash each, plus
 * our record of it. We never hold the content; the site keeps every revision.
 *
 * Every write that changes what is live is conditional on the optimistic `_rev` token the CMS
 * returned with the read the decision was made from. EmDash answers a stale token with 409
 * CONFLICT before writing, so a concurrent edit refuses cleanly instead of publishing over it.
 */
import { SiteApiError, siteApi, type SigningJwk } from "@platform/sites";

import type { D1Database } from "./d1";
import { all, first } from "./db";
import { requireSetting } from "./env";
import type { SiteRow } from "./sites";

export const SITE_CHANGED_MESSAGE =
  "The site changed since this was prepared. Ask for the change again and it will be drawn from what is there now.";
export const MISSING_REVISION_MESSAGE =
  "This change cannot be checked against the site because it did not return the revision token needed to publish the draft. Nothing was applied; ask for the change again.";
export const DISCARD_CONFLICT_MESSAGE =
  "The draft changed while it was being discarded, so the newer draft was kept. Ask for the change again.";
export const UNDO_DRAFT_CONFLICT_MESSAGE =
  "The site changed since this change was published because a newer draft is waiting, so it was not undone and the newer draft was kept. Ask for the change again.";
export const UNDO_UNSUPPORTED_REVISION_MESSAGE =
  "The saved revision includes linked-entry selections that cannot be staged with a conditional content save, so it was not restored and nothing was changed.";

/** A conditional write was refused because the entry moved since it was read (409 CONFLICT). */
export class PublishConflictError extends Error {
  constructor(message = SITE_CHANGED_MESSAGE) {
    super(message);
    this.name = "PublishConflictError";
  }
}

/** The write answered success but could not be confirmed against the approved revision. */
export class PublishVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublishVerificationError";
  }
}

/** Whether a failed write is a stale-revision refusal (409 / CONFLICT) rather than a lost outcome. */
export function isPublishConflict(error: unknown): boolean {
  if (error instanceof PublishConflictError) return true;
  if (error instanceof SiteApiError && error.status === 409) return true;
  if (error && typeof error === "object" && "status" in error && (error as { status?: unknown }).status === 409) return true;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /\b409\b/.test(message) || /\bCONFLICT\b/.test(message);
}

export type PublishEvent = {
  id: string;
  collection: string;
  entry_id: string;
  title: string;
  action: "publish" | "undo" | "discard";
  live_before: string | null;
  reverses: string | null;
  author: string;
  created_at: string;
};

type Entry = { id: string; status: string; liveRevisionId: string | null; draftRevisionId: string | null };
type EntryPayload = Entry & {
  data?: Record<string, unknown> | null;
  liveData?: Record<string, unknown> | null;
  slug?: string | null;
  title?: string | null;
};
type EntryResponse = { item?: EntryPayload | null; _rev?: string | null };
type RevisionItem = {
  id?: string;
  collection?: string;
  entryId?: string;
  data?: Record<string, unknown> | null;
};
type RevisionResponse = { item?: RevisionItem | null };
type UpdateResponse = EntryResponse;

/** The exact version a publish is supposed to promote, and the token it must still be at. */
export type PublishExpectation = {
  rev: string;
  liveRevision: string | null;
  /**
   * The draft revision to promote. Null only for a never-published entry whose create staged no
   * revision (EmDash's content_create leaves draftRevisionId null): publishing it writes the
   * starting revision from the row's approved content, fenced by `rev`.
   */
  draftRevision: string | null;
};

export type PublishResult = {
  id: string;
  liveRevision: string | null;
  draftRevision: string | null;
  rev: string | null;
};

/** Reject an empty or structurally malformed path segment before it is put in a URL. */
export function contentPathSegment(value: string, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.trim() !== value ||
    value === "." ||
    value === ".." ||
    /[/\\?#\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new Error(`The ${label} is missing or malformed, so the site entry cannot be addressed.`);
  }
  return encodeURIComponent(value);
}

/** The EmDash content path for an entry, with every segment validated and encoded. */
export function contentApiPath(collection: string, id: string, rest = ""): string {
  return `/_emdash/api/content/${contentPathSegment(collection, "collection")}/${contentPathSegment(id, "entry id")}${rest}`;
}

const revisionContentPath = (revisionId: string): string =>
  `/_emdash/api/revisions/${contentPathSegment(revisionId, "revision id")}`;

async function jwk(): Promise<SigningJwk> {
  return JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
}

/** An entry as the CMS holds it: the words the site serves now, and the draft waiting behind them. */
export type EntryView = {
  /** What the live site shows (null when this item has never been published). */
  live: Record<string, unknown> | null;
  /** The version a publish would put live. */
  draft: Record<string, unknown> | null;
  liveRevision: string | null;
  draftRevision: string | null;
  /** The row's optimistic concurrency token, sent back on a conditional write. */
  rev: string | null;
  /** The entry's live slug, when the site returned it. */
  slug?: string | null;
  title: string | null;
};

export async function readEntryView(site: SiteRow, collection: string, id: string): Promise<EntryView> {
  const key = await jwk();
  const got = await siteApi<EntryResponse>(site.id, key, contentApiPath(collection, id));
  const item = (got?.item ?? got) as EntryPayload;
  /* EmDash sends liveData only while a draft is pending; otherwise data is the live version and
     there is nothing waiting to publish. */
  const draft = item.data ?? null;
  const live = item.status === "published" ? (item.liveData ?? (item.draftRevisionId ? null : draft)) : null;
  const name = (draft?.title ?? item.title) as unknown;
  const rev = typeof got?._rev === "string" && got._rev.trim().length > 0 ? got._rev : null;
  return {
    live,
    draft,
    liveRevision: item.liveRevisionId ?? null,
    draftRevision: item.draftRevisionId ?? null,
    rev,
    slug: typeof item.slug === "string" ? item.slug : null,
    title: typeof name === "string" ? name : null,
  };
}

async function record(database: D1Database, site: SiteRow, event: Omit<PublishEvent, "id" | "created_at"> & { live_after: string | null }) {
  const id = crypto.randomUUID();
  await database
    .prepare(
      "INSERT INTO site_publishes (id, site_id, collection, entry_id, title, action, live_before, live_after, reverses, author, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
    )
    .bind(id, site.id, event.collection, event.entry_id, event.title, event.action, event.live_before, event.live_after, event.reverses, event.author, new Date().toISOString())
    .run();
  return id;
}

/**
 * Confirm the publish response against the version the owner approved. The POST response is the
 * authoritative item: never reuse the pre-publish read as confirmation.
 */
function verifyPublished(response: EntryResponse, entryId: string, expected: PublishExpectation): PublishResult {
  const item = response && typeof response === "object" ? response.item : undefined;
  const reasons: string[] = [];
  if (!item || typeof item !== "object") {
    reasons.push("the site did not return the published entry");
  } else {
    if (typeof item.id !== "string" || item.id.length === 0) {
      reasons.push("the site did not confirm which entry it published");
    } else if (item.id !== entryId) {
      reasons.push(`the site published ${item.id} instead of ${entryId}`);
    }
    if (expected.draftRevision === null) {
      if (typeof item.liveRevisionId !== "string" || item.liveRevisionId.length === 0) {
        reasons.push("the site did not publish a starting revision");
      }
    } else if (item.liveRevisionId !== expected.draftRevision) {
      reasons.push(
        `the live revision is ${item.liveRevisionId ?? "missing"} instead of the approved draft ${expected.draftRevision}`,
      );
    }
  }
  if (reasons.length) {
    throw new PublishVerificationError(`The publish could not be verified: ${reasons.join("; ")}.`);
  }
  const liveRevision = item!.liveRevisionId ?? null;
  return {
    id: item!.id,
    liveRevision,
    draftRevision: item!.draftRevisionId ?? null,
    rev: typeof response._rev === "string" && response._rev.trim().length > 0 ? response._rev : null,
  };
}

async function conditionalPublish(
  site: SiteRow,
  key: SigningJwk,
  collection: string,
  entryId: string,
  expected: PublishExpectation,
  conflictMessage = SITE_CHANGED_MESSAGE,
): Promise<PublishResult> {
  contentPathSegment(collection, "collection");
  contentPathSegment(entryId, "entry id");
  const starting = expected?.draftRevision === null && expected?.liveRevision === null;
  if (!starting && (typeof expected?.draftRevision !== "string" || expected.draftRevision.length === 0)) {
    throw new Error("The approved draft revision is missing, so the entry cannot be published safely.");
  }
  if (typeof expected.rev !== "string" || expected.rev.trim().length === 0) {
    throw new Error(MISSING_REVISION_MESSAGE);
  }
  let response: EntryResponse;
  try {
    response = await siteApi<EntryResponse>(site.id, key, contentApiPath(collection, entryId, "/publish"), {
      method: "POST",
      body: JSON.stringify({ _rev: expected.rev }),
    });
  } catch (error) {
    if (isPublishConflict(error)) throw new PublishConflictError(conflictMessage);
    throw error;
  }
  return verifyPublished(response, entryId, expected);
}

export async function publishEntry(
  database: D1Database,
  site: SiteRow,
  collection: string,
  entryId: string,
  title: string,
  author: string,
  expected: PublishExpectation,
): Promise<PublishResult> {
  contentPathSegment(collection, "collection");
  contentPathSegment(entryId, "entry id");
  if (!expected || typeof expected.rev !== "string" || expected.rev.trim().length === 0) {
    throw new Error(MISSING_REVISION_MESSAGE);
  }
  const starting = expected.draftRevision === null && expected.liveRevision === null;
  if (!starting && (typeof expected.draftRevision !== "string" || expected.draftRevision.length === 0)) {
    throw new Error("The approved draft revision is missing, so the entry cannot be published safely.");
  }
  const key = await jwk();
  const result = await conditionalPublish(site, key, collection, entryId, expected);
  await record(database, site, {
    collection,
    entry_id: entryId,
    title,
    action: "publish",
    live_before: expected.liveRevision,
    live_after: result.liveRevision,
    reverses: null,
    author,
  });
  return result;
}

type UnpublishResponse = { item?: Entry | null; _rev?: string | null };

const UNDO_CHANGED_MESSAGE =
  "The site changed since this change was published, so it was not undone. Ask for the change again.";
const UNDO_STAGE_CHANGED_MESSAGE =
  "The site changed while this change was being undone, so nothing further was changed. Ask for the change again.";
const UNDO_PUBLISH_CHANGED_MESSAGE =
  "The site changed while this change was being undone, so the restored draft was not published. Ask for the change again.";

function nonEmptyText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((entry) => stableJson(entry)).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((name) => `${JSON.stringify(name)}:${stableJson(record[name])}`)
    .join(",")}}`;
}

/** Content fields a revision carries, excluding staging metadata (`_slug`, `_references`, …). */
function revisionContent(data: Record<string, unknown>): Record<string, unknown> {
  const content: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(data)) {
    if (!name.startsWith("_")) content[name] = value;
  }
  return content;
}

function contentSignature(data: Record<string, unknown> | null | undefined): string {
  if (!data) return "null";
  const content: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(data)) {
    if (name.startsWith("_") || value === null || value === undefined) continue;
    content[name] = value;
  }
  return stableJson(content);
}

function stagedSlug(data: Record<string, unknown>): string | null {
  return typeof data._slug === "string" ? data._slug : null;
}

function hasStagedReferenceMetadata(data: Record<string, unknown>): boolean {
  return ["_references", "_referencesBaseline"].some((name) => {
    const value = data[name];
    return (
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.keys(value).length > 0
    );
  });
}

async function readRevisionData(
  site: SiteRow,
  key: SigningJwk,
  collection: string,
  entryId: string,
  revisionId: string,
): Promise<Record<string, unknown>> {
  contentPathSegment(revisionId, "revision id");
  const got = await siteApi<RevisionResponse>(site.id, key, revisionContentPath(revisionId));
  const item = got?.item;
  if (!item || typeof item !== "object" || !item.data || typeof item.data !== "object" || Array.isArray(item.data)) {
    throw new Error(`The saved revision ${revisionId} could not be read from the site, so nothing was changed.`);
  }
  if (typeof item.id === "string" && item.id !== revisionId) {
    throw new Error("The site returned a different revision than the one requested, so nothing was changed.");
  }
  if (typeof item.collection === "string" && item.collection !== collection) {
    throw new Error("The saved revision belongs to another collection, so nothing was changed.");
  }
  if (typeof item.entryId === "string" && item.entryId !== entryId) {
    throw new Error("The saved revision belongs to another entry, so nothing was changed.");
  }
  return item.data;
}

async function recordUndoOnce(
  database: D1Database,
  site: SiteRow,
  event: PublishEvent,
  liveAfter: string | null,
  author: string,
) {
  const existing = await first<{ id: string }>(
    database
      .prepare("SELECT id FROM site_publishes WHERE site_id = ?1 AND action = 'undo' AND reverses = ?2 ORDER BY created_at DESC LIMIT 1")
      .bind(site.id, event.id),
  );
  if (existing) return existing.id;
  return record(database, site, {
    collection: event.collection,
    entry_id: event.entry_id,
    title: event.title,
    action: "undo",
    live_before: null,
    live_after: liveAfter,
    reverses: event.id,
    author,
  });
}

/**
 * Stage the historical revision's content as a new draft with the entry's conditional `_rev`.
 * The restore route has no `_rev`, so staging through the content save is what fences a competing
 * edit before it can touch the draft. The draft this creates is then the exact revision published.
 */
async function stageHistoricalUndo(
  site: SiteRow,
  key: SigningJwk,
  collection: string,
  entryId: string,
  expectedLive: string | null,
  current: EntryView,
  historical: Record<string, unknown>,
): Promise<{ draftRevision: string; rev: string }> {
  if (hasStagedReferenceMetadata(historical)) throw new Error(UNDO_UNSUPPORTED_REVISION_MESSAGE);
  const data = revisionContent(historical);
  for (const name of Object.keys(current.live ?? {})) {
    if (!name.startsWith("_") && !Object.hasOwn(data, name)) data[name] = null;
  }
  const slug = stagedSlug(historical);
  const body: Record<string, unknown> = { data, _rev: current.rev };
  if (slug !== null) body.slug = slug;
  let response: UpdateResponse;
  try {
    response = await siteApi<UpdateResponse>(site.id, key, contentApiPath(collection, entryId), {
      method: "PUT",
      body: JSON.stringify(body),
    });
  } catch (error) {
    if (isPublishConflict(error)) throw new PublishConflictError(UNDO_STAGE_CHANGED_MESSAGE);
    throw error;
  }
  const item = response && typeof response === "object" ? response.item : undefined;
  const reasons: string[] = [];
  if (!item || typeof item !== "object") {
    reasons.push("the site did not return the saved entry");
  } else {
    if (typeof item.id !== "string" || item.id.length === 0) {
      reasons.push("the site did not confirm which entry it saved");
    } else if (item.id !== entryId) {
      reasons.push(`the site saved ${item.id} instead of ${entryId}`);
    }
    if ((item.liveRevisionId ?? null) !== expectedLive) {
      reasons.push(`the live revision is ${item.liveRevisionId ?? "missing"} instead of ${expectedLive ?? "missing"}`);
    }
  }
  const draftRevision = nonEmptyText(item?.draftRevisionId);
  if (!draftRevision) {
    reasons.push("the saved content was not staged as a draft revision");
  } else if (draftRevision === expectedLive) {
    reasons.push("the saved content did not create a new draft revision");
  }
  const rev = nonEmptyText(response?._rev);
  if (reasons.length) {
    throw new PublishVerificationError(`The undo could not be staged safely: ${reasons.join("; ")}.`);
  }
  if (!rev) {
    throw new Error(
      "The site staged the saved revision but did not return the revision token needed to publish it. Nothing was published; ask for the change again.",
    );
  }
  /* The HTTP PUT answers from a read after staging, so a competing write between that staging
     and the response hydration can hand back another draft and its `_rev`. Only publish the
     returned draft when its own revision still holds the exact historical content and slug. */
  let returned: Record<string, unknown>;
  try {
    returned = await readRevisionData(site, key, collection, entryId, draftRevision!);
  } catch {
    throw new PublishVerificationError(
      "The undo could not be verified: the staged draft revision could not be read, so it was not published.",
    );
  }
  if (
    hasStagedReferenceMetadata(returned) ||
    contentSignature(historical) !== contentSignature(returned) ||
    (stagedSlug(historical) ?? null) !== (stagedSlug(returned) ?? null)
  ) {
    throw new PublishConflictError(UNDO_DRAFT_CONFLICT_MESSAGE);
  }
  return { draftRevision: draftRevision!, rev };
}

async function publishUndoDraft(
  database: D1Database,
  site: SiteRow,
  key: SigningJwk,
  event: PublishEvent,
  expectedLive: string | null,
  draftRevision: string,
  rev: string,
  author: string,
) {
  const published = await conditionalPublish(
    site,
    key,
    event.collection,
    event.entry_id,
    { rev, liveRevision: expectedLive, draftRevision },
    UNDO_PUBLISH_CHANGED_MESSAGE,
  );
  await recordUndoOnce(database, site, event, published.liveRevision, author);
}

async function undoToRevision(
  database: D1Database,
  site: SiteRow,
  key: SigningJwk,
  event: PublishEvent & { live_after: string | null },
  author: string,
) {
  const liveBefore = event.live_before!;
  const expectedLive = event.live_after ?? null;
  const current = await readEntryView(site, event.collection, event.entry_id);
  if (current.liveRevision === expectedLive && current.draftRevision === null) {
    if (!current.rev) throw new Error(MISSING_REVISION_MESSAGE);
    const historical = await readRevisionData(site, key, event.collection, event.entry_id, liveBefore);
    const staged = await stageHistoricalUndo(site, key, event.collection, event.entry_id, expectedLive, current, historical);
    await publishUndoDraft(database, site, key, event, expectedLive, staged.draftRevision, staged.rev, author);
    return;
  }
  if (current.liveRevision === expectedLive && current.draftRevision !== null) {
    if (current.draftRevision === expectedLive) throw new PublishConflictError(UNDO_DRAFT_CONFLICT_MESSAGE);
    let historical: Record<string, unknown>;
    let draftData: Record<string, unknown>;
    try {
      [historical, draftData] = await Promise.all([
        readRevisionData(site, key, event.collection, event.entry_id, liveBefore),
        readRevisionData(site, key, event.collection, event.entry_id, current.draftRevision),
      ]);
    } catch {
      throw new PublishConflictError(UNDO_DRAFT_CONFLICT_MESSAGE);
    }
    if (hasStagedReferenceMetadata(historical)) throw new Error(UNDO_UNSUPPORTED_REVISION_MESSAGE);
    if (
      hasStagedReferenceMetadata(draftData) ||
      contentSignature(historical) !== contentSignature(draftData) ||
      (stagedSlug(historical) ?? null) !== (stagedSlug(draftData) ?? null)
    ) {
      throw new PublishConflictError(UNDO_DRAFT_CONFLICT_MESSAGE);
    }
    if (!current.rev) throw new Error(MISSING_REVISION_MESSAGE);
    await publishUndoDraft(database, site, key, event, expectedLive, current.draftRevision, current.rev, author);
    return;
  }
  if (current.liveRevision !== expectedLive) {
    if (current.draftRevision !== null) throw new PublishConflictError(UNDO_CHANGED_MESSAGE);
    const historical = await readRevisionData(site, key, event.collection, event.entry_id, liveBefore);
    const slug = stagedSlug(historical);
    const slugMatches = slug === null || typeof current.slug !== "string" || current.slug === slug;
    if (!current.live || contentSignature(current.live) !== contentSignature(historical) || !slugMatches) {
      throw new PublishConflictError(UNDO_CHANGED_MESSAGE);
    }
    await recordUndoOnce(database, site, event, current.liveRevision, author);
    return;
  }
  throw new PublishConflictError(UNDO_CHANGED_MESSAGE);
}

async function undoToOffline(
  database: D1Database,
  site: SiteRow,
  key: SigningJwk,
  event: PublishEvent & { live_after: string | null },
  author: string,
) {
  const expectedLive = event.live_after ?? null;
  const current = await readEntryView(site, event.collection, event.entry_id);
  if (current.liveRevision === expectedLive && current.draftRevision === null) {
    if (!current.rev) throw new Error(MISSING_REVISION_MESSAGE);
    let response: UnpublishResponse;
    try {
      response = await siteApi<UnpublishResponse>(site.id, key, contentApiPath(event.collection, event.entry_id, "/unpublish"), {
        method: "POST",
        body: JSON.stringify({ _rev: current.rev }),
      });
    } catch (error) {
      if (isPublishConflict(error)) {
        throw new PublishConflictError(
          "The site changed while this change was being undone, so it was not taken offline. Ask for the change again.",
        );
      }
      throw error;
    }
    const item = response && typeof response === "object" ? response.item : undefined;
    if (!item || typeof item !== "object") {
      throw new PublishVerificationError("The unpublish could not be verified: the site did not return the updated entry.");
    }
    if (typeof item.id !== "string" || item.id.length === 0) {
      throw new PublishVerificationError("The unpublish could not be verified: the site did not confirm which entry it updated.");
    }
    if (item.id !== event.entry_id) {
      throw new PublishVerificationError(`The unpublish could not be verified: the site updated ${item.id} instead of ${event.entry_id}.`);
    }
    if (item.liveRevisionId !== null && item.liveRevisionId !== undefined) {
      throw new PublishVerificationError("The unpublish could not be verified: the entry still has a live revision.");
    }
    await recordUndoOnce(database, site, event, null, author);
    return;
  }
  if (
    current.liveRevision === null &&
    current.live === null &&
    current.draftRevision !== null &&
    expectedLive !== null
  ) {
    let historical: Record<string, unknown>;
    let draftData: Record<string, unknown>;
    try {
      [historical, draftData] = await Promise.all([
        readRevisionData(site, key, event.collection, event.entry_id, expectedLive),
        readRevisionData(site, key, event.collection, event.entry_id, current.draftRevision),
      ]);
    } catch {
      throw new PublishConflictError(UNDO_CHANGED_MESSAGE);
    }
    if (
      contentSignature(historical) !== contentSignature(draftData) ||
      (stagedSlug(historical) ?? null) !== (stagedSlug(draftData) ?? null)
    ) {
      throw new PublishConflictError(UNDO_CHANGED_MESSAGE);
    }
    await recordUndoOnce(database, site, event, null, author);
    return;
  }
  throw new PublishConflictError(UNDO_CHANGED_MESSAGE);
}

/** Put back what was live before a publish, or take a page that was never live offline. */
export async function undoPublish(database: D1Database, site: SiteRow, publishId: string, author: string) {
  const event = await first<PublishEvent & { live_after: string | null }>(database.prepare("SELECT * FROM site_publishes WHERE id = ?1 AND site_id = ?2 AND action = 'publish'").bind(publishId, site.id));
  if (!event) throw new Error("That change was not found");
  contentPathSegment(event.collection, "collection");
  contentPathSegment(event.entry_id, "entry id");
  const key = await jwk();
  if (event.live_before) {
    contentPathSegment(event.live_before, "revision id");
    await undoToRevision(database, site, key, event, author);
    return;
  }
  await undoToOffline(database, site, key, event, author);
}

export async function discardDraft(
  database: D1Database,
  site: SiteRow,
  collection: string,
  entryId: string,
  title: string,
  author: string,
  expected?: { rev: string },
) {
  contentPathSegment(collection, "collection");
  contentPathSegment(entryId, "entry id");
  if (expected !== undefined && (typeof expected.rev !== "string" || expected.rev.trim().length === 0)) {
    throw new Error("The revision token is missing, so the draft cannot be discarded safely.");
  }
  const key = await jwk();
  let rev = expected?.rev;
  if (rev === undefined) {
    const view = await readEntryView(site, collection, entryId);
    if (!view.rev) {
      throw new Error(
        "This change cannot be checked against the site because it did not return the revision token needed to discard the draft. The draft was kept; ask for the change again.",
      );
    }
    rev = view.rev;
  }
  try {
    await siteApi(site.id, key, contentApiPath(collection, entryId, "/discard-draft"), { method: "POST", body: JSON.stringify({ _rev: rev }) });
  } catch (error) {
    if (isPublishConflict(error)) throw new PublishConflictError(DISCARD_CONFLICT_MESSAGE);
    throw error;
  }
  await record(database, site, { collection, entry_id: entryId, title, action: "discard", live_before: null, live_after: null, reverses: null, author });
}

/**
 * Delete an entry that was created as a draft and has never been published. `discardDraft` only
 * clears a staged revision, which does nothing for a created row whose draft revision is null, so
 * the content API's delete is what removes it from the site's CMS.
 */
export async function deleteDraft(
  database: D1Database,
  site: SiteRow,
  collection: string,
  entryId: string,
  title: string,
  author: string,
) {
  contentPathSegment(collection, "collection");
  contentPathSegment(entryId, "entry id");
  const key = await jwk();
  try {
    await siteApi(site.id, key, contentApiPath(collection, entryId), { method: "DELETE" });
  } catch (error) {
    if (isPublishConflict(error)) throw new PublishConflictError(DISCARD_CONFLICT_MESSAGE);
    throw error;
  }
  await record(database, site, { collection, entry_id: entryId, title, action: "discard", live_before: null, live_after: null, reverses: null, author });
}

export async function readPublishes(database: D1Database, siteId: string): Promise<PublishEvent[]> {
  return all<PublishEvent>(
    database
      .prepare("SELECT id, collection, entry_id, title, action, live_before, reverses, author, created_at FROM site_publishes WHERE site_id = ?1 ORDER BY created_at DESC LIMIT 200")
      .bind(siteId),
  );
}
