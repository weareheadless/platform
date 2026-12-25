import Link from "next/link";
import type { ReactNode } from "react";

import { decidePlanItemAction } from "@/app/c/[customerId]/seo/plan-actions";
import { ActionButton } from "@/components/action-button";
import type {
  CrawlseoPlanBoard,
  CrawlseoPlanBoardCard,
  CrawlseoPlanBoardOpportunityGroup,
  CrawlseoPlanBoardTask,
  CrawlseoPlanCardView,
  CrawlseoPlanDecisionTarget,
  CrawlseoPlanItemView,
} from "@/lib/crawlseo";

/**
 * CrawlSEO's plan board, as it answered it.
 *
 * The platform renders the board in CrawlSEO's own order and wording and never
 * re-ranks, recomputes or stores a copy. One task per job; the other steps are
 * a five-mark progress line, opportunities are evidence folded onto the step's
 * task, and Approve / Not this is carried back to CrawlSEO, which creates the
 * work and owns the decision record.
 */

const OPPORTUNITY_STATUS: Record<string, string> = {
  detected: "New",
  accepted: "Accepted",
  in_progress: "In progress",
  delivered: "Delivered",
  parked: "Parked",
  rejected: "Rejected",
  closed: "Closed",
};

function opportunityStatus(status: string): string {
  return OPPORTUNITY_STATUS[status] ?? status;
}

function opportunityFlag(flag: string): string {
  if (flag === "no longer reproduced") return "No longer seen in the latest crawl";
  if (flag === "expired") return "Expired";
  return flag;
}

function ProgressLine({ card }: { card: CrawlseoPlanBoardCard }) {
  return (
    <ol className="seo-plan-progress" aria-label="Progress through the steps">
      {card.progress.map((entry) => (
        <li key={entry.key} data-state={entry.state} aria-current={entry.state === "current" ? "step" : undefined}>
          <span aria-hidden="true">{entry.state === "done" ? "✓" : entry.state === "current" ? "●" : "○"}</span>
          <span>{entry.title}</span>
          <span className="sr-only">{entry.state === "done" ? "done" : entry.state === "current" ? "now" : "open"}</span>
        </li>
      ))}
    </ol>
  );
}

function EvidenceItem({ group }: { group: CrawlseoPlanBoardOpportunityGroup }) {
  const card = group.keeper;
  const flags = card.flags.map(opportunityFlag);
  return (
    <li className="seo-plan-evidence-item" data-plan-opportunity-id={card.id}>
      <div className="seo-plan-item-head">
        <span className="seo-plan-opp-title">{card.title ?? "Untitled"}</span>
        <span className="seo-plan-chip" data-tone={card.status === "accepted" ? "accepted" : "new"}>
          {opportunityStatus(card.status)}
        </span>
        {flags.map((flag) => (
          <span key={flag} className="seo-plan-chip" data-tone="warn">
            {flag}
          </span>
        ))}
      </div>
      {card.summary ? <p className="seo-plan-why">{card.summary}</p> : null}
      {card.targetPath ? <p className="seo-plan-path">{card.targetPath}</p> : null}
      {group.duplicates.length > 0 ? (
        <p className="seo-plan-numbers">
          {group.duplicates.length} duplicate{group.duplicates.length === 1 ? "" : "s"} folded under this one
        </p>
      ) : null}
    </li>
  );
}

function decisionTarget(task: CrawlseoPlanBoardTask): string | CrawlseoPlanDecisionTarget {
  if (task.planItemId) return task.planItemId;
  return { cardKey: task.cardKey, opportunityIds: task.opportunityIds };
}

function TaskBlock({
  task,
  card,
  customerId,
}: {
  task: CrawlseoPlanBoardTask;
  card: CrawlseoPlanBoardCard;
  customerId: string;
}) {
  const canDecide =
    task.state === "proposed" ||
    task.state === "approved" ||
    task.state === "in_progress" ||
    task.state === "waiting_for_owner";
  const target = decisionTarget(task);
  return (
    <div className="seo-plan-task">
      <div className="seo-plan-step-head">
        <span className="seo-plan-step-title">Next: {task.title}</span>
        <span className="seo-plan-chip" data-tone={task.state === "proposed" ? "new" : "accepted"}>
          {task.stateLabel}
        </span>
      </div>
      <p className="seo-plan-todo">{task.action}</p>
      {task.question && task.lane === "owner_question" ? (
        <p className="seo-plan-question">
          <span>Question for you: </span>
          {task.question}
        </p>
      ) : null}
      {task.evidence.length > 0 ? (
        <div className="seo-plan-evidence">
          <p className="seo-plan-evidence-title">Evidence</p>
          <ul>
            {task.evidence.map((group) => (
              <EvidenceItem key={group.keeper.id} group={group} />
            ))}
          </ul>
        </div>
      ) : null}
      <p className="seo-plan-why">
        <span>Who does it: </span>
        {task.who}
      </p>
      <p className="seo-plan-why">
        <span>Done when: </span>
        {task.doneWhen}
      </p>
      {task.progress ? <p className="seo-plan-numbers">{task.progress}</p> : null}
      {canDecide ? (
        <div className="seo-plan-actions">
          {task.state === "proposed" ? (
            <ActionButton
              action={decidePlanItemAction.bind(null, customerId, target, "accepted")}
              label="Approve"
              busy="Working…"
            />
          ) : null}
          <ActionButton
            action={decidePlanItemAction.bind(null, customerId, target, "dismissed")}
            label="Not this"
            busy="Working…"
            variant="quiet"
          />
        </div>
      ) : null}
    </div>
  );
}

