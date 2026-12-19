import type { WorkBrief } from "@platform/contracts/brief";

/**
 * The instruction an article job is given when the owner asks for one from a recommendation.
 *
 * The recommendation is the research: its change, its rationale, the searches behind it and its
 * success measure are the brief. The last line is the platform's standing rule for every lane —
 * cite what you assert — and it is here rather than in Editorial because it is what the person
 * asking is asking for, not a detail of the writer.
 */
export function articleInstructionFor(brief: Pick<WorkBrief, "title" | "action" | "rationale" | "successMeasure" | "queries">): string {
  const queries = (brief.queries ?? []).filter(Boolean).slice(0, 6);
  return [
    brief.action ? `Write the article this recommendation asks for. ${brief.action}` : `Write the article this recommendation asks for: ${brief.title}.`,
    brief.rationale ? `Why it matters: ${brief.rationale}` : null,
    queries.length ? `Searches it should answer: ${queries.join("; ")}.` : null,
    brief.successMeasure ? `It is doing its job when: ${brief.successMeasure}` : null,
    "Use the business facts and the research in the manifest. Cite what you assert; if the sources do not support a claim, say less rather than guess.",
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");
}
