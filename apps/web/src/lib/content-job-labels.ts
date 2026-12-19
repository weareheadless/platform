/** Job words for the interface, kept in one place so the list and detail cannot disagree. */
import type { ContentKind, JobState } from "./content-jobs";

export const KIND_LABEL: Record<ContentKind, string> = {
  article: "Article",
  collection_entry: "Collection entry",
  social: "Social post",
  newsletter: "Newsletter",
};

export const OUTCOME_LABEL: Record<string, string> = {
  running: "Running",
  succeeded: "Done",
  held: "Waiting on you",
  failed: "Failed",
  missed: "Missed",
  delivery_unknown: "Delivery unknown",
};

export const STATE_LABEL: Record<JobState, string> = {
  active: "Active",
  paused: "Paused",
  archived: "Archived",
};

/** The status tone the existing ops styles understand. */
export function outcomeTone(outcome: string): string {
  if (outcome === "succeeded") return "succeeded";
  if (outcome === "running") return "running";
  if (outcome === "held" || outcome === "missed") return "waiting_human";
  return "failed";
}
