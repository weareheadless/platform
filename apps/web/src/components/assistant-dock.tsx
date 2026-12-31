"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";

import { askAssistantAction, readAssistantAction, type AssistantView } from "@/app/c/[customerId]/assistant-actions";
import { AskMarketingHandoff } from "@/components/ask-marketing-handoff";
import { ChatForm } from "@/components/chat-form";
import { Elapsed } from "@/components/elapsed";
import { ScrollEnd } from "@/components/scroll-end";
import { scopeOf } from "@/components/section-nav";
import { TurnTimingLine } from "@/components/turn-timing";
import { ASSISTANT_OPEN, draftFits, readOpenDetail, RESPONDER_ORDER, RESPONDERS, type Responder } from "@/lib/ask-handoff";
import { assistantScope, CONVERSATION_ROLES } from "@/lib/conversation-roles";

type Props = { customerId: string; needsRecord: boolean };

/** A view answers the selection it was asked for; a late reply for another website is stale. */
export function viewFor(requested: string | null, view: AssistantView): AssistantView | null {
  return view.requested === requested && (view.kind === "choose" || requested === null || view.siteId === requested) ? view : null;
}

/** What the panel says when the server would not pick a website. */
export const CHOOSE_LINES: Record<Extract<AssistantView, { kind: "choose" }>["reason"], string> = {
  choose: "You have more than one website. Choose the one this is about; nothing is sent until you do.",
  unknown: "That website isn't one of yours, so I can't talk about it here. Choose one of your websites.",
  not_ready: "That website isn't ready yet. Choose a ready website.",
  none: "None of your websites is ready yet.",
};

/**
 * Where a choice of website leads: the same screen about that site. A screen that names its site
 * in the path gets that segment swapped; any other screen gets the top bar's own `?siteId=` scope.
 */
export function chooseSiteHref(pathname: string, query: URLSearchParams | null, siteId: string): string {
  if (/\/site\/[^/]+/.test(pathname)) return pathname.replace(/\/site\/[^/]+/, `/site/${encodeURIComponent(siteId)}`);
  const next = new URLSearchParams(query ?? undefined);
  next.delete("marketingSite");
  next.set("siteId", siteId);
  return `${pathname}?${next.toString()}`;
}

/**
 * The assistant, available everywhere: a side panel on any dashboard screen.
 *
 * It is the selected website's conversation, the same one the Website tab shows beside that site.
 * The selection is the top bar's: the path's site, else the screen's `?siteId=` / `?marketingSite=`
 * scope. The server checks it (lib/assistant-site.ts) and, with no selection, uses the only ready
 * website or asks the owner to choose. On the Website tab itself the panel stays closed, because
 * the chat is already on screen.
 *
 * Opening is free: the conversation is read when the panel opens, not on every page. A turn that
 * is running elsewhere shows as working and is re-read until it answers.
 */
export function AssistantDock(props: Props) {
  // Reading the query suspends a static render; until it resolves the panel follows the path.
  return (
    <Suspense fallback={<DockScope {...props} query={null} />}>
      <QueryDock {...props} />
    </Suspense>
  );
}

function QueryDock(props: Props) {
  const query = useSearchParams();
  return <DockScope {...props} query={query} />;
}

function DockScope({ query, ...props }: Props & { query: URLSearchParams | null }) {
  const pathname = usePathname() ?? "";
  const requested = scopeOf(pathname, query).siteId;
  const [open, setOpen] = useState(false);
  // A new selection is a new panel: nothing read for the last website (messages, a running turn,
  // a pending question, an error) survives a switch. Only whether the panel is open carries over.
  return <DockPanel key={JSON.stringify([props.customerId, requested])} {...props} pathname={pathname} query={query}
    requested={requested} open={open} setOpen={setOpen} />;
}

