import { isSafeHttpUrl, type ResearchFinding } from "./research";

/**
 * The instruction an article job is given when the owner asks the writer to write about research.
 *
 * Two ways in, one shape: a finding the engine made (its theme, what it found, the search it wants
 * answered, and the sources it was built from) or a topic the owner named themselves (a news story
 * they saw, a subject the engine did not find). The finding path cites only the sources the
 * record already holds; the writer is never asked to go and fetch a URL itself.
 *
 * The last line is the platform's standing rule for every lane — cite what you assert — and it is
 * here because it is what the person asking is asking for, not a detail of the writer.
 */
const CITE = "Use the business facts and the research in the manifest. Cite what you assert; if the sources do not support a claim, say less rather than guess.";

const MAX_SUMMARY = 1_200;
const MAX_CITED_SOURCES = 5;

function cited(finding: Pick<ResearchFinding, "sources">): string | null {
  const sources = finding.sources.filter((source) => isSafeHttpUrl(source.url)).slice(0, MAX_CITED_SOURCES);
  if (!sources.length) return null;
  return [
    "Sources behind this finding:",
    ...sources.map((source) => `- ${source.title ?? source.provider ?? "Source"} (${source.url})`),
  ].join("\n");
}

/** The brief for an article written from one research finding. */
export function findingInstructionFor(
  finding: Pick<ResearchFinding, "theme" | "summary" | "primaryQuery" | "sources" | "implication">,
): string {
  return [
    `Write an article for this business about something the research found: ${finding.theme}.`,
    `What the research found: ${finding.summary.slice(0, MAX_SUMMARY)}`,
    finding.implication ? `Why it matters: ${finding.implication.slice(0, MAX_SUMMARY)}` : null,
    finding.primaryQuery ? `The search it should answer: "${finding.primaryQuery}".` : null,
    cited(finding),
    CITE,
  ]
    .filter((part): part is string => Boolean(part))
    .join("\n\n");
}

/** The brief for an article the owner asked for by name: a topic, or a news story they saw. */
export function topicInstructionFor(topic: string, audience?: string | null): string {
  return [
    `Write an article about: ${topic}.`,
    audience ? `It is written for ${audience}.` : null,
    CITE,
  ]
    .filter((part): part is string => Boolean(part))
    .join("\n\n");
}
