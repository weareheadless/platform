"use server";

/**
 * Editing the owner's business record.
 *
 * The record is the app's own (see lib/profile.ts), so the owner changes it here and every tool
 * is given the new version on save — the webmaster builds from it, the SEO lane is pushed a
 * projection of it. Nothing is re-asked in a conversation.
 */
import { revalidatePath } from "next/cache";

import { requireAccess } from "@/lib/auth";
import { syncProfile } from "@/lib/context-sync";
import { db } from "@/lib/db";
import { readProfile, saveProfile } from "@/lib/profile";

const lines = (formData: FormData, name: string): string[] =>
  String(formData.get(name) ?? "")
    .split(/\r?\n|;/)
    .map((line) => line.replace(/^[-•*]\s*/, "").trim())
    .filter(Boolean);

const text = (formData: FormData, name: string): string => String(formData.get(name) ?? "").trim();

export async function saveBusinessProfileAction(customerId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const current = await readProfile(database, customerId);
  if (!current) return;
  const saved = await saveProfile(database, current.id, {
    ...(current.status === "draft" && text(formData, "confirmEditorial") === "yes" && text(formData, "name")
      ? { status: "ready" as const } : {}),
    name: text(formData, "name") || null,
    audience: text(formData, "audience") || null,
    market: text(formData, "market") || null,
    brand_voice: text(formData, "brand_voice") || null,
    services: lines(formData, "services"),
    goals: lines(formData, "goals"),
    facts: lines(formData, "facts"),
  });
  // Push what changed; a failure is recorded on the profile and shown, never hidden.
  if (saved) await syncProfile(database, customerId, saved);
  revalidatePath(`/c/${customerId}/settings`);
}
