import { z } from "zod";
import { marketingRevision } from "./marketing-strategy";
import type { Intent } from "./specialist";

const text = z.string().trim().min(1);
export const reconsideration = z.array(z.object({
  opportunity: z.string().min(1),
  revision: marketingRevision,
  advice: text,
}).strict());
const reply = z.object({
  answer: text,
  followUp: text.nullable(),
  reconsideration,
}).strict();

export function parseAssessmentReply(content: string, intent: Intent,
  requests: readonly { opportunity: string; opportunityRevision: number }[]) {
  const result = reply.parse(JSON.parse(content));
  if (intent === "defer" && result.followUp !== null) throw new Error("Deferral cannot ask a follow-up");

  const key = (opportunity: string, revision: number) => JSON.stringify([opportunity, revision]);
  const remaining = new Set(intent === "answer" ? requests.map(r => key(r.opportunity, r.opportunityRevision)) : []);
  for (const entry of result.reconsideration) {
    if (!remaining.delete(key(entry.opportunity, entry.revision))) throw new Error("Unexpected or duplicate reconsideration");
  }
  if (remaining.size) throw new Error("Missing reconsideration");
  return result;
}
