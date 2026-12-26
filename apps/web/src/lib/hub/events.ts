/**
 * The hub's event handler.
 *
 * The engine stores a form submission on the site, then notifies the hub with only two ids:
 * the site and the stored entry. The hub trusts nothing else in the body: it reads the entry
 * back from that site's own API with the platform token, so a forged call can only make a real
 * stored message be read again. It then runs the built-in rule for the event and delivers.
 *
 * There is no event token by design: the hub re-reads the stored submission from the site, so
 * a forged call can only make a real stored message be read again. Idempotency uses the unique
 * `hub_runs` key (site, event, ref, ability), with bounded retries.
 */
import { siteApi, type SigningJwk } from "@platform/sites";

import { db, first, nowIso } from "../db";
import type { D1Database } from "../d1";
import { requireSetting } from "../env";
import type { MailMessage } from "./abilities";
import { cloudflareEmail } from "./connectors/cloudflare-email";
import { forwardToAddress, safeRecipientsForSite } from "../site-mail-forwarding";
import { ownerEmails } from "./recipients";
import { ruleFor, type Submission } from "./rules";

/** The one event v1 carries. The body has only the two ids; the type is the endpoint's own. */
export const FORM_SUBMITTED = "form.submitted";
const COLLECTION = "submissions";

export type HubEvent = { v: 1; site: string; submission: string };

/** Nothing in the body is trusted but the two ids; everything else must be the right shape. */
export function parseHubEvent(input: unknown): HubEvent {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("the body must be an object");
  const body = input as Record<string, unknown>;
  if (body.v !== 1) throw new Error("unsupported event version");
  if (typeof body.site !== "string" || !body.site) throw new Error("site is required");
  if (typeof body.submission !== "string" || !body.submission) throw new Error("submission is required");
  return { v: 1, site: body.site, submission: body.submission };
}

export type HubResult = {
  ok: boolean;
  duplicate?: boolean;
  runId?: string;
  status?: "sent" | "failed" | "skipped";
  error?: string;
};

/** What `runHubEvent` needs from outside itself; the defaults are the real implementations. */
export type HubDeps = {
  readSubmission: (siteId: string, submissionId: string) => Promise<Submission | null>;
  ownerEmails: (customerId: string) => Promise<string[]>;
  /** Fallback when the customer has no Clerk organisation admins: the site's forward-to owner address. */
  forwardToRecipient?: (siteId: string) => Promise<string | null>;
  /** Removes recipients that would route back into a legacy inbox Worker on the site's own domain. */
  safeRecipients?: (siteId: string, recipients: string[]) => Promise<string[]>;
  deliver: (message: MailMessage) => Promise<{ messageId: string }>;
};

export const MAX_ATTEMPTS = 3;
export const STALE_QUEUED_MS = 15 * 60_000;

/** Insert a run or reclaim a failed/stale run; null means duplicate or exhausted. */
export async function claim(
  database: D1Database,
  key: { siteId: string; eventType: string; ref: string; ability: string },
  now = Date.now(),
): Promise<string | null> {
  const id = crypto.randomUUID();
  const timestamp = new Date(now).toISOString();
  const result = await database
    .prepare(
      `INSERT INTO hub_runs (id, site_id, event_type, ref, ability, status, attempts, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 'queued', 1, ?6, ?6)
       ON CONFLICT (site_id, event_type, ref, ability) DO NOTHING`,
    )
    .bind(id, key.siteId, key.eventType, key.ref, key.ability, timestamp)
    .run();
  if ((result.meta?.changes ?? 0) > 0) return id;
  const existing = await first<{ id: string; status: string; attempts: number; updated_at: string }>(
    database.prepare(
      `SELECT id, status, attempts, updated_at FROM hub_runs
        WHERE site_id = ?1 AND event_type = ?2 AND ref = ?3 AND ability = ?4`,
    ).bind(key.siteId, key.eventType, key.ref, key.ability),
  );
  if (!existing) return null;
  const reclaimed = await database.prepare(
    `UPDATE hub_runs SET status='queued', attempts=attempts+1, error=NULL, updated_at=?2
      WHERE id=?1 AND attempts < 3
        AND (status='failed' OR (status='queued' AND updated_at < ?3))`,
  ).bind(existing.id, timestamp, new Date(now - STALE_QUEUED_MS).toISOString()).run();
  return (reclaimed.meta?.changes ?? 0) > 0 ? existing.id : null;
}

async function finishRun(database: D1Database, id: string, status: "sent" | "failed" | "skipped", error: string | null): Promise<void> {
  if (status === "failed") {
    const row = await first<{ site_id: string; ref: string; ability: string; attempts: number }>(
      database.prepare("SELECT site_id, ref, ability, attempts FROM hub_runs WHERE id = ?1").bind(id),
    );
    if (row?.attempts === MAX_ATTEMPTS) console.error("[hub] gave up", row.site_id, row.ref, row.ability);
  }
  await database.prepare("UPDATE hub_runs SET status = ?2, error = ?3, updated_at = ?4 WHERE id = ?1").bind(id, status, error, nowIso()).run();
}

/** Read the stored submission back from the site's own API, with the platform token. */
async function readSubmission(siteId: string, submissionId: string): Promise<Submission | null> {
  const key = JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
  const got = await siteApi<{ item?: { data?: Record<string, unknown> } }>(
    siteId,
    key,
    `/_emdash/api/content/${COLLECTION}/${encodeURIComponent(submissionId)}`,
  );
  const data = got.item?.data;
  if (!data) return null;
  let fields: Record<string, string> = {};
  try {
    const parsed = JSON.parse(String(data.fields ?? "{}")) as Record<string, unknown>;
    fields = Object.fromEntries(Object.entries(parsed).map(([name, value]) => [name, String(value)]));
  } catch {
    fields = {};
  }
  return {
    id: submissionId,
    form: String(data.form ?? ""),
    page: String(data.page ?? ""),
    name: String(data.name ?? ""),
    email: String(data.email ?? ""),
    message: String(data.message ?? ""),
    fields,
  };
}

