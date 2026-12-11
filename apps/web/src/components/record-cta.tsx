"use client";

import Link from "next/link";

import { GAP_LABELS, gapSentence, type RecordGap } from "@/lib/record";

const ALL_GAPS: RecordGap[] = ["name", "offers", "audience"];

/**
 * The one call to action when the owner's business record is missing.
 *
 * It is not a link to a form: the record is filled by talking to the assistant, so this opens the
 * conversation. The panels that host the assistant listen for the event, which is why the same
 * call to action works on Today, in Settings, and anywhere else it is placed, without a page
 * that has to own the chat.
 *
 * It reads as a briefing rather than an alert: the three facts the writers need, each one either
 * answered or still missing, and one action. The count is honest — nothing is shown as known
 * that has not been said.
 */
export function RecordCta({
  customerId,
  gaps,
  hasSite,
  compact,
}: {
  customerId: string;
  gaps: RecordGap[];
  hasSite: boolean;
  compact?: boolean;
}) {
  if (!gaps.length) return null;
  const click = () => window.dispatchEvent(new CustomEvent("assistant:open"));
  const known = ALL_GAPS.length - gaps.length;
  return (
    <aside className="record-cta" data-compact={compact ? "true" : undefined}>
      <div className="record-cta-copy">
        <div className="record-cta-meta">
          <span className="record-cta-kicker"><span className="record-cta-signal" aria-hidden="true" />Your business record</span>
          <span className="record-cta-count">{known} of {ALL_GAPS.length}</span>
          <ul className="record-cta-facts" aria-label="What the record holds">
            {ALL_GAPS.map((gap) => {
              const missing = gaps.includes(gap);
              return (
                <li key={gap} data-missing={missing ? "true" : undefined}>
                  <span aria-hidden="true">{missing ? "+" : "✓"}</span>
                  {GAP_LABELS[gap]}
                </li>
              );
            })}
          </ul>
        </div>
        <p className="record-cta-title">Tell me about your business.</p>
        <p className="record-cta-lead">
          I still need {gapSentence(gaps)}. Then everything I write uses your own words.
        </p>
      </div>
      <div className="record-cta-act">
        {hasSite ? (
          <button type="button" className="record-cta-button" onClick={click}>
            Start the conversation
            <span className="btn-arrow" aria-hidden="true">→</span>
          </button>
        ) : (
          <Link className="record-cta-button" href={`/c/${customerId}/site/new`}>
            Tell me about your business
            <span className="btn-arrow" aria-hidden="true">→</span>
          </Link>
        )}
      </div>
    </aside>
  );
}
