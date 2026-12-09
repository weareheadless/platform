"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { checkDomains, normalizeHostname } from "@platform/sites";

import { requireAccess } from "@/lib/auth";
import { checkoutUrl, isPaying, portalUrl, readSiteSubscription } from "@/lib/billing";
import { db, first, nowIso } from "@/lib/db";
import { domainCheckoutUrl, resumeDomainPurchase } from "@/lib/domain-purchase";
import { connectSiteDomain, disconnectSiteDomain, refreshSiteDomain } from "@/lib/domain";
import { deleteSiteForCustomer } from "@/lib/site-deletion";
import { editorLink, mayCreateFreeSite, newSiteId, readSiteForCustomer, sitesCloudflare, startSiteCreation, type SiteRow } from "@/lib/sites";
import { enqueueSiteJob } from "@/lib/site-jobs";
import { discardDraft, publishEntry, undoPublish } from "@/lib/site-publish";
import { restoreSnapshot, takeSnapshot } from "@/lib/snapshots";
import { readUndoPoint, revertWrites } from "@/lib/site-undo";
import { answerIfUnanswered, saveOwnerMessage } from "@/lib/webmaster";

const clean = (formData: FormData, name: string, max: number) => String(formData.get(name) ?? "").trim().slice(0, max);

/** The workspace of one site. Every action redirects back here, never to another site. */
const sitePath = (customerId: string, siteId: string) => `/c/${customerId}/site/${siteId}/edit`;

/**
 * The site named in the URL, only when it belongs to this account. Every action that acts on a
 * site goes through here, so a site id from a form is never trusted on its own and no action ever
 * falls back to "the most recent site".
 */
async function requireSite(customerId: string, siteId: string): Promise<SiteRow> {
  const site = await readSiteForCustomer(await db(), customerId, siteId);
  if (!site) redirect(`/c/${customerId}/opportunities`);
  return site;
}

export async function createSiteAction(customerId: string, formData: FormData): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const customer = await first<{ name: string }>(database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId));
  if (!customer) redirect("/");
  const name = clean(formData, "name", 120) || customer.name;
  // Up to three free sites per account; a site with a plan does not count. The operator is exempt.
  if (!(await mayCreateFreeSite(database, customerId, session.role === "operator"))) {
    redirect(`/c/${customerId}/site/new?notice=free-limit`);
  }
  const about = clean(formData, "about", 3000);
  const where = clean(formData, "where", 200);
  const feel = clean(formData, "feel", 60);
  const design = clean(formData, "design", 40) || "auto";
  // The brief is the owner's own words; the webmaster builds the first version from it.
  const brief = about
    ? [about, "", `Business name: ${name}`, where ? `Where: ${where}` : null, feel ? `How the site should feel: ${feel}` : null].filter((line) => line !== null).join("\n")
    : null;
  const siteId = await newSiteId(database, name);
  await startSiteCreation(customerId, siteId, name, brief, design);
  redirect(sitePath(customerId, siteId));
}

/** Make a failed site again, under its own id and from its own description. */
export async function retrySiteAction(customerId: string, siteId: string): Promise<void> {
  await requireAccess(customerId);
  const site = await requireSite(customerId, siteId);
  if (site.status === "failed") {
    await startSiteCreation(customerId, siteId, site.name ?? site.id, site.brief, site.design ?? "auto");
  }
  redirect(sitePath(customerId, siteId));
}

/**
 * Delete a site: the owner types its name, a site with an active plan is refused, and the account
 * lands on its next site or the create form. The subscription row is kept as history.
 */
export async function deleteSiteAction(customerId: string, siteId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await requireSite(customerId, siteId);
  if (clean(formData, "confirm", 200) !== (site.name ?? site.id)) redirect(`${sitePath(customerId, siteId)}?delete=name`);
  let nextSiteId: string | null = null;
  try {
    ({ nextSiteId } = await deleteSiteForCustomer(database, customerId, siteId));
  } catch (error) {
    if (error instanceof Error && error.message === "cancel its plan first") redirect(`${sitePath(customerId, siteId)}?delete=plan`);
    throw error;
  }
  revalidatePath(`/c/${customerId}`, "layout");
  redirect(nextSiteId ? sitePath(customerId, nextSiteId) : `/c/${customerId}/site/new`);
}

