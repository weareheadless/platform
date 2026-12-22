/**
 * The content one review renders.
 *
 * A workspace review is the site's own source, built and served by the site's own runtime. The
 * runtime has no engine and no database, so the content that document reads (settings, menus,
 * entries) is frozen beside it: the same JSON snapshot shape `front/src/kit/dev-content.ts`
 * answers `virtual:wh-review-content` from, written once per prepared revision.
 *
 * **Published content, plus the held calls a review is for.** With no held calls this is exactly
 * what a visitor can already see: published entries only, never a draft. When a held change is
 * passed in, its proposed effect is merged on top of that published read — a held entry's draft
 * data replaces its live data, and a held menu write replaces that menu — so the review draws the
 * change the owner is being asked to approve. Everything else stays published content. That rule
 * lives here, where the site is read: `./review-body.ts` is handed the entries this file has
 * already chosen and has no status logic of its own.
 *
 * The body itself — its assembly, its order and the canonical encoding it is digested in — is
 * `./review-body.ts`, which imports no framework so the parity script can load it under plain Node
 * and build the same bytes for a live site. This file is the reading half: it decides which site
 * data is published, then digests over `canonicalJson`, the runtime's own encoding (see there): any
 * other encoding is a review the runtime refuses.
 */
import { siteApi, type SigningJwk } from "@platform/sites";

import type { D1Database } from "./d1";

import {
  buildBody,
  canonicalJson,
  textOf,
  type ReviewBodyEntry,
  type ReviewContentBody,
  type ReviewMenuItem,
  type ReviewMenu,
} from "./review-body";
import { readLive, readMenus, signingJwk, type LiveMenu, type SnapshotFile } from "./snapshots";
import { siteMcpToken, type SiteRow } from "./sites";
import { defaultDraftGateway, type DraftGateway, type DraftView } from "./site-pending";
import type { HeldCall } from "./site-connector";

export { canonicalJson, type ReviewContentBody, type ReviewMenuItem, type ReviewMenu } from "./review-body";

/** The contract the body is: the one `front/src/kit/dev-content.ts` reads. */
export const REVIEW_CONTENT_CONTRACT = "content-v1";

export type ReviewContent = { contract: typeof REVIEW_CONTENT_CONTRACT; digest: string; body: ReviewContentBody };

/**
 * The collections a review's content covers: every collection the public front can read.
 *
 * A restore snapshot (`COLLECTIONS` in `snapshots.ts`) covers only the site's own structure, so a
 * page's products, posts, questions and quotes are not in it. The front reads those through the
 * same contract, so a review that left them out would draw an empty list page for content that is
 * live — which is why the review asks `readLive` for more, not for a different reader.
 */
const REVIEW_COLLECTIONS = ["pages", "products", "posts", "faqs", "testimonials", "theme", "code"];

/**
 * The published entries of a live read, as `./review-body.ts` takes them.
 *
 * This is the one place the published-only rule is applied: a draft carries no live data, and one
 * with a pending draft revision carries its live data separately (`liveData`); `readLive` has
 * already chosen the published version, and anything it could not read as published was refused
 * there rather than guessed here. What is filtered here is what the body may carry, and the
 * builder never sees a status to decide on.
 */
function publishedEntries(live: SnapshotFile): ReviewBodyEntry[] {
  const entries: ReviewBodyEntry[] = [];
  for (const entry of live.entries) {
    if (entry.status !== "published" || !entry.data) continue;
    entries.push({ collection: entry.collection, id: entry.id, slug: entry.slug, publishedAt: entry.publishedAt, data: entry.data });
  }
  return entries;
}

/** The key under which one entry in the live read is held. */
const entryKey = (collection: string, id: string): string => `${collection}:${id}`;

/**
 * The published entries, with each held `publish_draft`'s draft data merged on top.
 *
 * Only the entries the held calls name are read again, and only through the draft gateway's view
 * — the same view that held the publish — never a second full live read. The draft keeps the live
 * entry's slug and publication time where it does not state its own. A held entry that was never
 * published has no live metadata to borrow; it is included only when its draft states a slug or a
 * title, and otherwise skipped rather than invented. A call whose draft cannot be read is logged
 * and left out, so one unreadable draft never loses the rest of the review.
 */