function BoardCard({ card, customerId }: { card: CrawlseoPlanBoardCard; customerId: string }) {
  return (
    <li className="seo-plan-card" data-plan-card-key={card.key}>
      <div className="seo-plan-card-head">
        <h3>{card.title}</h3>
        {card.thisMonth ? (
          <span className="seo-plan-chip" data-tone="new">
            This month
          </span>
        ) : null}
      </div>
      {card.subtitle && card.subtitle !== card.title ? <p className="seo-plan-subtitle">&ldquo;{card.subtitle}&rdquo;</p> : null}
      {card.hubTitle || card.hubPath ? (
        <p className="seo-plan-why">
          <span>Your page: </span>
          {card.hubTitle ?? ""} {card.hubPath ? <span className="seo-plan-path">{card.hubPath}</span> : null}
        </p>
      ) : null}
      {card.thisMonth && card.thisMonthWhy ? <p className="seo-plan-why">{card.thisMonthWhy}</p> : null}
      {card.open ? <ProgressLine card={card} /> : null}
      {card.task ? (
        <TaskBlock task={card.task} card={card} customerId={customerId} />
      ) : card.open ? (
        <p className="seo-plan-empty">{card.activeStep ? "Nothing is open on this step." : "No plan step."}</p>
      ) : (
        <p className="seo-plan-empty">
          {card.status === "done"
            ? "Done: the approved work passed its check."
            : card.status === "dismissed"
              ? "Dismissed by you."
              : "Finished."}
        </p>
      )}
    </li>
  );
}

function OutsideItem({ item }: { item: CrawlseoPlanItemView }) {
  const reason = item.pages.find((page) => page.reason)?.reason ?? null;
  const page = item.pages[0];
  return (
    <li className="seo-plan-item" data-plan-item-key={item.key}>
      <div className="seo-plan-item-head">
        <span className="seo-plan-target">{page?.title || page?.path || item.targetUrl || item.key}</span>
        {page?.path ? <span className="seo-plan-path">{page.path}</span> : null}
      </div>
      {reason ? (
        <p className="seo-plan-why">
          <span>Why: </span>
          {reason}
        </p>
      ) : null}
    </li>
  );
}

function OutsideCard({ group }: { group: CrawlseoPlanBoardOpportunityGroup }) {
  const card: CrawlseoPlanCardView = group.keeper;
  return (
    <li className="seo-plan-opportunity" data-plan-opportunity-id={card.id}>
      <div className="seo-plan-item-head">
        <span className="seo-plan-opp-title">{card.title ?? "Untitled"}</span>
        {card.targetPath ? <span className="seo-plan-path">{card.targetPath}</span> : null}
      </div>
      {card.reasons[0] ? (
        <p className="seo-plan-why">
          <span>Why: </span>
          {card.reasons[0]}
        </p>
      ) : null}
      {group.duplicates.length > 0 ? (
        <p className="seo-plan-numbers">
          {group.duplicates.length} duplicate{group.duplicates.length === 1 ? "" : "s"} folded under this one
        </p>
      ) : null}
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
  notice,
}: {
  customerId: string;
  board: CrawlseoPlanBoard;
  notice?: string | null;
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
            <Link className="btn-quiet" href={`/c/${customerId}/settings#brandscript-heading`}>
              Open WAH Settings: Your customers and story
            </Link>
          </>
        ) : null}
        <p role="status" className="seo-plan-reason">{board.reason}</p>
      </section>
    );
  }

  const outsideCount = board.outside.length + board.outsideCards.length;
  const openCount = board.thisMonth.length + board.rest.length;
  return (
    <section className="seo-plan" aria-labelledby="seo-plan-heading">
      <div className="seo-plan-head">
        <h2 id="seo-plan-heading">Board</h2>
        <p>
          {openCount} open · {board.finished.length} finished
        </p>
      </div>
      {notice ? <p className="seo-plan-notice" role="status">{notice}</p> : null}
      <p className="seo-plan-intro">
        One task per job, grouped by customer segment in CrawlSEO&apos;s plan order. Approving creates the work;
        nothing publishes until you check the prepared change.
      </p>

      {board.sections.length === 0 ? (
        <p className="seo-plan-empty">No open task in the plan.</p>
      ) : (
        board.sections.map((section) => (
          <Section
            key={section.segment ?? "other"}
            id={`seo-plan-segment-${section.segment ?? "other"}`}
            title={section.segmentName ?? "Other"}
            count={section.cards.length}
            defaultOpen
          >
            <ul className="seo-plan-cards">
              {section.cards.map((card) => (
                <BoardCard key={card.key} card={card} customerId={customerId} />
              ))}
            </ul>
          </Section>
        ))
      )}

      <Section id="seo-plan-finished" title="Done" count={board.finished.length}>
        {board.finished.length === 0 ? (
          <p className="seo-plan-empty">Nothing finished yet.</p>
        ) : (
          <ul className="seo-plan-cards">
            {board.finished.map((card) => (
              <BoardCard key={card.key} card={card} customerId={customerId} />
            ))}
          </ul>
        )}
      </Section>

      <Section id="seo-plan-outside" title="Not for your customers" count={outsideCount}>
        {board.outside.length > 0 ? (
          <ul className="seo-plan-items">
            {board.outside.map((item) => (
              <OutsideItem key={item.key} item={item} />
            ))}
          </ul>
        ) : null}
        {board.outsideCards.length > 0 ? (
          <ul className="seo-plan-items">
            {board.outsideCards.map((group) => (
              <OutsideCard key={group.keeper.id} group={group} />
            ))}
          </ul>
        ) : null}
        {outsideCount === 0 ? <p className="seo-plan-empty">Nothing outside your customers.</p> : null}
      </Section>
    </section>
  );
}