export const DEFAULT_DEPS: HubDeps = {
  readSubmission,
  ownerEmails,
  forwardToRecipient: async (siteId) => {
    try {
      return await forwardToAddress(await db(), siteId);
    } catch (error) {
      console.error("[hub] forward-to lookup failed", siteId, error instanceof Error ? error.message : error);
      return null;
    }
  },
  safeRecipients: safeRecipientsForSite,
  deliver: (message) => cloudflareEmail.deliver(message),
};

/** The whole pipeline for one event, with the database and side effects passed in (for tests). */
export async function runHubEvent(database: D1Database, event: HubEvent, deps: HubDeps = DEFAULT_DEPS): Promise<HubResult> {
  const site = await first<{ id: string; customer_id: string }>(
    database.prepare("SELECT id, customer_id FROM sites WHERE id = ?1").bind(event.site),
  );
  if (!site) return { ok: false, error: `unknown site: ${event.site}` };

  const rule = ruleFor(FORM_SUBMITTED, "mail.deliver");
  if (!rule) return { ok: false, error: `no rule for ${FORM_SUBMITTED}` };

  const key = { siteId: site.id, eventType: FORM_SUBMITTED, ref: event.submission, ability: rule.ability };
  const runId = await claim(database, key);
  if (!runId) return { ok: true, duplicate: true };

  const ownerResult = await deliverHubRun(database, site, key, runId, deps);
  const ackRule = ruleFor(FORM_SUBMITTED, "mail.deliver:ack");
  if (ackRule) {
    try {
      const ackKey = { ...key, ability: ackRule.ability };
      const ackRunId = await claim(database, ackKey);
      if (ackRunId) await deliverHubRun(database, site, ackKey, ackRunId, deps);
    } catch {
      // The acknowledgement is best-effort and must not change the owner's delivery result.
    }
  }
  return ownerResult;
}

/** Complete delivery of one already-claimed run, including its terminal state. */
export async function deliverHubRun(
  database: D1Database,
  site: { id: string; customer_id: string },
  key: { siteId: string; eventType: string; ref: string; ability: string },
  runId: string,
  deps: HubDeps = DEFAULT_DEPS,
): Promise<HubResult> {
  try {
    const submission = await deps.readSubmission(site.id, key.ref);
    if (!submission) throw new Error("the submission was not found on the site");
    let owners = await deps.ownerEmails(site.customer_id);
    if (!owners.length && deps.forwardToRecipient) {
      const forwardTo = await deps.forwardToRecipient(site.id);
      if (forwardTo) owners = [forwardTo];
    }
    if (owners.length && deps.safeRecipients) owners = await deps.safeRecipients(site.id, owners);
    const customer = await first<{ name: string }>(database.prepare("SELECT name FROM customers WHERE id = ?1").bind(site.customer_id));
    const deliveryRule = ruleFor(key.eventType, key.ability);
    if (!deliveryRule) throw new Error(`no rule for ${key.eventType}`);
    if (key.ability === "mail.deliver" && !owners.length) throw new Error("the account has no verified owner email to deliver to");
    const decision = deliveryRule.recipients(submission, owners);
    if ("skip" in decision) {
      await finishRun(database, runId, "skipped", decision.skip);
      return { ok: true, runId, status: "skipped" };
    }
    let recipients = decision.to;
    if (key.ability === "mail.deliver:ack") {
      if (deps.safeRecipients) recipients = await deps.safeRecipients(site.id, recipients);
      if (!recipients.length) {
        await finishRun(database, runId, "skipped", "unsafe recipient");
        return { ok: true, runId, status: "skipped" };
      }
      const recent = await first<{ count: number }>(database.prepare(
        "SELECT COUNT(*) AS count FROM hub_runs WHERE site_id=?1 AND ability='mail.deliver:ack' AND status='sent' AND updated_at > ?2",
      ).bind(site.id, new Date(Date.now() - 60 * 60_000).toISOString()));
      if ((recent?.count ?? 0) >= 20) {
        await finishRun(database, runId, "skipped", "ack rate limit");
        return { ok: true, runId, status: "skipped" };
      }
    }
    const profile = await first<{ language: string | null }>(database.prepare(
      "SELECT language FROM business_profiles WHERE site_id=?1 LIMIT 1",
    ).bind(site.id));
    const customerProfile = profile ?? await first<{ language: string | null }>(database.prepare(
      "SELECT language FROM business_profiles WHERE customer_id=?1 ORDER BY created_at DESC LIMIT 1",
    ).bind(site.customer_id));
    const language = customerProfile?.language?.toLowerCase().startsWith("es") ? "es" : "en";
    const ability = deliveryRule.build({ siteId: site.id, siteTitle: customer?.name ?? site.id, submission, recipients, language });
    await deps.deliver(ability);
    await finishRun(database, runId, "sent", null);
    return { ok: true, runId, status: "sent" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await finishRun(database, runId, "failed", message.slice(0, 500));
    return { ok: false, runId, status: "failed", error: message };
  }
}

/** The route's entry point: the real database and the real side effects. */
export async function handleHubEvent(event: HubEvent): Promise<HubResult> {
  return runHubEvent(await db(), event);
}
