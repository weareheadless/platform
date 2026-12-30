import { runEditorialFeedAction } from "@/app/c/[customerId]/site/[siteId]/editorial-actions";
import type { FeedEntry } from "@/lib/feed";
import { editorialActionCopy, editorialApprovedNotice, editorialNotice, type EditorialActionKind } from "@/lib/editorial-feed";

/**
 * The owner's controls on one Editorial card: Try again or Approve this exact version, and Drop.
 * Each form carries the stable command id for this item version, so a double click reaches one
 * durable command. The notice under the controls is the action's own result, in plain words.
 */
export function EditorialActionPanel({
  entry,
  customerId,
  siteId,
  filter,
  actionNotice,
  variant = "card",
}: {
  entry: FeedEntry;
  customerId: string;
  siteId: string;
  filter: string;
  actionNotice?: { itemId: string; code: string; state?: string | null } | null;
  variant?: "card" | "hero";
}) {
  const action = entry.ownerAction;
  if (!action) return null;
  const itemId = entry.id.startsWith("item:") ? entry.id.slice(5) : entry.id;
  const notice = actionNotice && actionNotice.itemId === itemId ? editorialNotice(actionNotice.code, actionNotice.state) : null;
  const dropped = action.dropped;
  const approved =
    !dropped &&
    action.reason === "awaiting_approval" &&
    Boolean(action.contentHash) &&
    action.approvedHash === action.contentHash;
  const approvedLine = approved ? editorialApprovedNotice(action.approvedState).line : null;
  const actions = dropped ? [] : action.actions.filter(({ kind }) => !(kind === "approve" && approved));
  const primary = actions.find(({ kind }) => kind !== "cancel");
  const cancel = actions.find(({ kind }) => kind === "cancel");
  const statusLine = notice?.line ?? (dropped ? editorialNotice(dropped.resultCode).line : approvedLine);
  const statusTone = notice?.tone ?? (dropped ? editorialNotice(dropped.resultCode).tone : approved ? editorialApprovedNotice(action.approvedState).tone : "good");
  return (
    <div className={`editorial-actions${variant === "hero" ? " editorial-actions-hero" : ""}`} data-reason={action.reason} data-dropped={dropped ? "true" : undefined}>
      {statusLine ? (
        <p className="editorial-action-result" data-tone={statusTone} role="status">
          {statusLine}
        </p>
      ) : null}
      {dropped ? (
        <span className="editorial-action-note">
          {dropped.reason ? `Your reason: ${dropped.reason}` : "You dropped this item."}
        </span>
      ) : null}

      {primary ? <PrimaryAction key={primary.commandId} entry={entry} customerId={customerId} siteId={siteId} filter={filter} itemId={itemId} kind={primary.kind} commandId={primary.commandId} /> : null}

      {cancel ? (
        <details className="editorial-drop">
          <summary className="btn-quiet">{editorialActionCopy("cancel", action.reason).label}</summary>
          <form
            action={runEditorialFeedAction.bind(
              null,
              customerId,
              siteId,
              itemId,
              "cancel",
              cancel.commandId,
              filter,
            )}
            className="editorial-drop-form"
          >
            <label>
              Why are you dropping it?
              <input name="reason" required maxLength={300} placeholder="For example: not right for us" />
            </label>
            <div className="editorial-action-row">
              <button type="submit" className="btn-quiet">
                Drop it
              </button>
              <span className="editorial-action-note">{editorialActionCopy("cancel", action.reason).note}</span>
            </div>
          </form>
        </details>
      ) : null}
    </div>
  );
}

function PrimaryAction({
  entry,
  customerId,
  siteId,
  filter,
  itemId,
  kind,
  commandId,
}: {
  entry: FeedEntry;
  customerId: string;
  siteId: string;
  filter: string;
  itemId: string;
  kind: EditorialActionKind;
  commandId: string;
}) {
  const action = entry.ownerAction!;
  const copy = editorialActionCopy(kind, action.reason, { publish: action.approvalPublishes });
  return (
    <form
      action={runEditorialFeedAction.bind(null, customerId, siteId, itemId, kind, commandId, filter)}
      className="editorial-primary-form"
    >
      {kind === "approve" ? (
        <>
          <input type="hidden" name="expectedHash" value={action.contentHash ?? ""} />
          {action.contentRevision != null ? (
            <input type="hidden" name="expectedRevision" value={String(action.contentRevision)} />
          ) : null}
        </>
      ) : null}
      <button type="submit" className="btn btn-small">
        {copy.label}
      </button>
      <span className="editorial-action-note">{copy.note}</span>
    </form>
  );
}
