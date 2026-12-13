/**
 * The content one review renders.
 *
 * A workspace review is the site's own source, built and served by the site's own runtime. The
 * runtime has no engine and no database, so the content that document reads (settings, menus,
 * entries) is frozen beside it: the same JSON snapshot shape `front/src/kit/dev-content.ts`
 * answers `virtual:wh-review-content` from, written once per prepared revision.
 *
 * **Published content only.** This is not the merged read model: a draft, or a held edit waiting
 * for the owner's approval, is never in the body — it is exactly what a visitor can already see.
 * Held edits join the read model in slice 4, together with the review that applies them; until
 * then a review must not show one, because the press that publishes it does not.
 *
 * The body is deterministic — entries keep the API's own collection order, collections and menus
 * by name, menu items in their own order, no timestamps of its own, no request ids — so two reads
 * of unchanged content name one digest, and that digest is what binds the frozen content to the
 * revision that shows it. Determinism holds because that order is a function of the content, not
 * because anything is sorted here: the same published content is listed in the same order twice.
 * The digest is over `canonicalJson`, the runtime's own encoding (see there): any other encoding
 * is a review the runtime refuses.
 */
import { siteApi, type SigningJwk } from "@platform/sites";

import type { D1Database } from "./d1";

import { readLive, readMenus, signingJwk, type LiveMenu, type SnapshotEntry, type SnapshotFile } from "./snapshots";
import { siteMcpToken, type SiteRow } from "./sites";
import { readSiteAgent, readReviewContent, workspaceCall } from "./site-agent-api";

/** The contract the body is: the one `front/src/kit/dev-content.ts` reads. */
export const REVIEW_CONTENT_CONTRACT = "content-v1";

/** One menu as the front reads it: named, and its items in the order it stores them. */
export type ReviewMenuItem = {
  id: string;
  label: string;
  url: string;
  target?: string;
  titleAttr?: string;
  cssClasses?: string;
  children?: ReviewMenuItem[];
};
export type ReviewMenu = { name: string; label?: string; items: ReviewMenuItem[] };

/** The front's content, keyed the way it asks for it: a collection, then an entry's id. */
export type ReviewContentBody = {
  settings: Record<string, unknown>;
  menus: Record<string, ReviewMenu>;
  entries: Record<string, { id: string; data: Record<string, unknown> }[]>;
};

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

const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/**
 * One entry's `data`, carrying the two fields the frozen front resolves by.
 *
 * `front/src/kit/dev-content.ts` answers a detail route with
 * `entries.find((entry) => entry?.data?.slug === slug)`, so the slug has to be inside `data`: an
 * entry without one can never be reached in a review, however right its content is. That reader
 * also orders an `entries` read by `data.published_at`, so a list without it draws in the wrong
 * order. EmDash states both at the top level of the item; a value already in `data` is kept when
 * the item has none, and an item with neither stays without one — a missing slug is a fact about
 * that entry, and the parity gate is what reports it, never a value invented here.
 */
function entryData(entry: SnapshotEntry): Record<string, unknown> {
  const data: Record<string, unknown> = { ...entry.data };
  const slug = textOf(entry.slug) ?? textOf(data.slug);
  if (slug) data.slug = slug;
  const publishedAt = textOf(entry.publishedAt) ?? textOf(data.published_at);
  if (publishedAt) data.published_at = publishedAt;
  return data;
}

/**
 * The body, from the site's published content as `readLive` read it.
 *
 * A draft entry carries no live data, and one with a pending draft revision carries its live data
 * separately (`liveData`); `readLive` has already chosen the published version, and anything it
 * could not read as published was refused there rather than guessed here.
 */
function entriesOf(live: SnapshotFile): ReviewContentBody["entries"] {
  const byCollection = new Map<string, { id: string; data: Record<string, unknown> }[]>();
  for (const entry of live.entries) {
    if (entry.status !== "published" || !entry.data) continue;
    const list = byCollection.get(entry.collection) ?? [];
    list.push({ id: entry.id, data: entryData(entry) });
    byCollection.set(entry.collection, list);
  }
  const entries: ReviewContentBody["entries"] = {};
  // Collections are named, and each collection keeps the API's own listing order (published_at
  // desc): that is the order the engine's list page draws, and sorting by id would reverse it.
  for (const collection of [...byCollection.keys()].sort()) {
    entries[collection] = byCollection.get(collection) ?? [];
  }
  return entries;
}