export async function publishAllAction(customerId: string, siteId: string, messageId: string): Promise<void> {
  await siteAction(customerId, siteId, async (site, author) => {
    const database = await db();
    const row = await first<{ cards_json: string | null }>(database.prepare("SELECT cards_json FROM chat_messages WHERE id = ?1 AND site_id = ?2").bind(messageId, site.id));
    const cards = (row?.cards_json ? (JSON.parse(row.cards_json) as { collection: string; id: string; title: string }[]) : []).sort(
      (a, b) => Number(b.collection === "theme") - Number(a.collection === "theme"),
    );
    await takeSnapshot(database, site, cards.length > 1 ? `Before publishing ${cards.length} changes` : "Before publishing", author);
    for (const card of cards) await publishEntry(database, site, card.collection, card.id, card.title, author);
  });
}

export async function openEditorAction(customerId: string, siteId: string): Promise<void> {
  const session = await requireAccess(customerId);
  const site = await requireSite(customerId, siteId);
  if (site.status !== "ready") redirect(sitePath(customerId, siteId));
  redirect(await editorLink(site.id, session));
}

/**
 * Provision the site the owner just asked for, started by the page that shows it being made.
 *
 * The work goes on the queue, not into this request: a request from a page is cut at about
 * thirty seconds (measured), and making a site — a database, a bucket, a Worker, its first
 * request, setup, sign-in, the design — is longer than that whenever anything is slow. The page
 * polls the row and shows each step; the row's step is the claim, so a reload or a second tab
 * does nothing.
 */
export async function startSiteCreationAction(customerId: string, siteId: string): Promise<void> {
  await requireAccess(customerId);
  const site = await requireSite(customerId, siteId);
  if (site.status !== "creating") return;
  await enqueueSiteJob({ kind: "site-create", siteId: site.id });
}

/**
 * The first build, started by the page that shows the site being made.
 *
 * On the queue for the same reason, and because the owner may close the tab while it runs. The
 * job claims the brief, so a reload or a second tab does nothing; the page keeps polling and the
 * answer appears in the conversation when the build writes it.
 */
export async function startFirstBuildAction(customerId: string, siteId: string): Promise<void> {
  const session = await requireAccess(customerId);
  const site = await requireSite(customerId, siteId);
  if (site.status !== "ready" || !site.brief || site.brief_used_at) return;
  await enqueueSiteJob({ kind: "first-build", siteId: site.id, author: session.sub });
}

export async function sendMessageAction(customerId: string, siteId: string, formData: FormData): Promise<void> {
  const session = await requireAccess(customerId);
  const text = String(formData.get("message") ?? "").trim().slice(0, 4000);
  const database = await db();
  const site = await requireSite(customerId, siteId);
  if (text && site.status === "ready") {
    // The message is stored here and answered by a queue job, not in this request. A chat turn
    // may take minutes (it runs model rounds and publishes as it goes), and a page's request is
    // cut at about thirty seconds — the owner saw an inert composer and an answer written later
    // as if the message had been ignored. Now the words appear at once under "Working on it…",
    // and the page keeps refreshing until the queue writes the reply.
    const messageId = await saveOwnerMessage(database, site.id, text, session.sub);
    try {
      await enqueueSiteJob({ kind: "chat-turn", siteId: site.id, author: session.sub, messageId });
    } catch (error) {
      console.error("[webmaster] could not queue the turn", error);
      await answerIfUnanswered(database, site.id, "Sorry, something went wrong on my side and I couldn't start. Nothing was changed on your live site. Try again in a moment.");
    }
  }
  revalidatePath(sitePath(customerId, siteId));
}

async function origin(): Promise<string> {
  const list = await headers();
  return `${list.get("x-forwarded-proto") ?? "https"}://${list.get("host")}`;
}

