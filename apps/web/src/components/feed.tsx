import Link from "next/link";

import { rateFindingAction } from "@/app/c/[customerId]/site/[siteId]/feed-actions";
import { AdvancedToggle } from "@/components/advanced-toggle";
import { Icon } from "@/components/icon";
import { FEED_FILTERS, type FeedEntry, type FeedFilter, type WeeklyStory } from "@/lib/feed";
import type { MattersPanel } from "@/lib/ratings";
import { dayLabel, plural } from "@/lib/plain";

/**
 * The owner's home: one stream of everything happening, newest first, with the week in one
 * paragraph, the decisions pinned on top, and the filters that name what they want to see.
 * Every card is a preview, a why, what happens, and the plain buttons to act. Raw data lives
 * behind the Advanced switch.
 */

const SOURCE_ICON: Record<FeedEntry["source"], string> = {
  item: "social",
  research: "spark",
  message: "inbox",
  publish: "check",
  numbers: "pulse",
};

function entryIcon(entry: FeedEntry): string {
  if (entry.source === "item") {
    const kind = entry.preview.kind;
    return kind === "newsletter" ? "newsletter" : kind === "article" ? "articles" : kind === "page-change" ? "website" : "social";
  }
  return SOURCE_ICON[entry.source];
}

function EntryPreview({ entry }: { entry: FeedEntry }) {
  const preview = entry.preview;
  // The preview shows only what the title does not: real media, the first lines, the change,
  // the sender, the numbers. It never repeats the card's own title.
  if (preview.kind === "social" || preview.kind === "article") {
    return (
      <>
        {preview.mediaUrl ? (
          <div className="feed-media">
            {preview.mediaKind === "video" ? (
              <video src={`${preview.mediaUrl}#t=0.5`} controls preload="metadata" playsInline />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview.mediaUrl} alt="" loading="lazy" />
            )}
          </div>
        ) : null}
        {preview.lines ? <p className="feed-lines">{preview.lines}</p> : null}
      </>
    );
  }
  if (preview.kind === "newsletter") {
    return <p className="feed-lines">Ready to send to your subscribers from HubSpot.</p>;
  }
  if (preview.kind === "page-change") {
    return (
      <div className="feed-change">
        {preview.before ? (
          <div className="change-pair">
            <div>
              <span className="change-label">Before</span>
              <p>{preview.before}</p>
            </div>
            <div>
              <span className="change-label">After</span>
              <p>{preview.after}</p>
            </div>
          </div>
        ) : (
          <div className="change-single">
            <span className="change-label">The change</span>
            <p>{preview.after}</p>
          </div>
        )}
      </div>
    );
  }
  if (preview.kind === "message") {
    return (
      <p className="feed-lines">
        <strong className="feed-sender">{preview.from}</strong> {preview.lines}
      </p>
    );
  }
  if (preview.kind === "publish") {
    return <p className="feed-lines">On your website: {preview.collection}.</p>;
  }
  if (preview.kind === "numbers") {
    return (
      <p className="feed-lines">
        Position #{preview.position != null ? Math.round(preview.position) : "—"}
        {preview.previousPosition != null && preview.position != null ? ` (was #${Math.round(preview.previousPosition)})` : ""} · seen{" "}
        {(preview.impressions ?? 0).toLocaleString("en-GB")} times
        {preview.clicks ? ` · ${preview.clicks.toLocaleString("en-GB")} clicked` : ""}
      </p>
    );
  }
  return (
    <>
      {preview.lines ? <p className="feed-lines">{preview.lines}</p> : null}
      {preview.query ? <p className="feed-lines feed-query">People search: “{preview.query}”</p> : null}
    </>
  );
}

function RatingForm({ entry, customerId, siteId }: { entry: FeedEntry; customerId: string; siteId: string }) {
  const rating = entry.rating;
  if (!rating) return null;
  return (
    <form action={rateFindingAction.bind(null, customerId, siteId, rating.findingId)} className="rate">
      <span className="rate-q">Is this useful to you?</span>
      <button type="submit" name="rating" value="relevant" className="btn-quiet" aria-pressed={rating.rating === "relevant"}>
        Relevant
      </button>
      <button type="submit" name="rating" value="ignored" className="btn-quiet" aria-pressed={rating.rating === "ignored"}>
        Not for us
      </button>
      <details className="rate-why">
        <summary>{rating.reason ? "Your note" : "Add a note"}</summary>
        <input name="reason" defaultValue={rating.reason ?? ""} placeholder="Why? (optional)" maxLength={300} />
      </details>
      {rating.rating ? <span className="rate-done">You said: {rating.rating === "relevant" ? "relevant" : "not for us"}</span> : null}
    </form>
  );
}

