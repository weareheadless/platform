import Link from "next/link";

import { rateFindingAction, writeFindingAction, writeTopicAction } from "@/app/c/[customerId]/site/[siteId]/feed-actions";
import { AdvancedToggle } from "@/components/advanced-toggle";
import { DecisionHero, decisionTarget } from "@/components/decision-hero";
import { DecisionQueue } from "@/components/decision-queue";
import { Icon } from "@/components/icon";
import { PulseBar } from "@/components/pulse-bar";
import { FEED_FILTERS, type FeedEntry, type FeedFilter } from "@/lib/feed";
import { entryIcon } from "@/lib/feed-icon";
import type { Item } from "@/lib/content";
import type { OpportunityCounts } from "@/lib/crawlseo";
import type { MattersPanel } from "@/lib/ratings";
import { dayLabel, laneName } from "@/lib/plain";

/**
 * The owner's home: one decision, then what came out of the machine.
 *
 * It used to open with a full-width paper panel holding three complete cards — the brightest
 * object on the screen and the hardest thing to read. The decision now has one card, one
 * reason, one action; the two after it are rows; the numbers are a single line; and the output
 * sits underneath as itself, with real pictures and a newsletter that reads like an email.
 */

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
    return (
      <div className="feed-mail">
        <span className="feed-mail-to">To your subscribers</span>
        <p>Written and laid out in HubSpot. Open it, read it properly, then send it.</p>
      </div>
    );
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
    return preview.collection ? <p className="feed-lines">On your website: {preview.collection}.</p> : null;
  }
  if (preview.kind === "numbers") {
    return (
      <p className="feed-lines">
        {preview.position != null ? `Position #${Math.round(preview.position)}` : "Position unavailable"}
        {preview.previousPosition != null && preview.position != null ? ` (was #${Math.round(preview.previousPosition)})` : ""} ·{" "}
        {preview.impressions == null ? "Impressions not recorded" : `Seen ${preview.impressions.toLocaleString("en-GB")} times`}
        {preview.clicks != null ? ` · ${preview.clicks.toLocaleString("en-GB")} clicked` : ""}
      </p>
    );
  }
  return (
    <>
      {preview.lines ? <p className="feed-lines">{preview.lines}</p> : null}
      {preview.query ? <p className="feed-lines feed-query">People search: “{preview.query}”</p> : null}
      {preview.sources?.length ? (
        <ul className="feed-sources">
          {preview.sources.map((source) => (
            <li key={source.url}>
              <a href={source.url} target="_blank" rel="noreferrer">
                {source.title ?? (source.provider ? source.provider.replace(/_/g, " ") : source.url)}
              </a>
              {/* Named once: the provider is the title when there is no title. */}
              {source.title && source.provider ? (
                <span className="feed-source-from">{source.provider.replace(/_/g, " ")}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function RatingForm({ entry, customerId, siteId }: { entry: FeedEntry; customerId: string; siteId: string }) {
  const rating = entry.rating;
  if (!rating) return null;
  return (
    <>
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
      {/* The point of the judgement is the next step: a finding the owner says is relevant can
          become a draft the writer writes, without them having to retype the research. */}
      <form action={writeFindingAction.bind(null, customerId, siteId, rating.findingId)} className="rate-write">
        <button type="submit" className="btn-quiet">
          Write about this
        </button>
        <span className="rate-write-note">A draft for you to read — nothing is published.</span>
      </form>
    </>
  );
}

function FeedCard({
  entry,
  customerId,
  siteId,
  advanced,
  showRating,
}: {
  entry: FeedEntry;
  customerId: string;
  siteId: string | null;
  advanced: boolean;
  showRating: boolean;
}) {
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
            <span className="feed-why-label">Next</span> {entry.what}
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

        {showRating && entry.source === "research" && siteId ? (
          <RatingForm entry={entry} customerId={customerId} siteId={siteId} />
        ) : null}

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

/**
 * The output strip. A dashboard shows what the machine made, as itself: a social post keeps
 * its picture, a newsletter reads like an email, an article keeps its opening. Three things,
 * not a second feed.
 */
function ShowcaseCard({ item, base, wide }: { item: Item; base: string; wide?: boolean }) {
  const published = item.state === "published";
  const href = item.kind === "newsletter" ? item.actionUrl : item.linkUrl;
  const label = item.kind === "newsletter" ? "Open in HubSpot" : item.kind === "article" ? "Read it" : "See it";
  const excerpt = (item.body ?? "").trim().replace(/\s+/g, " ").slice(0, 220);
  if (item.kind === "newsletter") {
    return (
      <article className="showcase showcase-mail">
        <header className="showcase-mail-head">
          <span className="showcase-kicker">Newsletter</span>
          <span className="showcase-date">{published ? dayLabel(item.happenedAt) : "Draft"}</span>
        </header>
        <h3>{item.title ?? "Untitled newsletter"}</h3>
        <p className="showcase-mail-line">
          Written and laid out in HubSpot. Open it, read it properly, then send it to your subscribers.
        </p>
        <div className="showcase-mail-foot">
          {href ? <a className="btn btn-small" href={href} target="_blank" rel="noreferrer">{label}<span className="btn-arrow"><Icon name="arrow" size={12} /></span></a> : null}
          <Link className="quiet-link" href={`${base}/content?view=${published ? "published" : "waiting"}&lane=newsletter`}>All newsletters ↗</Link>
        </div>
      </article>
    );
  }
  const inner = (
    <>
      {item.mediaUrl ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={item.mediaUrl} alt="" loading="lazy" />
          <span className="showcase-scrim" aria-hidden="true" />
        </>
      ) : null}
      <span className="showcase-body">
        <span className="showcase-kicker">{laneName(item.laneId)} · {published ? "Published" : "Ready"}</span>
        <strong>{item.title ?? laneName(item.laneId)}</strong>
        {!item.mediaUrl && excerpt ? <span className="showcase-excerpt">{excerpt}</span> : null}
        <span className="showcase-open">{href ? label : "Open in Posts"} <span aria-hidden="true">↗</span></span>
      </span>
    </>
  );
  return (
    <Link
      className={`showcase ${item.mediaUrl ? "showcase-picture" : "showcase-type"}${wide ? " showcase-wide" : ""}`}
      href={href ?? `${base}/content?view=${published ? "published" : "next"}`}
      target={href ? "_blank" : undefined}
      rel={href ? "noreferrer" : undefined}
    >
      {inner}
    </Link>
  );
}

/**
 * The newest finding, folded into the rail beside the decisions.
 *
 * Research had a tab and nothing else, so the All view never said the machine had read anything.
 * The theme and the one line naming what kind of signal it is stay open; the search and the pages
 * it was read from sit behind a disclosure, because they are evidence to check, not a summary.
 */
function ResearchWidget({ entry, href }: { entry: FeedEntry; href: string }) {
  const preview = entry.preview;
  const query = preview.kind === "research" ? preview.query : undefined;
  const sources = preview.kind === "research" ? (preview.sources ?? []).slice(0, 3) : [];
  return (
    <section className="today-widget today-widget-research" aria-labelledby="today-research-title">
      <h2 id="today-research-title">Research</h2>
      <p className="widget-theme">{entry.title}</p>
      {entry.why ? <p className="widget-why">{entry.why}</p> : null}
      {query || sources.length ? (
        <details className="widget-details">
          <summary>What it was read from</summary>
          <div className="widget-read">
            {query ? <p className="widget-query">People search: “{query}”</p> : null}
            {sources.length ? (
              <ul className="widget-sources">
                {sources.map((source) => (
                  <li key={source.url}>
                    <a href={source.url} target="_blank" rel="noreferrer">
                      {source.title ?? (source.provider ? source.provider.replace(/_/g, " ") : source.url)}
                      {/* The provider is only named when the title does not already say it. */}
                      {source.title && source.provider ? (
                        <span className="widget-source-from">{source.provider.replace(/_/g, " ")}</span>
                      ) : null}
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </details>
      ) : null}
      <Link className="widget-link" href={href}>
        Open research <span aria-hidden="true">↗</span>
      </Link>
    </section>
  );
}

/** One line of history: what happened, why, when, and where it leads. */
function ActivityRow({ entry, base }: { entry: FeedEntry; base: string }) {
  const target = decisionTarget(entry, base);
  return (
    <li>
      <Link
        className="activity-row"
        href={target.href}
        target={target.external ? "_blank" : undefined}
        rel={target.external ? "noreferrer" : undefined}
      >
        <span className="activity-icon" aria-hidden="true">
          <Icon name={entryIcon(entry)} size={15} />
        </span>
        <span className="activity-main">
          <span className="activity-title">{entry.title}</span>
          {entry.why ? <span className="activity-why">{entry.why}</span> : null}
        </span>
        <span className="activity-when">{entry.at ? dayLabel(entry.at) : ""}</span>
        <span className="activity-chevron" aria-hidden="true">›</span>
      </Link>
    </li>
  );
}

export function FeedView({
  customerId,
  siteId,
  basePath,
  filter,
  pinned,
  stream,
  needsCount,
  counts = {},
  matters,
  advanced,
  researchNotConfigured,
  researchFailed = false,
  writeFailure = null,
  crawlseoError,
  briefsSkipped,
  items,
  publishedTotal,
  board,
  pulse,
}: {
  customerId: string;
  siteId: string | null;
  basePath: string;
  filter: FeedFilter;
  pinned: FeedEntry[];
  stream: FeedEntry[];
  needsCount: number;
  /** How many entries each part of the feed holds, so the tabs say what is behind them. */
  counts?: Partial<Record<FeedFilter, number>>;
  matters: MattersPanel;
  advanced: boolean;
  researchNotConfigured: boolean;
  /** The research engine was asked and failed to answer (not the same as not configured). */
  researchFailed?: boolean;
  /** A refused request to the writer, already in words; null when there is nothing to say. */
  writeFailure?: string | null;
  crawlseoError: string | null;
  briefsSkipped: number;
  items: Item[];
  publishedTotal: number;
  board: OpportunityCounts | null;
  pulse: { clicks: number; impressions: number; sessions: number; observed: string | null } | null;
}) {
  const total = pinned.length + stream.length;
  const base = `/c/${customerId}`;
  const open = board ? (board.byStatus.detected ?? 0) + (board.byStatus.accepted ?? 0) + (board.byStatus.in_progress ?? 0) : null;
  const ready = board?.ready ?? null;
  // A real picture is the strongest preview, so it leads the strip; the rest keep their order.
  const publishedItems = items
    .filter((item) => item.state === "published")
    .sort((a, b) => Number(Boolean(b.mediaUrl)) - Number(Boolean(a.mediaUrl)));
  const hero = filter === "all" ? pinned[0] : undefined;
  const queue = filter === "all" ? pinned.slice(1, 3) : [];
  // The newest finding stands in the rail, and its own tab is one click away. In the history list
  // it buried everything else — 26 of them read as a single line of research and no activity.
  const research = filter === "all" ? stream.find((entry) => entry.source === "research") : undefined;
  const activity = filter === "all" ? stream.filter((entry) => entry.source !== "research").slice(0, 6) : [];

  return (
    <>
      <header className="head today-heading">
        <h1>Today</h1>
        <p className="meta today-status">
          {needsCount ? `${needsCount} ${needsCount === 1 ? "thing needs" : "things need"} you` : "Nothing needs you"}
          {total > needsCount ? ` · ${total - needsCount} ${total - needsCount === 1 ? "update" : "updates"}` : ""}
        </p>
      </header>

      {/* The parts of the feed are reachable by clicking, not only by knowing the URL: research
          in particular is a surface the owner is meant to read and answer. */}
      <nav className="feed-filters" aria-label="Parts of the feed">
        {FEED_FILTERS.map((part) => {
          const count = part.id === "all" ? total : counts[part.id];
          return (
            <Link
              key={part.id}
              href={part.id === "all" ? basePath : `${basePath}?filter=${part.id}`}
              aria-current={filter === part.id ? "page" : undefined}
            >
              {part.label}
              {count ? <span className="feed-filter-count">{count}</span> : null}
            </Link>
          );
        })}
      </nav>

      {crawlseoError ? (
        <p className="heads-up">We couldn&apos;t load your website ideas just now. Try again in a minute.</p>
      ) : null}
      {filter === "research" && researchNotConfigured ? (
        <p className="empty">Research isn&apos;t connected for this site yet. When it is, findings appear here.</p>
      ) : null}
      {filter === "research" && researchFailed ? (
        <p className="heads-up">We couldn&apos;t read your research just now. Nothing is lost; try again in a minute.</p>
      ) : null}
      {writeFailure ? <p className="heads-up">{writeFailure}</p> : null}
      {filter === "research" && siteId ? (
        <section className="research-tools" aria-label="Ask the writer">
          <form action={writeTopicAction.bind(null, customerId, siteId)} className="research-write">
            <label htmlFor="research-topic">Have a topic or a news story we should write about?</label>
            <div className="research-write-row">
              <input
                id="research-topic"
                name="topic"
                placeholder="A topic, or the news you saw"
                maxLength={300}
                required
              />
              <button type="submit" className="btn btn-small">
                Ask the writer
                <span className="btn-arrow">
                  <Icon name="arrow" size={12} />
                </span>
              </button>
            </div>
            <p className="research-write-note">A draft for you to read. Nothing is published.</p>
          </form>
        </section>
      ) : null}

      {filter === "all" ? (
        <>
          <div className="today-workspace">
            <div className="today-decisions">
              {hero ? (
                <DecisionHero entry={hero} base={base} />
              ) : (
                <section className="today-clear">
                  <h2>Nothing waiting on you.</h2>
                  <p>The next decision appears here.</p>
                  <Link href={`${base}/seo`}>Review SEO recommendations ↗</Link>
                </section>
              )}

              <DecisionQueue entries={queue} total={pinned.length} shown={1 + queue.length} base={base} />
            </div>

            <aside className="today-widgets" aria-label="Numbers and research">
              <section className="today-widget today-widget-numbers" aria-labelledby="today-glance-title">
                <h2 id="today-glance-title">At a glance</h2>
                <PulseBar
                  base={base}
                  open={open}
                  ready={ready}
                  clicks={pulse ? pulse.clicks : null}
                  sessions={pulse ? pulse.sessions : null}
                  published={publishedTotal}
                />
              </section>

              {research ? <ResearchWidget entry={research} href={`${basePath}?filter=research`} /> : null}
            </aside>
          </div>

          {publishedItems.length ? (
            <section className="showcase-block" aria-labelledby="showcase-published">
              <header className="block-head showcase-head">
                <h2 id="showcase-published">Went out</h2>
                <Link href={`${base}/content?view=published`}>All posts ↗</Link>
              </header>
              <div className="showcase-grid">
                {publishedItems.slice(0, 3).map((item, index) => (
                  <ShowcaseCard key={item.id} item={item} base={base} wide={index === 0 && Boolean(item.mediaUrl)} />
                ))}
              </div>
            </section>
          ) : null}

          {activity.length ? (
            <section className="activity-block" aria-labelledby="activity-title">
              <header className="block-head showcase-head">
                <h2 id="activity-title">Activity</h2>
                <Link href={`${basePath}?filter=all`}>See all ↗</Link>
              </header>
              <ul className="activity-list">
                {activity.map((entry) => (
                  <ActivityRow key={entry.id} entry={entry} base={base} />
                ))}
              </ul>
            </section>
          ) : null}

          {!total ? <p className="empty big">{EMPTY[filter]}</p> : null}

          <Matters panel={matters} />

          {advanced && briefsSkipped ? (
            <p className="note">
              Advanced: {briefsSkipped} more {briefsSkipped === 1 ? "idea was" : "ideas were"} not briefed this load; their queries are not shown.
            </p>
          ) : null}

          <div className="feed-foot">
            <AdvancedToggle initial={advanced} />
          </div>
        </>
      ) : (
        <>
          {pinned.length ? (
            <section className="block">
              <header className="block-head">
                <h2>Needs you</h2>
                <p>
                  {pinned.length} {pinned.length === 1 ? "decision" : "decisions"} to review
                </p>
              </header>
              <ol className="feed">
                {pinned.map((entry) => (
                  <FeedCard key={entry.id} entry={entry} customerId={customerId} siteId={siteId} advanced={advanced} showRating />
                ))}
              </ol>
            </section>
          ) : null}

          {stream.length ? (
            <section className="block">
              <ol className="feed">
                {stream.map((entry) => (
                  <FeedCard key={entry.id} entry={entry} customerId={customerId} siteId={siteId} advanced={advanced} showRating />
                ))}
              </ol>
            </section>
          ) : null}

          {!total ? <p className="empty big">{EMPTY[filter]}</p> : null}

          <Matters panel={matters} />

          {advanced && briefsSkipped ? (
            <p className="note">
              Advanced: {briefsSkipped} more {briefsSkipped === 1 ? "idea was" : "ideas were"} not briefed this load; their queries are not shown.
            </p>
          ) : null}

          <div className="feed-foot">
            <AdvancedToggle initial={advanced} />
          </div>
        </>
      )}
    </>
  );
}
