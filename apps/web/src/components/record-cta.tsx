"use client";

import Link from "next/link";

import { gapSentence, type RecordGap } from "@/lib/record";

/**
 * The one call to action when the owner's business record is missing.
 *
 * It is not a link to a form: the record is filled by talking to the assistant, so this opens the
 * conversation. The panels that host the assistant listen for the event, which is why the same
 * call to action works on Today, in Settings, and anywhere else it is placed, without a page
 * that has to own the chat.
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
  return (
    <aside className="record-cta" data-compact={compact ? "true" : undefined}>
      <p className="record-cta-kicker">Before anything is written</p>
      <p className="record-cta-title">Tell me about your business.</p>
      <p className="record-cta-lead">
        I still need {gapSentence(gaps)}. A couple of minutes of questions, and everything I write — your site, your search
        work, your articles — uses your own words.
      </p>
      {hasSite ? (
        <button type="button" className="btn" onClick={click}>
          Start the conversation
          <span className="btn-arrow" aria-hidden="true">→</span>
        </button>
      ) : (
        <Link className="btn" href={`/c/${customerId}/site/new`}>
          Tell me about your business
          <span className="btn-arrow" aria-hidden="true">→</span>
        </Link>
      )}
    </aside>
  );
}
