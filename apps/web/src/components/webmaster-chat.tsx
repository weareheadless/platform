import { discardAction, firstBuildAction, publishAction, publishAllAction, restoreAction, sendMessageAction, undoAction } from "@/app/c/[customerId]/opportunities/site-actions";
import { AutoStart } from "@/components/auto-start";
import { RefreshWhile } from "@/components/refresh-while";
import type { SiteRow } from "@/lib/sites";
import type { SnapshotRow } from "@/lib/snapshots";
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

const WORKING_MS = 5 * 60_000;

export function WebmasterChat({
  customerId,
  site,
  messages,
  publishes,
  snapshots,
}: {
  customerId: string;
  site: SiteRow;
  messages: StoredMessage[];
  publishes: PublishEvent[];
  snapshots: SnapshotRow[];
}) {
  const needsFirstBuild = Boolean(site.brief && !site.brief_used_at);
  const last = messages.at(-1);
  // A turn started in another tab, or before a reload, is still running: wait for it.
  const working = needsFirstBuild || (last?.role === "user" && Date.now() - Date.parse(last.created_at) < WORKING_MS);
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
                {message.cards.length > 1 &&
                message.cards.every((card) => latestCardAt.get(card.id) === message.created_at && !((latestEvent.get(card.id)?.created_at ?? "") > message.created_at)) ? (
                  <ActionButton
                    action={publishAllAction.bind(null, customerId, message.id)}
                    label={message === messages.find((m) => m.role === "assistant") ? "Publish my site" : "Publish all"}
                    busy="Publishing…"
                  />
                ) : null}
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
        {needsFirstBuild ? <AutoStart action={firstBuildAction.bind(null, customerId)} /> : null}
        {working ? (
          <>
            {needsFirstBuild ? null : <RefreshWhile ms={4000} />}
            <p className="chat-working">
              {needsFirstBuild || messages.length <= 1
                ? "Writing your pages and choosing your colours from what you told us. This takes a minute or two."
                : "Working on it…"}
            </p>
          </>
        ) : (
          <ChatForm action={sendMessageAction.bind(null, customerId)} />
        )}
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

      {snapshots.length ? (
        <section className="panel chat">
          <h2 className="panel-title">
            <Icon name="check" size={18} /> Saved versions
          </h2>
          <p className="muted small" style={{ marginBottom: "0.6rem" }}>
            The whole site is saved before anything goes live. Restoring puts that version back live, and saves the current one first.
          </p>
          <ol className="history">
            {snapshots.map((snapshot) => (
              <li key={snapshot.id}>
                <span>
                  <strong>{new Date(snapshot.created_at).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC</strong> · {snapshot.reason}
                </span>
                <a className="btn-quiet" href={`/c/${customerId}/snapshots/${snapshot.id}`}>
                  Download
                </a>
                <ActionButton action={restoreAction.bind(null, customerId, snapshot.id)} label="Restore" busy="Restoring…" variant="quiet" />
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </>
  );
}
