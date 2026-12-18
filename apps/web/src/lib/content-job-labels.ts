/** Job words for the interface, kept in one place so the list and detail cannot disagree. */
import type { ContentKind, JobState } from "./content-jobs";
import type { EditorialEvidenceBlockReason } from "./editorial-evidence";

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

/** Plain words for the bounded evidence-block reasons; never producer copy. */
export const EVIDENCE_REASON_LABEL: Record<EditorialEvidenceBlockReason, string> = {
  assessment_held: "Editorial held this artifact",
  evidence_partial: "Some claims were left unassessed",
  evidence_unsupported: "Some claims were unsupported",
  evidence_unavailable: "Retained evidence is missing or unreadable, so the assessment cannot be trusted",
  evidence_status_unknown: "The evidence status could not be read",
  evidence_counts_unknown: "Evidence counts were missing or malformed",
  evidence_insufficient: "No supported claims were recorded",
  locale_evidence_incomplete: "Per-locale evidence is incomplete for the requested languages",
  outcome_incomplete: "Generation ended before the assessment completed",
  artifact_not_verified: "Not every artifact was verified",
  evidence_not_supported: "The evidence did not support a verified assessment",
};

/** The status tone the existing ops styles understand. */
export function outcomeTone(outcome: string): string {
  if (outcome === "succeeded") return "succeeded";
  if (outcome === "running") return "running";
  if (outcome === "held" || outcome === "missed") return "waiting_human";
  return "failed";
}
