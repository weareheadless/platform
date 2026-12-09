import { publishAllAction, restoreAction, sendMessageAction, undoTurnAction } from "@/app/c/[customerId]/opportunities/site-actions";
import { ActionButton } from "@/components/action-button";
import { AutoStart } from "@/components/auto-start";
import { ChatForm } from "@/components/chat-form";
import { ScrollEnd } from "@/components/scroll-end";
import { RefreshWhile } from "@/components/refresh-while";
import type { PublishEvent } from "@/lib/site-publish";
import type { SiteRow } from "@/lib/sites";
import type { SnapshotRow } from "@/lib/snapshots";
import type { StoredMessage } from "@/lib/webmaster";
import { workingWindowMs } from "@/lib/webmaster";

/**
 * True while a turn (or the first build) is running, here or in another tab. The window is the
 * turn's own budget (lib/webmaster.ts), so the chat waits exactly as long as a turn may run, and
 * a turn that was cut off is answered when the conversation is read rather than waited on.
 */
export function isWorking(site: SiteRow, messages: StoredMessage[]): boolean {
  const last = messages.at(-1);
  return Boolean(site.brief && !site.brief_used_at) || (last?.role === "user" && Date.now() - Date.parse(last.created_at) < workingWindowMs(site, messages));
}

/**
 * The chat column. Every change the webmaster makes is already on the site to the right;
 * a message lists what it changed, and the latest one can be undone.
 */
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
  const working = isWorking(site, messages);
  const undoable = [...messages].reverse().find((m) => m.role === "assistant" && m.snapshot_id);
  // Changes made before changes went live by themselves: offer to put them on the site.
  const published = new Set(publishes.map((event) => event.entry_id));
  const waiting = messages.filter((m) => m.role === "assistant" && !m.snapshot_id && m.cards.some((card) => !published.has(card.id)));
  const lastWaiting = waiting.at(-1);

  return (
    <aside className="dock">
      <div className="bezel bezel-fill">
      <div className="bezel-core dock-core">
      <header className="dock-head">
        <span className="dock-orb" data-working={working ? "true" : undefined} aria-hidden="true" />
        <div>
          <strong>Your assistant</strong>
          <span className="muted small">{working ? "Working on your site" : "Design, words, photos, code"}</span>
        </div>
      </header>
      <ol className="chat-log">
        {messages.length === 0 && !working ? (
          <li className="chat-msg" data-role="assistant">
            <p className="chat-body">Your site is online. Tell me what to change: words, photos, colours, a new page. You&apos;ll see it change on the right.</p>
          </li>
        ) : null}
        {messages.map((message) => (
          <li key={message.id} className="chat-msg" data-role={message.role}>
            <p className="chat-body">{message.body}</p>
            {message.role === "assistant" && message.cards.length ? (
              <div className="chat-changes">
                {message.cards.slice(0, 4).map((card) => (
                  <span key={`${card.collection}:${card.id}`} className="chat-change">
                    ✓ {card.title}
                  </span>
                ))}
                {message.cards.length > 4 ? (
                  <span className="chat-change" title={message.cards.slice(4).map((card) => card.title).join(", ")}>
                    +{message.cards.length - 4} more
                  </span>
                ) : null}
                {message === undoable && !working ? <ActionButton action={undoTurnAction.bind(null, customerId, site.id, message.id)} label="Undo" busy="Undoing…" variant="quiet" /> : null}
              </div>
            ) : null}
          </li>
        ))}
        {working ? (
          <li className="chat-msg" data-role="assistant">
            <p className="chat-body chat-working">
              {needsFirstBuild || messages.length <= 1 ? "Writing your pages and choosing your look. Watch your site change on the right; each page appears as soon as it's ready." : "Working on it…"}
            </p>
          </li>
        ) : null}
        <ScrollEnd count={messages.length + (working ? 1 : 0)} />
      </ol>

      {lastWaiting && !working ? (
        <div className="chat-pending">
          <p>Earlier changes are ready but not on your site yet.</p>
          <ActionButton action={publishAllAction.bind(null, customerId, site.id, lastWaiting.id)} label="Put them on my site" busy="Updating…" />
        </div>
      ) : null}

      {needsFirstBuild ? <AutoStart customerId={customerId} siteId={site.id} /> : null}
      {working ? <RefreshWhile ms={3000} /> : null}
      <ChatForm action={sendMessageAction.bind(null, customerId, site.id)} disabled={working} />

      {snapshots.length ? (
        <details className="chat-history">
          <summary>Saved versions ({snapshots.length})</summary>
          <p className="muted small">Your whole site is saved before every change. Going back to a version saves the current one first.</p>
          <ol className="history">
            {snapshots.map((snapshot) => (
              <li key={snapshot.id}>
                <span>
                  <strong>{new Date(snapshot.created_at).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC</strong> · {snapshot.reason}
                </span>
                <a className="btn-quiet" href={`/c/${customerId}/site/${site.id}/snapshots/${snapshot.id}`}>
                  Download
                </a>
                <ActionButton action={restoreAction.bind(null, customerId, site.id, snapshot.id)} label="Go back to this" busy="Restoring…" variant="quiet" />
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      </div>
      </div>
    </aside>
  );
}
