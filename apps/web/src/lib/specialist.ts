import type { Review } from "./marketing-projection";

export const specialists = {
  marketing: { name: "Marketing director", action: "Talk to Marketing", help: "Discuss the strategy, a finding or a question from the team." },
  analytics: { name: "Data analyst", action: "Ask Analytics", help: "Compare performance and find out what the numbers can explain." },
  today: { name: "Executive assistant", action: "Ask about today", help: "Sort priorities and decide who should act next." },
  leads: { name: "Sales assistant", action: "Ask about leads", help: "Plan a follow-up privately. Visitors cannot see this conversation." },
  settings: { name: "Platform support", action: "Ask for help", help: "Get setup guidance. This conversation cannot change your settings." },
};
export type Specialist = keyof typeof specialists;
export type Question = {
  id: string; text: string; revision: string;
  previousTurnId?: string; followUp?: string | null;
};
export type Intent = "answer" | "discuss" | "defer";
export type Topic = { role: Specialist; siteId: string | null; question?: Question; intent?: Intent; source?: string };
export const SPECIALIST_OPEN = "specialist:open";

export function workspaceRole(section: string): Specialist | "website" {
  if (section === "feed") return "today";
  if (section === "website") return "website";
  return Object.hasOwn(specialists, section) ? section as Specialist : "today";
}

/** The projection has no opaque question id. Plan revision alone can stay zero for many cycles. */
export function questionRef(review: Review, q: Review["questions"][number]): Question {
  const id = JSON.stringify([review.investigationCycle, review.planRevision, q.fact, q.revision, q.baseRevision,
    q.question, q.requests.map(r => [r.opportunity, r.opportunityRevision, review.items.find(i => i.id === r.opportunity)?.cycle])]);
  return { id, text: q.question, revision: String(review.planRevision) };
}
