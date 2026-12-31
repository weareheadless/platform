import { useId } from "react";
import type { OwnerDecisionView } from "@/lib/owner-decision-view";
import styles from "./owner-decision-card.module.css";

const status = {
  "awaiting-confirmation": {
    label: "Saved · awaiting confirmation",
    detail: "Your decision is recorded. Marketing hasn’t confirmed the match yet.",
  },
  confirmed: {
    label: "Match confirmed",
    detail: "Marketing confirmed this decision against the current plan.",
  },
  earlier: {
    label: "Earlier decision",
    detail: "The plan, business story or context has changed since you made this decision. This is the original record.",
  },
};

const date = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

export function OwnerDecisionCard({ decision }: { decision: OwnerDecisionView }) {
  const heading = useId();
  return (
    <section className={styles.record} aria-labelledby={heading}>
      <h2 id={heading} className={styles.heading}>Owner decision</h2>
      {decision.state === "absent" ? <p>No decision was found for this website.</p>
        : decision.state === "unavailable" ? <p>The decision couldn’t be shown.</p>
          : <>
            <div className={styles.status}>
              <p><strong>{status[decision.state].label}</strong></p>
              <p>{status[decision.state].detail}</p>
            </div>
            <p className={styles.permission}>Preparing work and publishing it each need separate permission.</p>
            <h3 className={styles.proposalHeading}>Original proposal</h3>
            <p className={styles.title} dir="auto">{decision.proposal.title}</p>
            <dl className={styles.details}>
              <div><dt>Proposed change</dt><dd dir="auto">{decision.proposal.change}</dd></div>
              <div><dt>Your reason</dt><dd dir="auto">{decision.reason}</dd></div>
              <div><dt>Objective</dt><dd dir="auto">{decision.objective}</dd></div>
              <div><dt>Success measure</dt><dd dir="auto">{decision.measure}</dd></div>
              <div><dt>Unit</dt><dd dir="auto">{decision.unit}</dd></div>
              <div><dt>What Marketing noticed</dt><dd dir="auto">{decision.proposal.observation}</dd></div>
              <div><dt>Why Marketing proposed it</dt><dd dir="auto">{decision.proposal.case}</dd></div>
              <div><dt>What was uncertain</dt><dd dir="auto">{decision.proposal.uncertainty}</dd></div>
            </dl>
            <dl className={styles.metadata}>
              <div><dt>Recorded on</dt><dd><time dateTime={decision.recordedAt}>{date.format(new Date(decision.recordedAt))}</time></dd></div>
              <div><dt>Plan revision</dt><dd>{decision.planRevision}</dd></div>
            </dl>
          </>}
    </section>
  );
}
