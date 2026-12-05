"use server";

import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db, first } from "@/lib/db";
import { editorLink, readSite, startSiteCreation } from "@/lib/sites";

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
