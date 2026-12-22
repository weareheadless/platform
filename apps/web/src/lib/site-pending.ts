/**
 * A change prepared on a connected site, waiting for the owner.
 *
 * A connector call that would change the live CMS is recorded here instead of being made: the
 * tool and its arguments, the strings it would change, and the values those fields hold now. The
 * owner looks at the sketch, and only then are the calls replayed — in order, through the same
 * connector, so each one still lands in `site_writes` and Undo keeps working.
 *
 * The record is per turn, because a turn is what the owner sees and what Undo reverses. A newer
 * preparation supersedes an older one: two prepared changes to the same words cannot both be
 * approved in a sane order.
 */
import type { D1Database } from "./d1";

import { all, first, nowIso } from "./db";
import { connectorFor, type HeldCall } from "./site-connector";
import { wixConnection, wixGet } from "./connectors/wix-headless";
import {
  DISCARD_CONFLICT_MESSAGE,
  MISSING_REVISION_MESSAGE,
  PublishConflictError,
  SITE_CHANGED_MESSAGE,
  deleteDraft,
  discardDraft,
  isPublishConflict,
  publishEntry,
  readEntryView,
  type PublishExpectation,
} from "./site-publish";
import type { PreviewPatch } from "./code-preview";
import { reviewMatchesChange } from "./review-match";
import { siteHosting } from "./publish-grants";
import type { SiteRow } from "./sites";

/**
 * A refusal from applying a held change, carrying whether external writes may already have
 * happened. Only a failure before the first write is safe to return to `ready` and retry.
 */
export class PendingApplyError extends Error {
  readonly uncertainWrites: boolean;
  constructor(message: string, info: { uncertainWrites: boolean }) {
    super(message);
    this.name = "PendingApplyError";
    this.uncertainWrites = info.uncertainWrites;
  }
}

/**
 * A touched entry was already live when the turn ended. The assistant made it live before the
 * owner saw it (for example a create sent with status "published"), so there is no draft to
 * hold and approving nothing would hide it. The hold fails loudly instead.
 */
