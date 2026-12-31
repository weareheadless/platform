import type Database from "better-sqlite3";
import type { MarketingFactChange } from "@/lib/marketing-facts";
import type { MarketingOwnerFence } from "@/lib/marketing-owner";
import { cleanBrandscript } from "@/lib/profile";
import { seedProfile } from "./fake-d1";

export function seedConfirmedStory(sqlite: Database.Database, {
  customerId, siteId, owner, designatedAt, confirmedAt = "2025-12-01T12:00:00Z", confirmedSite = siteId,
}: {
  customerId: string; siteId: string; owner: MarketingOwnerFence; designatedAt: string; confirmedAt?: string; confirmedSite?: string;
}) {
  const story = cleanBrandscript({ oneLiner: "Plan your visit.", segments: [{
    key: "visitors", name: "First visitors", desire: "An easy visit",
    problem: { external: "Unclear hours", internal: "Worry", philosophical: "A visit should be easy" },
    empathy: "We understand.", proof: ["The entrance is open."], plan: ["Check", "Book", "Visit"],
    directCta: "Book a visit", stakes: "A wasted trip", success: "A successful visit",
  }] });
  if (!story) throw new Error("invalid fixture story");
  const json = JSON.stringify(story);
  const profileId = seedProfile(sqlite, customerId);
  sqlite.prepare("UPDATE business_profiles SET brandscript_json = ? WHERE id = ?").run(json, profileId);
  const plan = sqlite.prepare("SELECT context_revision, story_revision FROM marketing_plans WHERE customer_id = ?").get(customerId) as
    { context_revision: number; story_revision: number };
  sqlite.prepare(`INSERT INTO marketing_story_provenance
    (customer_id, story_revision, context_revision, confirmed_site_id, profile_id, profile_site_id, profile_revision,
     story_json, actor_id, organization_id, designation_id, designated_at, retry_id, confirmed_at)
    VALUES (?, ?, ?, ?, ?, NULL, 3, ?, ?, ?, ?, ?, 'story-confirmation', ?)`)
    .run(customerId, plan.story_revision, plan.context_revision, confirmedSite, profileId, json,
      owner.actorId, owner.organizationId, owner.designationId, designatedAt, confirmedAt);
  const event = sqlite.prepare(`INSERT INTO marketing_fact_events
    (customer_id, retry_id, site_id, fact_id, actor_id, payload_json, fact_revision, context_revision, accepted)
    VALUES (?, ?, '', ?, ?, ?, ?, ?, 1)`);
  const fact = sqlite.prepare(`INSERT INTO marketing_facts (customer_id, site_id, fact_id, revision, value, last_event)
    VALUES (?, '', ?, ?, ?, ?)`);
  for (let revision = 1; revision <= plan.context_revision; revision++) {
    const change: MarketingFactChange = {
      customerId, siteId: null, retryId: `fact-${revision}`, factId: "fixture-fact", baseRevision: revision - 1,
      at: designatedAt, value: `Accepted fact ${revision}`, question: null,
    };
    event.run(customerId, change.retryId, change.factId, owner.actorId, JSON.stringify(change), revision, revision);
    if (revision === plan.context_revision) fact.run(customerId, change.factId, revision, change.value, change.retryId);
  }
}
