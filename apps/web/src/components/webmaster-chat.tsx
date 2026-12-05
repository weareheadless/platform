import { discardAction, publishAction, sendMessageAction, undoAction } from "@/app/c/[customerId]/opportunities/site-actions";
import { ActionButton } from "@/components/action-button";
import { ChatForm } from "@/components/chat-form";
import { Icon } from "@/components/icon";
import { timeAgo } from "@/lib/format";
import type { PublishEvent } from "@/lib/site-publish";
import type { Card, StoredMessage } from "@/lib/webmaster";

const WHO = (author: string) => (author === "operator" ? "weareheadless" : author);
const DID = { publish: "Went live", undo: "Undone", discard: "Change thrown away" } as const;

function CardRow({ customerId, card, at, latestCard, event }: { customerId: string; card: Card; at: string; latestCard: boolean; event: PublishEvent | null }) {
  const after = event && event.created_at > at ? event : null;
  let state: React.ReactNode;
  if (after?.action === "publish") {
    state = (
      <>
        <span className="pill" data-tone="good">Live</span>
        {latestCard ? <ActionButton action={undoAction.bind(null, customerId, after.id)} label="Undo" busy="Undoing…" variant="quiet" /> : null}
      </>
    );
  } else if (after) {
    state = <span className="pill">{after.action === "undo" ? "Undone" : "Thrown away"}</span>;
  } else if (!latestCard) {
    state = <span className="muted small">Included in a later change</span>;
  } else {
    state = (
      <>
        {card.previewUrl ? (
          <a className="btn-quiet" href={card.previewUrl} target="_blank" rel="noreferrer">
            Preview ↗
          </a>
        ) : null}
        <ActionButton action={discardAction.bind(null, customerId, card.collection, card.id, card.title)} label="Throw away" busy="…" variant="quiet" />
        <ActionButton action={publishAction.bind(null, customerId, card.collection, card.id, card.title)} label="Publish" busy="Publishing…" />
      </>
    );
  }
  return (
    <li className="chat-card">
      <span className="chat-card-title">{card.title}</span>
      {state}
    </li>
  );
}

export function WebmasterChat({ customerId, messages, publishes }: { customerId: string; messages: StoredMessage[]; publishes: PublishEvent[] }) {
  // publishes is newest first: the first event for an entry is its current state.
  const latestEvent = new Map<string, PublishEvent>();
  for (const event of publishes) if (!latestEvent.has(event.entry_id)) latestEvent.set(event.entry_id, event);
  const latestCardAt = new Map<string, string>();
  for (const message of messages) for (const card of message.cards) latestCardAt.set(card.id, message.created_at);
  const undoable = new Set([...latestEvent.values()].filter((e) => e.action === "publish").map((e) => e.id));

  return (
    <>
      <section className="panel chat">
        <h2 className="panel-title">
          <Icon name="spark" size={18} /> Your webmaster
        </h2>
        {messages.length === 0 ? (
          <p className="muted">Ask for any change to your pages, words or colours. I prepare it as a preview; nothing goes live until you press Publish.</p>
        ) : (
          <ol className="chat-log">
            {messages.map((message) => (
              <li key={message.id} className="chat-msg" data-role={message.role}>
                <p className="chat-body">{message.body}</p>
                {message.cards.length ? (
                  <ul className="chat-cards">
                    {message.cards.map((card) => (
                      <CardRow
                        key={`${card.collection}:${card.id}`}
                        customerId={customerId}
                        card={card}
                        at={message.created_at}
                        latestCard={latestCardAt.get(card.id) === message.created_at}
                        event={latestEvent.get(card.id) ?? null}
                      />
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ol>
        )}
        <ChatForm action={sendMessageAction.bind(null, customerId)} />
      </section>

      {publishes.length ? (
        <section className="panel chat">
          <h2 className="panel-title">
            <Icon name="clock" size={18} /> What went live
          </h2>
          <ol className="history">
            {publishes.map((event) => (
              <li key={event.id}>
                <span>
                  <strong>{event.title}</strong> · {DID[event.action]}
                </span>
                <span className="muted small">
                  {timeAgo(event.created_at)} by {WHO(event.author)}
                </span>
                {undoable.has(event.id) ? <ActionButton action={undoAction.bind(null, customerId, event.id)} label="Undo" busy="Undoing…" variant="quiet" /> : null}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </>
  );
}
