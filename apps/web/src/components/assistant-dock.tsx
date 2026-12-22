"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { askAssistantAction, readAssistantAction } from "@/app/c/[customerId]/assistant-actions";
import { ChatForm } from "@/components/chat-form";
import { Elapsed } from "@/components/elapsed";
import { ScrollEnd } from "@/components/scroll-end";
import { TurnTimingLine } from "@/components/turn-timing";

type Conversation = NonNullable<Awaited<ReturnType<typeof readAssistantAction>>>;

/**
 * The assistant, available everywhere: a side panel on any dashboard screen.
 *
 * It is the same conversation the Website tab shows beside the site — one thread, one memory, one
 * record — so an owner who asks "what changed this week?" on Today gets the same assistant that
 * edits the site. On the Website tab itself the panel stays closed, because the chat is already on
 * screen; opening the panel there would be two views of one conversation side by side.
 *
 * Opening is free: the conversation is read when the panel opens, not on every page. A turn that
 * is running elsewhere shows as working and is re-read until it answers.
 */
export function AssistantDock({ customerId, needsRecord }: { customerId: string; needsRecord: boolean }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Conversation | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [seed, setSeed] = useState<{ text: string; key: number } | null>(null);
  const seedCount = useRef(0);
  const triggering = useRef(false);

  // The Website tab already has this chat open beside the site.
  const inline = /\/site\/[^/]+\/edit\/?$/.test(pathname ?? "");

  const load = useCallback(async () => {
    setFailure(null);
    try {
      const next = await readAssistantAction(customerId);
      if (next) setData(next);
      else setFailure("I couldn't find your site just now. Reload the page and try again.");
    } catch {
      setFailure("I couldn't reach your assistant just now. Try again in a moment.");
    }
  }, [customerId]);

  const show = useCallback((ask?: string) => {
    if (ask) {
      seedCount.current += 1;
      setSeed({ text: ask, key: seedCount.current });
    }
    setOpen(true);
    // Always fresh: a turn may have been taken on the Website tab since this panel was last read.
    void load();
  }, [load]);

  // Anything on the page can open the conversation — the record call to action does, and a row
  // in the updates stream hands over its own question so the owner does not describe it twice.
  useEffect(() => {
    const listener = (event: Event) => {
      const ask = (event as CustomEvent<{ ask?: unknown }>).detail?.ask;
      show(typeof ask === "string" && ask.trim() ? ask : undefined);
    };
    window.addEventListener("assistant:open", listener);
    return () => window.removeEventListener("assistant:open", listener);
  }, [show]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // A turn running here or in another tab: read again until it has answered.
  useEffect(() => {
    if (!open || !data?.working) return;
    const timer = setInterval(() => {
      void readAssistantAction(customerId).then((next) => {
        if (next) setData(next);
      });
    }, 3000);
    return () => clearInterval(timer);
  }, [open, data?.working, customerId]);

  const send = async (formData: FormData) => {
    const text = String(formData.get("message") ?? "").trim();
    if (!text) return;
    if (triggering.current) return;
    triggering.current = true;
    setFailure(null);
    try {
      const next = await askAssistantAction(customerId, text);
      if (next) setData(next);
      else throw new Error("no conversation");
    } catch {
      // ChatForm keeps the draft when the action throws, so nothing the owner typed is lost.
      setFailure(null);
      throw new Error("assistant unavailable");
    } finally {
      triggering.current = false;
    }
  };

  if (inline) return null;

  const working = Boolean(data?.working);
  const gaps = data?.gaps ?? [];
  // The record gaps come from the server render; once the panel has read the record they follow
  // what the owner has just told us, so the label stops asking the moment it is answered.
  const needsIt = data ? data.gaps.length > 0 : needsRecord;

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
              {working ? "Working on it" : data?.siteName ? `${data.siteName} · anything about your site or your numbers` : "Anything about your site or your numbers"}
            </span>
          </div>
          <button type="button" className="assistant-close" onClick={() => setOpen(false)} aria-label="Close the assistant">
            ×
          </button>
        </header>

        <ol className="chat-log" aria-live="polite">
          {failure ? (
            <li className="chat-msg" data-role="assistant">
              <p className="chat-body">{failure}</p>
            </li>
          ) : null}
          {data && !data.messages.length && !working ? (
            <li className="chat-msg" data-role="assistant">
              <p className="chat-body">
                Ask me anything about your site, your posts or what happened this week — or tell me what to change, and it
                changes on the site.
              </p>
            </li>
          ) : null}
          {data?.messages.map((message, index) => (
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
                  askedAt={[...(data?.messages ?? [])].slice(0, index).reverse().find((m) => m.role === "user")?.created_at ?? null}
                  answeredAt={message.created_at}
                />
              ) : null}
            </li>
          ))}
          {working ? (
            <li className="chat-msg" data-role="assistant">
              <p className="chat-body chat-working">
                Working on it…
                <Elapsed since={[...(data?.messages ?? [])].reverse().find((message) => message.role === "user")?.created_at} />
              </p>
            </li>
          ) : null}
          <ScrollEnd count={(data?.messages.length ?? 0) + (working ? 1 : 0)} />
        </ol>

        {gaps.length ? (
          <p className="assistant-dock-gaps">
            I still need a couple of things about your business — start with the name, or paste everything at once. Tell me
            anything and I&apos;ll keep it.
          </p>
        ) : null}

        {/* Mounted only when open: the composer is what takes focus, and a hidden one must not. */}
        {open ? (
          <ChatForm
            key={seed?.key ?? 0}
            action={send}
            disabled={working}
            initialDraft={seed?.text ?? ""}
            placeholder={needsIt ? "Tell me what the business is called and what it does…" : "Ask anything, or tell me what to change…"}
          />
        ) : null}
      </aside>
    </>
  );
}
