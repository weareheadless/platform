import { describe, expect, it } from "vitest";

import { gapSentence, recordGaps, recordNeedsOwner } from "../src/lib/record";
import type { BusinessProfile } from "../src/lib/profile";

const profile: BusinessProfile = {
  id: "profile-1",
  customer_id: "customer-1",
  site_id: "site-1",
  status: "ready",
  name: "Fern & Fig",
  language: "en",
  audience: "people in Ghent who live in flats",
  market: "Ghent",
  brand_voice: "warm, plain",
  services: ["houseplants", "pots"],
  topics: [],
  goals: [],
  competitors: [],
  facts: ["open Tuesday to Saturday"],
  brandscript: null,
  brief: "A plant shop in Ghent.",
  photos: [],
  sync_state: null,
  sync_detail: null,
  synced_at: null,
  revision: 1,
  published_json: null,
  knowledge_document_id: null,
  knowledge_revision: null,
  knowledge_state: null,
  knowledge_detail: null,
  knowledge_published_at: null,
  created_at: "2026-12-08T00:00:00Z",
  updated_at: "2026-12-08T00:00:00Z",
};

/**
 * The gap is the one thing the screens and the prompt both need to agree on: an empty field is
 * something the owner has not said, not something the business does not have.
 */
describe("what the owner's record still lacks", () => {
  it("names the three things when there is no record at all", () => {
    expect(recordGaps(null)).toEqual(["name", "offers", "audience"]);
  });

  it("has no gaps for a record the owner has filled", () => {
    expect(recordGaps(profile)).toEqual([]);
    expect(recordNeedsOwner(profile)).toBe(false);
  });

  it("takes where it works as an answer to who it is for", () => {
    expect(recordGaps({ ...profile, audience: null })).toEqual([]);
    // …but not when neither was said.
    expect(recordGaps({ ...profile, audience: null, market: null })).toEqual(["audience"]);
  });

  it("keeps the gaps in the order the questions are asked", () => {
    expect(recordGaps({ ...profile, name: null, services: [] })).toEqual(["name", "offers"]);
  });

  it("does not ask for facts: an owner with no fixed hours has still answered", () => {
    expect(recordGaps({ ...profile, facts: [] })).toEqual([]);
  });

  it("treats an empty string as not said", () => {
    expect(recordGaps({ ...profile, name: "   " })).toEqual(["name"]);
  });

  it("says the gaps as one line, in plain words", () => {
    expect(gapSentence(["name", "offers"])).toBe("the business name and what you offer");
    expect(gapSentence(["audience"])).toBe("who it is for");
    expect(gapSentence(["name", "offers", "audience"])).toBe("the business name, what you offer and who it is for");
    expect(gapSentence([])).toBe("");
  });
});