function DockPanel({ customerId, needsRecord, pathname, query, requested, open, setOpen }: Props & {
  pathname: string;
  query: URLSearchParams | null;
  requested: string | null;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const [data, setData] = useState<AssistantView | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // A draft for the composer, pinned to the website it was written for when it came from a screen.
  const [seed, setSeed] = useState<{ text: string; key: number; siteId: string | null } | null>(null);
  const seedCount = useRef(0);
  // Who answers. Switching never sends: the unsent words move with the owner (`carry`), in memory.
  const [responder, setResponder] = useState<Responder>("website");
  const [handoffKey, setHandoffKey] = useState(0);
  const carry = useRef("");
  // The words as they were when the owner switched: what the next responder starts from.
  const [carried, setCarried] = useState("");
  const onDraftChange = useCallback((draft: string) => {
    carry.current = draft;
  }, []);
  const triggering = useRef(false);

  // The Website tab already has this chat open beside the site.
  const inline = /\/site\/[^/]+\/edit\/?$/.test(pathname);

  // A view answers one selection; one for another (a late reply after a switch) is dropped.
  const confirmedSite = useRef<string | null>(null);
  const accept = useCallback((next: AssistantView) => {
    const view = viewFor(requested, next);
    if (!view) return;
    const nextSite = view.kind === "conversation" ? view.siteId : null;
    if (confirmedSite.current && confirmedSite.current !== nextSite) {
      carry.current = "";
      setCarried("");
      setSeed(null);
      setResponder("website");
      setHandoffKey((key) => key + 1);
    }
    confirmedSite.current = nextSite;
    setData(view);
  }, [requested]);

  const load = useCallback(async () => {
    setFailure(null);
    try {
      accept(await readAssistantAction(customerId, requested));
    } catch {
      setFailure("I couldn't reach your assistant just now. Try again in a moment.");
    }
  }, [customerId, requested, accept]);

  const show = useCallback((ask?: string | null, siteId: string | null = null) => {
    if (ask) {
      seedCount.current += 1;
      setSeed({ text: ask, key: seedCount.current, siteId });
      // A drafted question is for the website agent; it waits in its composer, unsent.
      setResponder("website");
    }
    setOpen(true);
    // Always fresh: a turn may have been taken on the Website tab since this panel was last read.
    void load();
  }, [load, setOpen]);

  // Open across a switch: read the new website's conversation at once.
  const openOnMount = useRef(open);
  useEffect(() => {
    if (openOnMount.current) void load();
  }, [load]);

  // Anything on the page can open the conversation — the record call to action does, and a row
  // in the updates stream hands over its own question so the owner does not describe it twice.
  useEffect(() => {
    const listener = (event: Event) => {
      const { ask, siteId } = readOpenDetail((event as CustomEvent<unknown>).detail);
      show(ask, siteId);
    };
    window.addEventListener(ASSISTANT_OPEN, listener);
    return () => window.removeEventListener(ASSISTANT_OPEN, listener);
  }, [show]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  const conversation = data?.kind === "conversation" ? data : null;

  // A turn running here or in another tab: read again until it has answered.
  useEffect(() => {
    if (!open || !conversation?.working) return;
    const timer = setInterval(() => {
      void readAssistantAction(customerId, requested).then(accept).catch(() => undefined);
    }, 3000);
    return () => clearInterval(timer);
  }, [open, conversation?.working, customerId, requested, accept]);

  const send = async (formData: FormData) => {
    const text = String(formData.get("message") ?? "").trim();
    if (!text || !conversation) return;
    if (triggering.current) return;
    triggering.current = true;
    setFailure(null);
    try {
      // Pin even an implicitly selected single website to the thread the owner saw.
      const next = await askAssistantAction(customerId, conversation.siteId, text);
      if (!viewFor(conversation.siteId, next)) throw new Error("unexpected website");
      accept({ ...next, requested });
      // Refused (no website chosen, or not one of this business's): nothing was stored, so the
      // draft stays in the composer.
      if (next.kind !== "conversation") throw new Error("no website selected");
    } catch {
      // ChatForm keeps the draft when the action throws, so nothing the owner typed is lost.
      setFailure(null);
      throw new Error("assistant unavailable");
    } finally {
      triggering.current = false;
    }
  };

  const choose = (next: Responder) => {
    if (next === responder) return;
    const text = carry.current;
    setCarried(text);
    if (next === "website") {
      seedCount.current += 1;
      setSeed(text.trim() ? { text, key: seedCount.current, siteId: conversation?.siteId ?? null } : null);
    }
    if (next === "marketing") setHandoffKey((key) => key + 1);
    setResponder(next);
  };
  const backToWebsite = (text: string) => {
    carry.current = text;
    setCarried(text);
    seedCount.current += 1;
    setSeed(text.trim() ? { text, key: seedCount.current, siteId: conversation?.siteId ?? null } : null);
    setResponder("website");
  };

  if (inline) return null;

  const working = Boolean(conversation?.working);
  const gaps = data?.gaps ?? [];
  const choosing = data?.kind === "choose" ? data : null;
  // The record gaps come from the server render; once the panel has read the record they follow
  // what the owner has just told us, so the label stops asking the moment it is answered.
  const needsIt = data ? data.gaps.length > 0 : needsRecord;
  const site = conversation?.siteId ?? null;
  // A draft written for another website never fills this one's composer.
  const seedFits = seed ? draftFits(seed.siteId, site) : false;
  const seedElsewhere = Boolean(seed && seed.siteId && site && seed.siteId !== site);
  const mode: Responder = conversation ? responder : "website";

  return (
    <>
      {!open ? (
        <button
          type="button"
          className="assistant-trigger"
          onClick={() => show()}
          aria-expanded={false}
          aria-controls="assistant-panel"
          data-urgent={needsIt ? "true" : undefined}
        >
          <span className="dock-orb" aria-hidden="true" />
          <span>{needsIt ? "Tell me about your business" : "Ask"}</span>
        </button>
      ) : null}

      <div className="assistant-dock-scrim" data-open={open ? "true" : undefined} onClick={() => setOpen(false)} aria-hidden="true" />
      <aside
        id="assistant-panel"
        className="dock assistant-dock-panel"
        data-open={open ? "true" : undefined}
        role="dialog"
        aria-modal="false"
        aria-label="Your assistant"
      >
        <header className="dock-head">
          <span className="dock-orb" data-working={working ? "true" : undefined} aria-hidden="true" />
          <div>
            <strong>Your assistant</strong>
            <span className="muted small">
              {mode === "marketing" && conversation ? `Marketing team · ${conversation.siteName}`
                : mode === "visitors" && conversation ? `Visitor messages · ${conversation.siteName}`
                : working ? "Working on it" : choosing ? "Choose a website" : assistantScope(conversation?.siteName)}
            </span>
          </div>
          <button type="button" className="assistant-close" onClick={() => setOpen(false)} aria-label="Close the assistant">
            ×
          </button>
        </header>

        {conversation ? (
          <div className="ask-responders" role="group" aria-label="Who should answer">
            {RESPONDER_ORDER.map((option) => (
              <button key={option} type="button" aria-pressed={mode === option} onClick={() => choose(option)}>
                {RESPONDERS[option].label}
              </button>
            ))}
          </div>
        ) : null}

        {conversation && mode === "marketing" ? (
          <AskMarketingHandoff
            key={handoffKey}
            customerId={customerId}
            siteId={conversation.siteId}
            siteName={conversation.siteName}
            initialText={carried}
            onText={onDraftChange}
            onBack={backToWebsite}
          />
        ) : null}

        {conversation && mode === "visitors" ? (
          <div className="ask-handoff">
            <p className="muted small">{RESPONDERS.visitors.line}</p>
            <p className="ask-handoff-actions">
              <a href={`/c/${encodeURIComponent(customerId)}/site/${encodeURIComponent(conversation.siteId)}/leads`}>Open Leads for {conversation.siteName}</a>
            </p>
            {carried.trim() ? <p className="muted small">Your unsent words wait for you under {RESPONDERS.website.label}.</p> : null}
          </div>
        ) : null}

        {mode === "website" ? (<>
        <ol className="chat-log" aria-live="polite">
          {failure ? (
            <li className="chat-msg" data-role="assistant">
              <p className="chat-body">{failure}</p>
            </li>
          ) : null}
          {choosing ? (
            <li className="chat-msg" data-role="assistant">
              <p className="chat-body">{CHOOSE_LINES[choosing.reason]}</p>
              {choosing.reason !== "none" && choosing.sites.length ? (
                <ul className="assistant-dock-sites" aria-label="Your websites">
                  {choosing.sites.map((site) => (
                    <li key={site.id}><a href={chooseSiteHref(pathname, query, site.id)}>{site.name}</a></li>
                  ))}
                </ul>
              ) : null}
            </li>
          ) : null}
          {seedElsewhere ? (
            <li className="chat-msg" data-role="assistant">
              <p className="chat-body">That draft was written for another website, so it isn&apos;t in this composer. Open it from that website&apos;s page.</p>
            </li>
          ) : null}
          {conversation && !conversation.messages.length && !working ? (
            <li className="chat-msg" data-role="assistant">
              <p className="chat-body">
                {CONVERSATION_ROLES.assistant.does} Ask about your site, your posts or this week, or tell me what to change.
              </p>
            </li>
          ) : null}
          {conversation?.messages.map((message, index) => (
            <li key={message.id} className="chat-msg" data-role={message.role}>
              <p className="chat-body">{message.body}</p>
              {message.role === "assistant" && message.cards.length ? (
                <div className="chat-changes">
                  {message.cards.slice(0, 4).map((card) => (
                    card.href ? (
                      <a key={`${card.collection}:${card.id}`} className="chat-change" data-kind={card.kind} href={card.href}>
                        {card.kind === "proposal" ? "Look at it" : card.kind === "pending" ? "Approve" : card.kind === "draft" ? (card.href ? "Publish in Content ·" : "Draft · publish in Wix ·") : "✓"} {card.title}
                      </a>
                    ) : (
                      <span key={`${card.collection}:${card.id}`} className="chat-change">✓ {card.title}</span>
                    )
                  ))}
                </div>
              ) : null}
              {message.role === "assistant" ? (
                <TurnTimingLine
                  timing={message.turn_timing}
                  askedAt={[...(conversation?.messages ?? [])].slice(0, index).reverse().find((m) => m.role === "user")?.created_at ?? null}
                  answeredAt={message.created_at}
                />
              ) : null}
            </li>
          ))}
          {working ? (
            <li className="chat-msg" data-role="assistant">
              <p className="chat-body chat-working">
                Working on it…
                <Elapsed since={[...(conversation?.messages ?? [])].reverse().find((message) => message.role === "user")?.created_at} />
              </p>
            </li>
          ) : null}
          <ScrollEnd count={(conversation?.messages.length ?? 0) + (working ? 1 : 0)} />
        </ol>

        {conversation ? (
          <p className="assistant-dock-elsewhere muted small">
            The whole <a href={`/c/${encodeURIComponent(customerId)}/marketing/conversation?siteId=${encodeURIComponent(conversation.siteId)}`}>Marketing conversation</a>
            {" · "}<a href={`/c/${encodeURIComponent(customerId)}/site/${encodeURIComponent(conversation.siteId)}/leads`}>visitor messages in Leads</a>
          </p>
        ) : null}

        {gaps.length ? (
          <p className="assistant-dock-gaps">
            I still need a couple of things about your business — start with the name, or paste everything at once. Tell me
            anything and I&apos;ll keep it.
          </p>
        ) : null}

        {/* Keep edits across close/reopen without replaying the original draft. */}
        {open || conversation ? (
          <>
          {seedFits && seed?.siteId ? <p className="assistant-dock-draft muted small">A draft from Marketing for {conversation?.siteName}. Read and edit it; nothing is sent until you press Send.</p> : null}
          <ChatForm
            key={`${seed?.key ?? 0}:${site ?? ""}`}
            action={send}
            disabled={working || !conversation}
            initialDraft={seedFits && seed ? seed.text : ""}
            onDraftChange={onDraftChange}
            placeholder={needsIt ? "Tell me what the business is called and what it does…" : "Ask anything, or tell me what to change…"}
          />
          </>
        ) : null}
        </>) : null}
      </aside>
    </>
  );
}
