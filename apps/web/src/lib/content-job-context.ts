/**
 * The owner's confirmed record, projected for the two external writers.
 *
 * The executor already refuses to generate from a draft record, but a run that resumes at a
 * later stage never re-reads the profile. Both real clients therefore read it themselves at
 * call time, and a record that is absent or still a draft is a hold rather than an empty
 * business block: a writer with no owner record invents a business.
 *
 * Only what the owner stated is here. There is no city field in the record, so there is no
 * city; the provider's own gaps speak instead of an invented one.
 */
import { readProfile } from "./profile";
import type { D1Database } from "./d1";

export type OwnerContentContext = {
  revision: number;
  name: string | null;
  market: string | null;
  audience: string | null;
  /** The owner's declared subject areas. */
  topics: string[];
  services: string[];
  language: string | null;
  /** The owner's own description of the business, verbatim. */
  brief: string | null;
  /** Short statements the owner confirmed. A writer may use these and nothing else. */
  facts: string[];
};

export type OwnerContextRead =
  | { state: "ok"; context: OwnerContentContext }
  | { state: "hold"; code: "owner_facts_missing" | "owner_facts_unconfirmed"; detail: string };

export async function readOwnerContentContext(
  database: D1Database,
  customerId: string,
): Promise<OwnerContextRead> {
  const profile = await readProfile(database, customerId);
  if (!profile) {
    return { state: "hold", code: "owner_facts_missing", detail: "There is no business record for this account yet." };
  }
  if (profile.status !== "ready") {
    return {
      state: "hold",
      code: "owner_facts_unconfirmed",
      detail: "The business record is still a draft; confirm it before content is written.",
    };
  }
  return {
    state: "ok",
    context: {
      revision: profile.revision,
      name: profile.name,
      market: profile.market,
      audience: profile.audience,
      topics: profile.topics,
      services: profile.services,
      language: profile.language,
      brief: profile.brief,
      facts: profile.facts,
    },
  };
}

/** A writer's subject list: the owner's topics first, then the job's own subject. Max 20. */
export function scopeTopics(context: OwnerContentContext, subject: string | null): string[] {
  const seen = new Set<string>();
  const topics: string[] = [];
  for (const value of [...context.topics, subject ?? ""]) {
    const cleaned = value.replace(/\s+/g, " ").trim().slice(0, 200);
    const key = cleaned.toLowerCase();
    if (!cleaned || seen.has(key)) continue;
    seen.add(key);
    topics.push(cleaned);
    if (topics.length >= 20) break;
  }
  return topics;
}
