/**
 * The owner's Today, as facts: what failed and when, what this view cannot see, and the state of the
 * marketing review. Pure functions over records the page has already read; nothing here reads,
 * writes or guesses. A value that was not read is null, which the page shows as "Unknown", never 0.
 */
import { KIND_LABEL } from "./content-job-labels";
import type { ContentJobListItem } from "./content-jobs";
import type { readPriorities } from "./marketing-priorities";
import { reviewRefresh } from "./marketing-projection";

export type TodayAlertKind = "failure" | "review" | "coverage";

export type TodayAlert = {
  /** Stable for the record; with `revision` it keys a hide, so a changed record shows again. */
  id: string;
  revision: string;
  kind: TodayAlertKind;
  title: string;
  detail: string;
  meta?: string;
  href?: string;
  actionLabel?: string;
  /** Review and coverage notes may be hidden by the owner. Failures never are. */
  optional: boolean;
};

export type TodayStatus = { label: string; value: string | null; href: string };

export type PrioritiesRead = Awaited<ReturnType<typeof readPriorities>> | null;

const RANK: Record<TodayAlertKind, number> = { failure: 0, review: 1, coverage: 2 };

/** "28 Dec" in UTC, the calendar every other date on the workspace uses (lib/plain `dayLabel`). */
export function shortDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

/** "Wednesday · 30 December 2026". */
export function todayLine(now: Date): string {
  const weekday = now.toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  const day = now.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  return `${weekday} · ${day}`;
}

const FAILED_OUTCOMES = new Set<ContentJobListItem["latestOutcome"]>(["failed", "missed", "delivery_unknown"]);

const OUTCOME_WORDS: Record<string, { verb: string; detail: string }> = {
  failed: { verb: "failed", detail: "This attempt could not produce the content. Check for saved work before retrying." },
  missed: { verb: "was missed", detail: "The scheduled time passed without a run, so nothing was produced." },
  delivery_unknown: {
    verb: "has an unknown delivery",
    detail: "It may or may not have reached its destination. Check there before running it again.",
  },
};

/**
 * One alert per job whose latest attempt failed, was missed, or ended with an unknown delivery.
 * Archived jobs are left out: nobody is waiting on them. The date is the attempt's own.
 */
export function jobFailures(jobs: ContentJobListItem[], base: string, returnScope = ""): TodayAlert[] {
  return jobs
    .filter((job) => job.state !== "archived" && FAILED_OUTCOMES.has(job.latestOutcome))
    .map((job) => {
      const words = OUTCOME_WORDS[job.latestOutcome!]!;
      const when = shortDate(job.latestAt);
      const kind = KIND_LABEL[job.contentKind] ?? "Content";
      const name = job.subject?.trim() ? `${kind} “${job.subject.trim()}”` : kind;
      const next = shortDate(job.nextDueAt);
      const meta =
        job.state === "paused"
          ? "Schedule paused · no next attempt"
          : next
            ? `Next attempt ${next}`
            : "No next attempt scheduled";
      return {
        id: `job:${job.id}`,
        revision: job.latestAt ?? "unknown",
        kind: "failure" as const,
        title: `${name} ${words.verb}${when ? ` on ${when}` : " (date not recorded)"}`,
        detail: words.detail,
        meta,
        href: `${base}/jobs/${encodeURIComponent(job.id)}${returnScope}`,
        actionLabel: "Open the run",
        optional: false,
      };
    });
}

/** What the leads records say Today cannot show, or has failed to tell the owner. */
export function leadsAlerts({
  failedNotifications,
  readable,
  leadsHref,
}: {
  failedNotifications: number;
  readable: boolean;
  leadsHref: string;
}): TodayAlert[] {
  const alerts: TodayAlert[] = [];
  if (failedNotifications > 0) {
    alerts.push({
      id: "leads:notifications",
      revision: String(failedNotifications),
      kind: "failure",
      title:
        failedNotifications === 1
          ? "A lead's notification email could not be sent"
          : `${failedNotifications} lead notification emails could not be sent`,
      detail:
        failedNotifications === 1
          ? "A message from your website arrived, but the email telling you about it could not be sent."
          : `${failedNotifications} messages from your website arrived, but the emails telling you about them could not be sent.`,
      href: `${leadsHref}?failed=1`,
      actionLabel: "Open the messages",
      optional: false,
    });
  }
  if (!readable) {
    alerts.push({
      id: "leads:coverage",
      revision: "provider",
      kind: "coverage",
      title: "Form messages are not readable here",
      detail: "This site's forms belong to its website provider, so Today cannot show or count its leads.",
      href: leadsHref,
      actionLabel: "Open Leads",
      optional: true,
    });
  }
  return alerts;
}

