import { describe, expect, it } from "vitest";

import { articleInstructionFor } from "@/lib/recommendation-instruction";

/**
 * The instruction is the whole brief Editorial gets for a draft written from a recommendation.
 * If a line is dropped here, the writer cannot know it; nothing downstream can recover it.
 */
describe("an article written from a recommendation", () => {
  it("carries the change, the reason, the searches and the measure, in that order", () => {
    const instruction = articleInstructionFor({
      title: "Add a page answering 'parking near the clinic'",
      action: "Write a short page explaining where clients can park.",
      rationale: "The page is seen 1,200 times and answers nothing.",
      successMeasure: "The query stops appearing in the opportunity list.",
      queries: ["parking near the clinic", "clinic parking"],
    });

    expect(instruction.split("\n")).toEqual([
      "Write the article this recommendation asks for. Write a short page explaining where clients can park.",
      "Why it matters: The page is seen 1,200 times and answers nothing.",
      "Searches it should answer: parking near the clinic; clinic parking.",
      "It is doing its job when: The query stops appearing in the opportunity list.",
      "Use the business facts and the research in the manifest. Cite what you assert; if the sources do not support a claim, say less rather than guess.",
    ]);
  });

  it("asks for the subject when the recommendation has no recorded change", () => {
    const instruction = articleInstructionFor({
      title: "Explain how the workshop prices a repair",
      action: null,
      rationale: null,
      successMeasure: null,
      queries: [],
    });

    expect(instruction.split("\n")).toEqual([
      "Write the article this recommendation asks for: Explain how the workshop prices a repair.",
      "Use the business facts and the research in the manifest. Cite what you assert; if the sources do not support a claim, say less rather than guess.",
    ]);
  });

  it("keeps the citation rule even when every other line is missing", () => {
    const instruction = articleInstructionFor({ title: "Anything", action: null, rationale: null, successMeasure: null, queries: undefined });
    expect(instruction).toContain("Cite what you assert");
    expect(instruction).toContain("Anything");
  });
});
