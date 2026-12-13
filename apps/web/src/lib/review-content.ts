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
 * then a review must not show one, because the press that publishes it does not. That rule lives
 * here, where the site is read: `./review-body.ts` is handed the entries this file has already
 * chosen as published and has no status logic of its own.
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
  type ReviewBodyEntry,
  type ReviewContentBody,
  type ReviewMenuItem,
  type ReviewMenu,
} from "./review-body";
import { readLive, readMenus, signingJwk, type SnapshotFile } from "./snapshots";
import { siteMcpToken, type SiteRow } from "./sites";
import { readSiteAgent, readReviewContent, workspaceCall } from "./site-agent-api";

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

  /* What may be in the body is decided here (published entries only, and a menu link only to one
     of them); how the body is assembled is the shared builder's, so this file and the parity script
     cannot disagree about it. */
  const body = buildBody({ settings: live.settings, menus, entries: publishedEntries(live), patterns });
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
