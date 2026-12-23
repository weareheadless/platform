import { describe, expect, it } from "vitest";

import { carriedConversation, recordMemory, recordPatch, RECORD_TOOL } from "../src/lib/agent";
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
  topics: ["where to park"],
  goals: ["be found"],
  competitors: [],
  facts: ["open Tuesday to Saturday", "we don't deliver"],
  brandscript: null,
  brief: "A plant shop in Ghent, open Tuesday to Saturday.",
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
 * One assistant, one conversation: the rules that make it true for a turn that did not exist
 * when the owner answered the intake are pinned here rather than left to a prompt.
 */
describe("the record is the memory", () => {
  it("carries what the owner said into every later turn", () => {
    const memory = recordMemory(profile);
    expect(memory).toContain("Fern & Fig");
    expect(memory).toContain("people in Ghent who live in flats");
    expect(memory).toContain("houseplants; pots");
    expect(memory).toContain("open Tuesday to Saturday; we don't deliver");
  });

  it("says the words are the owner's and must not be contradicted", () => {
    const memory = recordMemory(profile);
    expect(memory).toMatch(/the owner's own words/i);
    expect(memory).toMatch(/never contradict/i);
  });

  it("tells the assistant to write a correction back to the record", () => {
    expect(recordMemory(profile)).toMatch(/record_update/);
  });

  it("is empty for a site with no record, never a made-up one", () => {
    // A missing record is not silence: the assistant is told what it does not know, so it asks
    // instead of writing around it.
    expect(recordMemory(null)).toMatch(/no business record/i);
    expect(recordMemory(null)).toMatch(/the business name, what you offer and who it is for/);
  });

  it("is empty for a record with nothing in it", () => {
    const empty = recordMemory({ ...profile, name: null, brief: null, market: null, audience: null, brand_voice: null, language: null, services: [], topics: [], goals: [], facts: [] });
    expect(empty).toMatch(/You do not yet know the business name/);
    expect(empty).not.toContain("What this business is, from the owner's first conversation");
  });

  it("tells the assistant which fields are still missing, and to ask for them", () => {
    const memory = recordMemory({ ...profile, services: [] });
    expect(memory).toContain("You do not yet know what you offer");
    expect(memory).toMatch(/save each answer with record_update/i);
    expect(recordMemory(profile)).not.toMatch(/You do not yet know/);
  });

  it("never turns a missing field into a closing question", () => {
    /* The owner asked what the assistant could change and got a question back about their
       buyers, every turn: the request went unanswered while the record filled. A gap is asked
       for only when the work needs it, and never as the last line of a turn. */
    const memory = recordMemory({ ...profile, services: [] });
    expect(memory).toMatch(/Only when the answer is needed to do what the owner just asked/i);
    expect(memory).toMatch(/Never close a turn with a question for the record/i);
  });
});

describe("the intake conversation becomes the site's conversation", () => {
  const messages = [
    { id: "1", role: "assistant" as const, body: "What's the business called?", created_at: "2026-12-08T10:00:00Z" },
    { id: "2", role: "owner" as const, body: "Fern & Fig, a plant shop.", created_at: "2026-12-08T10:01:00Z" },
    { id: "3", role: "assistant" as const, body: "Who is it for?", created_at: "2026-12-08T10:01:05Z" },
  ];

  it("keeps the owner's messages as the owner's and the assistant's as its own", () => {
    expect(carriedConversation(messages).map((message) => message.role)).toEqual(["assistant", "user", "assistant"]);
  });

  it("keeps the times the words were said", () => {
    expect(carriedConversation(messages)[1]!.created_at).toBe("2026-12-08T10:01:00Z");
  });

  it("keeps the end of a long conversation, never a message's ending", () => {
    const long = Array.from({ length: 120 }, (_, index) => ({
      id: String(index),
      role: (index % 2 ? "owner" : "assistant") as "owner" | "assistant",
      body: `message ${index} `.padEnd(600, "x"),
      created_at: new Date(2026, 11, 8, 10, 0, index).toISOString(),
    }));
    const carried = carriedConversation(long);
    expect(carried.length).toBeLessThanOrEqual(40);
    expect(carried.at(-1)!.body).toBe(long.at(-1)!.body);
    // Every carried message is whole: the last one ends where it was written.
    expect(carried.every((message) => message.body.endsWith("x"))).toBe(true);
  });

  it("skips messages with nothing in them", () => {
    expect(carriedConversation([{ id: "1", role: "owner", body: "   ", created_at: "2026-12-08T10:00:00Z" }])).toEqual([]);
  });
});

describe("a correction to the record", () => {
  it("writes only the fields the owner corrected", () => {
    const read = recordPatch({ facts: ["open Tuesday to Saturday", "closed Mondays"] });
    expect("patch" in read).toBe(true);
    if (!("patch" in read)) return;
    expect(read.changes).toEqual(["facts"]);
    expect(read.patch).toEqual({ facts: ["open Tuesday to Saturday", "closed Mondays"] });
    expect(read.patch.name).toBeUndefined();
  });

  it("keeps text fields out when they were not named", () => {
    const read = recordPatch({ market: "  Ghent  " });
    if (!("patch" in read)) throw new Error(read.error);
    expect(read.patch).toEqual({ market: "Ghent" });
  });

  it("refuses an empty value instead of clearing a field nobody asked to clear", () => {
    expect(recordPatch({ name: "   " })).toEqual({ error: "name was empty; leave it out to keep it as it is" });
  });

  it("refuses a list of the wrong shape", () => {
    expect("error" in recordPatch({ services: "houseplants" })).toBe(true);
    expect("error" in recordPatch({ services: [1, 2] })).toBe(true);
  });

  it("refuses a call that changes nothing", () => {
    expect("error" in recordPatch({})).toBe(true);
  });

  it("is offered to the model with every field it may correct", () => {
    expect(RECORD_TOOL.function.name).toBe("record_update");
    expect(Object.keys(RECORD_TOOL.function.parameters.properties)).toEqual(["name", "audience", "market", "brand_voice", "services", "topics", "goals", "facts"]);
  });
});
