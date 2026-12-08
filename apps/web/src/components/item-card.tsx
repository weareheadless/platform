import { linkProblem, type Item } from "@/lib/content";
import { STATE_COPY, dayLabel, laneName, plainReason } from "@/lib/plain";

import { Icon } from "./icon";

function linkLabel(item: Item): string {
  if (item.linkUrl?.includes("facebook.com")) return "See it on Facebook";
  if (item.kind === "article") return "Read the article";
  return "Open";
}

const KIND_ICON: Record<string, string> = { social_post: "social", article: "articles", newsletter: "newsletter", page_change: "website" };

/**
 * One thing a lane made, shown as itself: the picture, the words, where it lives, and — when a
 * person has to do something — what and why, in plain words. A newsletter reads as an email,
 * a social post keeps its picture, and an article keeps its opening. The system's own wording
 * sits behind "Details" for whoever needs it.
 */
export function ItemCard({ item, showCustomer }: { item: Item; showCustomer?: boolean }) {
  const problem = linkProblem(item);
  const state = STATE_COPY[item.state] ?? { label: item.state, tone: "calm" as const };
  const reason = plainReason(item.reason, item.state, item.kind);
  const newsletter = item.kind === "newsletter";
  // A newsletter's body is HubSpot's internal name ("Newsletter — 30 Nov · Option B"): the subject says it better.
  const body = newsletter ? "" : (item.body ?? "");
  const technical = [reason.detail, ...item.notes.filter((note) => !/^Listing featured/.test(note))].filter(Boolean) as string[];
  const featured = item.notes
    .filter((note) => /^Listing featured/.test(note))
    .map((note) => note.replace(/^Listing featured:\s*/, "").replace(/[-_]+/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase()));
  const primary = item.actionUrl ?? item.linkUrl;

  return (
    <article className="item" data-kind={item.kind} data-tone={state.tone}>
      {item.mediaUrl ? (
        <div className="item-media">
          {item.mediaKind === "video" ? (
            <video src={`${item.mediaUrl}#t=0.5`} controls preload="metadata" playsInline />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={item.mediaUrl} alt="" loading="lazy" />
          )}
          {item.linkUrl ? (
            <a className="item-media-link" href={item.linkUrl} target="_blank" rel="noreferrer">
              {linkLabel(item)} <span aria-hidden="true">↗</span>
            </a>
          ) : null}
        </div>
      ) : null}

      <div className="item-body">
        <div className="item-meta">
          <span className="item-kind"><Icon name={KIND_ICON[item.kind] ?? "spark"} size={15} />{laneName(item.laneId)}</span>
          <span className="pill" data-tone={state.tone}>{state.label}</span>
          <span className="item-when">{dayLabel(item.happenedAt)}</span>
          {showCustomer && item.customerName ? <span className="item-who">{item.customerName}</span> : null}
        </div>

        {item.state !== "published" && reason.lines.length ? (
          <div className="why">
            {reason.lines.map((line, position) => (
              <p key={position}>{line}</p>
            ))}
          </div>
        ) : null}

        {problem ? (
          <p className="heads-up">
            <Icon name="link" size={16} /> {problem}
          </p>
        ) : null}

        {newsletter ? (
          <div className="item-email">
            <span className="item-email-kicker">Newsletter · {dayLabel(item.happenedAt)}</span>
            <h3>{item.title ?? "Untitled newsletter"}</h3>
            <p className="item-email-line">Written and laid out in HubSpot. Open it, read it properly, then send it to your subscribers.</p>
            {featured.length ? <p className="item-small">Featured: {featured.join(", ")}</p> : null}
            <div className="item-email-actions">
              {primary ? (
                <a className="btn" href={primary} target="_blank" rel="noreferrer">
                  Open in HubSpot
                  <span className="btn-arrow"><Icon name="arrow" size={14} /></span>
                </a>
              ) : null}
              {item.linkUrl && item.linkUrl !== primary ? (
                <a className="quiet-link" href={item.linkUrl} target="_blank" rel="noreferrer">{linkLabel(item)} ↗</a>
              ) : null}
            </div>
          </div>
        ) : (
          <>
            {item.title ? <h3>{item.title}</h3> : null}
            {body ? (
              body.length > 300 ? (
                <details className="item-text">
                  <summary>
                    <span className="clamp">{body}</span>
                    <span className="more">Read all</span>
                  </summary>
                  <p>{body}</p>
                </details>
              ) : (
                <p className="item-text">{body}</p>
              )
            ) : null}
            {featured.length ? <p className="item-small">Featured: {featured.join(", ")}</p> : null}
            {item.actionUrl || item.linkUrl ? (
              <div className="item-actions">
                {item.actionUrl ? (
                  <a className="btn" href={item.actionUrl} target="_blank" rel="noreferrer">
                    Open
                    <span className="btn-arrow"><Icon name="arrow" size={14} /></span>
                  </a>
                ) : null}
                {item.linkUrl ? (
                  <a className="quiet-link" href={item.linkUrl} target="_blank" rel="noreferrer">
                    {linkLabel(item)} ↗
                  </a>
                ) : null}
              </div>
            ) : null}
          </>
        )}

        {technical.length ? (
          <details className="tech">
            <summary>Details</summary>
            <ul>
              {technical.map((line, position) => (
                <li key={position}>{line}</li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </article>
  );
}
