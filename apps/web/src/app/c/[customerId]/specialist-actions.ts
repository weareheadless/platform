"use server";

import { requireAccess, readMarketingOwner } from "@/lib/auth";
import { resolveAssistantSite } from "@/lib/assistant-site";
import { db } from "@/lib/db";
import { enqueueSiteJob } from "@/lib/site-jobs";
import { roleSchema, saveTurn, submission, thread, type Submission } from "@/lib/specialist-turns";
import type { Specialist } from "@/lib/specialist";

export async function readSpecialist(customerId: string, requested: string | null, role: Specialist, source?: string) {
  const { sub } = await requireAccess(customerId);
  roleSchema.parse(role);
  const database = await db();
  const resolved = await resolveAssistantSite(database, customerId, requested);
  if (!resolved.ok) return resolved;
  const siteId = resolved.site.id;
  const owner = role === "marketing" ? await readMarketingOwner(customerId) : null;
  const designation = owner?.actorId === sub ? owner.designationId : null;
  const turns = role === "marketing" && !designation ? [] : await thread(database, customerId, siteId, sub, role);
  const share = source && designation ? await database.prepare(`SELECT id,role,answer FROM specialist_turns
    WHERE customer_id=? AND site_id=? AND actor=? AND id=? AND state='answered' AND role IN ('analytics','today','leads')`)
    .bind(customerId, siteId, sub, source).first<{ id: string; role: Specialist; answer: string }>() : null;
  return { ok: true as const, role, siteId, siteName: resolved.site.name ?? siteId, designation, turns, share };
}

export async function askSpecialist(customerId: string, input: Submission) {
  const { sub } = await requireAccess(customerId);
  const parsed = submission.safeParse(input);
  if (!parsed.success) return false;
  const data = parsed.data;
  const database = await db();
  const resolved = await resolveAssistantSite(database, customerId, data.siteId);
  if (!resolved.ok || resolved.site.id !== data.siteId) return false;
  const owner = data.role === "marketing" ? await readMarketingOwner(customerId) : null;
  return saveTurn(database, customerId, sub, owner, data, async attempt =>
    await enqueueSiteJob({ kind: "specialist-turn", siteId: data.siteId, turnId: data.id, attempt }, { inline: false }) === "queued");
}
