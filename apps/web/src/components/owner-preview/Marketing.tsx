"use client";

/**
 * Marketing workspace for the interactive owner preview (platform #50).
 *
 * Preview only: not mounted by any production route and it never writes. Every route is a
 * separate view rendered from `page`; links call `go(route)`. All business wording arrives in
 * `data` (see `MarketingData`), so nothing here names a customer. `reviewed` swaps the
 * disconnected production state for an isolated, clearly labelled experimental review when the
 * data carries one; the operational records are the same in both.
 *
 * Routes: marketing (briefing), marketing/strategy, marketing/investigations[/<specialist>],
 * marketing/opportunities[/<proposal>], marketing/search, marketing/delivery, marketing/results,
 * marketing/drafts, marketing/run, marketing/research, marketing/notes.
 */
import type { ReactNode } from "react";
import { MkNotFound, MkTabs, tabOf } from "./MarketingParts";
import {
  BriefingView,
  DeliveryView,
  InvestigationsView,
  OpportunitiesView,
  ResultsView,
  StrategyView,
} from "./MarketingViews";
import {
  ReviewedBriefing,
  ReviewedDelivery,
  ReviewedInvestigations,
  ReviewedOpportunities,
  ReviewedProposal,
  ReviewedResults,
  ReviewedSpecialist,
  ReviewedStrategy,
} from "./MarketingReviewed";
import { DraftsDetail, NotesDetail, ResearchDetail, RunDetail, SearchDetail } from "./MarketingDetails";

/* ------------------------------------------------------------------ data contract */

/** A route inside the owner app, passed to `go`. Marketing routes or cross-links (today, settings, …). */
export type MkRoute = string;

export type MkAction = { label: string; to: MkRoute };

/** One draft offered in a choice. `effect` says what choosing it does to recipients and the other draft. */
export type MkDraftOption = {
  key: string;
  author: string;
  title: string;
  angle: string;
  effect: string;
};

/** A grouped choice the owner can make: several artifacts, one decision. */
export type MkDecision = {
  id: string;
  source: string; // "Newsletter / 28 Dec"
  headline: string;
  safety: string; // what has not happened yet (e.g. not sent)
  primary: MkAction;
  question: string; // the detail view's heading
  intro: string;
  options: MkDraftOption[];
  consequence: string; // what selection changes, and what stays separate
  contextLink?: MkAction;
};

/** A failed attempt of a recurring job. Cause only when the attempt recorded one. */
export type MkFailure = {
  id: string;
  source: string; // "Work / Article"
  headline: string;
  title: string;
  attempt: string; // "28 Dec · Preparation failed"
  cause: string | null;
  schedule: string; // "Schedule active · next attempt …"
  scheduleState: string;
  nextAttempt: string;
  guidance: string;
  primary: MkAction;
  links: MkAction[];
  /** Who acts next, only when a record says so. */
  nextActor: string | null;
};

/**
 * A dated research item. `sourceDate` is the source's own date; `collection` names the collection
 * run it was gathered in only when a record links them (null otherwise — never inferred by date).
 */
export type MkResearchItem = {
  sourceDate: string;
  outlet: string;
  headline: string;
  effect: string;
  collection: string | null;
};

export type MkResearch = {
  headline: string;
  collected: string; // date of the collection run, e.g. "29 Dec"
  /** What the collection record does and doesn't say about its contents. */
  collectionNote: string;
  /** Production: the review state as it bears on research. */
  reviewState: string;
  /** Reviewed: how the experimental review relates to these items, without claiming it used them. */
  reviewedNote: string;
  primary: MkAction;
  items: MkResearchItem[];
  links: MkAction[];
  reviewedLinks: MkAction[];
};

/** A compact status link on the briefing. `value: null` renders as Unknown — missing is never zero. */
export type MkStatus = { label: string; value: string | null; note: string; to: MkRoute };

/** A search-planning group: counts as reported by the planning board, in its own units. */
export type MkSearchGroup = {
  title: string;
  scope: string; // "Open group · 7 pages"
  board: { open: number | null; ready: number | null; unit: string; source: string };
  firstTask: { question: string; detail: string };
  links: MkAction[];
};

/** A unit of work for Delivery. `kind` keeps assignments, attempts, drafts and releases apart. */
export type MkWork = {
  id: string;
  kind: "attempt" | "draft" | "release" | "search" | "schedule";
  kindLabel: string;
  title: string;
  state: string;
  tone: "fail" | "wait" | "ok" | "plain";
  linked: string; // link to a marketing decision, or the honest "No linked … verified"
  to: MkRoute;
};

/** Counts of different units shown side by side, never summed or relabelled. */
export type MkCount = { label: string; value: number | null; unit: string; source: string };

export type MkNotes = { title: string; scope: string; body: string; link: MkAction };

/** The state when no trusted strategy review is connected. */
export type MkReviewGap = {
  state: string;
  lastKnown: string | null;
  missing: string;
  nextStep: string | null;
  profileWhere: MkAction;
};

export type MkProduction = {
  dateLine: string; // "Wednesday · 30 December 2026"
  scope: string; // "Across the business"
  decision: MkDecision | null;
  failure: MkFailure | null;
  research: MkResearch | null;
  status: MkStatus[];
  search: MkSearchGroup | null;
  notes: MkNotes | null;
  work: MkWork[];
  counts: MkCount[];
  reviewGap: MkReviewGap;
  /** Why no specialist assessment is shown, without claiming none exists. */
  assessmentGap: string;
  /** Why no director proposal or question is shown. */
  proposalGap: string;
  /** Lead for Delivery: what the recorded links do and don't establish. */
  deliveryNote: string;
  measurementGap: string;
  /** Where results evidence lives outside Marketing (Analytics, Leads, connections). */
  resultsLinks: MkAction[];
  /** Cross-links under the briefing status (Today, connections). */
  briefLinks: MkAction[];
  quiet: string; // dated quiet state when nothing else needs the owner
};

