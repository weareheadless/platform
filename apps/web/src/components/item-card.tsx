import { LANE_LABEL, STATE_LABEL, linkProblem, type Item } from "@/lib/content";
import { timeAgo } from "@/lib/format";

function dateLabel(iso: string | null): string {
  if (!iso) return "date not recorded";
  const date = new Date(iso);
  return `${date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })} · ${timeAgo(iso)}`;
}

function linkLabel(item: Item): string {
  if (item.channel === "facebook_page" || item.linkUrl?.includes("facebook.com")) return "View on Facebook";
  if (item.kind === "article") return "Read the article";
  return "Open";
}

/** One thing a lane made, shown as itself: picture, words, where it is, what is wrong with it. */
export function ItemCard({ item, showCustomer }: { item: Item; showCustomer?: boolean }) {
  const problem = linkProblem(item);
  const body = item.body ?? "";
  const long = body.length > 420;
  return (
    <article className="card" data-state={item.state}>
      {item.mediaUrl ? (
        <div className="card-media">
          {item.mediaKind === "video" ? (
            <video src={item.mediaUrl} controls preload="metadata" playsInline />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={item.mediaUrl} alt="" loading="lazy" />
          )}
        </div>
      ) : null}
      <div className="card-body">
        <div className="card-meta">
          <span className="chip" data-lane={item.laneId}>{LANE_LABEL[item.laneId] ?? item.laneId}</span>
          <span className="chip" data-item={item.state}>{STATE_LABEL[item.state] ?? item.state}</span>
          {showCustomer && item.customerName ? <span className="note">{item.customerName}</span> : null}
          <span className="note">{dateLabel(item.happenedAt)}</span>
        </div>
        {item.title ? <h3>{item.title}</h3> : null}
        {item.reason ? <p className="reason">{item.reason}</p> : null}
        {body ? (
          long ? (
            <details className="text">
              <summary>{body.slice(0, 420).trimEnd()}… <span className="more">show all</span></summary>
              <p>{body}</p>
            </details>
          ) : (
            <p className="text">{body}</p>
          )
        ) : null}
        {problem ? <p className="warning">{problem}</p> : null}
        {item.notes.length ? (
          <ul className="card-notes">
            {item.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : null}
        <div className="card-actions">
          {item.actionUrl ? (
            <a className="button" href={item.actionUrl} target="_blank" rel="noreferrer">
              {item.kind === "newsletter" ? "Open the draft in HubSpot" : "Open"}
            </a>
          ) : null}
          {item.linkUrl ? (
            <a href={item.linkUrl} target="_blank" rel="noreferrer">
              {linkLabel(item)} ↗
            </a>
          ) : null}
        </div>
      </div>
    </article>
  );
}
