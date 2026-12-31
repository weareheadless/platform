/**
 * Hosted sites from the app: create one, follow its creation, open its editor.
 *
 * Creation is a request of its own (the Server Action the page that shows the site being made
 * calls) and records each finished step on the row, so the page can show progress and a failure
 * can be retried. Retrying deletes whatever the failed attempt left and starts again under the
 * same id.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import {
  cloudflare,
  createSite,
  deleteSite,
  mintMcpToken,
  openRelease,
  r2BindingStore,
  siteApi,
  siteNames,
  signInCode,
  type DesignManifest,
  type SigningJwk,
} from "@platform/sites";

import { emailOf } from "./accounts";
import { llmSession } from "./llm";
import { openSecretValue, sealSecretValue } from "./sealed-secrets";
import type { D1Database } from "./d1";
import { all, db, first, nowIso } from "./db";
import { requireSetting } from "./env";
import type { Session } from "./session";
import { freeSitesReached, siteIdFromName } from "./site-limits";
import { requestPlatformSiteProvisioning, requestSiteProvisioning } from "./tenant-provisioning";

export type SiteRow = {
  id: string;
  customer_id: string;
  /** The business name the owner typed when they made this site. */
  name: string | null;
  url: string;
  status: "creating" | "ready" | "failed";
  step: string | null;
  error: string | null;
  release: string | null;
  brief: string | null;
  brief_used_at: string | null;
  design: string | null;
  /** The creative direction chosen for this site (a kind, e.g. "cleaning-service"). */
  direction: string | null;
  /** The owner's own domain, when one is connected (see lib/domain.ts). */
  domain: string | null;
  domain_id: string | null;
  domain_status: "pending" | "active" | "failed" | null;
  /**
   * Which connector serves this site. 'emdash' is the CMS site this platform provisioned; 'wix'
   * is a site that already exists on Wix Headless and is reached through Wix's own APIs; 'worker'
   * is a site hosted on its own Cloudflare Worker (no CMS). Hosting (`hosting`) says where the
   * site runs; provider says which connector, if any, serves it.
   */
  provider: "emdash" | "wix" | "worker";
  /** Where this site is hosted (a site property, never a tenant flag). */
  hosting?: "platform" | "wix" | "worker";
  /** The provider's own site id (a Wix metaSiteId), when it is not ours. */
  external_ref: string | null;
  /**
   * The repository that builds this site's pages (`owner/name`), when the platform has it. It is
   * the tenant's identity, like its Worker or domain: the assistant reads the source through it
   * (lib/site-code.ts) so a layout question is answered from the file, not from memory.
   */
  code_repo: string | null;
  updated_at: string;
};

/**
 * A creation that has not moved for this long was cut off. The longest single step waits on the
 * site itself (a minute for its first request); the rest are seconds, so five minutes means the
 * request died and the owner should be offered a retry.
 */
const STALE_MS = 5 * 60_000;

export const STEP_WORDS: Record<string, string> = {
  start: "Getting started",
  queued: "Getting started",
  again: "Starting again",
  database: "Made your database",
  bucket: "Made your photo storage",
  assets: "Uploaded the design",
  worker: "Put your site online",
  "first request": "Your site answered",
  setup: "Added your first pages",
  "sign in": "Signed you in",
  "mcp token": "Connected your webmaster",
  design: "Put on your design",
};

// --- Designs ---------------------------------------------------------------------------

let designsCache: { at: number; designs: Record<string, DesignManifest> } | null = null;

/** The designs the current template release offers (read from its manifest, cached a minute). */
export async function readDesigns(): Promise<Record<string, DesignManifest>> {
  if (designsCache && Date.now() - designsCache.at < 60_000) return designsCache.designs;
  const { env } = await getCloudflareContext({ async: true });
  const releases = (env as unknown as { SITE_RELEASES?: Parameters<typeof r2BindingStore>[0] }).SITE_RELEASES;
  if (!releases) return {};
  const release = await openRelease(r2BindingStore(releases));
  designsCache = { at: Date.now(), designs: release.manifest.designs ?? {} };
  return designsCache.designs;
}

