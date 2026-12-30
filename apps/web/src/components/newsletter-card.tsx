import { runNewsletterFeedAction } from "@/app/c/[customerId]/site/[siteId]/newsletter-actions";
import type { FeedEntry } from "@/lib/feed";
import {
  NEWSLETTER_PICK_NOTE,
  NEWSLETTER_SEND_NOTE,
  newsletterNotice,
  type NewsletterOption,
} from "@/lib/newsletter-feed";
import { dayLabel } from "@/lib/plain";

/**
 * One week's newsletter drafts on one card: both options show their subject, preview text and a
 * link to the draft; the owner picks one with "Use this one". After the collector applies the
 * pick, the chosen draft gets one clear "Send it in HubSpot" button and the other is marked not
 * chosen. The platform never sends a marketing email.
 */
export function NewsletterCardPanel({
  entry,
  customerId,
  siteId,
  filter,
  notice,
  variant = "card",
}: {
  entry: FeedEntry;
  customerId: string;
  siteId: string;
  filter: string;
  notice?: { groupKey: string; code: string; state?: string | null } | null;
  variant?: "card" | "hero";
}) {
  const card = entry.newsletter;
  if (!card) return null;
  const actionNotice = notice && notice.groupKey === card.groupKey ? newsletterNotice(notice.code, notice.state) : null;
  const pickNotice =
    card.pick && (card.pick.status === "failed" || card.pick.status === "uncertain")
      ? newsletterNotice(card.pick.code, card.pick.state)
      : null;
  const statusLine = actionNotice?.line || pickNotice?.line || null;
  const statusTone =
    actionNotice?.tone ??
    pickNotice?.tone ??
    (card.sent || card.ready ? "good" : "calm");

  return (
    <div
      className={`newsletter-panel${variant === "hero" ? " newsletter-panel-hero" : ""}`}
      data-sent={card.sent ? "true" : undefined}
      data-ready={card.ready ? "true" : undefined}
    >
      {card.sent ? (
        <p className="newsletter-sent" role="status">
          <strong>Sent</strong> · HubSpot published it {card.sentAt ? dayLabel(card.sentAt) : ""}.
        </p>
      ) : null}

      {statusLine ? (
        <p className="newsletter-result" data-tone={statusTone} role="status">
          {statusLine}
        </p>
      ) : null}

      <ul className="newsletter-options">
        {card.options.map((option) => (
          <NewsletterOptionRow
            key={option.itemId}
            card={card}
            option={option}
            customerId={customerId}
            siteId={siteId}
            filter={filter}
          />
        ))}
      </ul>

      {card.ready && !card.sent ? (
        <div className="newsletter-send">
          {(() => {
            const chosen = card.options.find((option) => option.isChosen && option.actionUrl);
            return chosen?.actionUrl ? (
              <>
                <a className="btn btn-small newsletter-send-button" href={chosen.actionUrl} target="_blank" rel="noreferrer">
                  Send it in HubSpot
                </a>
                <span className="newsletter-note">{NEWSLETTER_SEND_NOTE}</span>
              </>
            ) : null;
          })()}
        </div>
      ) : null}
    </div>
  );
}

function NewsletterOptionRow({
  card,
  option,
  customerId,
  siteId,
  filter,
}: {
  card: NonNullable<FeedEntry["newsletter"]>;
  option: NewsletterOption;
  customerId: string;
  siteId: string;
  filter: string;
}) {
  const other = card.options.find((candidate) => candidate.itemId !== option.itemId);
  const notChosen = Boolean(card.pick?.status === "succeeded" && !option.isChosen);
  const pickable = card.canPick && option.commandId && other;
  return (
    <li
      className="newsletter-option"
      data-chosen={option.isChosen ? "true" : undefined}
      data-not-chosen={notChosen ? "true" : undefined}
    >
      <div className="newsletter-option-head">
        <span className="newsletter-option-label">{option.label}</span>
        {option.isSent ? <span className="pill" data-tone="good">Sent</span> : null}
        {option.isChosen && !option.isSent ? <span className="pill" data-tone="act">Chosen</span> : null}
        {notChosen ? <span className="pill" data-tone="calm">Not chosen · archived</span> : null}
      </div>
      <p className="newsletter-subject">{option.subject}</p>
      {option.previewText ? <p className="newsletter-preview">{option.previewText}</p> : null}
      <div className="newsletter-option-actions">
        {option.actionUrl && !notChosen && !(card.ready && option.isChosen) ? (
          <a className="quiet-link" href={option.actionUrl} target="_blank" rel="noreferrer">
            Open draft in HubSpot ↗
          </a>
        ) : null}
        {pickable && option.externalId && option.externalUpdatedAt && other?.externalId && other.externalUpdatedAt ? (
          <form
            action={runNewsletterFeedAction.bind(
              null,
              customerId,
              siteId,
              card.groupKey,
              option.commandId!,
              filter,
            )}
            className="newsletter-pick-form"
          >
            <input type="hidden" name="expectedChosenExternalId" value={option.externalId} />
            <input type="hidden" name="expectedChosenUpdatedAt" value={option.externalUpdatedAt} />
            <input type="hidden" name="expectedOtherItemId" value={other.itemId} />
            <input type="hidden" name="expectedOtherExternalId" value={other.externalId} />
            <input type="hidden" name="expectedOtherUpdatedAt" value={other.externalUpdatedAt} />
            <button type="submit" className="btn btn-small">
              Use this one
            </button>
            <span className="newsletter-note">{NEWSLETTER_PICK_NOTE}</span>
          </form>
        ) : null}
      </div>
    </li>
  );
}