export class AlreadyLiveError extends Error {
  readonly collection: string;
  readonly id: string;
  constructor(collection: string, id: string) {
    super(`${collection}/${id} is already live before the owner approved it, so it cannot be held for approval. Nothing was published by this hold.`);
    this.name = "AlreadyLiveError";
    this.collection = collection;
    this.id = id;
  }
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === "string" ? error : "unknown error";

/** How a single replayed call finished, for the publish operation's durable step log. */
export type ApplyCallOutcome = "succeeded" | "failed" | "uncertain";

/**
 * The publish operation's view of one apply: which calls already succeeded, which were left with
 * an unknown outcome by an earlier attempt, and the callbacks that persist intent and result
 * before/after each external write. Optional so existing callers keep their exact behaviour.
 */
export type ApplyPendingHooks = {
  completed: ReadonlySet<number>;
  uncertain: ReadonlySet<number>;
  intent?: (index: number, call: HeldCall) => Promise<void> | void;
  result?: (index: number, call: HeldCall, outcome: ApplyCallOutcome, detail?: string | null) => Promise<void> | void;
  reconciled?: (index: number, call: HeldCall, outcome: "succeeded" | "retry" | "conflict", detail?: string | null) => Promise<void> | void;
};

export type PendingStatus = "pending" | "applied" | "withdrawn" | "superseded" | "stale";

export type PendingChange = {
  id: string;
  site_id: string;
  customer_id: string;
  message: string;
  calls: HeldCall[];
  status: PendingStatus;
  author: string | null;
  created_at: string;
  applied_at: string | null;
};

type Row = {
  id: string;
  site_id: string;
  customer_id: string;
  message: string;
  calls_json: string;
  status: PendingStatus;
  author: string | null;
  created_at: string;
  applied_at: string | null;
};

function show(row: Row): PendingChange {
  let calls: HeldCall[] = [];
  try {
    const parsed = JSON.parse(row.calls_json) as unknown;
    if (Array.isArray(parsed)) calls = parsed as HeldCall[];
  } catch {
    calls = [];
  }
  return { ...row, calls };
}

/** One line naming what would change, for the page and the chat card. */
export function describeCalls(calls: HeldCall[]): string {
  const parts: string[] = [];
  for (const call of calls) {
    const collection = String(call.args.collection ?? "");
    if (call.tool === "publish_draft") {
      const title = String(call.args.title ?? "");
      parts.push(title ? `The new version of ${title}` : `The new version of ${collection}`);
    } else if (call.tool === "content_update") {
      const data = (call.args.data ?? {}) as Record<string, unknown>;
      const expect = call.expect ?? {};
      const fields = Object.keys(data);
      const first_ = fields[0];
      const before = first_ !== undefined ? expect[first_] : undefined;
      const after = first_ !== undefined ? data[first_] : undefined;
      const detail =
        typeof before === "string" && typeof after === "string"
          ? `${first_}: “${before}” → “${after}”`
          : fields.length
            ? fields.join(", ")
            : "fields";
      parts.push(`${collection} ${detail}`);
    } else if (call.tool === "content_create") {
      parts.push(`New item in ${collection}`);
    } else if (call.tool === "content_publish") {
      parts.push(`Publish in ${collection}`);
    } else if (call.tool === "content_unpublish") {
      parts.push(`Unpublish in ${collection}`);
    } else if (call.tool === "menu_update") {
      const before = call.expect?.label;
      const after = call.args.label;
      parts.push(
        `Menu ${String(call.args.name ?? "")}: ${
          typeof before === "string" && typeof after === "string" ? `“${before}” → “${after}”` : "heading"
        }`,
      );
    } else if (call.tool === "menu_set_items") {
      const changed = (call.edits ?? []).filter((edit) => edit.before !== edit.after).slice(0, 3);
      const detail = changed.length
        ? changed.map((edit) => `${edit.before ? `“${edit.before}” → ` : ""}“${edit.after || "removed"}”`).join(", ")
        : `${Array.isArray(call.args.items) ? call.args.items.length : 0} item(s)`;
      parts.push(`Menu ${String(call.args.name ?? "")}: ${detail}`);
    }
  }
  const line = parts.join("; ");
  return line.length > 180 ? `${line.slice(0, 177)}…` : line || "A change to your content";
}

/** The sketch, when the change substitutes words that are on the page. */
export function pendingSketch(change: PendingChange): PreviewPatch | null {
  const html = change.calls.flatMap((call) => call.swaps ?? []).slice(0, 12);
  return html.length ? { html } : null;
}

// --- A site we host: the draft is the change, the publish is the approval -------------------
//
// Here the assistant's edits already sit in the CMS as a draft — the site serves the published
// revision, so nothing is live until it is published. The turn used to publish every entry it
// touched the moment it finished, which is the owner's word going live without her seeing it.
// A publish is now recorded as the change, and pressing Approve is what publishes it.

/** An entry as the CMS holds it. Injected so a test can hold a change without a live site. */
export type DraftView = {
  /** What the live site serves now (null when this item has never been published). */
  live: Record<string, unknown> | null;
  /** The version a publish would put live. */
  draft: Record<string, unknown> | null;
  liveRevision: string | null;
  draftRevision: string | null;
  /** The row's optimistic concurrency token, sent back on a conditional write. */
  rev: string | null;
  title: string | null;
};

export type DraftGateway = {
  view(database: D1Database, site: SiteRow, collection: string, id: string): Promise<DraftView>;
  publish(
    database: D1Database,
    site: SiteRow,
    collection: string,
    id: string,
    title: string,
    author: string,
    expected: PublishExpectation,
  ): Promise<unknown>;
  discard(
    database: D1Database,
    site: SiteRow,
    collection: string,
    id: string,
    title: string,
    author: string,
    expected: { rev: string },
  ): Promise<unknown>;
  /** Delete an item that was created as a draft and has never been published. */
  delete(database: D1Database, site: SiteRow, collection: string, id: string, title: string, author: string): Promise<unknown>;
};

export const defaultDraftGateway: DraftGateway = {
  view: (_database, site, collection, id) => readEntryView(site, collection, id),
  publish: (database, site, collection, id, title, author, expected) =>
    publishEntry(database, site, collection, id, title, author, expected),
  discard: (database, site, collection, id, title, author, expected) =>
    discardDraft(database, site, collection, id, title, author, expected),
  delete: (database, site, collection, id, title, author) =>
    deleteDraft(database, site, collection, id, title, author),
};

// --- Menus ---------------------------------------------------------------------------------
//
// A menu write is not a draft: the engine replaces the whole item list (or the label) in place
// with no revision to publish later. So it is held like a connected site's call instead: the
// read runs when the turn asks for the change, and approval replays the write only while the
// menu still holds exactly what the owner was shown.

/**
 * What a `menu_set_items` write replaces, by position: the fields the call owns, with a parent
 * named as the index the write takes. The engine gives every item a fresh id on replace, so ids
 * and the menu row's timestamps cannot be part of the comparison.
 */
export function menuItemsState(items: unknown): Record<string, unknown>[] {
  const list = (Array.isArray(items) ? items : []).filter(
    (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object",
  );
  const position = new Map<string, number>();
  list.forEach((item, index) => {
    if (typeof item.id === "string") position.set(item.id, index);
  });
  const field = (item: Record<string, unknown>, name: string): unknown => (item[name] === undefined ? null : item[name]);
  return list.map((item) => {
    const parent = typeof item.parentId === "string" ? position.get(item.parentId) : undefined;
    return {
      label: field(item, "label"),
      type: field(item, "type"),
      customUrl: field(item, "customUrl"),
      referenceCollection: field(item, "referenceCollection"),
      referenceId: field(item, "referenceId"),
      titleAttr: field(item, "titleAttr"),
      target: field(item, "target"),
      cssClasses: field(item, "cssClasses"),
      parentIndex: parent ?? null,
    };
  });
}

/** The part of a menu a held call pins: a label change checks the label, items check the items. */
export function menuStateForWrite(tool: HeldCall["tool"], menu: { label?: unknown; items?: unknown }): Record<string, unknown> {
  return tool === "menu_update" ? { label: menu.label ?? null } : { items: menuItemsState(menu.items) };
}

/** Where a hosted site's menus are read and written; a test passes its own. */
export type MenuGateway = {
  read(database: D1Database, site: SiteRow, name: string, locale?: unknown): Promise<{ label?: unknown; items?: unknown }>;
  apply(database: D1Database, site: SiteRow, tool: "menu_set_items" | "menu_update", args: Record<string, unknown>): Promise<unknown>;
};

export const defaultMenuGateway: MenuGateway = {
  read: async (database, site, name, locale) => {
    const connector = await connectorFor(database, site);
    return JSON.parse(
      await connector.call("menu_get", { name, ...(locale ? { locale: String(locale) } : {}) }),
    ) as { label?: unknown; items?: unknown };
  },
  apply: async (database, site, tool, args) => {
    const connector = await connectorFor(database, site);
    return connector.call(tool, args);
  },
};

/** Keys that say where an entry is, never what it says. */
const NOT_WORDS = /^_|^(id|slug|status|createdAt|updatedAt|publishedAt|publishedBy|author|revision)$/;

/** Every string in an entry, by the path that reaches it. */
function words(value: unknown, at = "", out = new Map<string, string>()): Map<string, string> {
  if (typeof value === "string") {
    out.set(at, value);
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((child, index) => words(child, `${at}[${index}]`, out));
    return out;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (NOT_WORDS.test(key)) continue;
      words(child, at ? `${at}.${key}` : key, out);
    }
  }
  return out;
}

const leaf = (at: string): string => {
  const last = at.split(".").at(-1) ?? at;
  return last.replace(/\[\d+\]$/, "").replace(/_\d+$/, "");
};

const short = (text: string, cap = 140): string => (text.length > cap ? `${text.slice(0, cap - 1)}…` : text);

/** Whether a string is worth substituting in a page: words a visitor reads, not a URL or a date. */
function substitutable(text: string): boolean {
  return text.trim().length >= 6 && !/^(https?:|\/|#|data:|mailto:)/i.test(text) && !/^\d{4}-\d{2}-\d{2}/.test(text);
}

/**
 * What the owner would see: the words the live page shows now and what the draft says instead.
 * The sketch is a substitution on the page the site serves today, so only words that are both on
 * that page and changed are drawn; everything else is listed underneath.
 */
export function draftEdits(view: DraftView): {
  swaps: HeldCall["swaps"];
  edits: NonNullable<HeldCall["edits"]>;
} {
  const now = words(view.live);
  const next = words(view.draft);
  const edits: NonNullable<HeldCall["edits"]> = [];
  /* The same words going to two different values would draw a guess: substituting one of them
     everywhere would put the wrong words in the other place too. So a find is only drawn when
     every place it occurs goes to the same replacement. */
  const targets = new Map<string, Set<string>>();
  for (const [at, before] of now) {
    const after = next.get(at);
    if (typeof after !== "string" || after === before) continue;
    edits.push({ label: leaf(at), before: short(before), after: short(after) });
    if (!substitutable(before)) continue;
    const seen = targets.get(before) ?? new Set<string>();
    seen.add(after);
    targets.set(before, seen);
  }
  const swaps: HeldCall["swaps"] = [...targets]
    .filter(([, replacements]) => replacements.size === 1)
    .slice(0, 12)
    .map(([find, replacements]) => ({ find, replace: [...replacements][0]!, all: true }));
  if (!edits.length) {
    edits.push({
      label: String(view.title ?? "the page"),
      before: view.live ? "the page as it is now" : "not on the site",
      after: view.draft ? "the page with your change" : "removed",
    });
  }
  return { swaps, edits: edits.slice(0, 8) };
}

/**
 * Hold this turn's drafts as one change for the owner.
 *
 * Every entry the turn touched is a draft waiting to be published. Nothing is sent to the live
 * site: the record names the entry, what it would change, and the two revisions it was prepared
 * from, so approving it publishes exactly that version and refuses if either has moved.
 */
export async function holdDrafts(
  database: D1Database,
  site: SiteRow,
  entries: { collection: string; id: string }[],
  author: string | null,
  message: string | null = null,
  gateway: DraftGateway = defaultDraftGateway,
  /** Other held calls from the same turn (menu writes), approved together with the drafts. */
  extraCalls: HeldCall[] = [],
): Promise<PendingChange | null> {
  const calls: HeldCall[] = [];
  for (const entry of entries) {
    let view: DraftView;
    try {
      view = await gateway.view(database, site, entry.collection, entry.id);
    } catch (error) {
      /* The draft exists whether or not it can be read right now. Record the publish without a
         check rather than publish it to the live site without the owner: that is the rule. The
         absent `expect` is what says its revisions are unknown, and applyDrafts refuses it — an
         approval that cannot be checked against the site is not an approval. */
      console.warn(`[pending] ${site.id} could not read ${entry.collection}/${entry.id}`, error);
      calls.push({
        tool: "publish_draft",
        args: { collection: entry.collection, id: entry.id, title: entry.id },
        swaps: [],
      });
      continue;
    }
    // A touched entry that is already live with no separate draft waiting was put there before
    // approval (the status bypass that leaked superincompetence's /chat): failing loudly stops
    // the turn from pretending it only has to be approved. A never-published entry created
    // without a staged revision (liveRevision and draftRevision both null) is still a holdable
    // draft: approving it publishes the row's content as its starting revision.
    if (view.liveRevision && (!view.draftRevision || view.draftRevision === view.liveRevision)) {
      throw new AlreadyLiveError(entry.collection, entry.id);
    }
    if (!view.liveRevision && !view.draftRevision && !view.draft) {
      throw new Error(`${entry.collection}/${entry.id} has no draft waiting to approve, so there is nothing to hold.`);
    }
    const title = view.title ?? entry.id;
    const { swaps, edits } = draftEdits(view);
    calls.push({
      tool: "publish_draft",
      args: { collection: entry.collection, id: entry.id, title },
      swaps,
      edits,
      expect: { live_revision: view.liveRevision, draft_revision: view.draftRevision },
    });
  }
  calls.push(...extraCalls);
  if (!calls.length) return null;
  return createPending(database, site, message ?? describeCalls(calls), calls, author);
}

/**
 * Reconcile one call whose earlier attempt had an unknown outcome, using the draft/menu view.
 *
 * Succeeded means the target state is already live (a draft now equals the published revision, or
 * the menu already holds the proposed state). Retry means the site still holds exactly what the
 * change was prepared against, so repeating the write is safe. Anything else is a conflict: the
 * call is neither confirmed done nor safe to repeat, so it is never blindly replayed.
 */
async function reconcileHostedCall(
  database: D1Database,
  site: SiteRow,
  call: HeldCall,
  gateway: DraftGateway,
  menus: MenuGateway,
): Promise<{ state: "succeeded" } | { state: "retry" } | { state: "conflict"; detail: string }> {
  const expect = call.expect;
  const conflict = {
    state: "conflict" as const,
    detail:
      "The site changed while this change was being published, so the unfinished write could not be confirmed and is not repeated automatically. Ask for the change again.",
  };
  if (!expect) {
    return {
      state: "conflict",
      detail:
        "This change was prepared while the page could not be read, so an unfinished write cannot be confirmed against the site. Ask for the change again.",
    };
  }
  if (call.tool === "publish_draft") {
    const view = await gateway.view(database, site, String(call.args.collection), String(call.args.id));
    const expectedDraft = expect.draft_revision ?? null;
    const expectedLive = expect.live_revision ?? null;
    if (expectedDraft === null) {
      if (view.liveRevision !== null) return { state: "succeeded" };
      if (view.liveRevision === null && view.draftRevision === null) return { state: "retry" };
      return conflict;
    }
    if (view.liveRevision === expectedDraft) return { state: "succeeded" };
    if (view.liveRevision === expectedLive && view.draftRevision === expectedDraft) return { state: "retry" };
    return conflict;
  }
  if (call.tool === "menu_set_items" || call.tool === "menu_update") {
    const current = await menus.read(database, site, String(call.args.name), call.args.locale);
    const currentState = menuStateForWrite(call.tool, current);
    const desired =
      call.tool === "menu_update"
        ? { label: call.args.label ?? null }
        : { items: menuItemsState(call.args.items) };
    if (JSON.stringify(currentState) === JSON.stringify(desired)) return { state: "succeeded" };
    if (JSON.stringify(currentState) === JSON.stringify(expect)) return { state: "retry" };
    return conflict;
  }
  return conflict;
}

/** The owner approved a held change on a site we host: publish exactly the versions she was shown. */
export async function applyDrafts(
  database: D1Database,
  site: SiteRow,
  change: PendingChange,
  author: string,
  gateway: DraftGateway = defaultDraftGateway,
  menus: MenuGateway = defaultMenuGateway,
  hooks?: ApplyPendingHooks,
): Promise<{ writes: string[] }> {
  let mayHaveWritten = false;
  try {
    const completed = new Set<number>(hooks?.completed ?? []);
    const uncertain = new Set<number>(hooks?.uncertain ?? []);
    /* Check the whole batch before any write: one call that cannot be checked is not an approval
       for the others. The absence of an `expect` block is the mark of a hold taken while the value
       could not be read — a new entry is not this case, because its empty block records that
       nothing existed to check (see holdDrafts and the Wix hold in site-connector). */
    for (let index = 0; index < change.calls.length; index += 1) {
      const call = change.calls[index]!;
      if (completed.has(index)) continue;
      if (uncertain.has(index)) {
        const checked = await reconcileHostedCall(database, site, call, gateway, menus);
        if (checked.state === "succeeded") {
          completed.add(index);
          await hooks?.reconciled?.(index, call, "succeeded", "already live; not repeated");
          continue;
        }
        if (checked.state === "conflict") {
          await setStatus(database, change.id, "stale");
          await hooks?.reconciled?.(index, call, "conflict", checked.detail);
          throw new PendingApplyError(checked.detail, { uncertainWrites: true });
        }
        await hooks?.reconciled?.(index, call, "retry", "confirmed not applied; retrying");
      }
      const expect = call.expect;
      if (!expect) {
        throw new Error(
          "This change was prepared while the page could not be read, so it cannot be checked against what is on the site now. Ask for the change again and it will be drawn from what is there now.",
        );
      }
      if (call.tool === "publish_draft") {
        const collection = String(call.args.collection ?? "");
        const id = String(call.args.id ?? "");
        if (!nonBlank(call.args.collection) || !nonBlank(call.args.id)) {
          throw new Error(
            "This change does not say which entry it would publish, so it cannot be checked against the site. Nothing was applied; ask for the change again.",
          );
        }
        const view = await gateway.view(database, site, collection, id);
        if (view.liveRevision !== (expect.live_revision ?? null) || view.draftRevision !== (expect.draft_revision ?? null)) {
          await setStatus(database, change.id, "stale");
          throw new Error(SITE_CHANGED_MESSAGE);
        }
        if (!view.rev) {
          throw new Error(MISSING_REVISION_MESSAGE);
        }
      } else if (call.tool === "menu_set_items" || call.tool === "menu_update") {
        const current = await menus.read(database, site, String(call.args.name), call.args.locale);
        if (JSON.stringify(menuStateForWrite(call.tool, current)) !== JSON.stringify(expect)) {
          await setStatus(database, change.id, "stale");
          throw new Error(SITE_CHANGED_MESSAGE);
        }
      } else {
        throw new Error("This change cannot be applied to a site we host");
      }
    }
    for (let index = 0; index < change.calls.length; index += 1) {
      if (completed.has(index)) continue;
      const call = change.calls[index]!;
      if (call.tool === "publish_draft") {
        const collection = String(call.args.collection ?? "");
        const id = String(call.args.id ?? "");
        if (!nonBlank(call.args.collection) || !nonBlank(call.args.id)) {
          const detail =
            "This change does not say which entry it would publish, so it cannot be checked against the site. Nothing was applied; ask for the change again.";
          await hooks?.result?.(index, call, "failed", detail);
          throw new PendingApplyError(detail, { uncertainWrites: false });
        }
        const expect = call.expect as { live_revision?: string | null; draft_revision?: string | null };
        let view: DraftView;
        try {
          /* Re-read immediately before the write: the earlier preflight view may be stale, and
             its token must be the one the conditional publish fences on. */
          view = await gateway.view(database, site, collection, id);
        } catch (error) {
          const detail = errorMessage(error);
          await hooks?.result?.(index, call, "failed", detail);
          throw new PendingApplyError(detail, { uncertainWrites: false });
        }
        if (view.liveRevision !== (expect.live_revision ?? null) || view.draftRevision !== (expect.draft_revision ?? null)) {
          await setStatus(database, change.id, "stale");
          await hooks?.result?.(index, call, "failed", SITE_CHANGED_MESSAGE);
          throw new PendingApplyError(SITE_CHANGED_MESSAGE, { uncertainWrites: false });
        }
        if (!view.rev) {
          await hooks?.result?.(index, call, "failed", MISSING_REVISION_MESSAGE);
          throw new PendingApplyError(MISSING_REVISION_MESSAGE, { uncertainWrites: false });
        }
        await hooks?.intent?.(index, call);
        mayHaveWritten = true;
        try {
          await gateway.publish(database, site, collection, id, String(call.args.title ?? ""), author, {
            rev: view.rev,
            liveRevision: expect.live_revision ?? null,
            draftRevision: expect.draft_revision ?? null,
          });
          await hooks?.result?.(index, call, "succeeded");
        } catch (error) {
          if (isPublishConflict(error)) {
            /* A stale `_rev` is refused by the CMS before writing: the pending change is stale and
               this call failed cleanly, not with an unknown outcome. */
            await setStatus(database, change.id, "stale");
            await hooks?.result?.(index, call, "failed", SITE_CHANGED_MESSAGE);
            throw new PendingApplyError(SITE_CHANGED_MESSAGE, { uncertainWrites: false });
          }
          await hooks?.result?.(index, call, "uncertain", errorMessage(error));
          throw new PendingApplyError(errorMessage(error), { uncertainWrites: true });
        }
      } else if (call.tool === "menu_set_items" || call.tool === "menu_update") {
        await hooks?.intent?.(index, call);
        mayHaveWritten = true;
        try {
          await menus.apply(database, site, call.tool, call.args);
          await hooks?.result?.(index, call, "succeeded");
        } catch (error) {
          await hooks?.result?.(index, call, "uncertain", errorMessage(error));
          throw new PendingApplyError(errorMessage(error), { uncertainWrites: true });
        }
      }
    }
    await setStatus(database, change.id, "applied", true);
    return { writes: [] };
  } catch (error) {
    if (error instanceof PendingApplyError) throw error;
    throw new PendingApplyError(errorMessage(error), { uncertainWrites: mayHaveWritten });
  }
}

/**
 * The owner said no. The draft it was prepared from is discarded too, but only while it is still
 * that draft: if a later turn has built on it, throwing it away would destroy work she has not
 * seen either.
 */
export async function discardDrafts(
  database: D1Database,
  site: SiteRow,
  change: PendingChange,
  author: string,
  gateway: DraftGateway = defaultDraftGateway,
): Promise<void> {
  for (const call of change.calls) {
    if (call.tool !== "publish_draft") continue;
    const expect = call.expect;
    const title = String(call.args.title ?? "");
    const collection = String(call.args.collection);
    const id = String(call.args.id);
    let view: DraftView;
    try {
      view = await gateway.view(database, site, collection, id);
    } catch (error) {
      console.warn(`[pending] ${site.id} could not discard the draft of ${collection}/${id}`, error);
      continue;
    }
    if (!expect) continue;
    const created = (expect.live_revision ?? null) === null && (expect.draft_revision ?? null) === null;
    if (created) {
      /* The change created the item and it has never been published: discard-draft would only
         clear a staged revision (there is none), leaving the row in the CMS, so delete it. Once
         it has a live or staged revision something has happened since; keep today's behaviour. */
      if (view.liveRevision !== null || view.draftRevision !== null || view.live !== null) continue;
      if (!view.rev) {
        throw new Error(
          "This change cannot be checked against the site because it did not return the revision token needed to discard the draft. The draft was kept; ask for the change again.",
        );
      }
      try {
        await gateway.delete(database, site, collection, id, title, author);
      } catch (error) {
        if (isPublishConflict(error)) throw new PublishConflictError(DISCARD_CONFLICT_MESSAGE);
        console.warn(`[pending] ${site.id} could not delete the created draft of ${collection}/${id}`, error);
      }
      continue;
    }
    if (view.draftRevision !== expect.draft_revision || view.draftRevision === view.liveRevision) continue;
    if (!view.rev) {
      throw new Error(
        "This change cannot be checked against the site because it did not return the revision token needed to discard the draft. The draft was kept; ask for the change again.",
      );
    }
    try {
      await gateway.discard(database, site, collection, id, title, author, { rev: view.rev });
    } catch (error) {
      if (isPublishConflict(error)) throw new PublishConflictError(DISCARD_CONFLICT_MESSAGE);
      console.warn(`[pending] ${site.id} could not discard the draft of ${collection}/${id}`, error);
    }
  }
}

/**
 * Record a turn's prepared calls. An older preparation for the same site is superseded: it was
 * never applied, and leaving two open would let the owner approve the wrong one.
 */
export async function createPending(
  database: D1Database,
  site: SiteRow,
  message: string,
  calls: HeldCall[],
  author: string | null,
): Promise<PendingChange> {
  const id = crypto.randomUUID();
  const created_at = nowIso();
  const older = await database
    .prepare("SELECT id FROM pending_changes WHERE site_id = ?1 AND status = 'pending'")
    .bind(site.id)
    .all<{ id: string }>();
  await database
    .prepare("UPDATE pending_changes SET status = 'superseded' WHERE site_id = ?1 AND status = 'pending'")
    .bind(site.id)
    .run();
  await database
    .prepare(
      "INSERT INTO pending_changes (id, site_id, customer_id, message, calls_json, status, author, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6, ?7)",
    )
    .bind(id, site.id, site.customer_id, message, JSON.stringify(calls), author, created_at)
    .run();
  const closed = (older.results ?? []).map((row) => row.id);
  if (closed.length) {
    await import("./site-reviews")
      .then(({ forgetReviewHostsForChanges }) => forgetReviewHostsForChanges(database, closed))
      .catch((error) => console.warn("[pending] could not close the superseded changes' review hosts", error));
  }
  return { id, site_id: site.id, customer_id: site.customer_id, message, calls, status: "pending", author, created_at, applied_at: null };
}

export async function readPending(database: D1Database, id: string): Promise<PendingChange | null> {
  const row = await first<Row>(database.prepare("SELECT * FROM pending_changes WHERE id = ?1").bind(id));
  return row ? show(row) : null;
}

/**
 * The change waiting for this site right now, if any: what the editor opens on.
 *
 * Scoped by site, never by customer: one customer can own several sites, and a change prepared
 * for one of them must not be shown — or offered for approval — in the workspace of another.
 */
export async function latestPending(database: D1Database, siteId: string): Promise<PendingChange | null> {
  const row = await first<Row>(
    database
      .prepare("SELECT * FROM pending_changes WHERE site_id = ?1 AND status = 'pending' ORDER BY created_at DESC LIMIT 1")
      .bind(siteId),
  );
  return row ? show(row) : null;
}

async function setStatus(database: D1Database, id: string, status: PendingStatus, applied = false): Promise<void> {
  await database
    .prepare(`UPDATE pending_changes SET status = ?2${applied ? ", applied_at = ?3" : ""} WHERE id = ?1`)
    .bind(...(applied ? [id, status, nowIso()] : [id, status]))
    .run();
}

/** A plain key/value record, not null, an array or another kind of object. */
function plainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function nonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * The structural checks for an approved change on a connected site: every call must have
 * identifiers its preflight can use and expectations that actually pin something. This runs
 * over the whole batch before any read or write, so a malformed last call refuses the batch
 * without touching the site.
 */
function checkWixCall(call: HeldCall): void {
  const expect: unknown = call.expect;
  if (!plainRecord(expect)) {
    throw new Error(
      "This change was prepared without readable values to check against the site, so it cannot be approved. Nothing was applied; ask for the change again.",
    );
  }
  const isCreate = call.tool === "content_create";
  if (!isCreate && Object.keys(expect).length === 0) {
    throw new Error(
      "This change has no values to compare against the site, so it cannot be checked. Nothing was applied; ask for the change again.",
    );
  }
  if (
    call.tool === "content_create" ||
    call.tool === "content_update" ||
    call.tool === "content_publish" ||
    call.tool === "content_unpublish"
  ) {
    if (!nonBlank(call.args.collection)) {
      throw new Error(
        "This change does not say which collection it would change, so it cannot be checked against the site. Nothing was applied; ask for the change again.",
      );
    }
    if (call.tool !== "content_create" && !nonBlank(call.args.id)) {
      throw new Error(
        "This change does not say which item it would change, so it cannot be checked against the site. Nothing was applied; ask for the change again.",
      );
    }
    if (call.tool === "content_update" && plainRecord(call.args.data)) {
      const fields = Object.keys(call.args.data);
      if (fields.some((field) => !Object.prototype.hasOwnProperty.call(expect, field))) {
        throw new Error(
          "This change does not record what the site holds for everything it would change, so it cannot be checked. Nothing was applied; ask for the change again.",
        );
      }
    }
    return;
  }
  if (call.tool === "menu_set_items" || call.tool === "menu_update") {
    if (!nonBlank(call.args.name)) {
      throw new Error(
        "This change does not say which menu it would change, so it cannot be checked against the site. Nothing was applied; ask for the change again.",
      );
    }
    throw new Error(
      "This kind of change cannot be applied to a connected site, so nothing was applied. Ask for the change again.",
    );
  }
  throw new Error(
    "This kind of change has no check we can make against the site, so nothing was applied. Ask for the change again.",
  );
}

/**
 * The owner approved it. The calls are replayed in the order the turn made them, so a create whose
 * id a later update needs still works, and every one of them writes its own ledger row. The fields
 * are checked against the values that were on the site when this was prepared: if somebody changed
 * them since, applying this would silently overwrite that, so it refuses and says so.
 */
export async function applyPending(
  database: D1Database,
  site: SiteRow,
  id: string,
  author: string,
  /** Where a hosted site's drafts are read and published; a test passes its own. */
  drafts: DraftGateway = defaultDraftGateway,
  /** Where a hosted site's menus are read and written; a test passes its own. */
  menus: MenuGateway = defaultMenuGateway,
  /** The exact stored review being approved; its calls and bases must match the change. */
  review?: { calls: unknown; bases: unknown } | null,
  hooks?: ApplyPendingHooks,
): Promise<{ writes: string[] }> {
  let mayHaveWritten = (hooks?.uncertain?.size ?? 0) > 0;
  try {
    const change = await readPending(database, id);
    if (!change || change.site_id !== site.id) throw new Error("That change is not on this site");
    if (change.status !== "pending") throw new Error(`That change is ${change.status}, so there is nothing to approve`);
    if (review && !reviewMatchesChange(review, change.calls)) {
      await setStatus(database, id, "stale");
      throw new PendingApplyError(
        "This change no longer matches the preview you were shown, so nothing was applied. Ask for the change again.",
        { uncertainWrites: false },
      );
    }

    // A platform EmDash site: the turn saved a draft and the publish is what the owner is
    // approving, so approving it publishes exactly the version she was shown. A worker-hosted
    // site has no CMS content to apply.
    const hosting = siteHosting(site);
    if (hosting === "worker") {
      throw new PendingApplyError("This site is hosted on its own Worker and has no CMS content to apply.", {
        uncertainWrites: false,
      });
    }
    if (hosting === "platform") return await applyDrafts(database, site, change, author, drafts, menus, hooks);

    const completed = new Set<number>(hooks?.completed ?? []);
    const uncertain = new Set<number>(hooks?.uncertain ?? []);
    /* Nothing is written until the whole batch has been checked. A missing connection, a call held
       without expectations, and a value that cannot be read now are all "not unchanged": approving
       on the strength of the calls that happened to have a check is how an unchecked write went
       live. A known null is not unknown: it is compared like any other value. */
    const connection = await wixConnection(database, site.id);
    if (!connection) {
      throw new Error(
        "This site's Wix connection is missing or was disconnected, so this change cannot be checked against the site. Reconnect it in Settings and ask for the change again.",
      );
    }
    for (let index = 0; index < change.calls.length; index += 1) {
      const call = change.calls[index]!;
      if (completed.has(index)) continue;
      if (uncertain.has(index)) {
        if (call.tool === "content_update" && call.expect) {
          const current = await wixGet(connection.credential, String(call.args.collection), String(call.args.id));
          const data = (call.args.data ?? {}) as Record<string, unknown>;
          const desired = Object.keys(data).every((field) => JSON.stringify(current.data?.[field]) === JSON.stringify(data[field]));
          const unchanged = Object.entries(call.expect).every(([field, value]) => JSON.stringify(current.data?.[field]) === JSON.stringify(value));
          if (desired) {
            completed.add(index);
            await hooks?.reconciled?.(index, call, "succeeded", "already applied; not repeated");
            continue;
          }
          if (unchanged) {
            await hooks?.reconciled?.(index, call, "retry", "confirmed not applied; retrying");
          } else {
            const detail =
              "The site changed while this change was being published, so the unfinished write could not be confirmed and is not repeated automatically. Ask for the change again.";
            await setStatus(database, change.id, "stale");
            await hooks?.reconciled?.(index, call, "conflict", detail);
            throw new PendingApplyError(detail, { uncertainWrites: true });
          }
        } else {
          const detail =
            "An earlier attempt of this write has an unknown outcome that cannot be confirmed against the site, so it is not repeated automatically. Check the site before asking for the change again.";
          await hooks?.reconciled?.(index, call, "conflict", detail);
          throw new PendingApplyError(detail, { uncertainWrites: true });
        }
      }
      if (!call.expect) {
        throw new Error(
          "This change was prepared while the site could not be read, so it cannot be checked against what is on the site now. Ask for the change again and it will be drawn from what is there now.",
        );
      }
      checkWixCall(call);
    }
    for (let index = 0; index < change.calls.length; index += 1) {
      const call = change.calls[index]!;
      if (completed.has(index)) continue;
      // A creation has no current item to read: its hold recorded the empty block, which is known.
      if (call.tool === "content_create") continue;
      const itemId = String(call.args.id);
      let current: Awaited<ReturnType<typeof wixGet>>;
      try {
        current = await wixGet(connection.credential, String(call.args.collection), itemId);
      } catch (error) {
        console.warn(`[pending] ${site.id} could not read ${String(call.args.collection)}/${itemId} to approve it`, error);
        throw new Error(
          "The site could not be read just now, so this change cannot be checked against what is there. Nothing was applied; ask for the change again in a moment.",
        );
      }
      const expect = call.expect as Record<string, unknown>;
      for (const [field, value] of Object.entries(expect)) {
        if (JSON.stringify(current.data?.[field]) !== JSON.stringify(value)) {
          await setStatus(database, change.id, "stale");
          throw new Error("The site changed since this was prepared. Ask for the change again and it will be drawn from what is there now.");
        }
      }
    }

    const writes: string[] = [];
    const connector = await connectorFor(database, site, { onWrite: (writeId) => writes.push(writeId) });
    for (let index = 0; index < change.calls.length; index += 1) {
      if (completed.has(index)) continue;
      const call = change.calls[index]!;
      await hooks?.intent?.(index, call);
      mayHaveWritten = true;
      try {
        await connector.call(call.tool, call.args);
        await hooks?.result?.(index, call, "succeeded");
      } catch (error) {
        await setStatus(database, id, "pending");
        await hooks?.result?.(index, call, "uncertain", errorMessage(error));
        throw new PendingApplyError(errorMessage(error), { uncertainWrites: true });
      }
    }
    await setStatus(database, id, "applied", true);
    await import("./site-reviews")
      .then(({ forgetReviewHostsForChanges }) => forgetReviewHostsForChanges(database, [id]))
      .catch((error) => console.warn("[pending] could not close the applied change's review host", error));
    return { writes };
  } catch (error) {
    if (error instanceof PendingApplyError) throw error;
    throw new PendingApplyError(errorMessage(error), { uncertainWrites: mayHaveWritten });
  }
}

/**
 * The owner said no. A connected site's change never reached the provider, so withdrawing is only
 * a status; a site we host already holds the draft, and that is thrown away too.
 */
export async function withdrawPending(
  database: D1Database,
  site: SiteRow,
  id: string,
  drafts: DraftGateway = defaultDraftGateway,
): Promise<void> {
  const change = await readPending(database, id);
  if (!change || change.site_id !== site.id) throw new Error("That change is not on this site");
  if (change.status !== "pending") return;
  if (siteHosting(site) === "platform") await discardDrafts(database, site, change, change.author ?? "webmaster", drafts);
  await setStatus(database, id, "withdrawn");
  await import("./site-reviews")
    .then(({ forgetReviewHostsForChanges }) => forgetReviewHostsForChanges(database, [id]))
    .catch((error) => console.warn("[pending] could not close the withdrawn change's review host", error));
}

/** Every prepared change for a site, newest first: the start of the saves history. */
export async function readPendingHistory(database: D1Database, siteId: string, limit = 20): Promise<PendingChange[]> {
  const rows = await all<Row>(
    database.prepare("SELECT * FROM pending_changes WHERE site_id = ?1 ORDER BY created_at DESC LIMIT ?2").bind(siteId, limit),
  );
  return rows.map(show);
}