const SITE_COLUMNS = "id, customer_id, name, url, status, step, error, release, brief, brief_used_at, design, direction, domain, domain_id, domain_status, provider, hosting, external_ref, code_repo, updated_at";

/** A creation that stopped moving is shown as failed rather than left "creating" forever. */
function stale(row: SiteRow | null): SiteRow | null {
  if (row?.status === "creating" && Date.now() - Date.parse(row.updated_at) > STALE_MS) {
    return { ...row, status: "failed", error: `Stopped after: ${STEP_WORDS[row.step ?? "start"] ?? row.step}` };
  }
  return row;
}

/** The account's most recent site. Used by the routers that send an account to its workspace. */
export async function readSite(database: D1Database, customerId: string): Promise<SiteRow | null> {
  return stale(
    await first<SiteRow>(
      database.prepare(`SELECT ${SITE_COLUMNS} FROM sites WHERE customer_id = ?1 ORDER BY created_at DESC LIMIT 1`).bind(customerId),
    ),
  );
}

/**
 * The site an idea is about: the account's site whose domain or platform address serves the
 * brief's page.
 *
 * The match is on the exact host, never on a path. It requires exactly one customer site:
 * a missing or unparseable page URL, or a host with zero or multiple matches, returns null.
 * Callers that want the account's newest site for a screen (and are not acting on behalf of a
 * named page) use `readSite` instead.
 */
export async function readSiteForPage(database: D1Database, customerId: string, pageUrl: string | null | undefined): Promise<SiteRow | null> {
  if (!pageUrl) return null;
  let host: string;
  try {
    const url = new URL(pageUrl);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
    host = url.host.toLowerCase();
  } catch {
    return null;
  }
  if (!host) return null;
  const sites = await database
    .prepare(`SELECT ${SITE_COLUMNS} FROM sites WHERE customer_id = ?1`)
    .bind(customerId)
    .all<SiteRow>();
  const matches = (sites.results ?? []).filter((site) => {
    for (const candidate of [site.domain, site.url]) {
      if (!candidate) continue;
      try {
        const url = new URL(candidate.includes("://") ? candidate : `https://${candidate}`);
        if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && url.host.toLowerCase() === host) return true;
      } catch {
        /* a malformed value is not a match */
      }
    }
    return false;
  });
  return matches.length === 1 ? stale(matches[0]!) : null;
}

/** A review can outlast a domain change, a transfer or a second host match. */
export async function reviewedDestination(database: D1Database, site: SiteRow, pageUrl: string | null | undefined): Promise<SiteRow | null> {
  const current = await readSiteForPage(database, site.customer_id, pageUrl);
  return current?.id === site.id && current.status === "ready" && current.url === site.url && current.domain === site.domain
    ? current
    : null;
}

/** One site by its id. */
export async function readSiteById(database: D1Database, siteId: string): Promise<SiteRow | null> {
  return stale(await first<SiteRow>(database.prepare(`SELECT ${SITE_COLUMNS} FROM sites WHERE id = ?1`).bind(siteId)));
}

/**
 * One site, only when it belongs to this account. Every screen and action that acts on a site goes
 * through here: a site id from the URL is never trusted on its own.
 */
export async function readSiteForCustomer(database: D1Database, customerId: string, siteId: string): Promise<SiteRow | null> {
  const site = await readSiteById(database, siteId);
  return site && site.customer_id === customerId ? site : null;
}

export type SwitcherSite = {
  id: string;
  customer_id: string;
  customer_name: string;
  name: string | null;
  url: string;
  status: string;
  domain: string | null;
};

