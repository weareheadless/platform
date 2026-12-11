/**
 * What the assistant still needs from the owner.
 *
 * The business record is what the assistant, the writing and the SEO lane all work from. It is
 * filled by the owner, and an empty or partial record is not a fact about the business: it is a
 * gap. One definition of that gap, read by the screens that offer to fill it and by the prompt
 * that has to ask for it, so they can never disagree about whether the owner has been asked.
 */
import type { BusinessProfile } from "./profile";

export type RecordGap = "name" | "offers" | "audience";

/** The gap in the owner's words, for the line that says what is still unknown. */
export const GAP_WORDS: Record<RecordGap, string> = {
  name: "the business name",
  offers: "what you offer",
  audience: "who it is for",
};

/** The same three, as the one-word chips the banner counts: a record at a glance, not a form. */
export const GAP_LABELS: Record<RecordGap, string> = {
  name: "Name",
  offers: "Offer",
  audience: "Audience",
};

/**
 * The three things a writer cannot invent: what the business is called, what it offers and who it
 * is for. Where it works, how it should sound and any facts it wants stated are welcome but not
 * required — an owner with no fixed hours is not an owner who has not answered, so a missing one
 * is never a reason to keep asking.
 */
export function recordGaps(profile: BusinessProfile | null): RecordGap[] {
  if (!profile) return ["name", "offers", "audience"];
  const gaps: RecordGap[] = [];
  if (!profile.name?.trim()) gaps.push("name");
  if (!profile.services.length) gaps.push("offers");
  if (!profile.audience?.trim() && !profile.market?.trim()) gaps.push("audience");
  return gaps;
}

/** "the business name, what you offer and who it is for" */
export function gapSentence(gaps: RecordGap[]): string {
  const words = gaps.map((gap) => GAP_WORDS[gap]);
  if (!words.length) return "";
  if (words.length === 1) return words[0]!;
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** True while the owner still has something to tell the assistant about their own business. */
export function recordNeedsOwner(profile: BusinessProfile | null): boolean {
  return recordGaps(profile).length > 0;
}