/* ----- experimental reviewed case */

export type MkFinding = {
  observation: string;
  implication: string;
  uncertainty: string;
  refs: number;
  evidence: string;
  sharedWith: string[]; // proposal ids that cite a shared source
};

export type MkSpecialist = {
  id: string;
  role: string;
  glyph: string; // svg path
  sourceRefs: number;
  assessment: string;
  findings: MkFinding[];
};

export type MkProposal = {
  id: string;
  number: string; // "01"
  state: string; // "Proposed" | "Needs verification"
  approval: string; // "No approval recorded"
  title: string;
  observation: string;
  case: string;
  rationale: string;
  disposition: string; // "Change" | "Continue"
  evidence: { count: number; kinds: string; specialists: string[] };
  change: string;
  ownerRole: string;
  uncertainty: string;
  measure: string;
  hold: { condition: string; reason: string; delivered: string } | null;
  delivery: string;
  measurement: string;
};

export type MkTrailStep = { label: string; text: string; to: MkRoute; link: string };

export type MkReview = {
  banner: string; // "Experimental review · No live actions"
  label: string; // "Director’s strategy · Evidence through 30 Dec"
  dated: string; // "Director · 30 Dec 2026"
  objective: string;
  rationale: string;
  reviewed: string; // what the director reviewed
  audience: string;
  channels: string[];
  offer: string;
  continuity: string;
  measure: string;
  measureTitle: string;
  window: string;
  path: MkStatus[];
  trailTitle: string;
  trail: MkTrailStep[];
  featured: string; // proposal id carried on the briefing
  featuredLabel: string;
  aside: { label: string; title: string; text: string; to: MkRoute; link: string };
  specialistsNote: string;
  specialists: MkSpecialist[];
  proposals: MkProposal[];
  deliveryTitle: string;
  deliveryText: string;
  separateActivity: { title: string; text: string; to: MkRoute } | null;
  footer: string;
};

export type MarketingData = {
  production: MkProduction;
  review: MkReview | null;
};

export type MarketingProps = {
  page: string;
  go: (page: string) => void;
  data: MarketingData;
  reviewed: boolean;
};

/* ------------------------------------------------------------------ router */

export function Marketing({ page, go, data, reviewed }: MarketingProps) {
  const review = reviewed ? data.review : null;
  const p = data.production;
  const [, view = "", detail] = page.split("/");
  let body: ReactNode;

  switch (view) {
    case "":
      body = review ? <ReviewedBriefing r={review} p={p} go={go} /> : <BriefingView p={p} go={go} />;
      break;
    case "strategy":
      body = review ? <ReviewedStrategy r={review} go={go} /> : <StrategyView p={p} go={go} />;
      break;
    case "investigations":
      if (detail) {
        const s = review?.specialists.find((x) => x.id === detail);
        body = s && review ? <ReviewedSpecialist r={review} s={s} go={go} /> : <MkNotFound go={go} to="marketing/investigations" />;
      } else body = review ? <ReviewedInvestigations r={review} go={go} /> : <InvestigationsView p={p} go={go} />;
      break;
    case "opportunities":
      if (detail) {
        const o = review?.proposals.find((x) => x.id === detail);
        body = o && review ? <ReviewedProposal r={review} o={o} go={go} /> : <MkNotFound go={go} to="marketing/opportunities" />;
      } else body = review ? <ReviewedOpportunities r={review} p={p} go={go} /> : <OpportunitiesView p={p} go={go} />;
      break;
    case "delivery":
      body = review ? <ReviewedDelivery r={review} p={p} go={go} /> : <DeliveryView p={p} go={go} />;
      break;
    case "results":
      body = review ? <ReviewedResults r={review} go={go} /> : <ResultsView p={p} go={go} />;
      break;
    case "drafts":
      body = p.decision ? <DraftsDetail d={p.decision} go={go} /> : <MkNotFound go={go} to="marketing" />;
      break;
    case "run":
      body = p.failure ? <RunDetail f={p.failure} go={go} /> : <MkNotFound go={go} to="marketing/delivery" />;
      break;
    case "research":
      body = p.research ? (
        <ResearchDetail r={p.research} reviewed={Boolean(review)} go={go} />
      ) : (
        <MkNotFound go={go} to="marketing/investigations" />
      );
      break;
    case "search":
      body = p.search ? <SearchDetail s={p.search} go={go} /> : <MkNotFound go={go} to="marketing/opportunities" />;
      break;
    case "notes":
      body = p.notes ? <NotesDetail n={p.notes} go={go} /> : <MkNotFound go={go} to="marketing" />;
      break;
    default:
      body = <MkNotFound go={go} to="marketing" />;
  }

  return (
    <div className="mk" data-state={review ? "reviewed" : "production"}>
      {reviewed && !data.review ? (
        <p className="mk-flag">No reviewed example is available, so this is the connected production state.</p>
      ) : null}
      {review ? <p className="mk-flag mk-flag-exp">{review.banner}</p> : null}
      <MkTabs active={tabOf(view)} go={go} />
      <div className="mk-view" key={page}>
        {body}
      </div>
    </div>
  );
}