/** The sites the switcher offers: this account's, or every account's for the operator. */
export async function listSitesForSwitcher(database: D1Database, customerId: string | null): Promise<SwitcherSite[]> {
  return all<SwitcherSite>(
    database
      .prepare(
        `SELECT s.id, s.customer_id, c.name AS customer_name, s.name, s.url, s.status, s.domain
           FROM sites s JOIN customers c ON c.id = s.customer_id
          WHERE c.status != 'retired' AND (?1 IS NULL OR s.customer_id = ?1)
          ORDER BY c.name, s.created_at`,
      )
      .bind(customerId),
  );
}

/**
 * How many sites this account holds that carry no active plan. A plan is active when its
 * subscription row for the site says active or trialing. Failed creations do not count: they are
 * not usable sites, and a person should not be blocked by them.
 */
export async function freeSiteCount(database: D1Database, customerId: string): Promise<number> {
  const row = await first<{ n: number }>(
    database
      .prepare(
        `SELECT COUNT(*) AS n FROM sites s
          WHERE s.customer_id = ?1 AND s.status != 'failed'
            AND NOT EXISTS (SELECT 1 FROM subscriptions sub WHERE sub.site_id = s.id AND sub.status IN ('active','trialing'))`,
      )
      .bind(customerId),
  );
  return row?.n ?? 0;
}

/** Whether this account may make another free site (the operator always may). */
export async function mayCreateFreeSite(database: D1Database, customerId: string, operator: boolean): Promise<boolean> {
  return !freeSitesReached(await freeSiteCount(database, customerId), operator);
}

/** A site id for a new site: the business name's slug plus four hex, retried until it is free. */
export async function newSiteId(database: D1Database, name: string): Promise<string> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const id = siteIdFromName(name);
    const taken = await first<{ id: string }>(database.prepare("SELECT id FROM sites WHERE id = ?1").bind(id));
    if (!taken) return id;
  }
  throw new Error(`could not make a unique address for "${name}"`);
}

async function signingJwk(): Promise<SigningJwk> {
  return JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
}

/**
 * A site is indexable once its first build has finished (platform rule). New sites start in
 * staging — noindex — so an unfinished or sample-pages site is never indexed; the first build
 * clears it through the site's own settings API.
 */
export async function setIndexable(siteId: string, indexable = true): Promise<void> {
  await siteApi(siteId, await signingJwk(), "/_emdash/api/settings", { method: "POST", body: JSON.stringify({ staging: !indexable }) });
}

export async function sitesCloudflare() {
  return cloudflare(await account());
}

async function account() {
  return { accountId: await requireSetting("CLOUDFLARE_ACCOUNT_ID"), apiToken: await requireSetting("CLOUDFLARE_SITES_TOKEN") };
}

// --- MCP token at rest -------------------------------------------------------------------

/**
 * The same seal for a connector credential (a Wix client secret). One key, one format, so a
 * second provider adds no second way of keeping a secret at rest. The dual-key rotation
 * (old classic `SITE_TOKEN_KEY` + new store binding) lives in `sealed-secrets.ts`.
 */
export const sealSecret = sealSecretValue;
export const openSecret = openSecretValue;
const seal = sealSecretValue;
const decryptMcpToken = openSecretValue;

/**
 * The site's MCP token, decrypted. A site whose row has no token (one created outside the app,
 * whose minted token was never stored) gets one minted and sealed on first read; the UPDATE is
 * guarded on `mcp_token IS NULL`, so concurrent callers mint once and the losers re-read the
 * winner's value.
 */
