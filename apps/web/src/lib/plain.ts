/**
 * The interface's vocabulary: what the systems record, said the way a business owner would.
 *
 * The raw words are never thrown away. Every translation here returns the source's own text
 * as `detail`, and the screens put it behind a "Details" disclosure, so the operator can still
 * read exactly what the gate or the scheduler said.
 */

export type LaneCopy = { name: string; what: string; noun: string; plural: string };

export const LANES: Record<string, LaneCopy> = {
  website: { name: "Website", what: "Improvements to your site, checked against Google.", noun: "change", plural: "changes" },
  social: { name: "Social posts", what: "Posts on your Facebook page.", noun: "post", plural: "posts" },
  articles: { name: "Articles", what: "Articles on your blog.", noun: "article", plural: "articles" },
  newsletter: { name: "Newsletter", what: "Your weekly email to subscribers.", noun: "newsletter", plural: "newsletters" },
};

export function laneName(id: string): string {
  return LANES[id]?.name ?? id;
}

/** How a content state reads on a card. */
export const STATE_COPY: Record<string, { label: string; tone: "good" | "act" | "bad" | "calm" }> = {
  published: { label: "Published", tone: "good" },
  ready: { label: "Ready to go out", tone: "calm" },
  approved: { label: "Idea approved", tone: "calm" },
  in_progress: { label: "Being written", tone: "calm" },
  needs_you: { label: "Needs you", tone: "act" },
  failed: { label: "Didn't go out", tone: "bad" },
  unsent: { label: "Never sent", tone: "bad" },
  expired: { label: "Expired, never made", tone: "calm" },
};

/** The tabs of the Content page: a person thinks in these, not in seven states. */
export const VIEWS: { id: string; label: string; states: string[]; empty: string }[] = [
  { id: "waiting", label: "Needs you", states: ["needs_you"], empty: "Nothing is waiting for you. Everything is moving on its own." },
  { id: "published", label: "Published", states: ["published"], empty: "Nothing has been published here yet." },
  { id: "next", label: "Coming up", states: ["ready", "in_progress"], empty: "Nothing is being prepared right now." },
  { id: "ideas", label: "Ideas", states: ["approved"], empty: "No approved ideas are waiting to be made." },
  { id: "problems", label: "Didn't work", states: ["failed", "unsent"], empty: "Nothing has gone wrong. Good." },
];

/**
 * The fourteen things CrawlSEO looks for, said the way an owner would say them. The code is
 * kept (it is what the detectors and the brief are keyed by); only the label is translated.
 */
export const IDEA_KINDS: Record<string, { label: string; what: string }> = {
  O1_winnable_rank: { label: "A ranking you can win", what: "A search you already appear for, with room to climb." },
  O2_striking_distance: { label: "Close to page one", what: "A page sitting just behind the first page of Google." },
  O3_content_gap: { label: "Missing content", what: "Something people search for that no page answers." },
  O4_aeo_citation_gap: { label: "An AI answer we're missing from", what: "An AI answer cites your competitors and not you." },
  O5_aeo_presence_gap: { label: "Not in AI answers", what: "A question AI assistants answer without mentioning you." },
  O6_business_fact_mismatch: { label: "A fact that's wrong", what: "The site says something that isn't true any more." },
  O7_technical_defect: { label: "Something technical", what: "A crawl problem that holds the site back." },
  O8_structured_data_gap: { label: "Missing structured data", what: "Markup that helps Google read the page as what it is." },
  O9_backlink_gap: { label: "Missing links in", what: "Other sites could point at this page and don't." },
  O10_cannibalization: { label: "Two pages competing", what: "Two of your pages chase the same search and split the result." },
  O11_freshness_decay: { label: "Out of date", what: "A page that was current and has stopped being so." },
  O12_page_experience: { label: "A slow or awkward page", what: "The page is harder to use than it should be." },
  O13_user_pain_point: { label: "Something people struggle with", what: "A real question from customers the site doesn't answer." },
  O14_offer_positioning_gap: { label: "Not saying what you offer", what: "The page doesn't say plainly what you sell or who it is for." },
};

export function ideaKind(type: string | null | undefined): { label: string; what: string } {
  if (!type) return { label: "Idea", what: "" };
  return IDEA_KINDS[type] ?? { label: type.replace(/^O\d+_/, "").replace(/_/g, " "), what: "" };
}

/** How strong the finding is, in one word. "Measured" is the only one that is a fact. */
export const IDEA_EVIDENCE: Record<string, { label: string; what: string }> = {
  measured: { label: "Measured", what: "From data we collected about your site." },
  estimated: { label: "Estimated", what: "Worked out from the market, not yet seen on your site." },
  technical: { label: "Checked", what: "Seen directly by crawling the site." },
  hypothesis: { label: "Unconfirmed", what: "A lead worth a look, not yet backed by data." },
};

