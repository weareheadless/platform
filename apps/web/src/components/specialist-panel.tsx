"use client";

import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { askSpecialist, readSpecialist } from "@/app/c/[customerId]/specialist-actions";
import { ASSISTANT_OPEN } from "@/lib/ask-handoff";
import { specialists, type Intent, type Topic } from "@/lib/specialist";
import type { Submission, Turn } from "@/lib/specialist-turns";
import { ScrollEnd } from "./scroll-end";
import { SpecialistButton } from "./specialist-button";

type View = Awaited<ReturnType<typeof readSpecialist>>;
type ReadStatus = "idle" | "reading" | "ready" | "failed" | "retrying" | "reload";
type Props = {
  customerId: string; requested: string | null; days: 7 | 28 | 90; topic: Topic;
  open: boolean; setOpen: (open: boolean) => void; chooseHref: (site: string) => string;
};
const labels = { answer: "Answer the team", defer: "I need to check", discuss: "Discuss this" };

export function SpecialistPanel({ customerId, requested, days, topic, open, setOpen, chooseHref }: Props) {
  const router = useRouter();
  const { role, question, source } = topic;
  const specialist = specialists[role];
  const [data, setData] = useState<View | null>(null);
  // Reading again does not confirm or retry a write whose response was lost.
  const [readStatus, setReadStatus] = useState<ReadStatus>("idle");
  const [writeError, setWriteError] = useState("");
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState(topic.intent === "defer" ? "I need to check this. Please keep it open." : "");
  const [intent, setIntent] = useState<Intent>(topic.intent ?? "discuss");
  const [shared, setShared] = useState(false);
  // Advance only after this panel's own confirmed send. A refresh must never
  // attach a draft to a different follow-up written while the owner was typing.
  const [sentTurn, setSentTurn] = useState<string>();
  const request = useRef(0);
  const readGate = useRef<ReadStatus>("idle");
  const pin = useRef<string | null>(null);
  const pending = useRef<Submission | null>(null);
  const lock = useRef(false);
  const active = data?.ok ? data : null;
  const turns = active?.turns ?? [];
  const last = turns.at(-1);
  const sent = sentTurn && question ? turns.find(t => t.id === sentTurn && t.topic === question.id) : undefined;
  const target = sent && question ? { ...question, previousTurnId: sent.id,
    followUp: sent.state !== "answered" && sent.intent === "discuss" ? sent.addressedFollowUp : sent.followUp } : question;
  const working = last?.state === "working" || last?.state === "queued";
  const load = useCallback(async (afterSave = false) => {
    if (readGate.current === "reload") return;
    // Reopening while a write is in flight can start a read of the old thread.
    // Only a confirmed save may supersede that read, using a new request version.
    if (!afterSave && (readGate.current === "reading" || readGate.current === "retrying")) return;
    const updateStatus = (status: ReadStatus) => {
      readGate.current = status;
      setReadStatus(status);
    };
    const version = ++request.current;
    updateStatus(readGate.current === "failed" ? "retrying" : "reading");
    try {
      const view = await readSpecialist(customerId, requested, role, source);
      if (version !== request.current) return;
      if (view.ok) {
        const key = JSON.stringify([view.siteId, view.designation]);
        if (view.role !== role || (requested !== null && requested !== view.siteId) ||
            (topic.siteId && view.siteId !== topic.siteId) || (pin.current && pin.current !== key)) {
          setData(null);
          updateStatus("reload");
          return;
        }
        pin.current = key;
      }
      setData(view);
      updateStatus("ready");
    } catch {
      if (version === request.current) updateStatus("failed");
    }
  }, [customerId, requested, role, source, topic.siteId]);
  useEffect(() => {
    if (!open) return;
    const initial = setTimeout(() => void load(), 0);
    const cancelRead = () => {
      request.current++;
      if (readGate.current === "reading" || readGate.current === "ready") readGate.current = "idle";
      if (readGate.current === "retrying") readGate.current = "failed";
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", escape);
    return () => { clearTimeout(initial); cancelRead(); window.removeEventListener("keydown", escape); };
  }, [open, load, setOpen]);
  useEffect(() => {
    if (!open || !working || sending || readStatus !== "ready") return;
    const timer = setTimeout(() => { if (!lock.current) void load(); }, 3500);
    return () => clearTimeout(timer);
  }, [open, working, sending, readStatus, load, data]);
  const previousState = useRef(last?.state);
  useEffect(() => {
    if (role === "marketing" && previousState.current && previousState.current !== last?.state) router.refresh();
    previousState.current = last?.state;
  }, [role, last?.state, router]);
  const locked = role === "marketing" && !active?.designation;
  const share = !shared && source ? active?.share : null;
  const canSend = open && readStatus === "ready" && !sending && !working && !locked;
  const send = async (retry?: Turn) => {
    if (!active || !canSend || readGate.current !== "ready" || lock.current ||
        (!retry && (!draft.trim() || draft.length > 4000))) return;
    const input: Submission = {
      id: retry?.id ?? crypto.randomUUID(), role, siteId: active.siteId, designation: active.designation,
      days: retry ? retry.days as Submission["days"] : days,
      question: retry ? (retry.topic && retry.question ? { id: retry.topic, text: retry.question,
        revision: String(JSON.parse(retry.topic)[1]), previousTurnId: retry.previousTurnId ?? undefined,
        followUp: retry.addressedFollowUp } : undefined) : target,
      source: retry ? retry.source ?? undefined : share?.id, intent: retry?.intent ?? intent, body: retry?.body ?? draft,
    };
    // A lost response must never create a second owner note.
    if (!retry && pending.current && JSON.stringify({ ...input, id: pending.current.id }) === JSON.stringify(pending.current)) {
      input.id = pending.current.id;
    }
    if (!retry) pending.current = input;
    lock.current = true;
    setSending(true);
    setWriteError("");
    try {
      if (!await askSpecialist(customerId, input)) {
        setWriteError("Couldn’t save this. Check the latest question and reply, website and owner before trying again.");
        return;
      }
      if (question && (!retry || (retry.topic === question.id && !draft))) setSentTurn(input.id);
      if (!retry) {
        pending.current = null;
        setDraft("");
        setIntent("discuss");
        setShared(true);
      }
      await load(true);
      if (role === "marketing") router.refresh();
    } catch {
      setWriteError("Couldn’t confirm delivery. Try again with the same message.");
    } finally {
      lock.current = false;
      setSending(false);
    }
  };
  return <>
    <div className="assistant-dock-scrim" data-open={open || undefined} onClick={() => setOpen(false)} aria-hidden="true" />
    <aside id="assistant-panel" className="dock assistant-dock-panel specialist" data-open={open || undefined}
      role="dialog" aria-label={specialist.name}>
      <header className="dock-head">
        <span className="dock-orb" data-working={working || undefined} aria-hidden="true" />
        <div><strong>{specialist.name}</strong><span className="muted small">{active?.siteName}
          {active && role === "analytics" && ` · ${days} days`}</span></div>
        <button className="assistant-close" type="button" aria-label="Close conversation" onClick={() => setOpen(false)}>×</button>
      </header>
      <ol className="chat-log" aria-live="polite">
        <li className="chat-msg" data-role="assistant"><p className="chat-body">{specialist.help}</p></li>
        {data && !data.ok && <li className="chat-msg"><p>{data.sites.length ? "Choose a ready website." : "No website is ready."}</p>
          {data.sites.map(site => <a key={site.id} href={chooseHref(site.id)}>{site.name}</a>)}</li>}
        {active && locked && <li className="chat-msg"><p>Only the designated marketing owner can send messages.
          An organisation administrator can choose the owner in Settings.</p>
          <a href={`/c/${customerId}/settings?siteId=${encodeURIComponent(active.siteId)}`}>Open Settings</a></li>}
        {active && turns.map(turn => <Fragment key={turn.id}>
          <li className="chat-msg" data-role="user">
            {turn.origin && <details><summary>Shared from {specialists[turn.origin].name}</summary><p className="chat-body">{turn.shared}</p></details>}
            {turn.question && <p className="small">{labels[turn.intent]} · {turn.question}</p>}
            {turn.addressedFollowUp && <p className="small">Reply to: {turn.addressedFollowUp}</p>}
            <p className="chat-body">{turn.body}</p>
          </li>
          <li className="chat-msg" data-role="assistant">
            {turn.answer ? <>
              <p className="chat-body">{turn.answer}</p>
              {turn.advice?.length ? <><strong>Advice · not approved</strong>
                {turn.advice.map(entry => <p key={entry.opportunity} className="chat-body">{entry.advice}</p>)}</> : null}
              {turn.followUp && turn.id !== target?.previousTurnId &&
                <p className="chat-body"><strong>Follow-up: </strong>{turn.followUp}</p>}
              {role === "marketing" ? <button type="button" disabled={sending} onClick={() => {
                window.dispatchEvent(new CustomEvent(ASSISTANT_OPEN, { detail: {
                  siteId: active.siteId, source: turn.id, designation: active.designation, requestId: crypto.randomUUID(),
                  ask: ["Prepare a website draft for my review based on this Marketing advice. Do not publish.",
                    turn.answer, ...(turn.advice ?? []).map(entry => entry.advice)].join("\n\n"),
                } }));
              }}>Review a Website draft request</button> : role !== "settings" &&
                <SpecialistButton role="marketing" siteId={active.siteId} source={turn.id}>Review with Marketing</SpecialistButton>}
            </> : turn.state === "failed" ? <>
              <p>Message saved. No reply was received.</p>
              {turn === last && <button type="button" disabled={!canSend} onClick={() => void send(turn)}>Retry reply</button>}
            </> : <p>{turn.state === "queued" ? "Message saved · waiting for a reply" : `${specialist.name} is reviewing this…`}</p>}
          </li>
        </Fragment>)}
        {share && <li className="chat-msg"><strong>Share this reply from {specialists[share.role].name}?</strong>
          <p className="chat-body">{share.answer}</p><p>Only this reply and your message go to Marketing when you send.</p></li>}
        {target && <li className="chat-msg"><strong>From the assessment</strong><p className="chat-body">{target.text}</p>
          {target.followUp && <><strong>Marketing’s follow-up</strong><p className="chat-body">{target.followUp}</p></>}
        </li>}
        <ScrollEnd count={turns.length * 2 + (working ? 1 : 0)} />
      </ol>
      {writeError && <p role="alert">{writeError}</p>}
      {(readStatus === "failed" || readStatus === "retrying") && <div className="chat-msg">
        <p role="alert">Couldn’t refresh this conversation. If Retry doesn’t work, copy any unsent draft and reload this workspace in your browser.</p>
        <button type="button" disabled={readStatus === "retrying" || sending}
          onClick={() => void load()}>{readStatus === "retrying" ? "Retrying…" : "Retry"}</button>
      </div>}
      {readStatus === "reload" && <p role="alert">The website or owner changed. Reload this workspace in your browser to continue.</p>}
      {active && !locked && (!source || share || shared ? <form className="specialist-compose"
        onSubmit={event => { event.preventDefault(); void send(); }}>
        {question && <label>About this question
          <select value={intent} disabled={sending || working} onChange={e => { setIntent(e.target.value as Intent); setDraft(value =>
            value === "I need to check this. Please keep it open." ? "" : value); }}>
            {Object.entries(labels).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select></label>}
        <textarea className="chat-input" rows={3} aria-label={`Message ${specialist.name}`} value={draft}
          placeholder={share ? "What should Marketing consider?" : `Ask ${specialist.name}…`}
          disabled={sending || (!!question && working)} onChange={e => setDraft(e.target.value)} />
        {draft.length > 4000 && <span role="alert">Shorten to 4,000 characters to send.</span>}
        {question && intent === "defer" && <span className="muted small">
          If still open, this question returns on Today and Marketing after 24 hours. You can answer sooner.
        </span>}
        {role === "marketing" && <span className="muted small">Saved in the business conversation. No changes approved.</span>}
        <button type="submit" disabled={!canSend || !draft.trim() || draft.length > 4000}>
          {sending ? "Saving…" : share ? "Share and send to Marketing" : intent === "defer" ? "Record deferral" : "Send"}</button>
      </form> : <p role="alert">This handoff is unavailable. Reopen the original reply.</p>)}
    </aside>
  </>;
}
