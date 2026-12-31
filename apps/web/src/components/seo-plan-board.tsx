import Link from "next/link";
import type { ReactNode } from "react";

import { decidePlanItemAction } from "@/app/c/[customerId]/seo/plan-actions";
import { ActionButton } from "@/components/action-button";
import type {
  CrawlseoPlanBoard,
  CrawlseoPlanBoardCard,
  CrawlseoPlanBoardItem,
  CrawlseoPlanBoardOpportunityGroup,
  CrawlseoPlanBoardStep,
  CrawlseoPlanCardView,
  CrawlseoPlanDecision,
  CrawlseoPlanItemView,
} from "@/lib/crawlseo";
import type { SeoPlanSite } from "@/lib/seo-plan-site";

/**
 * CrawlSEO's plan board, as it answered it.
 *
 * The platform renders the board in CrawlSEO's own order and wording and never
 * re-ranks, recomputes or stores a copy. Accept and dismiss are carried back to
 * CrawlSEO, which owns the decision record.
 */

const PLAN_STATUS: Record<string, string> = {
  proposed: "New",
  accepted: "Accepted",
  dismissed: "Dismissed",
  done: "Done",
  closed: "Closed — no longer seen",
};

const CARD_STATUS: Record<string, string> = {
  open: "Open",
  done: "Done",
  closed: "Closed — no longer seen",
  dismissed: "Dismissed",
  mixed: "Finished",
};

const OPPORTUNITY_STATUS: Record<string, string> = {
  detected: "New",
  accepted: "Accepted",
  in_progress: "In progress",
  delivered: "Delivered",
  parked: "Parked",
  rejected: "Rejected",
  closed: "Closed",
};

function planStatus(status: string): string {
  return PLAN_STATUS[status] ?? status;
}

function cardStatus(status: string): string {
  return CARD_STATUS[status] ?? status;
}

function opportunityStatus(status: string): string {
  return OPPORTUNITY_STATUS[status] ?? status;
}

function opportunityFlag(flag: string): string {
  if (flag === "no longer reproduced") return "No longer seen in the latest crawl";
  if (flag === "expired") return "Expired";
  return flag;
}

function targetLabel(item: CrawlseoPlanItemView, card: CrawlseoPlanBoardCard): string {
  if (item.newPage) {
    if (card.kind === "segment" || item.key.includes(":segment:")) {
      return "A new page offering this to this audience";
    }
    return "A new page for this job";
  }
  if (item.targetUrl) {
    const page = item.pages.find((entry) => entry.url === item.targetUrl) ?? item.pages[0];
    return page?.path ?? item.targetUrl;
  }
  return card.kind === "job" ? "This job's pages" : card.title;
}

function measureValue(measure: string, value: number | null): string {
  if (value === null) return "not measured yet";
  if (measure === "wrong_audience_share") return `${(value * 100).toFixed(1)}%`;
  return String(value);
}

function doneLine(item: CrawlseoPlanItemView, entry: CrawlseoPlanBoardItem): string {
  const rule = entry.ownerDoneWhen || item.doneWhen;
  return `Done when ${rule.charAt(0).toLowerCase()}${rule.slice(1)}.`;
}

function statusTone(status: string): string {
  if (status === "accepted") return "accepted";
  if (status === "done") return "done";
  if (status === "closed") return "closed";
  if (status === "dismissed") return "muted";
  return "new";
}

function PageList({ item }: { item: CrawlseoPlanItemView }) {
  if (item.pages.length === 0) return null;
  return (
    <details className="seo-plan-pages">
      <summary>
        {item.pages.length} {item.pages.length === 1 ? "page" : "pages"}
      </summary>
      <ul>
        {item.pages.map((page) => (
          <li key={page.url}>{page.path || "/"}</li>
        ))}
      </ul>
    </details>
  );
}

function AgentDetails({ label, payload }: { label?: string; payload: unknown }) {
  return (
    <details className="seo-plan-agents">
      <summary>Details for agents{label ? ` · ${label}` : ""}</summary>
      <pre>{JSON.stringify(payload, null, 2)}</pre>
    </details>
  );
}

type BindDecision = (itemId: string, decision: CrawlseoPlanDecision) => () => Promise<void>;

