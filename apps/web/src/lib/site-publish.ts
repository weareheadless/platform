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
  title?: string | null;
};
type EntryResponse = { item?: EntryPayload | null; _rev?: string | null };

/** The exact version a publish is supposed to promote, and the token it must still be at. */
export type PublishExpectation = {
  rev: string;
  liveRevision: string | null;
  draftRevision: string;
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

const revisionApiPath = (revisionId: string): string =>
  `/_emdash/api/revisions/${contentPathSegment(revisionId, "revision id")}/restore`;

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
    if (item.liveRevisionId !== expected.draftRevision) {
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
): Promise<PublishResult> {
  contentPathSegment(collection, "collection");
  contentPathSegment(entryId, "entry id");
  if (!expected || typeof expected.draftRevision !== "string" || expected.draftRevision.length === 0) {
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
    if (isPublishConflict(error)) throw new PublishConflictError(SITE_CHANGED_MESSAGE);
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
  if (typeof expected.draftRevision !== "string" || expected.draftRevision.length === 0) {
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

/** Put back what was live before a publish, or take a page that was never live offline. */
export async function undoPublish(database: D1Database, site: SiteRow, publishId: string, author: string) {
  const event = await first<PublishEvent & { live_after: string | null }>(database.prepare("SELECT * FROM site_publishes WHERE id = ?1 AND site_id = ?2 AND action = 'publish'").bind(publishId, site.id));
  if (!event) throw new Error("That change was not found");
  contentPathSegment(event.collection, "collection");
  contentPathSegment(event.entry_id, "entry id");
  const key = await jwk();
  let afterLive: string | null;
  if (event.live_before) {
    contentPathSegment(event.live_before, "revision id");
    const current = await readEntryView(site, event.collection, event.entry_id);
    if (current.liveRevision !== event.live_after) {
      throw new PublishConflictError(
        "The site changed since this change was published, so it was not undone. Ask for the change again.",
      );
    }
    try {
      await siteApi(site.id, key, revisionApiPath(event.live_before), { method: "POST", body: "{}" });
    } catch (error) {
      if (isPublishConflict(error)) {
        throw new PublishConflictError(
          "The site changed while this change was being undone, so nothing further was changed. Ask for the change again.",
        );
      }
      throw error;
    }
    /* The restore route takes no `_rev`; read the entry fresh after it, re-check that live is
       still the revision this undo started from, and publish the restored draft conditionally. */
    const restored = await readEntryView(site, event.collection, event.entry_id);
    if (restored.liveRevision !== event.live_after) {
      throw new PublishConflictError(
        "The site changed while this change was being undone, so the restored draft was not published. Ask for the change again.",
      );
    }
    if (!restored.rev) throw new Error(MISSING_REVISION_MESSAGE);
    if (!restored.draftRevision || restored.draftRevision === restored.liveRevision) {
      throw new Error("The restored revision was not staged as a draft, so it was not published.");
    }
    const published = await conditionalPublish(site, key, event.collection, event.entry_id, {
      rev: restored.rev,
      liveRevision: event.live_after,
      draftRevision: restored.draftRevision,
    });
    afterLive = published.liveRevision;
  } else {
    const current = await readEntryView(site, event.collection, event.entry_id);
    if (current.liveRevision !== event.live_after) {
      throw new PublishConflictError(
        "The site changed since this change was published, so it was not undone. Ask for the change again.",
      );
    }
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
    afterLive = null;
  }
  await record(database, site, {
    collection: event.collection,
    entry_id: event.entry_id,
    title: event.title,
    action: "undo",
    live_before: null,
    live_after: afterLive,
    reverses: event.id,
    author,
  });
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

export async function readPublishes(database: D1Database, siteId: string): Promise<PublishEvent[]> {
  return all<PublishEvent>(
    database
      .prepare("SELECT id, collection, entry_id, title, action, live_before, reverses, author, created_at FROM site_publishes WHERE site_id = ?1 ORDER BY created_at DESC LIMIT 200")
      .bind(siteId),
  );
}
