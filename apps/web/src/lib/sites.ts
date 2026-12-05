/**
 * Hosted sites from the app: create one, follow its creation, open its editor.
 *
 * Creation runs after the response (waitUntil) and records each finished step on the row,
 * so the page can show progress and a failure can be retried. Retrying deletes whatever
 * the failed attempt left and starts again under the same id.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import {
  cloudflare,
  createSite,
  deleteSite,
  openRelease,
  r2BindingStore,
  siteNames,
  signInCode,
  type SigningJwk,
} from "@platform/sites";

import { emailOf } from "./accounts";
import type { D1Database } from "./d1";
import { db, first, nowIso } from "./db";
import { requireSetting } from "./env";
import type { Session } from "./session";

export type SiteRow = {
  id: string;
  customer_id: string;
  url: string;
  status: "creating" | "ready" | "failed";
  step: string | null;
  error: string | null;
  release: string | null;
  brief: string | null;
  brief_used_at: string | null;
  updated_at: string;
};

/** A creation that has not moved for this long was cut off (waitUntil ends 30 s after the response). */
const STALE_MS = 90_000;

export const STEP_WORDS: Record<string, string> = {
  start: "Getting started",
  database: "Made your database",
  bucket: "Made your photo storage",
  assets: "Uploaded the design",
  worker: "Put your site online",
  "first request": "Your site answered",
  setup: "Added your first pages",
  "sign in": "Signed you in",
  "mcp token": "Connected your webmaster",
};

export async function readSite(database: D1Database, customerId: string): Promise<SiteRow | null> {
  const row = await first<SiteRow>(
    database
      .prepare("SELECT id, customer_id, url, status, step, error, release, brief, brief_used_at, updated_at FROM sites WHERE customer_id = ?1 ORDER BY created_at DESC LIMIT 1")
      .bind(customerId),
  );
  if (row?.status === "creating" && Date.now() - Date.parse(row.updated_at) > STALE_MS) {
    return { ...row, status: "failed", error: `Stopped after: ${STEP_WORDS[row.step ?? "start"] ?? row.step}` };
  }
  return row;
}

function siteIdFor(customerId: string): string {
  const slug = customerId.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return slug.length >= 3 ? slug : `site-${slug || "x"}`;
}

async function signingJwk(): Promise<SigningJwk> {
  return JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
}

async function account() {
  return { accountId: await requireSetting("CLOUDFLARE_ACCOUNT_ID"), apiToken: await requireSetting("CLOUDFLARE_SITES_TOKEN") };
}

// --- MCP token at rest -------------------------------------------------------------------

async function tokenKey(): Promise<CryptoKey> {
  const raw = Uint8Array.from(atob(await requireSetting("SITE_TOKEN_KEY")), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function seal(value: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await tokenKey(), new TextEncoder().encode(value)));
  return `${btoa(String.fromCharCode(...iv))}.${btoa(String.fromCharCode(...sealed))}`;
}

export async function siteMcpToken(database: D1Database, siteId: string): Promise<string | null> {
  const row = await first<{ mcp_token: string | null }>(database.prepare("SELECT mcp_token FROM sites WHERE id = ?1").bind(siteId));
  if (!row?.mcp_token) return null;
  const [iv, sealed] = row.mcp_token.split(".").map((part) => Uint8Array.from(atob(part), (c) => c.charCodeAt(0)));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv! }, await tokenKey(), sealed!));
}

// --- Create ----------------------------------------------------------------------------

export async function startSiteCreation(customerId: string, title: string, brief: string | null): Promise<void> {
  const database = await db();
  const existing = await readSite(database, customerId);
  if (existing && existing.status !== "failed") return;
  const siteId = existing?.id ?? siteIdFor(customerId);
  const { url } = siteNames(siteId);
  await database
    .prepare(
      `INSERT INTO sites (id, customer_id, url, status, step, error, brief, brief_used_at, updated_at) VALUES (?1, ?2, ?3, 'creating', 'start', NULL, ?5, NULL, ?4)
       ON CONFLICT(id) DO UPDATE SET status = 'creating', step = 'start', error = NULL, brief = COALESCE(excluded.brief, sites.brief), brief_used_at = NULL, updated_at = excluded.updated_at`,
    )
    .bind(siteId, customerId, url, nowIso(), brief)
    .run();

  const { ctx, env } = await getCloudflareContext({ async: true });
  const releases = (env as unknown as { SITE_RELEASES?: Parameters<typeof r2BindingStore>[0] }).SITE_RELEASES;
  ctx.waitUntil(
    (async () => {
      const setStep = (step: string) =>
        database.prepare("UPDATE sites SET step = ?2, updated_at = ?3 WHERE id = ?1").bind(siteId, step, nowIso()).run();
      try {
        if (!releases) throw new Error("The SITE_RELEASES binding is missing");
        const cf = cloudflare(await account());
        if (existing) await deleteSite(cf, siteId);
        const release = await openRelease(r2BindingStore(releases));
        const site = await createSite(cf, release, {
          siteId,
          title,
          signingJwk: await signingJwk(),
          log: ({ step, ms }) => {
            if (ms && STEP_WORDS[step]) void setStep(step);
          },
        });
        await database
          .prepare("UPDATE sites SET status = 'ready', step = 'mcp token', release = ?2, database_id = ?3, mcp_token = ?4, updated_at = ?5 WHERE id = ?1")
          .bind(siteId, release.manifest.version, site.databaseId, site.mcpToken ? await seal(site.mcpToken) : null, nowIso())
          .run();
      } catch (error) {
        console.error("[sites] creation failed", siteId, error);
        await database
          .prepare("UPDATE sites SET status = 'failed', error = ?2, updated_at = ?3 WHERE id = ?1")
          .bind(siteId, String(error instanceof Error ? error.message : error).slice(0, 500), nowIso())
          .run();
      }
    })(),
  );
}

// --- Open the editor -------------------------------------------------------------------

/** Who the site's admin sees: the operator, or the customer's member by their email (Clerk). */
async function identityFor(session: Session) {
  if (session.role === "operator") return { email: "operator@weareheadless.com", name: "weareheadless", role: 50 };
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
