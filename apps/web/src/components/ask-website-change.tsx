"use client";

import { ASSISTANT_OPEN, websiteChangeDraft, type AssistantOpenDetail } from "@/lib/ask-handoff";

/**
 * From a Marketing finding to the website agent: opens Ask with a request already written from the
 * team's words, pinned to this website. It is a draft in the composer; nothing is sent, stored or
 * queued until the owner presses Send. The text travels in a window event, never in the URL.
 */
export function AskWebsiteChange({ siteId, title, observation, change }: {
  siteId: string; title: string; observation?: string | null; change?: string | null;
}) {
  return (
    <div className="ask-website-change">
      <button
        type="button"
        className="ask-about"
        onClick={() => window.dispatchEvent(new CustomEvent<AssistantOpenDetail>(ASSISTANT_OPEN, {
          detail: { ask: websiteChangeDraft({ title, observation, change }), siteId },
        }))}
      >
        Ask the website agent for this change
        <span className="ask-about-arrow" aria-hidden="true">↗</span>
      </button>
      <p className="mk-small mk-muted">Opens Ask with a draft you can read and edit. Nothing is sent until you press Send.</p>
    </div>
  );
}