function FeedCard({ entry, customerId, siteId, advanced }: { entry: FeedEntry; customerId: string; siteId: string | null; advanced: boolean }) {
  return (
    <li className="feed-item" data-source={entry.source} data-needs={entry.needsYou ? "true" : undefined}>
      <span className="feed-icon" data-source={entry.source}>
        <Icon name={entryIcon(entry)} size={18} />
      </span>
      <article className="feed-body">
        <div className="feed-meta">
          <span className="feed-when">{entry.at ? dayLabel(entry.at) : entry.needsYou ? "For you" : "Recent"}</span>
          {entry.needsYou ? <span className="pill" data-tone="act">Needs you</span> : null}
        </div>
        <h3 className="feed-title">{entry.title}</h3>
        <EntryPreview entry={entry} />
        {entry.why ? (
          <p className="feed-why">
            <span className="feed-why-label">Why</span> {entry.why}
          </p>
        ) : null}
        {entry.what ? (
          <p className="feed-what">
            <span className="feed-why-label">If you act</span> {entry.what}
          </p>
        ) : null}

        {entry.actions.length ? (
          <div className="feed-actions">
            {entry.actions.map((action) => (
              <Link
                key={action.label}
                href={action.href}
                className={action.variant === "primary" ? "btn btn-small" : "btn-quiet"}
                target={action.external ? "_blank" : undefined}
                rel={action.external ? "noreferrer" : undefined}
              >
                {action.label}
                {action.variant === "primary" ? (
                  <span className="btn-arrow">
                    <Icon name="arrow" size={12} />
                  </span>
                ) : null}
              </Link>
            ))}
          </div>
        ) : null}

        {entry.source === "research" && siteId ? <RatingForm entry={entry} customerId={customerId} siteId={siteId} /> : null}

        {advanced && entry.advanced.length ? (
          <details className="tech feed-advanced" open>
            <summary>Raw data</summary>
            <dl>
              {entry.advanced.map((row) => (
                <div key={`${row.label}:${row.value}`}>
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          </details>
        ) : null}
      </article>
    </li>
  );
}

function Matters({ panel }: { panel: MattersPanel }) {
  if (!panel.matters.length && !panel.ignored.length) return null;
  return (
    <section className="matters" aria-label="What we now know matters to you">
      <h2>What we now know matters to you</h2>
      <div className="matters-cols">
        <div data-tone="good">
          <span className="matters-label">Relevant</span>
          {panel.matters.length ? (
            <ul>
              {panel.matters.map((topic) => (
                <li key={topic}>{topic}</li>
              ))}
            </ul>
          ) : (
            <p className="muted small">Nothing marked relevant yet.</p>
          )}
        </div>
        <div data-tone="calm">
          <span className="matters-label">Not for us</span>
          {panel.ignored.length ? (
            <ul>
              {panel.ignored.map((topic) => (
                <li key={topic}>{topic}</li>
              ))}
            </ul>
          ) : (
            <p className="muted small">Nothing set aside yet.</p>
          )}
        </div>
      </div>
    </section>
  );
}

const EMPTY: Record<FeedFilter, string> = {
  all: "Nothing here yet. As we publish, find and hear from people, it shows up here.",
  needs: "Nothing is waiting for you. Everything is moving on its own.",
  research: "No new research yet. When we find something people care about, it appears here.",
  published: "Nothing has gone out yet.",
  messages: "No messages from your website yet.",
  numbers: "No search numbers yet. They appear once your pages have been seen on Google.",
};

export function FeedView({
  customerId,
  siteId,
  basePath,
  filter,
  pinned,
  stream,
  needsCount,
  story,
  matters,
  advanced,
  researchNotConfigured,
  crawlseoError,
  briefsSkipped,
}: {
  customerId: string;
  siteId: string | null;
  basePath: string;
  filter: FeedFilter;
  pinned: FeedEntry[];
  stream: FeedEntry[];
  needsCount: number;
  story: WeeklyStory;
  matters: MattersPanel;
  advanced: boolean;
  researchNotConfigured: boolean;
  crawlseoError: string | null;
  briefsSkipped: number;
}) {
  const href = (next: FeedFilter) => (next === "all" ? basePath : `${basePath}?filter=${next}`);
  const total = pinned.length + stream.length;

  return (
    <>
      <section className="hero hero-small feed-head">
        <h1 className="display-sm">Your feed</h1>
        <AdvancedToggle initial={advanced} />
      </section>

      <p className="story">{story.text}</p>

      <nav className="chips feed-filters" aria-label="Show">
        {FEED_FILTERS.map((entry) => (
          <Link key={entry.id} href={href(entry.id)} aria-current={entry.id === filter ? "page" : undefined}>
            {entry.label}
            {entry.id === "needs" && needsCount ? <span className="tab-count">{needsCount}</span> : null}
          </Link>
        ))}
      </nav>

      {crawlseoError ? (
        <p className="heads-up">We couldn't load your website ideas just now. Try again in a minute.</p>
      ) : null}
      {filter === "research" && researchNotConfigured ? (
        <p className="empty">Research isn't connected for this site yet. When it is, findings appear here.</p>
      ) : null}

      {pinned.length ? (
        <section className="block feed-pinned">
          <header className="block-head">
            <h2>Needs you</h2>
            <p>{plural(pinned.length, "decision", "decisions")}, most important first.</p>
          </header>
          <ol className="feed">
            {pinned.map((entry) => (
              <FeedCard key={entry.id} entry={entry} customerId={customerId} siteId={siteId} advanced={advanced} />
            ))}
          </ol>
        </section>
      ) : null}

      <Matters panel={matters} />

      {stream.length ? (
        <section className="block">
          {filter === "all" && pinned.length ? (
            <header className="block-head">
              <h2>Everything else</h2>
            </header>
          ) : null}
          <ol className="feed">
            {stream.map((entry) => (
              <FeedCard key={entry.id} entry={entry} customerId={customerId} siteId={siteId} advanced={advanced} />
            ))}
          </ol>
        </section>
      ) : null}

      {!total ? <p className="empty big">{EMPTY[filter]}</p> : null}

      {advanced && briefsSkipped ? (
        <p className="note">Advanced: {briefsSkipped} more {briefsSkipped === 1 ? "idea was" : "ideas were"} not briefed this load; their queries are not shown.</p>
      ) : null}
    </>
  );
}