export async function manageBillingAction(customerId: string, siteId: string): Promise<void> {
  await requireAccess(customerId);
  const url = await portalUrl(await db(), customerId, siteId, await origin());
  redirect(url ?? sitePath(customerId, siteId));
}

/** Connect the owner's own domain (the site's plan pays for it). An error comes back in the address. */
export async function connectDomainAction(customerId: string, siteId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await requireSite(customerId, siteId);
  if (site.status !== "ready") redirect(sitePath(customerId, siteId));
  if (!isPaying(await readSiteSubscription(database, siteId))) redirect(await checkoutUrl(database, customerId, siteId, await origin()));
  const result = await connectSiteDomain(database, site, clean(formData, "domain", 260));
  redirect(`${sitePath(customerId, siteId)}${result.error ? `?domain_error=${encodeURIComponent(result.error)}` : "?domain=open"}`);
}

export async function checkDomainAction(customerId: string, siteId: string): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await requireSite(customerId, siteId);
  if (site.status === "ready") {
    await refreshSiteDomain(database, site);
    // A bought domain left mid-flight: push it along (register is idempotent, done/failed is a no-op).
    await resumeDomainPurchase(database, customerId, siteId).catch((error) => console.error("[domain] resume", error));
  }
  redirect(`${sitePath(customerId, siteId)}?domain=open`);
}

export async function disconnectDomainAction(customerId: string, siteId: string): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await requireSite(customerId, siteId);
  if (site.status === "ready") await disconnectSiteDomain(database, site);
  redirect(`${sitePath(customerId, siteId)}?domain=open`);
}

/** Search for a domain to buy (the results render on the next page). */
export async function searchDomainAction(customerId: string, siteId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const query = clean(formData, "q", 120);
  redirect(`${sitePath(customerId, siteId)}?domain=open${query ? `&domain_search=${encodeURIComponent(query)}` : ""}`);
}

/** Buy a domain: re-check price and availability, require terms, record the intent, open Checkout. */
export async function buyDomainAction(customerId: string, siteId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await requireSite(customerId, siteId);
  if (site.status !== "ready") redirect(sitePath(customerId, siteId));
  if (!isPaying(await readSiteSubscription(database, siteId))) redirect(await checkoutUrl(database, customerId, siteId, await origin()));
  // The Domain Registration Agreement binds the owner; Checkout must not start without it.
  if (String(formData.get("agree") ?? "").trim() !== "yes") {
    redirect(`${sitePath(customerId, siteId)}?domain=open&domain_error=${encodeURIComponent("You must agree to the domain registration terms before you buy.")}`);
    return;
  }
  const termsAcceptedAt = nowIso();

  const parsed = normalizeHostname(clean(formData, "domain", 260));
  if ("error" in parsed) {
    redirect(`${sitePath(customerId, siteId)}?domain=open&domain_error=${encodeURIComponent(parsed.error)}`);
    return;
  }
  const hostname = parsed.hostname;
  const [checked] = await checkDomains(await sitesCloudflare(), [hostname]);
  if (!checked?.available || !checked.pricing) {
    const why =
      checked?.reason === "premium"
        ? "That domain has a premium price we can't offer."
        : checked?.reason
          ? `That domain can't be bought right now (${checked.reason}).`
          : "That domain isn't available.";
    redirect(`${sitePath(customerId, siteId)}?domain=open&domain_error=${encodeURIComponent(why)}`);
    return;
  }

  const costCents = Math.round(checked.pricing.cost * 100);
  const priceCents = checked.pricing.ownerPriceCents;
  // Record the intent (and the terms acceptance) before Checkout so the webhook always has a row to fulfil.
  await database
    .prepare(
      `INSERT INTO site_domains_bought (domain_name, site_id, customer_id, status, cost_cents, price_cents, terms_accepted_at, updated_at)
       VALUES (?1, ?2, ?3, 'pending', ?4, ?5, ?6, ?7)
       ON CONFLICT(domain_name) DO NOTHING`,
    )
    .bind(hostname, site.id, customerId, costCents, priceCents, termsAcceptedAt, nowIso())
    .run();

  redirect(await domainCheckoutUrl(database, customerId, site.id, hostname, costCents, priceCents, termsAcceptedAt, await origin()));
}

