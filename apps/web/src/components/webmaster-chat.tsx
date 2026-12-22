import { restoreAction, sendMessageAction, undoTurnAction } from "@/app/c/[customerId]/opportunities/site-actions";
import { ActionButton } from "@/components/action-button";
import { Elapsed } from "@/components/elapsed";
import { AutoStart } from "@/components/auto-start";
import { ChatForm } from "@/components/chat-form";
import { SandboxStatus } from "@/components/sandbox-status";
import { ScrollEnd } from "@/components/scroll-end";
import { TurnTimingLine } from "@/components/turn-timing";
import { RefreshWhile } from "@/components/refresh-while";
import { NativeSurface, RestoreAction, SurfaceTrigger } from "@/components/workspace-surfaces";
import { wakeSandboxAction } from "@/lib/sandbox-actions";
import type { SandboxState } from "@/lib/site-agent-api";
import type { SiteRow } from "@/lib/sites";
import type { SnapshotRow } from "@/lib/snapshots";
import type { StoredMessage } from "@/lib/webmaster";
import { turnStillRunning } from "@/lib/webmaster";
import { workingLine } from "@/lib/working-lines";

/**
 * True while a turn (or the first build) is running, here or in another tab. The window is the
 * turn's own budget (lib/webmaster.ts), so the chat waits exactly as long as a turn may run, and
 * a turn that was cut off is answered when the conversation is read rather than waited on.
 */
export function isWorking(site: SiteRow, messages: StoredMessage[]): boolean {
  const last = messages.at(-1);
  if (Boolean(site.brief && !site.brief_used_at)) return true;
  if (!last || last.role !== "user") return false;
  return turnStillRunning(site, messages, last.progress);
}

export function ChangeReceipt({ cards }: { cards: StoredMessage["cards"] }) {
  return (
    <div className="chat-changes">
      {cards.slice(0, 4).map((card) =>
        card.kind === "proposal" || card.kind === "pending" || card.kind === "draft" ? (
          <a key={`${card.collection}:${card.id}`} className="chat-change" data-kind={card.kind} href={card.href ?? card.previewUrl ?? "#"}>
            {card.kind === "pending" ? "Approve" : card.kind === "draft" ? (card.href ? "Publish in Content" : "Draft · publish in Wix") : "Look at it"} · {card.title}
          </a>
        ) : (
          <span key={`${card.collection}:${card.id}`} className="chat-change">✓ {card.title}</span>
        ),
      )}
      {cards.length > 4 ? (
        <details className="chat-change-details">
          <summary>{cards.length - 4} more {cards.length - 4 === 1 ? "change" : "changes"}</summary>
          <ul>
            {cards.slice(4).map((card) => <li key={`${card.collection}:${card.id}`}>{card.title}</li>)}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/**
 * The chat column. Every change the webmaster makes is already on the site to the right;
 * a message lists what it changed, and the latest one can be undone.
 */
export function WebmasterChat({
  customerId,
  site,
  messages,
  snapshots,
  sandbox = null,
}: {
  customerId: string;
  site: SiteRow;
  messages: StoredMessage[];
  snapshots: SnapshotRow[];
  /** The workspace's own condition, once the coordinator returns it. Nothing is drawn without it. */
  sandbox?: SandboxState | null;
}) {
  const needsFirstBuild = Boolean(site.brief && !site.brief_used_at);
  const working = isWorking(site, messages);
  /* What the turn is doing, written by the turn itself (lib/webmaster.ts, setProgress). A long
     wait with no name on it was what made a three-minute turn read as a hang. */
  const stage = messages.at(-1)?.progress ?? null;
  const undoable = [...messages].reverse().find((m) => m.role === "assistant" && (m.snapshot_id || m.undo_writes.length));
  /* What she sent that a reply answers: its timestamp is the start of the wait she felt. */
  const askedBefore = (index: number) => [...messages.slice(0, index)].reverse().find((m) => m.role === "user")?.created_at ?? null;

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
            <p className="chat-body">Your site is online. Tell me what to change: words, photos, colours, a new page. You&apos;ll see the change on the right before it goes live.</p>
          </li>
        ) : null}
        {messages.map((message, index) => (
          <li key={message.id} className="chat-msg" data-role={message.role}>
            <p className="chat-body">{message.body}</p>
            {message.role === "assistant" && message.cards.length ? <ChangeReceipt cards={message.cards} /> : null}
            {message.role === "assistant" ? (
              <TurnTimingLine timing={message.turn_timing} askedAt={askedBefore(index)} answeredAt={message.created_at} />
            ) : null}
            {message === undoable && !working ? (
              <ActionButton action={undoTurnAction.bind(null, customerId, site.id, message.id)} label="Undo" busy="Undoing…" variant="quiet" />
            ) : null}
          </li>
        ))}
        {working ? (
          <li className="chat-msg" data-role="assistant">
            <p className="chat-body chat-working">
              {needsFirstBuild || messages.length <= 1
                ? "Writing your pages and choosing your look. Nothing goes live yet: when it's ready you'll see the whole change and approve it first."
                : stage ?? workingLine()}
              <Elapsed since={messages.at(-1)?.created_at} />
            </p>
          </li>
        ) : null}
        <ScrollEnd count={messages.length + (working ? 1 : 0)} />
      </ol>

      {needsFirstBuild ? <AutoStart customerId={customerId} siteId={site.id} /> : null}
      {working ? <RefreshWhile ms={3000} /> : null}
      <SandboxStatus sandbox={sandbox} wake={wakeSandboxAction.bind(null, customerId, site.id)} />
      <ChatForm action={sendMessageAction.bind(null, customerId, site.id)} disabled={working} />

      {snapshots.length ? (
        <>
          <div className="chat-history">
            <SurfaceTrigger target={`saved-versions-${site.id}`} className="history-trigger">Saved versions <span>{snapshots.length}</span></SurfaceTrigger>
          </div>
          <NativeSurface id={`saved-versions-${site.id}`} title="Saved versions" description="A whole-site snapshot is saved before each change. Restoring saves the current site first.">
            <ol className="workspaceHistory">
              {snapshots.map((snapshot) => {
                const restoreId = `restore-${snapshot.id}`;
                const created = new Date(snapshot.created_at).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
                return (
                  <li key={snapshot.id}>
                    <span><strong>{created} UTC</strong><br />{snapshot.reason}</span>
                    <div className="workspaceHistoryActions">
                      <a className="workspaceHistoryDownload" href={`/c/${customerId}/site/${site.id}/snapshots/${snapshot.id}`}>Download version</a>
                      <SurfaceTrigger id={`restore-trigger-${snapshot.id}`} target={restoreId} close={`saved-versions-${site.id}`}>Review restore</SurfaceTrigger>
                    </div>
                    <NativeSurface id={restoreId} title="Restore this version" kind="confirm" returnTo={{ dialogId: `saved-versions-${site.id}`, focusId: `restore-trigger-${snapshot.id}` }}>
                      <div className="workspaceRestoreReview">
                        <p><strong>{created} UTC</strong></p>
                        <p>{snapshot.reason}</p>
                        <p>This replaces the whole site. The current site is saved first so you can return to it.</p>
                        <RestoreAction action={restoreAction.bind(null, customerId, site.id, snapshot.id)} />
                      </div>
                    </NativeSurface>
                  </li>
                );
              })}
            </ol>
          </NativeSurface>
        </>
      ) : null}
      </div>
      </div>
    </aside>
  );
}