export async function siteMcpToken(database: D1Database, siteId: string): Promise<string | null> {
  const row = await first<{ mcp_token: string | null; provider: string }>(database.prepare("SELECT mcp_token, provider FROM sites WHERE id = ?1").bind(siteId));
  if (!row) return null;
  // A site we did not provision has no MCP endpoint to mint a token for; its connector holds
  // the credential instead (lib/site-connector.ts).
  if (row.provider !== "emdash") return null;
  if (row.mcp_token) return decryptMcpToken(row.mcp_token);
  try {
    const token = await mintMcpToken(siteId, await signingJwk(), siteNames(siteId).url);
    await database.prepare("UPDATE sites SET mcp_token = ?2 WHERE id = ?1 AND mcp_token IS NULL").bind(siteId, await seal(token)).run();
  } catch (error) {
    console.error("[sites] mcp token mint", siteId, error);
    return null;
  }
  const stored = await first<{ mcp_token: string | null }>(database.prepare("SELECT mcp_token FROM sites WHERE id = ?1").bind(siteId));
  return stored?.mcp_token ? decryptMcpToken(stored.mcp_token) : null;
}

// --- Create ----------------------------------------------------------------------------

/**
 * What a direction is for, in one line: the heading its author gave it and the first sentence
 * of the paragraph under it ("A restaurant or café lives and dies on appetite: …"). The picker
 * reads this, not the file name, so it can tell a trades direction from a restaurant one.
 */
