import { runEditorialFeedAction } from "@/app/c/[customerId]/site/[siteId]/editorial-actions";
import type { FeedEntry } from "@/lib/feed";
import { editorialActionCopy, editorialNotice, type EditorialActionKind } from "@/lib/editorial-feed";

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
  actionNotice?: { itemId: string; code: string } | null;
  variant?: "card" | "hero";
}) {
  const action = entry.ownerAction;
  if (!action) return null;
  const itemId = entry.id.startsWith("item:") ? entry.id.slice(5) : entry.id;
  const notice = actionNotice && actionNotice.itemId === itemId ? editorialNotice(actionNotice.code) : null;
  const approved =
    action.reason === "awaiting_approval" &&
    Boolean(action.contentHash) &&
    action.approvedHash === action.contentHash;
  const actions = action.actions.filter(({ kind }) => !(kind === "approve" && approved));
  const primary = actions.find(({ kind }) => kind !== "cancel");
  const cancel = actions.find(({ kind }) => kind === "cancel");
  return (
    <div className={`editorial-actions${variant === "hero" ? " editorial-actions-hero" : ""}`} data-reason={action.reason}>
      {notice?.line ? (
        <p className="editorial-action-result" data-tone={notice.tone} role="status">
          {notice.line}
        </p>
      ) : approved ? (
        <p className="editorial-action-result" data-tone="good" role="status">
          {editorialNotice("approved").line}
        </p>
      ) : null}

      {primary ? <PrimaryAction entry={entry} customerId={customerId} siteId={siteId} filter={filter} itemId={itemId} kind={primary.kind} commandId={primary.commandId} /> : null}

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
  const copy = editorialActionCopy(kind, action.reason);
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
