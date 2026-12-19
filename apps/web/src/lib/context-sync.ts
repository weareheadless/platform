/**
 * Give the owner's record to the other tools.
 *
 * The app is where the owner's answers live. Two projections leave it, and they are different
 * things on purpose:
 *
 * - **The site context** (`SiteProfile` + constraints) is what the SEO lane's own pipeline runs on:
 *   language, audience, topics, services. It is a flat projection, last write wins.
 * - **The business-knowledge document** (owner-knowledge.ts) is what the rest of the product reads
 *   as declared fact: revisioned, with provenance, a precondition and a withdrawn list. Editorial
 *   and the research lane consume that one.
 *
 * Both are projections of the same row, sent on the same save, so the two never disagree about what
 * the owner said. A customer with no CrawlSEO site bound simply has nothing to push to — that is
 * not an error.
 */
import { crawlseoPost } from "./crawlseo";
import { publishOwnerKnowledge, type KnowledgeOutcome } from "./owner-knowledge";
import { crawlseoProjection, type BusinessProfile } from "./profile";
import { readBindings } from "./views";
import { db, nowIso } from "./db";

/** A profile context write to CrawlSEO is a flat projection and can outlast a read. */
const PROFILE_WRITE_TIMEOUT_MS = 25_000;

export type SyncResult = {
  state: "synced" | "not-connected" | "failed";
  detail?: string;
  /** The knowledge publication, which has states the flat projection does not (credentials…). */
  knowledge: KnowledgeOutcome;
};

/**
 * Push one profile to CrawlSEO, recording how it went on the profile so the owner can see it.
 * Never throws: a sync failure must not stop the owner's site from being built.
 */
export async function syncProfile(
  database: Awaited<ReturnType<typeof db>>,
  customerId: string,
  profile: BusinessProfile,
): Promise<SyncResult> {
  const context = await syncSiteContext(database, customerId, profile);
  const knowledge = await publishOwnerKnowledge(database, profile, customerId);
  return { ...context, knowledge };
}

async function syncSiteContext(
  database: Awaited<ReturnType<typeof db>>,
  customerId: string,
  profile: BusinessProfile,
): Promise<{ state: SyncResult["state"]; detail?: string }> {
  try {
    const body = crawlseoProjection(profile);
    const siteId = (await readBindings(database, customerId)).find((binding) => binding.system === "crawlseo_site")?.value;
    if (!siteId || !Object.keys(body).length) {
      const detail = siteId ? undefined : "No SEO site is connected to this account yet.";
      await record(database, profile.id, "not-connected", detail ?? null);
      return detail ? { state: "not-connected", detail } : { state: "not-connected" };
    }
    await crawlseoPost<{ siteId: string }>(
      `/api/internal/platform/sites/${encodeURIComponent(siteId)}/context`,
      body,
      PROFILE_WRITE_TIMEOUT_MS,
    );
    await record(database, profile.id, "synced", null);
    return { state: "synced" };
  } catch (error) {
    const detail = error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300);
    console.error("[context] could not push the profile to CrawlSEO", detail);
    await record(database, profile.id, "failed", detail);
    return { state: "failed", detail };
  }
}

async function record(database: Awaited<ReturnType<typeof db>>, profileId: string, state: string, detail: string | null): Promise<void> {
  await database
    .prepare("UPDATE business_profiles SET sync_state = ?2, sync_detail = ?3, synced_at = ?4 WHERE id = ?1")
    .bind(profileId, state, detail, nowIso())
    .run()
    .catch((error) => console.error("[context] could not record the sync", error));
}