function directionGist(text: string): string {
  const lines = text.split("\n").map((line) => line.trim());
  const heading = (lines.find((line) => line.startsWith("#")) ?? "").replace(/^#+\s*/, "").replace(/\s*:\s*the creative direction\s*$/i, "").trim();
  const body = lines.filter((line) => line && !line.startsWith("#")).join(" ");
  // A first sentence, or the first clause if the sentence is long.
  const sentence = (body.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? body).trim();
  const short = sentence.length > 240 ? `${sentence.slice(0, 240).replace(/[,;:]?\s*\S*$/, "")}…` : sentence;
  return heading ? `${heading}. ${short}` : short;
}

/** The picker's own prompt: the designs, and what each of their directions is actually for. */
export function pickDesignPrompt(designs: Record<string, DesignManifest>): { system: string; user: (brief: string) => string } | null {
  if (!designs || !Object.keys(designs).length) return null;
  const options = Object.entries(designs).map(([id, d]) => {
    // A direction is a kind of business, and its name is a file name: the picker needs to know
    // what each one is for, or a bakery direction looks as good as a trades one.
    const directions = Object.entries(d.directions ?? {}).map(([kind, direction]) => `    - ${kind}: ${directionGist(direction.text)}`);
    return `- ${id}: ${d.name}. ${d.tagline} Suits: ${d.bestFor.join(", ")}.${d.ecommerce ? " Has a shop." : ""}${directions.length ? `\n  Directions:\n${directions.join("\n")}` : ""}`;
  });
  return {
    system:
      'You choose the design, and the creative direction within it, that best fit a business. Answer as JSON only: {"design":"<id>","direction":"<kind or null>"}. direction must be one of the kinds listed for that design, or null. Pick the direction by what the business does, not by the name of its file.',
    user: (brief) => `Designs:\n${options.join("\n")}\n\nThe business, in the owner's words:\n${brief}\n\nWhich design fits best? A business that sells products online needs a design with a shop.`,
  };
}

/**
 * "Choose for me": the model picks the design that suits the business, from each design's own
 * description. A judgement, so it is the model's; a reply that names no design leaves the
 * default look (no guess in code).
 *
 * The same call also picks the design's creative direction for this kind of business
 * (directions/<kind>.md), from the kinds that design offers. It is a second judgement from the
 * same answer: a kind that does not exist for the chosen design is ignored, and the design's
 * recipe alone then guides the writers.
 */
async function pickDesign(brief: string, designs: Record<string, DesignManifest>): Promise<{ design: string | null; direction: string | null }> {
  const prompt = pickDesignPrompt(designs);
  if (!prompt) return { design: null, direction: null };
  const complete = await llmSession();
  const answer = await complete<{ content: string | null }>({
    messages: [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user(brief) },
    ],
    // Small answer, and a call made while a site is being made: the ceiling stays tight so a long
    // think cannot hold the creation up (the pick is waited on for ten seconds at most).
    max_tokens: 1500,
  });
  const text = (answer.message.content ?? "").trim();
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  let said: { design?: unknown; direction?: unknown } = {};
  try {
    said = json ? (JSON.parse(json) as typeof said) : { design: text };
  } catch {
    said = { design: text };
  }
  const design = Object.keys(designs).find((id) => String(said.design ?? "").toLowerCase().includes(id)) ?? null;
  const kinds = design ? Object.keys(designs[design]!.directions ?? {}) : [];
  // Only the id's format is normalised ("cleaning service" → "cleaning-service"); a kind the
  // design does not offer stays null rather than being guessed at.
  const asId = (value: unknown) => String(value ?? "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const direction = kinds.find((kind) => kind === asId(said.direction)) ?? null;
  return { design, direction };
}

export async function startSiteCreation(customerId: string, siteId: string, title: string, brief: string | null, design: string | null = null): Promise<void> {
  await queueSiteCreation({ siteId, customerId, title, brief, design });
}

/** A promise with a ceiling: the fallback wins when the work takes longer than `ms`. */
function withFallback<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/**
 * Make a site again from its description, through the same steps as a new one: the old site is
 * deleted (its content kept in a snapshot first by the caller), the design and direction are
 * picked from the brief, and the caller runs the first build. Awaited.
 */
export async function rebuildSite(siteId: string, title: string): Promise<SiteRow> {
  const database = await db();
  const existing = await readSiteById(database, siteId);
  if (!existing?.brief) throw new Error("this site has no description to rebuild from");
  await database.prepare("UPDATE sites SET direction = NULL WHERE id = ?1").bind(siteId).run();
  const queued = await queueSiteCreation({ siteId, customerId: existing.customer_id, title, brief: existing.brief, design: "auto", rebuild: true });
  if (queued) await runSiteCreation(siteId);
  const site = await readSiteById(database, siteId);
  if (site?.status !== "ready") throw new Error(`rebuild failed: ${site?.error ?? "unknown"}`);
  // A rebuilt site is a finished site: indexable again (a rebuild may have re-created the row).
  await setIndexable(siteId).catch((error) => console.error("[sites] set indexable", siteId, error));
  return site;
}

type CreationInput = { siteId: string; customerId: string; title: string; brief: string | null; design: string | null; rebuild?: boolean };

/**
 * The row a creation works from. The id is chosen by the caller (a new site's generated id, or the
 * failed site being retried), so nothing here falls back to "the most recent site".
 *
 * The row is written before anything is provisioned, so the page can show the site and follow the
 * steps while the work happens. `step` says who still has to pick it up: "queued" for a first
 * attempt, "again" for a retry or a rebuild, which clears whatever the last attempt left behind.
 * Returns false when the site already exists and is not failed (a reload must not start it twice).
 */
async function queueSiteCreation(input: CreationInput): Promise<boolean> {
  const { siteId, customerId, title, brief, design, rebuild = false } = input;
  const database = await db();
  const existing = await readSiteById(database, siteId);
  if (existing && existing.status !== "failed" && !rebuild) return false;
  const step = existing ? "again" : "queued";
  const { url } = siteNames(siteId);
  await database
    .prepare(
      `INSERT INTO sites (id, customer_id, name, url, status, step, error, brief, brief_used_at, design, updated_at) VALUES (?1, ?2, ?3, ?4, 'creating', ?8, NULL, ?6, NULL, ?7, ?5)
       ON CONFLICT(id) DO UPDATE SET name = COALESCE(excluded.name, sites.name), status = 'creating', step = ?8, error = NULL, brief = COALESCE(excluded.brief, sites.brief), brief_used_at = NULL, design = COALESCE(excluded.design, sites.design), updated_at = excluded.updated_at`,
    )
    .bind(siteId, customerId, title, url, nowIso(), brief, design, step)
    .run();
  return true;
}

/**
 * Provision a queued site, here and now.
 *
 * The work is a request of its own — the Server Action the creating page calls — not something
 * left running after the response: the platform ends that background window about 30 seconds in,
 * and making a site (a database, a bucket, a Worker, its first request, setup, sign-in and the
 * design) takes longer than that whenever anything is slow. A Server Action lives as long as the
 * work does; a bare `fetch` from an effect does not (measured: cut at ~30 s, mid-creation).
 *
 * The claim is the row's `step`: only one request can move it out of "queued"/"again", so two tabs
 * (or a reload) cannot provision one site at the same time. A run that dies leaves its step behind;
 * the row then reads as failed after STALE_MS and the owner can try again.
 */
export async function runSiteCreation(siteId: string): Promise<boolean> {
  const database = await db();
  const site = await readSiteById(database, siteId);
  if (!site || site.status !== "creating") return false;
  const fresh = site.step === "queued";
  const claim = await database
    .prepare("UPDATE sites SET step = 'start', updated_at = ?2 WHERE id = ?1 AND status = 'creating' AND step IN ('queued', 'again')")
    .bind(siteId, nowIso())
    .run();
  if ((claim.meta?.changes ?? 0) === 0) return false;
  await provision(database, site, fresh);
  return true;
}

/** The steps themselves, from the row the caller wrote. */
async function provision(database: D1Database, site: SiteRow, fresh: boolean): Promise<void> {
  const siteId = site.id;
  const setStep = (step: string) =>
    database.prepare("UPDATE sites SET step = ?2, updated_at = ?3 WHERE id = ?1").bind(siteId, step, nowIso()).run();
  try {
    const { env } = await getCloudflareContext({ async: true });
    const releases = (env as unknown as { SITE_RELEASES?: Parameters<typeof r2BindingStore>[0] }).SITE_RELEASES;
    if (!releases) throw new Error("The SITE_RELEASES binding is missing");
    const cf = cloudflare(await account());
    // A retry or a rebuild makes the site again around whatever the last attempt left (its photos
    // are kept); a first attempt has nothing to delete.
    if (!fresh) await deleteSite(cf, siteId, { keepMedia: true });
    const release = await openRelease(r2BindingStore(releases));
    const design = site.design ?? "auto";
    // "auto": the model picks while the site is being made, so it costs no time.
    const picking =
      design === "auto" && site.brief && release.manifest.designs
        ? pickDesign(site.brief, release.manifest.designs).catch((error) => {
            console.error("[sites] design pick", error);
            return { design: null, direction: null };
          })
        : Promise.resolve({ design: design === "auto" ? null : design, direction: null });
    const created = await createSite(cf, release, {
      siteId,
      title: site.name ?? siteId,
      signingJwk: await signingJwk(),
      log: ({ step, ms }) => {
        if (ms && STEP_WORDS[step]) void setStep(step);
      },
    });
    // The chosen design is recorded on the site and written as code in its repository by the first
    // build's workspace turn (SITE-STANDARD rule 2): it is not applied as CMS theme/pages here.
    // A slow model still must not hold the site up: ten seconds, then the default look, and the
    // owner can pick a design later.
    const picked = await withFallback(picking, 10_000, { design: null, direction: null });
    const chosen = site.design !== "auto" ? site.design : picked.design;
    const direction = picked.direction && release.manifest.designs?.[chosen ?? ""]?.directions?.[picked.direction] ? picked.direction : null;
    if (direction) await database.prepare("UPDATE sites SET direction = ?2 WHERE id = ?1").bind(siteId, direction).run();
    if (chosen && release.manifest.designs?.[chosen] && chosen !== design) {
      await database.prepare("UPDATE sites SET design = ?2 WHERE id = ?1").bind(siteId, chosen).run();
    }
    await database
      .prepare("UPDATE sites SET status = 'ready', step = 'mcp token', release = ?2, database_id = ?3, mcp_token = ?4, updated_at = ?5 WHERE id = ?1")
      .bind(siteId, release.manifest.version, created.databaseId, created.mcpToken ? await seal(created.mcpToken) : null, nowIso())
      .run();
    // A ready site has a public URL: queue its CrawlSEO site step (and the project if needed).
    await requestSiteProvisioning(database, site.customer_id, siteId).catch((error) => {
      console.error("[sites] tenant provisioning hook", error instanceof Error ? error.message : error);
    });
    // A new platform site has its own repository and workspace row: queue those steps too.
    await requestPlatformSiteProvisioning(database, site.customer_id, siteId).catch((error) => {
      console.error("[sites] platform provisioning hook", error instanceof Error ? error.message : error);
    });
  } catch (error) {
    console.error("[sites] creation failed", siteId, error);
    await database
      .prepare("UPDATE sites SET status = 'failed', error = ?2, updated_at = ?3 WHERE id = ?1")
      .bind(siteId, String(error instanceof Error ? error.message : error).slice(0, 500), nowIso())
      .run();
  }
}

// --- Open the editor -------------------------------------------------------------------

/** Who the site's admin sees: the platform administrator as themselves, or the customer's member by their email (Clerk). */
async function identityFor(session: Session) {
  // An operator is the platform: every site's administrator, role 50, the same role the platform
  // identity gets at setup. A Clerk platform administrator is shown as themselves; the legacy
  // password operator has no Clerk identity and keeps the platform's own.
  if (session.role === "operator") {
    if (session.email) return { email: session.email, name: session.name ?? session.email, role: 50 };
    return { email: "operator@weareheadless.com", name: "weareheadless", role: 50 };
  }
  const email = (await emailOf(session.sub)) ?? `${session.sub}@users.weareheadless.com`;
  // An editor, not an administrator: the content manager then shows content only, no users,
  // plugins or settings (those are the platform's).
  return { email, name: email, role: 40 };
}

/** A sign-in link into the site's admin, made when the person clicks "Open the editor". */
export async function editorLink(siteId: string, session: Session): Promise<string> {
  // A one-time code valid for a minute; the site keeps its own 8-hour session after it.
  const token = await signInCode(await signingJwk(), siteId, await identityFor(session));
  return `${siteNames(siteId).url}/wh-sso?t=${encodeURIComponent(token)}`;
}

/** Claim the brief for the first build. True for exactly one caller. */
export async function claimBrief(database: D1Database, siteId: string): Promise<boolean> {
  const result = await database.prepare("UPDATE sites SET brief_used_at = ?2 WHERE id = ?1 AND brief IS NOT NULL AND brief_used_at IS NULL").bind(siteId, nowIso()).run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * The collections the template installs and any import, owner or assistant turn would write.
 * A site whose content is still exactly the installed template has no authored entry or
 * revision here: template rows are seeded with `authorId = null`, and every write by a person,
 * an import or an assistant records an author. A soft-deleted template row is still template
 * (`authorId = null`); a row deleted after somebody wrote it keeps that author.
 */
const TEMPLATE_COLLECTIONS = [
  "pages",
  "posts",
  "products",
  "faqs",
  "testimonials",
  "contact_forms",
  "collection_criteria",
  "site_settings",
  "theme",
  "code",
] as const;

/** Whether an author field on an entry or revision names somebody (template seeds leave it empty). */
function authored(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.some((item) => authored(item));
  if (value && typeof value === "object") return true;
  return false;
}

type ContentListResponse = { items?: { id?: unknown; authorId?: unknown }[]; nextCursor?: string; next_cursor?: string };
type RevisionListResponse = { items?: { authorId?: unknown; author?: unknown; editedBy?: unknown; edited_by?: unknown }[] };

/** Every page of one list endpoint, following the site's own cursor. */
async function listAllPages<T extends ContentListResponse>(siteId: string, jwk: SigningJwk, base: string, query: URLSearchParams): Promise<T["items"]> {
  const items: NonNullable<T["items"]> = [];
  let cursor: string | undefined;
  for (let page = 0; page < 50; page += 1) {
    const params = new URLSearchParams(query);
    if (cursor) params.set("cursor", cursor);
    const listed = await siteApi<T>(siteId, jwk, `${base}?${params.toString()}`);
    items.push(...(listed.items ?? []));
    cursor = listed.nextCursor ?? listed.next_cursor;
    if (!cursor) break;
  }
  return items;
}

/** True while a templated site has no authored entry or revision in any content collection. */
async function freshTemplateContent(siteId: string, jwk: SigningJwk): Promise<boolean> {
  for (const collection of TEMPLATE_COLLECTIONS) {
    try {
      const base = `/_emdash/api/content/${encodeURIComponent(collection)}`;
      const active = await listAllPages<ContentListResponse>(siteId, jwk, base, new URLSearchParams({ limit: "100", status: "all" }));
      const trashed = await listAllPages<ContentListResponse>(siteId, jwk, `${base}/trash`, new URLSearchParams({ limit: "100" }));
      for (const item of [...(active ?? []), ...(trashed ?? [])]) {
        if (authored(item.authorId)) return false;
        if (typeof item.id !== "string" || !item.id) return false;
        const revisions = await siteApi<RevisionListResponse>(
          siteId,
          jwk,
          `${base}/${encodeURIComponent(item.id)}/revisions?limit=100`,
        );
        for (const revision of revisions.items ?? []) {
          if (authored(revision.authorId) || authored(revision.author) || authored(revision.editedBy) || authored(revision.edited_by)) {
            return false;
          }
        }
      }
    } catch (error) {
      // The site standard removes pages/theme/code from the schema: a collection this site's
      // schema does not have answers 404 and has no authored entries to find. Any other failure
      // means the content could not be read, which is not proof of an untouched template.
      if ((error as { status?: unknown })?.status === 404) continue;
      console.error(`[sites] ${siteId} first-build eligibility could not read ${collection}`, error);
      return false;
    }
  }
  return true;
}

/**
 * Whether the first build may run for this site.
 *
 * The brief alone is not enough: a site imported from another platform, or one whose owner has
 * already edited it, keeps its intake brief with `brief_used_at` empty — that is how Astrid's
 * imported catalogue was rewritten by a first build the moment her workspace opened. The first
 * build rewrites every page, the look and the sample entries, so it is allowed only while the
 * site still holds exactly the template it was provisioned with.
 */
export async function firstBuildEligible(site: SiteRow): Promise<boolean> {
  if (site.provider !== "emdash" || site.status !== "ready") return false;
  if (!site.brief || !site.brief.trim() || site.brief_used_at) return false;
  try {
    return await freshTemplateContent(site.id, await signingJwk());
  } catch (error) {
    console.error(`[sites] ${site.id} first-build eligibility`, error);
    return false;
  }
}

/**
 * Claim the first build: eligibility checked first, then the one atomic claim. True for exactly
 * one caller, and false for a site that is not an untouched template site (the content check
 * fails after an import or any authored edit), or whose brief another caller already claimed.
 */
export async function claimFirstBuild(database: D1Database, site: SiteRow): Promise<boolean> {
  if (!(await firstBuildEligible(site))) return false;
  return claimBrief(database, site.id);
}

/**
 * Close the first build for a site once something else has populated or is about to populate
 * its content (an import). Sets the existing `brief_used_at` column, idempotently, so neither
 * the workspace trigger nor a queued first-build job can run over content that is not template.
 */
export async function closeFirstBuild(database: D1Database, siteId: string): Promise<boolean> {
  const result = await database
    .prepare("UPDATE sites SET brief_used_at = ?2 WHERE id = ?1 AND brief_used_at IS NULL")
    .bind(siteId, nowIso())
    .run();
  return (result.meta?.changes ?? 0) > 0;
}