export function ideaEvidence(evidenceClass: string | null | undefined): { label: string; what: string } | null {
  if (!evidenceClass) return null;
  return IDEA_EVIDENCE[evidenceClass] ?? { label: evidenceClass, what: "" };
}

/** Where a finding is in the owner's world, not the workflow's. */
export const IDEA_STATUS: Record<string, { label: string; tone: "good" | "act" | "calm" | "muted" }> = {
  detected: { label: "New", tone: "act" },
  accepted: { label: "Accepted", tone: "calm" },
  in_progress: { label: "Being done", tone: "calm" },
  delivered: { label: "Done", tone: "good" },
  parked: { label: "Set aside", tone: "muted" },
  rejected: { label: "Turned down", tone: "muted" },
  closed: { label: "Finished", tone: "good" },
};

export function ideaStatus(status: string): { label: string; tone: "good" | "act" | "calm" | "muted" } {
  return IDEA_STATUS[status] ?? { label: status, tone: "muted" };
}

const GATE_CODES: Record<string, string> = {
  FACT_UNSUPPORTED: "A number or fact isn't backed by the page it comes from.",
  FIGURE_UNSUPPORTED: "A number or date isn't backed by our research.",
  CLAIM_UNSUPPORTED: "A claim isn't backed by a source.",
  FACT_UNSOURCED: "A fact doesn't say where it comes from.",
  FACT_OFF_PAGE: "A line comes from a different page than the one this post promotes.",
  MISSING_PROVENANCE: "The picture needs a known source before it can be used.",
  UNREPRESENTED: "This topic isn't one your brand covers.",
  CAPTION_HOOK_LONG: "The first line is too long; Facebook would cut it off.",
  CAPTION_BLOB: "The caption is one long paragraph and hard to read.",
};

const GATE_PREFIX = /^The editorial gate held it:\s*/;

/**
 * A held or failed item's reason, as one or two plain sentences plus the original text.
 * Codes the gate writes (`FACT_UNSUPPORTED: …`) map to a sentence each; anything else keeps
 * a general sentence and the full original in `detail`.
 */
export function plainReason(reason: string | null, state: string, kind: string): { lines: string[]; detail: string | null } {
  if (!reason) return { lines: [], detail: null };
  if (kind === "newsletter") {
    if (state === "needs_you") return { lines: ["It's ready in HubSpot. Nobody has sent it yet."], detail: reason };
    if (state === "unsent") return { lines: ["This week went by without it being sent."], detail: reason };
  }
  if (GATE_PREFIX.test(reason)) {
    const body = reason.replace(GATE_PREFIX, "");
    const codes = [...body.matchAll(/\b([A-Z][A-Z_]{4,}):/g)].map((match) => match[1]!);
    const lines = [...new Set(codes.map((code) => GATE_CODES[code]).filter((line): line is string => Boolean(line)))];
    return {
      lines: lines.length ? lines : ["Our fact-checker wants a second look before this goes out."],
      detail: body,
    };
  }
  if (state === "needs_you" && kind === "article" && /waiting for approval/.test(reason)) {
    return { lines: ["Written and checked. It goes live when you approve it."], detail: null };
  }
  if (state === "failed") return { lines: ["This didn't go out."], detail: reason };
  return { lines: [reason], detail: null };
}

const DAYS: Record<string, string> = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" };

/** "Mon/Wed/Fri ~06:10 (social-cycle.timer)" → "Monday, Wednesday and Friday, around 06:10". */
export function friendlySchedule(text: string | null): string | null {
  if (!text) return null;
  if (/worker cycle/i.test(text)) return "Checked every few hours, reviewed every month";
  const clean = text.replace(/\s*\([^)]*\)/g, "").trim();
  const match = clean.match(/^([A-Z][a-z]{2}(?:\/[A-Z][a-z]{2})*)\s+(~)?(\d{1,2}:\d{2})$/);
  if (!match) return clean;
  const days = match[1]!.split("/").map((day) => DAYS[day] ?? day);
  const list = days.length > 1 ? `${days.slice(0, -1).join(", ")} and ${days.at(-1)}` : days[0];
  return `Every ${list}, ${match[2] ? "around " : "at "}${match[3]}`;
}

export function dayLabel(iso: string | null): string {
  if (!iso) return "date unknown";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "date unknown";
  const days = Math.floor((Date.now() - date.getTime()) / 86_400_000);
  if (days <= 0 && date.getUTCDate() === new Date().getUTCDate()) return "Today";
  if (days <= 1) return "Yesterday";
  if (days < 7) return date.toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

export function pagePath(url: string | null | undefined): string {
  if (!url) return "";
  return url.replace(/^https?:\/\/[^/]+/, "") || "/";
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}
