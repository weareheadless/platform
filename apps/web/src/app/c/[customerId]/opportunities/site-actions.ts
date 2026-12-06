"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { checkoutUrl, isPaying, portalUrl, readSubscription } from "@/lib/billing";
import { connectSiteDomain, disconnectSiteDomain, refreshSiteDomain } from "@/lib/domain";
import { db, first } from "@/lib/db";
import { claimBrief, editorLink, readSite, startSiteCreation } from "@/lib/sites";
import { discardDraft, publishEntry, undoPublish } from "@/lib/site-publish";
import { restoreSnapshot, takeSnapshot } from "@/lib/snapshots";
import { firstBuildTurn, webmasterTurn } from "@/lib/webmaster";

const clean = (formData: FormData, name: string, max: number) => String(formData.get(name) ?? "").trim().slice(0, max);

export async function createSiteAction(customerId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const customer = await first<{ name: string }>((await db()).prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId));
  if (!customer) redirect("/");
  const name = clean(formData, "name", 120) || customer.name;
  const about = clean(formData, "about", 3000);
  const where = clean(formData, "where", 200);
  const feel = clean(formData, "feel", 60);
  const design = clean(formData, "design", 40) || "auto";
  // The brief is the owner's own words; the webmaster builds the first version from it.
  const brief = about
    ? [about, "", `Business name: ${name}`, where ? `Where: ${where}` : null, feel ? `How the site should feel: ${feel}` : null].filter((line) => line !== null).join("\n")
    : null;
  await startSiteCreation(customerId, name, brief, design);
  redirect(`/c/${customerId}/opportunities`);
}

export async function firstBuildAction(customerId: string): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const site = await readSite(database, customerId);
  if (site?.status === "ready" && site.brief && (await claimBrief(database, site.id))) {
    try {
      await firstBuildTurn(database, site, site.brief, session.sub);
    } catch (error) {
      console.error("[webmaster] first build failed", error);
      await database
        .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES (?1, ?2, 'assistant', ?3, 'webmaster', ?4)")
        .bind(crypto.randomUUID(), site.id, "I couldn't finish building your pages. Your site is up with the sample pages; tell me about your business here and I'll pick it up.", new Date().toISOString())
        .run();
    }
  }
  revalidatePath(`/c/${customerId}/opportunities`);
}

export async function publishAllAction(customerId: string, messageId: string): Promise<void> {
  await siteAction(customerId, async (site, author) => {
    const database = await db();
    const row = await first<{ cards_json: string | null }>(database.prepare("SELECT cards_json FROM chat_messages WHERE id = ?1 AND site_id = ?2").bind(messageId, site.id));
    const cards = (row?.cards_json ? (JSON.parse(row.cards_json) as { collection: string; id: string; title: string }[]) : []).sort(
      (a, b) => Number(b.collection === "theme") - Number(a.collection === "theme"),
    );
    await takeSnapshot(database, site, cards.length > 1 ? `Before publishing ${cards.length} changes` : "Before publishing", author);
    for (const card of cards) await publishEntry(database, site, card.collection, card.id, card.title, author);
  });
}

export async function openEditorAction(customerId: string): Promise<void> {
  const session = await requireAccess(customerId);
  const site = await readSite(await db(), customerId);
  if (!site || site.status !== "ready") redirect(`/c/${customerId}/opportunities`);
  redirect(await editorLink(site.id, session));
}

export async function sendMessageAction(customerId: string, formData: FormData): Promise<void> {
  const session = await requireAccess(customerId);
  const text = String(formData.get("message") ?? "").trim().slice(0, 4000);
  const database = await db();
  const site = await readSite(database, customerId);
  if (text && site?.status === "ready") {
    try {
      await webmasterTurn(database, site, text, session.sub);
    } catch (error) {
      console.error("[webmaster] turn failed", error);
      await database
        .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES (?1, ?2, 'assistant', ?3, 'webmaster', ?4)")
        .bind(crypto.randomUUID(), site.id, "Sorry, something went wrong on my side and I couldn't finish. Nothing was changed on your live site. Try again in a moment.", new Date().toISOString())
        .run();
    }
  }
  revalidatePath(`/c/${customerId}/opportunities`);
}