function BoardItem({
  entry,
  card,
  bindDecision,
}: {
  entry: CrawlseoPlanBoardItem;
  card: CrawlseoPlanBoardCard;
  bindDecision: BindDecision | null;
}) {
  const item = entry.item;
  return (
    <li className="seo-plan-item" data-plan-item-key={item.key}>
      <div className="seo-plan-item-head">
        <span className="seo-plan-chip" data-tone={statusTone(item.status)}>
          {planStatus(item.status)}
        </span>
        <span className="seo-plan-target">{targetLabel(item, card)}</span>
      </div>
      <p className="seo-plan-done">{doneLine(item, entry)}</p>
      <p className="seo-plan-numbers">
        Now: {measureValue(item.measure, item.currentValue)} · When added: {measureValue(item.measure, item.baseline.value)} · What is counted:{" "}
        {entry.ownerMeasureLabel || item.measureLabel}
      </p>
      <PageList item={item} />
      {item.decidedBy ? (
        <p className="seo-plan-decided">
          {planStatus(item.status)} by {item.decidedBy}
          {item.decidedAt ? ` · ${item.decidedAt.slice(0, 10)}` : ""}
        </p>
      ) : null}
      {bindDecision && item.id && (item.status === "proposed" || item.status === "accepted") ? (
        <div className="seo-plan-actions">
          {item.status === "proposed" ? (
            <ActionButton
              action={bindDecision(item.id, "accepted")}
              label="Accept"
              busy="Saving…"
            />
          ) : null}
          <ActionButton
            action={bindDecision(item.id, "dismissed")}
            label="Dismiss"
            busy="Saving…"
            variant="quiet"
          />
          <span>Accepting records the decision only; it creates no task.</span>
        </div>
      ) : null}
    </li>
  );
}

function StepBlock({
  step,
  card,
  bindDecision,
  collapsed,
}: {
  step: CrawlseoPlanBoardStep;
  card: CrawlseoPlanBoardCard;
  bindDecision: BindDecision | null;
  collapsed?: boolean;
}) {
  const stepState = step.items.some((entry) => entry.item.status === "accepted") ? "Accepted" : "New";
  return (
    <div className={collapsed ? "seo-plan-step is-collapsed" : "seo-plan-step"}>
      <div className="seo-plan-step-head">
        <span className="seo-plan-step-title">{step.title}</span>
        {step.open ? <span className="seo-plan-chip" data-tone="new">{stepState}</span> : null}
      </div>
      {!collapsed ? (
        <p className="seo-plan-todo">
          <span>What to do: </span>
          {step.ownerAction}
        </p>
      ) : null}
      <ul className="seo-plan-items">
        {step.items.map((entry) => (
          <BoardItem key={entry.item.key} entry={entry} card={card} bindDecision={bindDecision} />
        ))}
      </ul>
    </div>
  );
}

