import { describe, expect, it } from "vitest";

import { findingInstructionFor, topicInstructionFor } from "@/lib/research-instruction";

/**
 * The instruction is the whole brief the writer gets, so it must carry the finding's own words and
 * the sources it was built from — not a summary of a summary, and never a request to go browsing.
 */

describe("an article asked for from research", () => {
  const finding = {
    theme: "Delivery times worry people",
    summary: "Several people asked how long delivery takes. Nobody answers it on the site.".repeat(20),
    primaryQuery: "delivery playa del carmen",
    sources: [
      { provider: "reddit", url: "https://reddit.example/1", title: "How long is delivery?", excerpt: null },
      { provider: "google_news_rss", url: "https://news.example/2", title: null, excerpt: null },
    ],
  };

  it("carries the finding, the search it answers and the pages it was read from", () => {
    const instruction = findingInstructionFor(finding);
    expect(instruction).toContain("Delivery times worry people");
    expect(instruction).toContain('The search it should answer: "delivery playa del carmen"');
    expect(instruction).toContain("How long is delivery? (https://reddit.example/1)");
    // A source with no title is still cited by its URL, never dropped.
    expect(instruction).toContain("(https://news.example/2)");
    expect(instruction).toContain("Cite what you assert");
  });

  it("bounds a long summary so the instruction stays inside the job's own limit", () => {
    const instruction = findingInstructionFor(finding);
    expect(instruction.length).toBeLessThan(4_000);
    expect(instruction).toContain("What the research found:");
  });

  it("keeps an owner's own topic, and who it is for, when they name one", () => {
    const instruction = topicInstructionFor("The new AI disclosure rules", "small studios");
    expect(instruction).toContain("Write an article about: The new AI disclosure rules.");
    expect(instruction).toContain("It is written for small studios.");
    expect(instruction).toContain("Cite what you assert");
    expect(topicInstructionFor("A topic", null)).not.toContain("It is written for");
  });
});