/**
 * A menu item's link, in the shape the front draws (`{id,label,url,children}`), from the shape the
 * site stores (a custom URL, or a reference to an entry of a collection).
 *
 * The engine resolves a reference through the collection's own `url_pattern`, so this does too,
 * and never invents one: an item whose target is not published, whose collection has no pattern,
 * or whose pattern uses a token not filled here is left out (the engine drops it as well, because
 * a menu link to a route the site does not serve is worse than no link).
 */
function linkOf(item: Record<string, unknown>, slugs: Map<string, string>, patterns: Map<string, string>): string | null {
  if (item.type === "custom") return textOf(item.customUrl);
  const collection = textOf(item.referenceCollection);
  const id = textOf(item.referenceId);
  if (!collection || !id) return null;
  const slug = slugs.get(`${collection}:${id}`);
  const pattern = patterns.get(collection);
  if (!slug || !pattern) return null;
  const url = pattern.replaceAll("{slug}", encodeURIComponent(slug)).replaceAll("{id}", encodeURIComponent(id));
  // A token this cannot fill (`{year}` and the like) names a route it cannot know: no link, no guess.
  return url.includes("{") ? null : url;
}

/** One menu: its items as a tree, in stored order, with each item's link resolved. */
function menuOf(menu: LiveMenu, slugs: Map<string, string>, patterns: Map<string, string>): ReviewMenu | null {
  const children = new Map<string | null, Record<string, unknown>[]>();
  for (const item of menu.items) {
    const parent = textOf(item.parentId);
    children.set(parent, [...(children.get(parent) ?? []), item]);
  }
  const build = (parent: string | null): ReviewMenuItem[] =>
    (children.get(parent) ?? []).flatMap((item) => {
      const id = textOf(item.id);
      const url = linkOf(item, slugs, patterns);
      // An item with no id cannot be referenced and one with no link cannot be drawn: either way
      // it is not part of the document, and an item under it has no parent to hang from.
      if (!id || !url) return [];
      const kids = build(id);
      return [
        {
          id,
          label: textOf(item.label) ?? "",
          url,
          ...(textOf(item.target) ? { target: textOf(item.target)! } : {}),
          ...(textOf(item.titleAttr) ? { titleAttr: textOf(item.titleAttr)! } : {}),
          ...(textOf(item.cssClasses) ? { cssClasses: textOf(item.cssClasses)! } : {}),
          ...(kids.length ? { children: kids } : {}),
        },
      ];
    });
  const items = build(null);
  const label = textOf(menu.label);
  return { name: menu.name, ...(label ? { label } : {}), items };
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

/** Code point order, which is what the runtime's `sort_keys=True` sorts by. */
const byCodePoint = (a: string, b: string): number => {
  const left = [...a];
  const right = [...b];
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const difference = left[index]!.codePointAt(0)! - right[index]!.codePointAt(0)!;
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
};

/**
 * The one canonical encoding of the body, byte for byte what the workspace runtime re-encodes
 * before it verifies the digest (`revisions.review_json`):
 *
 *   json.dumps(content, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
 *
 * So: object keys sorted by code point at every level (inside arrays of objects too), no
 * whitespace between tokens, strings escaped only where JSON requires and non-ASCII left as raw
 * UTF-8, absent fields not emitted at all. A digest over any other encoding is a review the
 * runtime refuses, so this is the only encoder the digest may use.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Review content cannot carry a non-finite number.");
    return JSON.stringify(value);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort(byCodePoint);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  throw new Error(`Review content cannot carry a ${typeof value}.`);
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
export async function buildReviewContent(database: D1Database, site: SiteRow): Promise<ReviewContent> {
  if (!site.code_repo) throw new Error("This site has no repository, so its content cannot be frozen for a review.");
  /* The connector decides, not the token: a connected repository must never need an EmDash
     credential it does not have, and a hosted site without a token still has content nobody can
     read, which is a refusal rather than an empty review. */
  if (site.provider !== "emdash") {
    const body = connectedBody(site);
    return { contract: REVIEW_CONTENT_CONTRACT, digest: await sha256(canonicalJson(body)), body };
  }
  const token = await siteMcpToken(database, site.id);
  if (!token) throw new Error("This site has no webmaster token, so its content cannot be frozen for a review.");
  const key = await signingJwk();
  const [live, menus, patterns] = await Promise.all([
    readLive(site, key, token, REVIEW_COLLECTIONS),
    readMenus(site, token),
    patternsOf(site.id, key),
  ]);

  const entries = entriesOf(live);
  const slugs = new Map<string, string>();
  for (const entry of live.entries) {
    // Only what the review itself carries can be a link target: a draft has no route a visitor
    // can follow, so an item pointing at one is dropped rather than pointed at a 404.
    if (entry.status !== "published" || !entry.data) continue;
    const slug = entry.slug ?? textOf(entry.data.slug);
    if (slug) slugs.set(`${entry.collection}:${entry.id}`, slug);
  }
  /* Menus are keyed by name, the way the front asks for one. A site that publishes two locales of
     one menu names a different document for each request, and the snapshot has one slot: the
     later locale in a fixed order wins, so the same site always produces the same body. */
  const bodyMenus: ReviewContentBody["menus"] = {};
  for (const menu of [...menus].sort((a, b) => a.name.localeCompare(b.name) || (a.locale ?? "").localeCompare(b.locale ?? ""))) {
    const built = menuOf(menu, slugs, patterns);
    if (built) bodyMenus[menu.name] = built;
  }

  const body: ReviewContentBody = { settings: live.settings, menus: bodyMenus, entries };
  const digest = await sha256(canonicalJson(body));
  return { contract: REVIEW_CONTENT_CONTRACT, digest, body };
}