/** The newest form message the feed read, as a status value. */
export function leadsStatus(readable: boolean, newestMessageAt: string | null, failedNotifications: number): string | null {
  if (!readable) return "Not readable here";
  if (failedNotifications > 0) return `${failedNotifications} not emailed`;
  const when = shortDate(newestMessageAt);
  return when ? `Last message ${when}` : "No messages yet";
}

/**
 * The marketing review for this site, from `readPriorities`. "unconnected" is a fact (no strategy
 * review exists for this site); "unavailable" means it could not be read, so the value is Unknown.
 */
export function marketingReview(read: PrioritiesRead, marketingHref: string): { status: string | null; alert: TodayAlert | null } {
  if (read === null) return { status: null, alert: null };
  if (read === "unavailable") {
    return {
      status: null,
      alert: {
        id: "marketing:review",
        revision: "unavailable",
        kind: "review",
        title: "Marketing review could not be read",
        detail: "This view cannot confirm the review state right now. Nothing was changed.",
        href: marketingHref,
        actionLabel: "Open Marketing",
        optional: true,
      },
    };
  }
  if (read === "unconnected") {
    return {
      status: "No review connected",
      alert: {
        id: "marketing:review",
        revision: "unconnected",
        kind: "review",
        title: "No strategy review connected",
        detail: "Marketing has no strategy review for this site, so its research has no assessment here.",
        href: marketingHref,
        actionLabel: "Open Marketing",
        optional: true,
      },
    };
  }
  const waiting = read.items.filter((item) => item.status === "proposed" || item.status === "conditional").length;
  const questions = read.questions.length;
  // A hidden note comes back when the plan moves on or a new proposal or question arrives.
  const revision = `${read.planRevision}:${waiting}:${questions}`;
  const asks = [
    waiting ? `${waiting} ${waiting === 1 ? "proposal" : "proposals"}` : null,
    questions ? `${questions} open ${questions === 1 ? "question" : "questions"}` : null,
  ].filter(Boolean);
  const refresh = reviewRefresh(read);
  if (refresh) {
    const failed = refresh.state === "failed";
    return {
      status: read.status === "reviewed" && asks.length
        ? `${refresh.status} · Earlier review: ${asks.join(" · ")}`
        : refresh.status,
      alert: {
        id: "marketing:review-attempt",
        revision: `${refresh.cutoff}:${refresh.attemptedAt}:${refresh.attempt}:${refresh.state}`,
        kind: failed ? "failure" : "review",
        title: refresh.title,
        detail: refresh.detail,
        href: `${marketingHref}#mk-work-title`,
        actionLabel: "View Marketing review status",
        optional: !failed,
      },
    };
  }
  if (read.status === "failed") {
    return {
      status: "Review failed",
      alert: {
        id: "marketing:review",
        revision,
        kind: "failure",
        title: "The marketing review failed",
        detail: "The last strategy review did not finish. Earlier proposals stay as they were.",
        href: marketingHref,
        actionLabel: "Open Marketing",
        optional: false,
      },
    };
  }
  if (read.status === "running" || read.status === "pending") {
    return { status: "Review in progress", alert: null };
  }
  if (read.status === "unreviewed") {
    return {
      status: "Not reviewed",
      alert: {
        id: "marketing:review",
        revision,
        kind: "review",
        title: "Research collected · not yet reviewed",
        detail: "Sources were gathered. This view cannot confirm whether anyone has assessed them.",
        href: marketingHref,
        actionLabel: "Open Marketing",
        optional: true,
      },
    };
  }
  return {
    status: asks.length ? asks.join(" · ") : "Reviewed",
    alert: asks.length
      ? {
          id: "marketing:review",
          revision,
          kind: "review",
          title: `The marketing review has ${asks.join(" and ")} for you`,
          detail: "Read the case for each before deciding. Nothing starts until it is accepted.",
          href: marketingHref,
          actionLabel: "Open Marketing",
          optional: true,
        }
      : null,
  };
}

/** Failures first, then the review state, then coverage gaps; the source order within a kind. */
export function orderAlerts(alerts: TodayAlert[]): TodayAlert[] {
  return alerts
    .map((alert, index) => ({ alert, index }))
    .sort((a, b) => RANK[a.alert.kind] - RANK[b.alert.kind] || a.index - b.index)
    .map(({ alert }) => alert);
}

export const hideKey = (alert: Pick<TodayAlert, "id" | "revision">) => `${alert.id}@${alert.revision}`;