async function origin(): Promise<string> {
  const list = await headers();
  return `${list.get("x-forwarded-proto") ?? "https"}://${list.get("host")}`;
}

export async function manageBillingAction(customerId: string): Promise<void> {
  await requireAccess(customerId);
  const url = await portalUrl(await db(), customerId, await origin());
  redirect(url ?? `/c/${customerId}/opportunities`);
}

/** Connect the owner's own domain (the plan pays for it). An error comes back in the address. */
export async function connectDomainAction(customerId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSite(database, customerId);
  if (site?.status !== "ready") redirect(`/c/${customerId}/opportunities`);
  if (!isPaying(await readSubscription(database, customerId))) redirect(await checkoutUrl(database, customerId, await origin()));
  const result = await connectSiteDomain(database, site, clean(formData, "domain", 260));
  redirect(`/c/${customerId}/opportunities${result.error ? `?domain_error=${encodeURIComponent(result.error)}` : "?domain=open"}`);
}

export async function checkDomainAction(customerId: string): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSite(database, customerId);
  if (site?.status === "ready") await refreshSiteDomain(database, site);
  redirect(`/c/${customerId}/opportunities?domain=open`);
}

export async function disconnectDomainAction(customerId: string): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSite(database, customerId);
  if (site?.status === "ready") await disconnectSiteDomain(database, site);
  redirect(`/c/${customerId}/opportunities?domain=open`);
}

export async function subscribeAction(customerId: string): Promise<void> {
  await requireAccess(customerId);
  redirect(await checkoutUrl(await db(), customerId, await origin()));
}

/**
 * The site is online and free to change; the plan pays for the owner's own domain. So nothing
 * here asks for payment.
 */
async function siteAction(customerId: string, run: (site: NonNullable<Awaited<ReturnType<typeof readSite>>>, author: string) => Promise<void>) {
  const session = await requireAccess(customerId);
  const database = await db();
  const site = await readSite(database, customerId);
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
  revalidatePath(`/c/${customerId}/opportunities`);
}

export async function publishAction(customerId: string, collection: string, entryId: string, title: string): Promise<void> {
  await siteAction(customerId, async (site, author) => {
    const database = await db();
    await takeSnapshot(database, site, `Before publishing ${title}`, author);
    await publishEntry(database, site, collection, entryId, title, author);
  });
}

export async function restoreAction(customerId: string, snapshotId: string): Promise<void> {
  await siteAction(customerId, async (site, author) => {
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

export async function discardAction(customerId: string, collection: string, entryId: string, title: string): Promise<void> {
  await siteAction(customerId, async (site, author) => discardDraft(await db(), site, collection, entryId, title, author));
}

export async function undoAction(customerId: string, publishId: string): Promise<void> {
  await siteAction(customerId, async (site, author) => {
    const database = await db();
    await takeSnapshot(database, site, "Before an undo", author);
    await undoPublish(database, site, publishId, author);
  });
}

/** Undo a chat turn: put back the whole site as it was just before that turn's changes. */
export async function undoTurnAction(customerId: string, messageId: string): Promise<void> {
  await siteAction(customerId, async (site, author) => {
    const database = await db();
    const row = await first<{ snapshot_id: string | null }>(database.prepare("SELECT snapshot_id FROM chat_messages WHERE id = ?1 AND site_id = ?2").bind(messageId, site.id));
    if (!row?.snapshot_id) throw new Error("There is no saved version for that change");
    await restoreSnapshot(database, site, row.snapshot_id, author);
    await database
      .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES (?1, ?2, 'assistant', ?3, 'webmaster', ?4)")
      .bind(crypto.randomUUID(), site.id, "Undone: your site is back to how it was before that change.", new Date().toISOString())
      .run();
  });
}