function OpportunityItem({ group, outside }: { group: CrawlseoPlanBoardOpportunityGroup; outside?: boolean }) {
  const card = group.keeper;
  const duplicates = group.duplicates;
  const flags = card.flags.map(opportunityFlag);
  return (
    <li className="seo-plan-opportunity" data-plan-opportunity-id={card.id}>
      <div className="seo-plan-item-head">
        <span className="seo-plan-opp-title">{card.title ?? "Untitled"}</span>
        <span className="seo-plan-chip" data-tone={statusTone(card.status)}>
          {opportunityStatus(card.status)}
        </span>
        {flags.map((flag) => (
          <span key={flag} className="seo-plan-chip" data-tone="warn">
            {flag}
          </span>
        ))}
      </div>
      {card.targetPath ? <p className="seo-plan-path">{card.targetPath}</p> : null}
      {outside && card.reasons.length > 0 ? (
        <p className="seo-plan-why">
          <span>Why it is outside: </span>
          {card.reasons[0]}
        </p>
      ) : null}
      {duplicates.length > 0 ? (
        <details className="seo-plan-duplicates">
          <summary>
            {duplicates.length} duplicate{duplicates.length === 1 ? "" : "s"} folded under this one
          </summary>
          <ul>
            {duplicates.map((duplicate: CrawlseoPlanCardView) => (
              <li key={duplicate.id}>
                {duplicate.title ?? "Untitled"}
                {duplicate.flags.length > 0 ? ` · ${duplicate.flags.map(opportunityFlag).join(", ")}` : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {outside ? (
        <AgentDetails
          label={card.title ?? undefined}
          payload={{ keeper: card, duplicates }}
        />
      ) : null}
    </li>
  );
}

function BoardCard({ card, bindDecision }: { card: CrawlseoPlanBoardCard; bindDecision: BindDecision | null }) {
  return (
    <li className="seo-plan-card" data-plan-card-key={card.key}>
      <div className="seo-plan-card-head">
        <h3>{card.title}</h3>
        <span className="seo-plan-chip" data-tone={statusTone(card.status)}>
          {cardStatus(card.status)}
        </span>
        {card.segmentName ? <span className="seo-plan-chip" data-tone="muted">{card.segmentName}</span> : null}
        {card.newPage ? <span className="seo-plan-chip" data-tone="muted">New page</span> : null}
      </div>
      {card.subtitle && card.subtitle !== card.title ? <p className="seo-plan-subtitle">{card.subtitle}</p> : null}
      {card.pagePaths.length > 0 ? (
        <details className="seo-plan-card-pages">
          <summary>Pages: {card.pagePaths.length}</summary>
          <p>{card.pagePaths.join(" · ")}</p>
        </details>
      ) : null}
      {card.thisMonth && card.thisMonthWhy ? (
        <p className="seo-plan-why">
          <span>Why this month: </span>
          {card.thisMonthWhy}
        </p>
      ) : null}

      {card.activeStep ? (
        <StepBlock step={card.activeStep} card={card} bindDecision={bindDecision} />
      ) : (
        <p className="seo-plan-empty">
          {card.status === "done"
            ? "Done: the accepted work is finished."
            : card.status === "closed"
              ? "Closed — no longer seen: nobody accepted this, and the gap is gone."
              : card.status === "dismissed"
                ? "Dismissed by the owner."
                : card.steps.length === 0
                  ? "No plan step; open ideas for this job are listed below."
                  : "Nothing is open here."}
        </p>
      )}

      {card.opportunities.length > 0 ? (
        <div className="seo-plan-opps">
          <p className="seo-plan-opps-title">Open opportunities for this job · {card.opportunities.length}</p>
          <ul className="seo-plan-items">
            {card.opportunities.map((group) => (
              <OpportunityItem key={group.keeper.id} group={group} />
            ))}
          </ul>
        </div>
      ) : null}

      {card.otherSteps.length > 0 ? (
        <details className="seo-plan-other-steps">
          <summary>Other steps · {card.otherSteps.length}</summary>
          <div className="seo-plan-other-steps-body">
            {card.otherSteps.map((step) => (
              <StepBlock key={step.key} step={step} card={card} bindDecision={bindDecision} collapsed />
            ))}
          </div>
        </details>
      ) : null}

      <AgentDetails payload={card} />
    </li>
  );
}

function OutsideItem({ item, bindDecision }: { item: CrawlseoPlanItemView; bindDecision: BindDecision | null }) {
  const reason = item.pages.find((page) => page.reason)?.reason ?? null;
  return (
    <li className="seo-plan-item" data-plan-item-key={item.key}>
      <div className="seo-plan-item-head">
        <span className="seo-plan-target">{item.pages[0]?.path ?? item.targetUrl ?? item.key}</span>
        <span className="seo-plan-chip" data-tone={statusTone(item.status)}>
          {planStatus(item.status)}
        </span>
        <span className="seo-plan-chip" data-tone="muted">Outside the plan</span>
      </div>
      {reason ? (
        <p className="seo-plan-why">
          <span>Why it is outside: </span>
          {reason}
        </p>
      ) : null}
      <p className="seo-plan-done">
        Done when {item.doneWhen.charAt(0).toLowerCase()}
        {item.doneWhen.slice(1)}.
      </p>
      <p className="seo-plan-numbers">
        Now: {measureValue(item.measure, item.currentValue)} · When added: {measureValue(item.measure, item.baseline.value)}
      </p>
      {item.decidedBy ? (
        <p className="seo-plan-decided">
          {planStatus(item.status)} by {item.decidedBy}
          {item.decidedAt ? ` · ${item.decidedAt.slice(0, 10)}` : ""}
        </p>
      ) : null}
      {bindDecision && item.id && (item.status === "proposed" || item.status === "accepted") ? (
        <div className="seo-plan-actions">
          {item.status === "proposed" ? (
            <ActionButton
              action={bindDecision(item.id, "accepted")}
              label="Accept"
              busy="Saving…"
            />
          ) : null}
          <ActionButton
            action={bindDecision(item.id, "dismissed")}
            label="Dismiss"
            busy="Saving…"
            variant="quiet"
          />
        </div>
      ) : null}
      <AgentDetails payload={item} />
    </li>
  );
}

function Section({
  title,
  count,
  defaultOpen,
  children,
  id,
}: {
  title: string;
  count?: number;
  defaultOpen?: boolean;
  children: ReactNode;
  id: string;
}) {
  if (defaultOpen) {
    return (
      <section aria-labelledby={id} className="seo-plan-section" data-plan-section={id}>
        <h3 id={id}>
          {title}
          {typeof count === "number" ? <span> · {count}</span> : null}
        </h3>
        {children}
      </section>
    );
  }
  return (
    <details className="seo-plan-section seo-plan-folded" data-plan-section={id}>
      <summary>
        {title}
        {typeof count === "number" ? ` · ${count}` : ""}
      </summary>
      {children}
    </details>
  );
}

export function SeoPlanBoard({
  customerId,
  board,
  planSite,
}: {
  customerId: string;
  board: CrawlseoPlanBoard;
  planSite: SeoPlanSite | null;
}) {
  if (board.reason) {
    return (
      <section className="seo-plan" aria-labelledby="seo-plan-heading">
        <h2 id="seo-plan-heading">
          {board.reasonCode === "no_trusted_story" ? "Your story is not accepted yet" : "Board"}
        </h2>
        {board.reasonCode === "no_trusted_story" ? (
          <>
            <p role="status" className="seo-plan-prompt">
              Accept your story in WAH Settings to build the plan. Until then CrawlSEO proposes no plan.
            </p>
            <Link className="btn-quiet" href={`/c/${customerId}/settings${planSite ? `?siteId=${encodeURIComponent(planSite.siteId)}` : ""}#brandscript-heading`}>
              Open WAH Settings: Your customers and story
            </Link>
          </>
        ) : null}
        <p role="status" className="seo-plan-reason">{board.reason}</p>
      </section>
    );
  }

  const outsideCount = board.outside.length + board.outsideCards.length;
  const bindDecision: BindDecision | null = planSite
    ? (itemId, decision) => decidePlanItemAction.bind(null, customerId, planSite, itemId, decision)
    : null;
  return (
    <section className="seo-plan" aria-labelledby="seo-plan-heading">
      <div className="seo-plan-head">
        <h2 id="seo-plan-heading">Board</h2>
        <p>
          {board.cards.length} cards · {board.rest.length + board.thisMonth.length} open · {board.finished.length} finished
        </p>
      </div>
      <p className="seo-plan-intro">
        One card per job in CrawlSEO&apos;s plan order. Each card shows the first unfinished step; later steps stay folded.
        {bindDecision ? " Accepting records your decision only." : " This project plan is read-only."}
      </p>
      <p className="seo-plan-intro">
        Link check: {board.linkCoverage.pagesWithSegments} pages in the plan · {board.linkCoverage.complete} fully checked ·{" "}
        {board.linkCoverage.linksNotStored} missing link records · {board.linkCoverage.linksOutsideCrawl} links to pages outside the check
      </p>

      <Section id="seo-plan-this-month" title="This month" count={board.thisMonth.length} defaultOpen>
        <p className="seo-plan-section-note">
          The 3–5 jobs to work on now, taken in CrawlSEO&apos;s board order until the monthly review picks them.
        </p>
        {board.thisMonth.length === 0 ? (
          <p className="seo-plan-empty">No open job in the plan.</p>
        ) : (
          <ul className="seo-plan-cards">
            {board.thisMonth.map((card) => (
              <BoardCard key={card.key} card={card} bindDecision={bindDecision} />
            ))}
          </ul>
        )}
      </Section>

      <Section id="seo-plan-rest" title="Rest of the board" count={board.rest.length}>
        {board.rest.length === 0 ? (
          <p className="seo-plan-empty">Nothing else is open.</p>
        ) : (
          <ul className="seo-plan-cards">
            {board.rest.map((card) => (
              <BoardCard key={card.key} card={card} bindDecision={bindDecision} />
            ))}
          </ul>
        )}
      </Section>

      <Section id="seo-plan-finished" title="Done, closed or dismissed" count={board.finished.length}>
        {board.finished.length === 0 ? (
          <p className="seo-plan-empty">Nothing finished yet.</p>
        ) : (
          <ul className="seo-plan-cards">
            {board.finished.map((card) => (
              <BoardCard key={card.key} card={card} bindDecision={bindDecision} />
            ))}
          </ul>
        )}
      </Section>

      <Section id="seo-plan-outside" title="Outside the plan" count={outsideCount}>
        {board.outside.length > 0 ? (
          <ul className="seo-plan-items">
            {board.outside.map((item) => (
              <OutsideItem key={item.key} item={item} bindDecision={bindDecision} />
            ))}
          </ul>
        ) : null}
        {board.outsideCards.length > 0 ? (
          <ul className="seo-plan-items">
            {board.outsideCards.map((group) => (
              <OpportunityItem key={group.keeper.id} group={group} outside />
            ))}
          </ul>
        ) : null}
        {outsideCount === 0 ? <p className="seo-plan-empty">Nothing outside the plan.</p> : null}
      </Section>
    </section>
  );
}