async function proposedEntries(
  database: D1Database,
  site: SiteRow,
  live: SnapshotFile,
  calls: readonly HeldCall[],
  gateway: DraftGateway,
): Promise<ReviewBodyEntry[]> {
  const order: string[] = [];
  const byKey = new Map<string, ReviewBodyEntry>();
  for (const entry of publishedEntries(live)) {
    const key = entryKey(entry.collection, entry.id);
    byKey.set(key, entry);
    order.push(key);
  }
  for (const call of calls) {
    if (call.tool !== "publish_draft") continue;
    const collection = typeof call.args.collection === "string" ? call.args.collection.trim() : "";
    const id = typeof call.args.id === "string" ? call.args.id.trim() : "";
    if (!collection || !id) {
      throw new Error(
        "A held draft in this change does not name its collection and item, so the preview cannot show it and the review cannot be prepared.",
      );
    }
    let view: DraftView;
    try {
      view = await gateway.view(database, site, collection, id);
    } catch (error) {
      const said = error instanceof Error ? error.message.trim().slice(0, 200) : "the draft could not be read";
      throw new Error(
        `The draft ${collection}/${id} could not be read for this preview (${said}), so the review cannot be prepared.`,
      );
    }
    const draft = view.draft;
    if (!draft) {
      throw new Error(
        `The draft ${collection}/${id} has no content to show in this preview, so the review cannot be prepared.`,
      );
    }
    const key = entryKey(collection, id);
    const published = byKey.get(key);
    const slug = textOf(draft.slug) ?? published?.slug ?? null;
    const publishedAt = textOf(draft.published_at) ?? published?.publishedAt ?? null;
    if (published) {
      byKey.set(key, {
        collection: published.collection,
        id: published.id,
        slug,
        publishedAt,
        data: draft,
      });
      continue;
    }
    /* Never published: there is no live entry to carry its route or order, so it must say what
       it is. A draft with neither a slug nor a title cannot be placed honestly: refuse rather
       than freeze an incomplete preview. */
    const title = textOf(draft.title) ?? textOf(view.title);
    if (!slug && !title) {
      throw new Error(
        `The draft ${collection}/${id} has no determinable slug or title, so the review cannot show where it belongs and cannot be prepared.`,
      );
    }
    byKey.set(key, { collection, id, slug, publishedAt, data: draft });
    order.push(key);
  }
  return order.map((key) => byKey.get(key)!);
}

/**
 * The live menus with each held menu write applied to the one menu it names.
 *
 * A `menu_set_items` call replaces that menu's item list; a `menu_update` call replaces its label.
 * The arguments are the stored shape the engine writes and `holdMenuWrite` recorded, so the same
 * write `applyDrafts` would replay is applied here to the read copy. Other menus are untouched, and
 * a call naming a menu the site does not have (or carrying malformed arguments) is left out rather
 * than failing the snapshot.
 */
function proposedMenus(menus: readonly LiveMenu[], calls: readonly HeldCall[]): readonly LiveMenu[] {
  let result: LiveMenu[] = [...menus];
  for (const call of calls) {
    if (call.tool !== "menu_set_items" && call.tool !== "menu_update") continue;
    const name = typeof call.args.name === "string" ? call.args.name.trim() : "";
    if (!name) {
      throw new Error(
        "A held menu change in this preview does not name its menu, so the review cannot show it and cannot be prepared.",
      );
    }
    const wantedLocale = typeof call.args.locale === "string" && call.args.locale ? call.args.locale : undefined;
    const index = result.findIndex(
      (menu) => menu.name === name && (wantedLocale === undefined || String(menu.locale ?? "") === wantedLocale),
    );
    if (index < 0) {
      throw new Error(
        `The menu ${name} named by this change is not on the site, so the review cannot show the menu change and cannot be prepared.`,
      );
    }
    const current = result[index]!;
    if (call.tool === "menu_update") {
      if (typeof call.args.label !== "string") {
        throw new Error(
          `The menu heading change for ${name} has no label, so the review cannot show it and cannot be prepared.`,
        );
      }
      result[index] = { ...current, label: call.args.label };
      continue;
    }
    if (!Array.isArray(call.args.items)) {
      throw new Error(
        `The menu change for ${name} has no item list, so the review cannot show it and cannot be prepared.`,
      );
    }
    const items: Record<string, unknown>[] = [];
    for (const item of call.args.items) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new Error(
          `The menu change for ${name} has a malformed item, so the review cannot show it and cannot be prepared.`,
        );
      }
      items.push({ ...(item as Record<string, unknown>) });
    }
    result[index] = { ...current, items };
  }
  return result;
}

