"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db, first } from "@/lib/db";
import { editorLink, readSite, startSiteCreation } from "@/lib/sites";
import { discardDraft, publishEntry, undoPublish } from "@/lib/site-publish";
import { webmasterTurn } from "@/lib/webmaster";

export async function createSiteAction(customerId: string): Promise<void> {
  await requireAccess(customerId);
  const customer = await first<{ name: string }>((await db()).prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId));
  if (!customer) redirect("/");
  await startSiteCreation(customerId, customer.name);
  redirect(`/c/${customerId}/opportunities`);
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
  await siteAction(customerId, async (site, author) => publishEntry(await db(), site, collection, entryId, title, author));
}

export async function discardAction(customerId: string, collection: string, entryId: string, title: string): Promise<void> {
  await siteAction(customerId, async (site, author) => discardDraft(await db(), site, collection, entryId, title, author));
}

export async function undoAction(customerId: string, publishId: string): Promise<void> {
  await siteAction(customerId, async (site, author) => undoPublish(await db(), site, publishId, author));
}