export async function subscribeAction(customerId: string, siteId: string): Promise<void> {
  await requireAccess(customerId);
  redirect(await checkoutUrl(await db(), customerId, siteId, await origin()));
}

/**
 * The site is online and free to change; the plan pays for the owner's own domain. So nothing
 * here asks for payment.
 */
async function siteAction(customerId: string, siteId: string, run: (site: SiteRow, author: string) => Promise<void>) {
  const session = await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (site?.status === "ready") {
    try {
      await run(site, session.sub);
    } catch (error) {
      console.error("[site] action failed", error);
      await database
        .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES (?1, ?2, 'assistant', ?3, 'webmaster', ?4)")
        .bind(crypto.randomUUID(), site.id, `That didn't work, and nothing changed on your live site. (${error instanceof Error ? error.message.slice(0, 200) : "unknown error"})`, new Date().toISOString())
        .run();
    }
  }
  revalidatePath(sitePath(customerId, siteId));
}

export async function publishAction(customerId: string, siteId: string, collection: string, entryId: string, title: string): Promise<void> {
  await siteAction(customerId, siteId, async (site, author) => {
    const database = await db();
    await takeSnapshot(database, site, `Before publishing ${title}`, author);
    await publishEntry(database, site, collection, entryId, title, author);
  });
}

export async function restoreAction(customerId: string, siteId: string, snapshotId: string): Promise<void> {
  await siteAction(customerId, siteId, async (site, author) => {
    const database = await db();
    const skipped = await restoreSnapshot(database, site, snapshotId, author);
    if (skipped.length) {
      await database
        .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES (?1, ?2, 'assistant', ?3, 'webmaster', ?4)")
        .bind(crypto.randomUUID(), site.id, `I restored that version, except ${skipped.join(", ")}: that saved version doesn't hold their content, so I left them as they are.`, new Date().toISOString())
        .run();
    }
  });
}

export async function discardAction(customerId: string, siteId: string, collection: string, entryId: string, title: string): Promise<void> {
  await siteAction(customerId, siteId, async (site, author) => discardDraft(await db(), site, collection, entryId, title, author));
}

export async function undoAction(customerId: string, siteId: string, publishId: string): Promise<void> {
  await siteAction(customerId, siteId, async (site, author) => {
    const database = await db();
    await takeSnapshot(database, site, "Before an undo", author);
    await undoPublish(database, site, publishId, author);
  });
}

/**
 * Undo a chat turn: put back what it changed.
 *
 * A site we host keeps whole-site snapshots, so that is restored. A connected site has no such
 * snapshot; its connector recorded each write with the value it replaced, and those writes are
 * reversed here — the same button, one mechanism per provider. The undo point is cleared so the
 * button cannot reverse the same change twice.
 */
export async function undoTurnAction(customerId: string, siteId: string, messageId: string): Promise<void> {
  await siteAction(customerId, siteId, async (site, author) => {
    const database = await db();
    if (site.provider === "emdash") {
      await takeSnapshot(database, site, "Before an undo", author);
      const row = await first<{ snapshot_id: string | null }>(database.prepare("SELECT snapshot_id FROM chat_messages WHERE id = ?1 AND site_id = ?2").bind(messageId, site.id));
      if (!row?.snapshot_id) throw new Error("There is no saved version for that change");
      await restoreSnapshot(database, site, row.snapshot_id, author);
    } else {
      const ids = await readUndoPoint(database, site.id, messageId);
      if (!ids.length) throw new Error("There is no saved version for that change");
      const reversed = await revertWrites(database, site, ids, author);
      if (!reversed.count) throw new Error("That change cannot be undone from here");
    }
    await database
      .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES (?1, ?2, 'assistant', ?3, 'webmaster', ?4)")
      .bind(crypto.randomUUID(), site.id, "Undone: your site is back to how it was before that change.", new Date().toISOString())
      .run();
    await database.prepare("UPDATE chat_messages SET undo_writes = NULL WHERE id = ?1 AND site_id = ?2").bind(messageId, site.id).run();
  });
}