/** The collection URL patterns the site stores, which turn a reference into its own route. */
async function patternsOf(siteId: string, key: SigningJwk): Promise<Map<string, string>> {
  const listed = await siteApi<{ items?: { slug?: string; urlPattern?: string | null }[] }>(siteId, key, "/_emdash/api/schema/collections");
  const patterns = new Map<string, string>();
  for (const collection of listed.items ?? []) {
    if (collection.slug && collection.urlPattern) patterns.set(collection.slug, collection.urlPattern);
  }
  return patterns;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A connected site's review content: a valid, empty snapshot.
 *
 * A connected site (a repository this platform builds, with a CMS it does not host) has no EmDash
 * API to read, so there is no live content to freeze — but there is still a repository, and its
 * review renders source only. Asking for a webmaster token here would refuse a review that has
 * everything it needs; the front asks for settings, menus and entries and gets an empty, honest
 * answer beside the site's own title. A site with no repository is refused before this.
 */
function connectedBody(site: SiteRow): ReviewContentBody {
  return { settings: { title: site.name ?? "" }, menus: {}, entries: {} };
}

/**
 * The review's content, read from the live site through the existing authenticated reads.
 *
 * A site the workspace cannot render has no review content to write, so it is refused in one
 * sentence rather than written as an empty document. A connected site whose CMS this platform does
 * not host is not that case: it renders source only and gets the valid empty snapshot above.
 */
export async function buildReviewContent(
  database: D1Database,
  site: SiteRow,
  options: { calls?: readonly HeldCall[]; gateway?: DraftGateway; menusLocale?: string } = {},
): Promise<ReviewContent> {
  if (!site.code_repo) throw new Error("This site has no repository, so its content cannot be frozen for a review.");
  const calls = options.calls ?? [];
  for (const call of calls) {
    if (call.tool !== "publish_draft" && call.tool !== "menu_set_items" && call.tool !== "menu_update") {
      throw new Error(
        `This change includes a "${String(call.tool)}" operation that this preview cannot show, so the review cannot be prepared.`,
      );
    }
  }
  /* The connector decides, not the token: a connected repository must never need an EmDash
     credential it does not have, and a hosted site without a token still has content nobody can
     read, which is a refusal rather than an empty review. */
  if (site.provider !== "emdash") {
    /* A connected non-EmDash site renders source only; it cannot represent held CMS operations in
       its body, so it keeps source-only reviews only when there are no held calls. */
    if (calls.length) {
      throw new Error(
        "This site is connected rather than hosted, so its preview is source-only and cannot show this change's content operations. The review cannot be prepared.",
      );
    }
    const body = connectedBody(site);
    return { contract: REVIEW_CONTENT_CONTRACT, digest: await sha256(canonicalJson(body)), body };
  }
  const token = await siteMcpToken(database, site.id);
  if (!token) throw new Error("This site has no webmaster token, so its content cannot be frozen for a review.");
  const key = await signingJwk();
  const [live, menus, patterns] = await Promise.all([
    readLive(site, key, token, REVIEW_COLLECTIONS),
    readMenus(site, token, options.menusLocale),
    patternsOf(site.id, key),
  ]);
  const entries = calls.length
    ? await proposedEntries(database, site, live, calls, options.gateway ?? defaultDraftGateway)
    : publishedEntries(live);
  const proposed = calls.length ? proposedMenus(menus, calls) : menus;

  /* What may be in the body is decided here (published entries only, plus the held calls this
     review is for, and a menu link only to one of them); how the body is assembled is the shared
     builder's, so this file and the parity script cannot disagree about it. */
  const body = buildBody({ settings: live.settings, menus: proposed, entries, patterns });
  const digest = await sha256(canonicalJson(body));
  return { contract: REVIEW_CONTENT_CONTRACT, digest, body };
}
