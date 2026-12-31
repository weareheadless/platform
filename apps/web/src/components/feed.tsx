import Link from "next/link";

import { rateFindingAction, writeFindingAction, writeTopicAction } from "@/app/c/[customerId]/site/[siteId]/feed-actions";
import { AdvancedToggle } from "@/components/advanced-toggle";
import { DecisionAction, DecisionHero, EntryExpansion } from "@/components/decision-hero";
import { DecisionQueue } from "@/components/decision-queue";
import { EditorialActionPanel } from "@/components/editorial-actions";
import { NewsletterCardPanel } from "@/components/newsletter-card";
import { Icon } from "@/components/icon";
import { PulseBar } from "@/components/pulse-bar";
import { feedHref } from "@/lib/feed-links";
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
        <p>Written and laid out in HubSpot. The platform never sends it; you press Send there.</p>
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
  filter,
  advanced,
  showRating,
  actionNotice,
  newsletterNotice,
}: {
  entry: FeedEntry;
  customerId: string;
  siteId: string | null;
  filter: FeedFilter;
  advanced: boolean;
  showRating: boolean;
  actionNotice?: { itemId: string; code: string; state?: string | null } | null;
  newsletterNotice?: { groupKey: string; code: string; state?: string | null } | null;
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
        {entry.newsletter ? null : <EntryPreview entry={entry} />}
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

        {entry.newsletter && siteId ? (
          <NewsletterCardPanel
            entry={entry}
            customerId={customerId}
            siteId={siteId}
            filter={filter}
            notice={newsletterNotice}
          />
        ) : null}

        {entry.ownerAction && siteId ? (
          <EditorialActionPanel
            entry={entry}
            customerId={customerId}
            siteId={siteId}
            filter={filter}
            actionNotice={actionNotice}
          />
        ) : null}

        {entry.actions.length ? (
          <div className="feed-actions">
            {entry.actions.map((action) => (
              <Link
                key={action.label}
                href={action.external ? action.href : feedHref(`/c/${customerId}`, action.href, siteId)}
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
 * The output strip: one item as itself — the whole picture, centred in its own frame, words
 * underneath — then the next two as thumbnails. Nothing is cropped, nothing is written over.
 */
function ShowcaseCard({ item, base, siteId }: { item: Item; base: string; siteId: string | null }) {
  const published = item.state === "published";
  const href = item.kind === "newsletter" ? item.actionUrl : item.linkUrl;
  const label = item.kind === "newsletter" ? "Open in HubSpot" : item.kind === "article" ? "Read it" : "See it";
  const excerpt = (item.body ?? "").trim().replace(/\s+/g, " ").slice(0, 220);
  const title = item.title ?? laneName(item.laneId);
  return (
    <details className={`showcase${item.mediaUrl ? " has-media" : ""}`}>
      <summary aria-label={`${title} — open what went out`}>
        {item.mediaUrl ? <span className="post-media">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={item.mediaUrl} alt="" loading="lazy" />
        </span> : null}
        <span className="showcase-meta">
          <span className="showcase-kicker">{laneName(item.laneId)} · {published ? "Published" : "Ready"}</span>
          <strong>{title}</strong>
          {!item.mediaUrl && excerpt ? <span className="showcase-excerpt">{excerpt}</span> : null}
        </span>
        <span className="showcase-open" aria-hidden="true">+</span>
      </summary>
      <div className="showcase-body">
        {item.body ? <p>{excerpt}</p> : null}
        <p className="showcase-date">{published ? dayLabel(item.happenedAt) : "Draft"}</p>
        {href ? <a className="quiet-link" href={href} target="_blank" rel="noreferrer">{label} ↗</a> : null}
        <Link className="quiet-link" href={feedHref(base, `${base}/content?view=${published ? "published" : "waiting"}&lane=${item.laneId}`, siteId)}>All {laneName(item.laneId).toLowerCase()}s ↗</Link>
      </div>
    </details>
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
    <div className="today-widget today-widget-research">
      <header className="today-panel-head"><h2 id="today-research-title">Research</h2><Link href={href}>All research ↗</Link></header>
      <p className="widget-theme">{entry.title}</p>
      {entry.why ? <p className="widget-why">{entry.why}</p> : null}
      {preview.kind === "research" && preview.lines ? <p className="widget-summary">{preview.lines}</p> : null}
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
    </div>
  );
}

/** One line of history: what happened, why, when, and where it leads. */
function ActivityRow({
  entry,
  base,
  customerId,
  siteId,
  filter,
  actionNotice,
  newsletterNotice,
}: {
  entry: FeedEntry;
  base: string;
  customerId: string;
  siteId: string | null;
  filter: FeedFilter;
  actionNotice?: { itemId: string; code: string; state?: string | null } | null;
  newsletterNotice?: { groupKey: string; code: string; state?: string | null } | null;
}) {
  const noticed = actionNotice && entry.id === `item:${actionNotice.itemId}`;
  return (
    <li>
      <details className="activity-row" open={noticed ? true : undefined}>
        <summary aria-label={`${entry.title} — expand activity`}>
          <span className="activity-main">
            <span className="activity-title">{entry.title}</span>
            {entry.why ? <span className="activity-why">{entry.why}</span> : null}
          </span>
          <span className="activity-when">{entry.at ? dayLabel(entry.at) : ""}</span>
          <span className="activity-chevron" aria-hidden="true">+</span>
        </summary>
        <div className="activity-detail">
          <EntryExpansion
            entry={entry}
            base={base}
            siteId={siteId}
            actionsSlot={
              entry.newsletter && siteId ? (
                <NewsletterCardPanel
                  entry={entry}
                  customerId={customerId}
                  siteId={siteId}
                  filter={filter}
                  notice={newsletterNotice}
                />
              ) : entry.ownerAction && siteId ? (
                <EditorialActionPanel
                  entry={entry}
                  customerId={customerId}
                  siteId={siteId}
                  filter={filter}
                  actionNotice={actionNotice}
                />
              ) : undefined
            }
          />
        </div>
      </details>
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
  actionNotice = null,
  newsletterNotice = null,
  crawlseoError,
  briefsSkipped,
  items,
  publishedTotal,
  board,
  pulse,
  marketingConversation,
  afterDecision,
  marketingQuestionCount = 0,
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
  /** The result of the owner's last Editorial action, shown on the card it came from. */
  actionNotice?: { itemId: string; code: string; state?: string | null } | null;
  /** The result of the owner's last newsletter pick, shown on its week's card. */
  newsletterNotice?: { groupKey: string; code: string; state?: string | null } | null;
  crawlseoError: string | null;
  briefsSkipped: number;
  items: Item[];
  publishedTotal: number;
  board: OpportunityCounts | null;
  pulse: { clicks: number; impressions: number; sessions: number; observed: string | null } | null;
  marketingConversation?: React.ReactNode;
  /** Shown in the decision panel, under the decision: Today's dated failures and review state. */
  afterDecision?: React.ReactNode;
  marketingQuestionCount?: number;
}) {
  const total = pinned.length + stream.length;
  const waiting = needsCount + marketingQuestionCount;
  const base = `/c/${customerId}`;
  const updatesSite = siteId === null ? "" : `&siteId=${encodeURIComponent(siteId)}`;
  const researchHref = `${base}/updates?kind=research${updatesSite}`;
  const open = board ? (board.byStatus.detected ?? 0) + (board.byStatus.accepted ?? 0) + (board.byStatus.in_progress ?? 0) : null;
  const ready = board?.ready ?? null;
  // A real picture is the strongest preview, so it leads the strip; the rest keep their order.
  const publishedItems = items
    .filter((item) => item.state === "published")
    .sort((a, b) => Number(Boolean(b.mediaUrl)) - Number(Boolean(a.mediaUrl)));
  const hero = filter === "all" ? pinned[0] : undefined;
  const queue = filter === "all" ? pinned.slice(1, 4) : [];
  // The newest finding stands in the rail, and its own tab is one click away. In the history list
  // it buried everything else — 26 of them read as a single line of research and no activity.
  const research = filter === "all" ? stream.find((entry) => entry.source === "research") : undefined;
  const allActivity = filter === "all" ? stream.filter((entry) => entry.source !== "research") : [];
  const activity = allActivity.slice(0, 6);
  const noticedEntry = actionNotice
    ? allActivity.find((entry) => entry.id === `item:${actionNotice.itemId}`)
    : undefined;
  if (noticedEntry && !activity.includes(noticedEntry)) activity.push(noticedEntry);

  return (
    <>
      <div className="today-topline">
        <header className="head today-heading">
          <h1>Today</h1>
          <p className="meta today-status">
            {waiting ? `${waiting} ${waiting === 1 ? "thing needs" : "things need"} you` : "Nothing needs you"}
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
      </div>

      {marketingConversation}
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
          <div className="today-bento">
            <section className="today-panel today-hero-panel" id="ow-decision" aria-label="One decision">
              {hero ? (
                <>
                  <DecisionHero entry={hero} base={base} />
                  <div className="decision-hero-foot">
                    {hero.newsletter && siteId ? (
                      <NewsletterCardPanel
                        entry={hero}
                        customerId={customerId}
                        siteId={siteId}
                        filter={filter}
                        notice={newsletterNotice}
                        variant="hero"
                      />
                    ) : hero.ownerAction && siteId ? (
                      <EditorialActionPanel
                        entry={hero}
                        customerId={customerId}
                        siteId={siteId}
                        filter={filter}
                        actionNotice={actionNotice}
                        variant="hero"
                      />
                    ) : (
                      <DecisionAction entry={hero} base={base} siteId={siteId} />
                    )}
                  </div>
                </>
              ) : <div className="today-clear">
                <h2>{marketingQuestionCount ? "No other decisions waiting." : "Nothing waiting on you."}</h2>
                <p>The next feed decision appears here.</p>
                <Link href={feedHref(base, `${base}/seo`, siteId)}>Review SEO recommendations ↗</Link>
              </div>}
              {afterDecision}
            </section>
            <section className="today-panel today-numbers" aria-labelledby="today-glance-title">
              <h2 id="today-glance-title">At a glance</h2>
              <PulseBar base={base} siteId={siteId} open={open} ready={ready} clicks={pulse ? pulse.clicks : null} sessions={pulse ? pulse.sessions : null} published={publishedTotal} />
              <p className="today-numbers-note">Google Search and Analytics · last 28 days</p>
            </section>
            <section className="today-panel today-queue-panel" aria-labelledby="today-queue-title">
              <h2 id="today-queue-title">Waiting on you</h2>
              <DecisionQueue
                siteId={siteId}
                entries={queue}
                total={pinned.length}
                shown={1 + queue.length}
                base={base}
                actionNotice={actionNotice}
                renderActions={(entry) =>
                  entry.newsletter && siteId ? (
                    <NewsletterCardPanel
                      entry={entry}
                      customerId={customerId}
                      siteId={siteId}
                      filter={filter}
                      notice={newsletterNotice}
                    />
                  ) : entry.ownerAction && siteId ? (
                    <EditorialActionPanel
                      entry={entry}
                      customerId={customerId}
                      siteId={siteId}
                      filter={filter}
                      actionNotice={actionNotice}
                    />
                  ) : undefined
                }
              />
            </section>
            <section className="today-panel today-went-out" aria-labelledby="showcase-published">
              <header className="today-panel-head"><h2 id="showcase-published">Went out</h2><Link href={feedHref(base, `${base}/content?view=published`, siteId)}>All posts ↗</Link></header>
              {publishedItems.length ? <div className="showcase-grid">{publishedItems.slice(0, 3).map((item) => <ShowcaseCard key={item.id} item={item} base={base} siteId={siteId} />)}</div> : <p className="today-quiet">Nothing has gone out yet.</p>}
            </section>
            <section className="today-panel today-activity-panel" aria-labelledby="activity-title">
              <header className="today-panel-head"><h2 id="activity-title">Activity</h2><Link href={`${base}/updates?kind=activity${updatesSite}`}>All updates ↗</Link></header>
              {activity.length ? <ul className="activity-list">{activity.map((entry) => <ActivityRow key={entry.id} entry={entry} base={base} customerId={customerId} siteId={siteId} filter={filter} actionNotice={actionNotice} newsletterNotice={newsletterNotice} />)}</ul> : <p className="today-quiet">No recent activity.</p>}
              <div className="today-folds">
                <details className="fold-panel"><summary>Your topics</summary><Matters panel={matters} /></details>
                <details className="fold-panel"><summary>Technical details</summary>
                  {advanced && briefsSkipped ? <p className="today-quiet">Advanced: {briefsSkipped} more {briefsSkipped === 1 ? "idea was" : "ideas were"} not briefed this load; their queries are not shown.</p> : null}
                  <AdvancedToggle initial={advanced} />
                </details>
              </div>
            </section>
            <div className="today-panel today-research-panel">
              {research ? <ResearchWidget entry={research} href={researchHref} /> : <><header className="today-panel-head"><h2>Research</h2><Link href={researchHref}>All research ↗</Link></header><p className="today-quiet">No research has come in yet.</p></>}
            </div>
          </div>
          {!total ? <p className="empty big">{EMPTY[filter]}</p> : null}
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
                  <FeedCard key={entry.id} entry={entry} customerId={customerId} siteId={siteId} filter={filter} advanced={advanced} showRating actionNotice={actionNotice} newsletterNotice={newsletterNotice} />
                ))}
              </ol>
            </section>
          ) : null}

          {stream.length ? (
            <section className="block">
              <ol className="feed">
                {stream.map((entry) => (
                  <FeedCard key={entry.id} entry={entry} customerId={customerId} siteId={siteId} filter={filter} advanced={advanced} showRating actionNotice={actionNotice} newsletterNotice={newsletterNotice} />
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
