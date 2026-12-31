"use client";

import { useRef, useState } from "react";

import {
  recordMarketingHandoffAction, reviewMarketingHandoffAction, type HandoffResult, type HandoffReview,
} from "@/app/c/[customerId]/ask-handoff-actions";
import { HANDOFF_MAX, handoffText, RESPONDERS } from "@/lib/ask-handoff";

/** Why nothing was recorded, in the owner's words. Every line says that nothing was recorded. */
export const HANDOFF_REFUSALS: Record<Exclude<HandoffResult["status"], "recorded">, string> = {
  not_owner: "Only the business’s designated marketing owner can record messages for the team. Nothing was recorded.",
  no_site: "This website isn’t available any more. Nothing was recorded; choose a website in the top bar.",
  site_changed: "The selected website changed after you reviewed this. Nothing was recorded; review it again.",
  empty: "Write the message first. Nothing was recorded.",
  too_long: `Keep the message under ${HANDOFF_MAX} characters. Nothing was recorded.`,
  refused: "You can’t record this for the selected business or website. Nothing was recorded.",
  conflict: "This message changed after it was first recorded. Nothing new was recorded; review it again.",
  invalid: "Check the message, then review it again. Nothing was recorded.",
};

type Stage =
  | { step: "compose" }
  | { step: "review"; review: Extract<HandoffReview, { status: "ready" }>; retryId: string; body: string }
  | { step: "recorded"; siteName: string; href: string };

/**
 * The Marketing team as a responder in Ask: write or bring over the words, review exactly what will
 * be recorded and for which website, then record it with a separate press. Nothing replies, and the
 * panel says so; the recorded message is in the Marketing conversation like any other.
 */
export function AskMarketingHandoff({ customerId, siteId, siteName, initialText, onText, onBack }: {
  customerId: string;
  /** The website on screen, as the server confirmed it; review and record are pinned to it. */
  siteId: string;
  siteName: string;
  initialText: string;
  onText: (text: string) => void;
  /** Back to the website agent with these words in its composer, unsent. */
  onBack: (text: string) => void;
}) {
  const [text, setText] = useState(initialText);
  const [stage, setStage] = useState<Stage>({ step: "compose" });
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pressed = useRef(false);

  const edit = (next: string) => {
    setText(next);
    onText(next);
    setNotice(null);
  };

  const review = async () => {
    const words = handoffText(text);
    if (!words.ok) return setNotice(HANDOFF_REFUSALS[words.reason]);
    setBusy(true);
    setNotice(null);
    try {
      const next = await reviewMarketingHandoffAction(customerId, siteId);
      if (next.status !== "ready" || next.siteId !== siteId) return setNotice(HANDOFF_REFUSALS.no_site);
      // One id per reviewed message: pressing Record again after a lost reply records it once.
      setStage({ step: "review", review: next, retryId: crypto.randomUUID(), body: words.body });
    } catch {
      setNotice("I couldn’t check this just now. Nothing was recorded; try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  const record = async () => {
    if (stage.step !== "review" || pressed.current) return;
    pressed.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const result = await recordMarketingHandoffAction(customerId, siteId, stage.review.siteId, stage.retryId, stage.body, stage.review.designationId);
      if (result.status === "recorded") {
        setStage({ step: "recorded", siteName: result.siteName, href: result.href });
        setText("");
        onText("");
      } else if (result.status === "not_owner") {
        // The grant was revoked between review and record: the review now says so, once.
        setStage({ ...stage, review: { ...stage.review, canRecord: false } });
      } else {
        setNotice(HANDOFF_REFUSALS[result.status]);
        setStage({ step: "compose" });
      }
    } catch {
      setNotice("I couldn’t confirm whether it was recorded. Press Record again: the same message is never recorded twice.");
    } finally {
      pressed.current = false;
      setBusy(false);
    }
  };

  if (stage.step === "recorded") {
    return (
      <div className="ask-handoff" role="status">
        <p>Recorded in the Marketing conversation for {stage.siteName}.</p>
        <p className="muted small">No one has replied. Team replies are not connected yet, so nothing will answer here.</p>
        <p className="ask-handoff-actions">
          <a href={stage.href}>Open the Marketing conversation</a>
          <button type="button" onClick={() => setStage({ step: "compose" })}>Write another</button>
        </p>
      </div>
    );
  }

  if (stage.step === "review") {
    const { review: confirmed } = stage;
    return (
      <div className="ask-handoff" aria-label="Review before recording">
        <p><strong>Review before recording</strong></p>
        <p className="small">For the marketing team, about <strong>{confirmed.siteName}</strong>. These exact words:</p>
        <blockquote className="ask-handoff-quote">{stage.body}</blockquote>
        <p className="muted small">{RESPONDERS.marketing.line} It doesn’t go to your website agent.</p>
        {notice ? <p className="ask-handoff-notice" role="alert">{notice}</p> : null}
        {!confirmed.canRecord ? <p className="ask-handoff-notice">{HANDOFF_REFUSALS.not_owner}</p> : null}
        <p className="ask-handoff-actions">
          {confirmed.canRecord ? (
            <button type="button" className="ask-handoff-primary" onClick={() => void record()} disabled={busy}>Record for the marketing team</button>
          ) : null}
          <button type="button" onClick={() => setStage({ step: "compose" })} disabled={busy}>Edit</button>
          <button type="button" onClick={() => onBack(stage.body)} disabled={busy}>Ask the website agent instead</button>
        </p>
      </div>
    );
  }

  return (
    <div className="ask-handoff">
      <p className="muted small">About {siteName}. {RESPONDERS.marketing.line}</p>
      <label className="ask-handoff-field">
        <span className="small">Message for your marketing team</span>
        <textarea className="chat-input" rows={4} disabled={busy} value={text} onChange={(event) => edit(event.target.value)} />
      </label>
      {notice ? <p className="ask-handoff-notice" role="alert">{notice}</p> : null}
      <p className="ask-handoff-actions">
        <button type="button" className="ask-handoff-primary" onClick={() => void review()} disabled={busy || !text.trim()}>Review before recording</button>
        <button type="button" onClick={() => onBack(text)} disabled={busy}>Back to the website agent</button>
      </p>
    </div>
  );
}