/**
 * Freeze this revision's content in the workspace that renders it, and answer with the digest and
 * the size the workspace was handed.
 *
 * The revision identity is the workspace's own name for what it built, so this is the one write
 * that ties a document to the content it shows. A refusal is an error and never a quiet success:
 * the caller reports it, because the alternative is the owner looking at the previous review while
 * believing it is this one.
 */
export async function writeReviewContent(
  database: D1Database,
  site: SiteRow,
  identity: string,
): Promise<{ digest: string; bytes: number }> {
  const agent = await readSiteAgent(database, site.id);
  if (!agent) throw new Error("This site has no workspace, so there is nowhere to freeze its review content.");
  const { digest, body } = await buildReviewContent(database, site);
  const payload = JSON.stringify({ digest, content: body });
  const answered = await workspaceCall(`${agent.baseUrl}/revision/${encodeURIComponent(identity)}/review-content`, agent.token, {
    method: "POST",
    body: { digest, content: body },
    timeout: 30_000,
  });
  if (!answered.ok) {
    const said = await answered.text().catch(() => "");
    throw new Error(
      `The workspace would not take this review's content (${answered.status})${said ? `: ${said.slice(0, 200)}` : ""}`,
    );
  }
  return { digest, bytes: new TextEncoder().encode(payload).length };
}

/**
 * The revision's content, frozen exactly once: what the workspace already holds, or what is built
 * and written now when it holds nothing.
 *
 * The cheap question comes first on purpose — asking the workspace what digest it has for an
 * identity is one small GET, while a freeze is a read of the whole live site (every published entry
 * of seven collections, both menus, the schema). Every draw of a revision passes through here, and
 * a revision's content does not usually change once prepared, so re-freezing on each draw paid the
 * full read to write bytes the runtime already had.
 *
 * `expectedDigest` is the content this review is about, when the caller has one. A revision's
 * source identity does not move when only its content changed, so a frozen snapshot whose digest is
 * not the expected one is another review's content under this revision's name: it is rebuilt and
 * rewritten rather than drawn.
 */
export async function ensureReviewContent(
  database: D1Database,
  site: SiteRow,
  identity: string,
  expectedDigest: string | null = null,
): Promise<{ digest: string; bytes: number }> {
  const agent = await readSiteAgent(database, site.id);
  if (!agent) throw new Error("This site has no workspace, so there is nowhere to freeze its review content.");
  const frozen = await readReviewContent(agent, identity);
  // A digest is what binds the content to the revision; content the workspace cannot name a digest
  // for is not content this review can claim, so it is built rather than trusted.
  if (frozen?.digest && (!expectedDigest || frozen.digest === expectedDigest)) return { digest: frozen.digest, bytes: frozen.bytes };
  return writeReviewContent(database, site, identity);
}

/**
 * The digest the workspace already holds for this revision, without building or writing one.
 *
 * The frame URL and its client-side key carry this digest so a browser cannot reuse bytes from
 * the previous review of the same source identity. A missing workspace or a refused read is `null`
 * here: the caller is building a URL, not claiming the content exists.
 */
export async function frozenReviewDigest(database: D1Database, site: SiteRow, identity: string): Promise<string | null> {
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  if (!agent) return null;
  const frozen = await readReviewContent(agent, identity).catch(() => null);
  return frozen?.digest ?? null;
}
