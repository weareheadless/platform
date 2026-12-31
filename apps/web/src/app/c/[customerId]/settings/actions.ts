"use server";

/**
 * Editing the owner's business record.
 *
 * The record is the app's own (see lib/profile.ts), so the owner changes it here and every tool
 * is given the new version on save — the webmaster builds from it, the SEO lane is pushed a
 * projection of it. Nothing is re-asked in a conversation.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { readCustomerIdentity, requireAccess } from "@/lib/auth";
import { syncProfile } from "@/lib/context-sync";
import { db } from "@/lib/db";
import { designateMarketingOwner, revokeMarketingOwner } from "@/lib/marketing-owner";
import { BRANDSCRIPT_LIMITS, cleanBrandscript, createProfile, readProfile, saveProfile, type Brandscript } from "@/lib/profile";

const lines = (formData: FormData, name: string): string[] =>
  String(formData.get(name) ?? "")
    .split(/\r?\n|;/)
    .map((line) => line.replace(/^[-•*]\s*/, "").trim())
    .filter(Boolean);

const textLines = (formData: FormData, name: string): string[] =>
  String(formData.get(name) ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-•*]\s*/, "").trim())
    .filter(Boolean);

const text = (formData: FormData, name: string): string => String(formData.get(name) ?? "").trim();

const slug = (value: string): string =>
  value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

/** The story as the Settings form posts it, or null when a required field is missing. */
function brandscriptFromForm(formData: FormData): Brandscript | null {
  const segments: unknown[] = [];
  for (let index = 0; index < BRANDSCRIPT_LIMITS.segments; index += 1) {
    const at = `segments.${index}.`;
    const name = text(formData, `${at}name`);
    const desire = text(formData, `${at}desire`);
    const external = text(formData, `${at}problem.external`);
    const internal = text(formData, `${at}problem.internal`);
    const philosophical = text(formData, `${at}problem.philosophical`);
    const empathy = text(formData, `${at}empathy`);
    const stakes = text(formData, `${at}stakes`);
    const success = text(formData, `${at}success`);
    const directCta = text(formData, `${at}directCta`);
    if (!name && !desire && !external && !internal && !philosophical && !empathy && !stakes && !success && !directCta) continue;
    segments.push({
      key: text(formData, `${at}key`) || slug(name) || `segment-${index + 1}`,
      name,
      desire,
      problem: { external, internal, philosophical },
      villain: text(formData, `${at}villain`),
      empathy,
      proof: textLines(formData, `${at}proof`),
      plan: [text(formData, `${at}plan.0`), text(formData, `${at}plan.1`), text(formData, `${at}plan.2`)],
      directCta,
      transitionalCta: text(formData, `${at}transitionalCta`),
      stakes,
      success,
      searchStages: textLines(formData, `${at}searchStages`),
    });
  }
  return cleanBrandscript({ oneLiner: text(formData, "brandscript.oneLiner"), segments });
}

/**
 * The account's business record, created on the first save through the same path intake uses.
 * An account that has never had a profile row still gets a normal Save instead of a no-op.
 */
async function profileForSave(database: Awaited<ReturnType<typeof db>>, customerId: string) {
  return (await readProfile(database, customerId)) ?? createProfile(database, customerId);
}

export async function saveBusinessProfileAction(customerId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const current = await profileForSave(database, customerId);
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

/**
 * Accept or edit the owner's story. Saving it into the profile is the owner's confirmation; the
 * same `syncProfile` publishes it through the business-knowledge channel with owner provenance.
 */
export async function saveBrandscriptAction(customerId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const brandscript = brandscriptFromForm(formData);
  if (!brandscript) return;
  const current = await profileForSave(database, customerId);
  const saved = await saveProfile(database, current.id, { brandscript });
  if (saved) await syncProfile(database, customerId, saved);
  revalidatePath(`/c/${customerId}/settings`);
}

function returnToMarketingOwner(customerId: string, result: string, form?: FormData): never {
  revalidatePath(`/c/${encodeURIComponent(customerId)}`, "layout");
  // Only a return address. Authority is business-wide; Settings rechecks the website.
  const query = new URLSearchParams();
  for (const value of form?.getAll("siteId") ?? []) query.append("siteId", typeof value === "string" ? value : "");
  query.set("marketingOwner", result);
  redirect(`/c/${encodeURIComponent(customerId)}/settings?${query}#marketing-owner`);
}

/**
 * Designate the business's marketing owner. Only a current admin of the business's organisation,
 * checked with Clerk now, may do it, and only for a current member; `replaces` is the grant the
 * form showed, so a stale form cannot overwrite someone else's change.
 */
export async function designateMarketingOwnerAction(customerId: string, replaces: string | null, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const identity = await readCustomerIdentity(customerId);
  if (!identity) returnToMarketingOwner(customerId, "refused", formData);
  const result = await designateMarketingOwner(await db(), customerId, identity, {
    userId: text(formData, "userId"), replaces,
  });
  returnToMarketingOwner(customerId, result, formData);
}

/** Revoke the current grant: an organisation admin, or the designated person stepping down. */
export async function revokeMarketingOwnerAction(customerId: string, designationId: string, formData?: FormData): Promise<void> {
  await requireAccess(customerId);
  const identity = await readCustomerIdentity(customerId);
  if (!identity) returnToMarketingOwner(customerId, "refused", formData);
  returnToMarketingOwner(customerId, await revokeMarketingOwner(await db(), customerId, identity, designationId), formData);
}
